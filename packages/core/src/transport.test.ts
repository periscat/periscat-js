import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pauseLeft, sendBatch, type Transport } from './transport.ts'
import type { PeriscatEvent } from './types.ts'

const events: PeriscatEvent[] = [
  { id: 'a', name: 'one', ts: '2026-01-01T00:00:00.000Z', actor: 'user' },
  { id: 'b', name: 'two', ts: '2026-01-01T00:00:01.000Z', actor: 'user' },
]

const reply = (status: number, body?: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body ?? {}), { status })

function make(fetchImpl: (...a: any[]) => any, over: Partial<Transport> = {}) {
  const fetch = vi.fn(fetchImpl)
  const sleeps: number[] = []
  let tick = 0
  const t: Transport = {
    url: 'https://example.test/v1/events',
    key: 'psc_pub_test',
    mode: 'public',
    fetch: fetch as unknown as typeof globalThis.fetch,
    sleep: async (ms) => void sleeps.push(ms),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
    sdk: { name: '@periscat/web', version: '9.9.9' },
    timeoutMs: 1000,
    gate: {},
    ...over,
  }
  return { t, fetch, sleeps }
}
const bodyOf = (fetch: ReturnType<typeof vi.fn>, call = 0) => JSON.parse(fetch.mock.calls[call]![1].body)

// jitter at its upper bound, so the waits are exact; the jitter tests choose their own value
beforeEach(() => void vi.spyOn(Math, 'random').mockReturnValue(1))
afterEach(() => void vi.restoreAllMocks())

describe('sendBatch', () => {
  it('sends public mode as text/plain with key in the body', async () => {
    const { t, fetch } = make(async () => reply(202, { accepted: 2, rejected: [] }))
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe(t.url)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('omit')
    expect(init.headers['Content-Type']).toBe('text/plain')
    expect(init.headers.Authorization).toBeUndefined()
    expect(init.keepalive).toBeUndefined()
    const body = JSON.parse(init.body)
    expect(body.v).toBe(1)
    expect(body.key).toBe('psc_pub_test')
    expect(body.events).toEqual(events)
    expect(typeof body.sentAt).toBe('string')
  })

  it('never sends the page URL in Referer from the browser', async () => {
    const { t, fetch } = make(async () => reply(202, { accepted: 2, rejected: [] }))
    await sendBatch(t, events)
    expect(fetch.mock.calls[0]![1].referrerPolicy).toBe('no-referrer')
  })

  it('does not set a referrer policy in secret mode', async () => {
    const { t, fetch } = make(async () => reply(202, {}), { mode: 'secret', key: 'psc_sec_test' })
    await sendBatch(t, events)
    expect('referrerPolicy' in fetch.mock.calls[0]![1]).toBe(false)
  })

  it('stops before the next retry once cancelled, and before the first attempt if already cancelled', async () => {
    let cancelled = false
    const { t, fetch, sleeps } = make(async () => {
      cancelled = true
      return reply(503)
    })
    expect(await sendBatch(t, events, { cancelled: () => cancelled })).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([1000])
    const again = make(async () => reply(202, {}))
    expect(await sendBatch(again.t, events, { cancelled: () => true })).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(again.fetch).not.toHaveBeenCalled()
  })

  it('sends secret mode as json with bearer and no key in the body', async () => {
    const { t, fetch } = make(async () => reply(202, { accepted: 2, rejected: [] }), {
      mode: 'secret',
      key: 'psc_sec_test',
    })
    await sendBatch(t, events)
    const init = fetch.mock.calls[0]![1]
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(init.headers.Authorization).toBe('Bearer psc_sec_test')
    expect('key' in JSON.parse(init.body)).toBe(false)
  })

  it('passes keepalive only when requested', async () => {
    const { t, fetch } = make(async () => reply(202, { accepted: 2, rejected: [] }))
    await sendBatch(t, events, { keepalive: true })
    expect(fetch.mock.calls[0]![1].keepalive).toBe(true)
  })

  it('counts rejected events', async () => {
    const { t } = make(async () =>
      reply(202, { accepted: 1, rejected: [{ id: 'b', reason: 'unknown_event' }] }),
    )
    expect(await sendBatch(t, events)).toEqual({ accepted: 1, rejected: 1, failed: 0 })
  })

  it('calls fetch unbound', async () => {
    let seen: unknown = 'unset'
    const { t } = make(async function (this: unknown) {
      seen = this
      return reply(202, { accepted: 2, rejected: [] })
    })
    await sendBatch(t, events)
    expect(seen).toBeUndefined()
  })

  it('retries 5xx with 1000, 4000, 16000 ms, same ids, new sentAt', async () => {
    const { t, fetch, sleeps } = make(async () => reply(503))
    expect(await sendBatch(t, events)).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(sleeps).toEqual([1000, 4000, 16000])
    const sentAts = [0, 1, 2, 3].map((i) => bodyOf(fetch, i).sentAt)
    expect(new Set(sentAts).size).toBe(4)
    for (let i = 0; i < 4; i++) expect(bodyOf(fetch, i).events.map((e: PeriscatEvent) => e.id)).toEqual(['a', 'b'])
  })

  it('retries network errors then succeeds', async () => {
    let n = 0
    const { t, sleeps } = make(async () => {
      if (n++ < 2) throw new TypeError('network')
      return reply(202, { accepted: 2, rejected: [] })
    })
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
    expect(sleeps).toEqual([1000, 4000])
  })

  it('retries 408 like a 5xx', async () => {
    const { t, fetch } = make(async () => reply(408))
    await sendBatch(t, events)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('honors the retries option', async () => {
    const { t, fetch, sleeps } = make(async () => reply(500))
    expect(await sendBatch(t, events, { retries: 0 })).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
  })

  it.each([300, 400, 401, 403, 404, 413, 429])('makes a single attempt on %i', async (status) => {
    const { t, fetch, sleeps } = make(async () => reply(status))
    const limited = status === 429
    expect(await sendBatch(t, events)).toEqual(limited ? { accepted: 0, rejected: 0, failed: 0, limited } : { accepted: 0, rejected: 0, failed: 2 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
  })

  it('times out a hung request and retries', async () => {
    const { t, fetch } = make(
      (_u, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))),
      { timeoutMs: 5 },
    )
    expect(await sendBatch(t, events, { retries: 1 })).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('counts everything accepted when a 2xx body is not JSON', async () => {
    const { t } = make(async () => reply(202, 'nope'))
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
  })

  it.each([
    [{ accepted: -1, rejected: [] }],
    [{ accepted: 1.5, rejected: [] }],
    [{ accepted: '2', rejected: [] }],
    [{ accepted: 1, rejected: 'x' }],
    [null],
  ])('treats an invalid body %j as all accepted', async (body) => {
    const { t } = make(async () => reply(200, body))
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
  })

  it('counts a 2xx as delivered when reading the body fails', async () => {
    const res = { status: 202, text: () => Promise.reject(new Error('cut')) }
    const { t } = make(async () => res)
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
  })

  it('makes no request for an empty array', async () => {
    const { t, fetch } = make(async () => reply(202))
    expect(await sendBatch(t, [])).toEqual({ accepted: 0, rejected: 0, failed: 0 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('never rejects when fetch throws synchronously', async () => {
    const { t } = make(() => {
      throw new Error('sync')
    })
    expect(await sendBatch(t, events, { retries: 0 })).toEqual({ accepted: 0, rejected: 0, failed: 2 })
  })

  it('resolves failed when serialization throws', async () => {
    const { t, fetch } = make(async () => reply(202))
    const bad = [{ ...events[0]!, props: { n: 1n } }] as unknown as PeriscatEvent[]
    expect(await sendBatch(t, bad)).toEqual({ accepted: 0, rejected: 0, failed: 1 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('leaves no pending timer after success', async () => {
    vi.useFakeTimers()
    try {
      const { t } = make(async () => reply(202, { accepted: 2, rejected: [] }))
      await sendBatch(t, events)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves no pending timer after failure', async () => {
    vi.useFakeTimers()
    try {
      const { t } = make(async () => reply(500))
      await sendBatch(t, events, { retries: 1 })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops waiting for a body that hangs once the timeout fires, with no timer left', async () => {
    vi.useFakeTimers()
    try {
      const { t } = make(async (_u, init) => ({
        status: 202,
        text: () => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))),
      }), { timeoutMs: 1000 })
      const run = sendBatch(t, events, { retries: 0 })
      await vi.advanceTimersByTimeAsync(1000)
      expect(await run).toEqual({ accepted: 2, rejected: 0, failed: 0 })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the body of a non-2xx response and then aborts the request', async () => {
    let signal: AbortSignal | undefined
    let abortedWhileReading: boolean | undefined
    const { t } = make(async (_u, init) => {
      signal = init.signal
      return { status: 400, text: async () => ((abortedWhileReading = init.signal.aborted), '{}') }
    })
    await sendBatch(t, events)
    expect(abortedWhileReading).toBe(false)
    expect(signal!.aborted).toBe(true)
  })

  it('reads a 2xx body before aborting the request', async () => {
    let signal: AbortSignal | undefined
    let abortedWhileReading: boolean | undefined
    const { t } = make(async (_u, init) => {
      signal = init.signal
      return {
        status: 202,
        text: async () => {
          abortedWhileReading = init.signal.aborted
          return JSON.stringify({ accepted: 1, rejected: [{ id: 'b', reason: 'x' }] })
        },
      }
    })
    expect(await sendBatch(t, events)).toEqual({ accepted: 1, rejected: 1, failed: 0 })
    expect(abortedWhileReading).toBe(false)
    expect(signal!.aborted).toBe(true)
  })

  it('aborts every attempt, including network failures', async () => {
    const signals: AbortSignal[] = []
    const { t } = make(async (_u, init) => {
      signals.push(init.signal)
      throw new TypeError('network')
    })
    await sendBatch(t, events, { retries: 1 })
    expect(signals).toHaveLength(2)
    expect(signals.every((s) => s.aborted)).toBe(true)
  })

  describe('budgetMs', () => {
    it('limits the attempts and waits together; no retry when the budget is spent', async () => {
      vi.useFakeTimers()
      try {
        const { t, fetch, sleeps } = make(
          (_u: string, init: RequestInit) =>
            new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted')))),
          { timeoutMs: 5000 },
        )
        const t0 = Date.now()
        let ms = -1
        const run = sendBatch(t, events, { retries: 1, budgetMs: 80 }).then((r) => ((ms = Date.now() - t0), r))
        await vi.advanceTimersByTimeAsync(10_000)
        expect(await run).toEqual({ accepted: 0, rejected: 0, failed: 2 })
        expect(ms).toBe(80)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(sleeps).toEqual([])
      } finally {
        vi.useRealTimers()
      }
    })

    it('compares what is left with the wait in use, not with the default one', async () => {
      let n = 0
      const { t, fetch, sleeps } = make(async () => (n++ ? reply(202, { accepted: 2, rejected: [] }) : reply(503)), { waitMs: 200 })
      expect(await sendBatch(t, events, { retries: 1, budgetMs: 900 })).toEqual({ accepted: 2, rejected: 0, failed: 0 })
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(sleeps).toEqual([200])
    })

    it('retries when there is time left and shortens the second attempt', async () => {
      const signals: AbortSignal[] = []
      let n = 0
      const { t, fetch, sleeps } = make(async (_u: string, init: RequestInit) => {
        signals.push(init.signal!)
        return n++ ? reply(202, { accepted: 2, rejected: [] }) : reply(503)
      }, { timeoutMs: 5000 })
      expect(await sendBatch(t, events, { retries: 1, budgetMs: 5000 })).toEqual({ accepted: 2, rejected: 0, failed: 0 })
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(sleeps).toEqual([1000])
    })
  })

  it('names the SDK in every request, in both modes, inside the 512 envelope bytes', async () => {
    for (const mode of ['public', 'secret'] as const) {
      const { t, fetch } = make(async () => reply(202, {}), { mode, key: 'psc_pub_' + 'x'.repeat(64) })
      await sendBatch(t, events)
      const body = JSON.parse(fetch.mock.calls[0]![1].body)
      expect(body.sdk).toEqual({ name: '@periscat/web', version: '9.9.9' })
      const envelope = new TextEncoder().encode(JSON.stringify({ ...body, events: [] })).length
      expect(envelope).toBeLessThan(512)
    }
  })
})

const limitedReply = (retryAfter?: string) =>
  new Response('', { status: 429, ...(retryAfter === undefined ? {} : { headers: { 'Retry-After': retryAfter } }) })
const LIMITED = { accepted: 0, rejected: 0, failed: 0, limited: true }
const NOW = Date.UTC(2026, 0, 1)
const fixed = () => new Date(NOW)

describe('rejected key', () => {
  it.each([401, 403])('after a %i nothing else is sent and onStop runs once', async (status) => {
    const onStop = vi.fn()
    const { t, fetch } = make(async () => reply(status), { onStop })
    expect(await Promise.all([sendBatch(t, events), sendBatch(t, events)])).toEqual([
      { accepted: 0, rejected: 0, failed: 2 },
      { accepted: 0, rejected: 0, failed: 2 },
    ])
    fetch.mockClear()
    expect(await sendBatch(t, events)).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(fetch).not.toHaveBeenCalled()
    expect(t.gate.stopped).toBe(true)
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('never rejects when onStop throws', async () => {
    const { t } = make(async () => reply(401), {
      onStop: () => {
        throw new Error('x')
      },
    })
    expect(await sendBatch(t, events)).toEqual({ accepted: 0, rejected: 0, failed: 2 })
  })

  it('reports an accepted batch as accepted even if onStop throws', async () => {
    const onStop = () => {
      throw new Error('x')
    }
    const { t, fetch } = make(async () => reply(202, { control: { stop: true } }), { onStop })
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('a retry that was waiting does not go out once another request got a 401', async () => {
    const { t, fetch } = make(async () => reply(503), { sleep: async () => void (t.gate.stopped = true) })
    await sendBatch(t, events)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('429', () => {
  const pause = async (retryAfter?: string, mode: Transport['mode'] = 'secret') => {
    const { t } = make(async () => limitedReply(retryAfter), { now: fixed, mode })
    expect(await sendBatch(t, events)).toEqual(LIMITED)
    return t.gate.until! - NOW
  }

  it('honors Retry-After in seconds, plus jitter', async () => {
    expect(await pause('30')).toBe(31_000)
  })

  it('honors Retry-After as an HTTP date', async () => {
    expect(await pause(new Date(NOW + 45_000).toUTCString())).toBe(46_000)
  })

  it.each(['86400', new Date(NOW + 86_400_000).toUTCString()])('caps Retry-After %s at 5 minutes', async (value) => {
    expect(await pause(value)).toBe(301_000)
  })

  it.each([undefined, 'soon', '-5', '0', new Date(NOW - 60_000).toUTCString()])(
    'uses exponential backoff with full jitter when Retry-After is %s',
    async (value) => {
      vi.mocked(Math.random).mockReturnValue(0.5)
      expect(await pause(value)).toBe(500)
    },
  )

  it('in the browser, a backoff without Retry-After starts at the 5 s cadence and keeps its jitter', async () => {
    vi.mocked(Math.random).mockReturnValue(0)
    expect(await pause(undefined, 'public')).toBe(5000)
    vi.mocked(Math.random).mockReturnValue(0.5)
    expect(await pause(undefined, 'public')).toBe(5500)
    expect(await pause('1', 'public')).toBe(1500)
  })

  it('doubles the backoff on each new 429, up to 5 minutes, and starts over after a 2xx', async () => {
    let at = NOW
    let status = 429
    const { t } = make(async () => reply(status), { now: () => new Date(at), mode: 'secret' })
    const next = async () => {
      await sendBatch(t, events)
      const wait = (t.gate.until ?? at) - at
      at += wait
      return wait
    }
    const waits = []
    for (let i = 0; i < 11; i++) waits.push(await next())
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000, 300_000])
    status = 202
    await next()
    status = 429
    expect(await next()).toBe(1000)
  })

  it('counts several 429 of the same moment as one step of the backoff', async () => {
    const { t } = make(async () => reply(429), { now: fixed, mode: 'secret' })
    await Promise.all([sendBatch(t, events), sendBatch(t, events), sendBatch(t, events)])
    expect(t.gate.until! - NOW).toBe(1000)
  })

  it('makes no request while the wait lasts, and sends again after it', async () => {
    let at = NOW
    let status = 429
    const { t, fetch } = make(async () => (status === 429 ? limitedReply('10') : reply(202)), { now: () => new Date(at) })
    await sendBatch(t, events)
    status = 202
    at += 10_000
    expect(await sendBatch(t, events)).toEqual(LIMITED)
    expect(fetch).toHaveBeenCalledTimes(1)
    at += 1000
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe('jitter', () => {
  it('takes each retry wait at random between zero and its base', async () => {
    vi.mocked(Math.random).mockReturnValueOnce(0.5).mockReturnValueOnce(0.25).mockReturnValueOnce(0)
    const { t, sleeps } = make(async () => reply(503))
    await sendBatch(t, events)
    expect(sleeps).toEqual([500, 1000, 0])
  })

  it('also applies to the fixed wait of the server SDK', async () => {
    vi.mocked(Math.random).mockReturnValue(0.5)
    const { t, sleeps } = make(async () => reply(503), { waitMs: 200 })
    await sendBatch(t, events, { retries: 1 })
    expect(sleeps).toEqual([100])
  })
})

describe('format version', () => {
  it('sends v 1, ignores unknown response fields and does not retry a 400 for the version', async () => {
    const ok = make(async () => reply(202, { accepted: 2, rejected: [], v: 2, later: true }))
    expect(await sendBatch(ok.t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
    expect(bodyOf(ok.fetch).v).toBe(1)
    const unknown = make(async () => reply(400))
    expect(await sendBatch(unknown.t, events)).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(unknown.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('clock set back', () => {
  const NOW = Date.UTC(2026, 0, 1)
  const HOUR = 3_600_000

  it.each([
    ['a 429 wait', () => new Response('', { status: 429, headers: { 'Retry-After': '86400' } }), 305_000],
    ['a minimum interval', () => reply(202, { control: { minIntervalSeconds: 60 } }), 60_000],
  ])('never stretches %s beyond its maximum, and it still runs out', async (_n, answer, max) => {
    let at = NOW
    const { t } = make(async () => answer(), { now: () => new Date(at) })
    await sendBatch(t, events)
    at -= 1000 * HOUR // more than setTimeout can hold
    expect(pauseLeft(t)).toBeLessThanOrEqual(max)
    at += max
    expect(pauseLeft(t)).toBe(0)
  })
})

describe('server control', () => {
  const NOW = Date.UTC(2026, 0, 1)

  it.each([202, 400, 429, 503])('stop: true on a %i stops the client, with no retry', async (status) => {
    const onStop = vi.fn()
    const { t, fetch, sleeps } = make(async () => reply(status, { control: { stop: true } }), { onStop })
    const result = await sendBatch(t, events)
    expect(result).toEqual(status === 202 ? { accepted: 2, rejected: 0, failed: 0 } : { accepted: 0, rejected: 0, failed: 2 })
    await sendBatch(t, events)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it.each([
    [1, 5],
    [-10, 5],
    [0, 5],
    [60, 60],
    [7.5, 7.5],
    [86_400, 3600],
  ])('minIntervalSeconds %d waits %d s between requests', async (asked, seconds) => {
    let at = NOW
    const { t, fetch } = make(async () => reply(202, { control: { minIntervalSeconds: asked } }), { now: () => new Date(at) })
    await sendBatch(t, events)
    at += seconds * 1000 - 1
    expect(await sendBatch(t, events)).toEqual({ accepted: 0, rejected: 0, failed: 0, limited: true })
    expect(pauseLeft(t)).toBe(1)
    at += 1
    await sendBatch(t, events)
    expect(fetch).toHaveBeenCalledTimes(2)
    // "from now on": the next request starts a new wait, without the field being repeated
    expect(pauseLeft(t)).toBe(seconds * 1000)
  })

  it('lets the exit send (keepalive) through the interval, but not through a 429 wait or a stop', async () => {
    const { t, fetch } = make(async () => reply(202, { control: { minIntervalSeconds: 60 } }), { now: () => new Date(NOW) })
    await sendBatch(t, events)
    expect(pauseLeft(t, true)).toBe(0)
    await sendBatch(t, events, { keepalive: true, retries: 0 })
    expect(fetch).toHaveBeenCalledTimes(2)
    t.gate.until = NOW + 1000
    expect(pauseLeft(t, true)).toBe(1000)
    await sendBatch(t, events, { keepalive: true, retries: 0 })
    t.gate.until = 0
    t.gate.stopped = true
    await sendBatch(t, events, { keepalive: true, retries: 0 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the interval when a later response has no control', async () => {
    let at = NOW
    let n = 0
    const { t } = make(async () => reply(202, n++ ? {} : { control: { minIntervalSeconds: 30 } }), { now: () => new Date(at) })
    await sendBatch(t, events)
    at += 30_000
    await sendBatch(t, events)
    expect(pauseLeft(t)).toBe(30_000)
  })

  it.each([500, 413])('applies the interval of a %i body too', async (status) => {
    const { t } = make(async () => reply(status, { control: { minIntervalSeconds: 40 } }), { now: () => new Date(NOW) })
    await sendBatch(t, events, { retries: 0 })
    expect(pauseLeft(t)).toBe(40_000)
  })

  it('does not count the interval as a step of the 429 backoff', async () => {
    let at = NOW
    const { t } = make(async () => reply(429, { control: { minIntervalSeconds: 5 } }), { now: () => new Date(at) })
    for (let i = 0; i < 4; i++) {
      await sendBatch(t, events)
      at += Math.max(pauseLeft(t), 1)
    }
    expect(t.gate.strikes).toBe(4)
  })

  it.each([
    '',
    'nope',
    'null',
    '"text"',
    '{"control":null}',
    '{"control":true}',
    '{"control":{"stop":"true","minIntervalSeconds":"60"}}',
    '{"control":{"stop":1,"minIntervalSeconds":null,"later":1}}',
    '{"control":{"minIntervalSeconds":1e999}}',
    '{"later":true}',
  ])('ignores the body %j', async (body) => {
    const { t, fetch } = make(async () => reply(202, body))
    expect(await sendBatch(t, events)).toEqual({ accepted: 2, rejected: 0, failed: 0 })
    await sendBatch(t, events)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('goes by the status when the body of an error cannot be read', async () => {
    const { t, fetch } = make(async () => ({ status: 503, text: () => Promise.reject(new Error('cut')) }))
    expect(await sendBatch(t, events, { retries: 1 })).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
