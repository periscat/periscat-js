/// <reference types="node" />
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPeriscat, type PeriscatNode, type NodeOptions, type ServerEvent } from './index.ts'

const KEY = 'psc_sec_test'
const ZERO = { accepted: 0, rejected: 0, failed: 0 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

interface Hit {
  url: string
  headers: IncomingMessage['headers']
  body: any
  bytes: number
  at: number
}
type Handler = (hit: Hit, res: ServerResponse, n: number) => void

const servers: Server[] = []
// jitter at its upper bound, so the retry waits are exact
beforeEach(() => void vi.spyOn(Math, 'random').mockReturnValue(1))
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections()
    s.close()
  }
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const accept: Handler = (hit, res) => {
  res.writeHead(202, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ accepted: hit.body.events.length, rejected: [] }))
}

async function serve(handler: Handler = accept) {
  const hits: Hit[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const hit: Hit = { url: req.url ?? '', headers: req.headers, body: JSON.parse(raw.toString('utf8')), bytes: raw.length, at: Date.now() }
      hits.push(hit)
      handler(hit, res, hits.length)
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const events = () => hits.flatMap((h) => h.body.events) as any[]
  return { host, hits, events }
}

const make = (host: string, over: Partial<NodeOptions> = {}): PeriscatNode => createPeriscat({ key: KEY, host, ...over })

interface Call {
  at: number
  /** Time from the request to its abort: the whole timeout when the service never answers. */
  abortedAfter?: number
  events: any[]
}

// A stand-in for the service on fake timers, so that no test depends on how fast the machine is:
// request n is answered with `reply(n)` after `ms`; with no reply it never answers.
function fakeService(reply: (n: number) => { status: number; ms?: number } | undefined): Call[] {
  vi.useFakeTimers()
  const calls: Call[] = []
  vi.stubGlobal('fetch', (_u: string, init: RequestInit) => {
    const call: Call = { at: Date.now(), events: JSON.parse(String(init.body)).events }
    calls.push(call)
    const answer = reply(calls.length)
    return new Promise<Response>((resolve, reject) => {
      const body = JSON.stringify({ accepted: call.events.length, rejected: [] })
      const timer = answer && setTimeout(() => resolve(new Response(body, { status: answer.status })), answer.ms ?? 0)
      init.signal!.addEventListener('abort', () => {
        clearTimeout(timer)
        call.abortedAfter ??= Date.now() - call.at
        reject(new Error('aborted'))
      })
    })
  })
  return calls
}

/** Tracks one event and flushes it: the result and how long the flush took. Always advances the clock 2500 ms. */
async function flushOne(node: PeriscatNode, id?: string) {
  node.track({ name: 'a_b', ...(id && { id }) })
  const t0 = Date.now()
  let ms = -1
  const p = node.flush().then((r) => ((ms = Date.now() - t0), r))
  await vi.advanceTimersByTimeAsync(2500)
  return { result: await p, ms }
}

describe('without a usable key', () => {
  it.each([
    ['missing', undefined],
    ['public key', 'psc_pub_test'],
    ['empty', ''],
    ['not a string', 42],
  ])('%s: flush resolves zeros and opens no connection', async (_n, key) => {
    const s = await serve()
    const node = createPeriscat({ key, host: s.host } as unknown as NodeOptions)
    node.track({ name: 'signed_up' })
    expect(await node.flush()).toEqual(ZERO)
    expect(s.hits).toHaveLength(0)
  })

  it.each([null, undefined, 'x', 7, [], { get key(): string { throw new Error('boom') } }])(
    'tolerates hostile options %#',
    async (opts) => {
      const node = createPeriscat(opts as unknown as NodeOptions)
      node.track({ name: 'signed_up' })
      expect(await node.flush()).toEqual(ZERO)
    },
  )
})

describe('track and flush', () => {
  it('delivers the event to /v1/events as a secret-mode request with the defaults', async () => {
    const s = await serve()
    const node = make(s.host + '//', { appVersion: '1.2.3' })
    node.track({ name: 'invoice_paid', userId: 'usr_1', accountId: 'acc_1', accountName: 'Acme', props: { total: 10, paid: true, plan: 'pro' } })
    expect(await node.flush()).toEqual({ accepted: 1, rejected: 0, failed: 0 })
    const [hit] = s.hits
    expect(s.hits).toHaveLength(1)
    expect(hit!.url).toBe('/v1/events')
    expect(hit!.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(hit!.headers['content-type']).toBe('application/json')
    expect(hit!.body.v).toBe(1)
    expect(typeof hit!.body.sentAt).toBe('string')
    expect('key' in hit!.body).toBe(false)
    expect(hit!.body.events).toEqual([
      {
        id: expect.stringMatching(UUID),
        name: 'invoice_paid',
        ts: expect.any(String),
        actor: 'user',
        userId: 'usr_1',
        accountId: 'acc_1',
        accountName: 'Acme',
        props: { total: 10, paid: true, plan: 'pro' },
        appVersion: '1.2.3',
      },
    ])
  })

  it('never carries browser-only fields', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', sessionId: 's', anonymousId: 'x', idMode: 'stored', path: '/x' } as unknown as ServerEvent)
    await node.flush()
    for (const k of ['sessionId', 'anonymousId', 'idMode', 'path']) expect(k in s.events()[0]).toBe(false)
  })

  it('keeps a given id and ts so a retried Lambda does not duplicate', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', id: 'order-77', ts: new Date('2026-03-04T05:06:07.890Z') })
    await node.flush()
    expect(s.events()[0]).toMatchObject({ id: 'order-77', ts: '2026-03-04T05:06:07.890Z' })
  })

  it.each([new Date('nope'), 'yesterday', 12345, null, {}])('uses the current time for an invalid ts %#', async (ts) => {
    const s = await serve()
    const node = make(s.host)
    const before = Date.now()
    node.track({ name: 'a_b', ts } as unknown as ServerEvent)
    await node.flush()
    const t = Date.parse(s.events()[0].ts)
    expect(t).toBeGreaterThanOrEqual(before)
    expect(t).toBeLessThanOrEqual(Date.now())
  })

  it.each(['', '   ', 'a@b.co', 'x'.repeat(129), {}, null])('replaces an invalid id %# with a new uuid', async (id) => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', id } as unknown as ServerEvent)
    await node.flush()
    expect(s.events()[0].id).toMatch(UUID)
  })

  it('keeps actor system and turns anything unknown into user', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', actor: 'system' })
    node.track({ name: 'c_d', actor: 'robot' as never })
    await node.flush()
    expect(s.events().map((e) => e.actor)).toEqual(['system', 'user'])
  })

  it.each(['Bad-Name', '1abc', '', 'page_viewed', 'session_started', 'x'.repeat(65), null, 7])(
    'ignores the name %j',
    async (name) => {
      const s = await serve()
      const node = make(s.host)
      node.track({ name } as unknown as ServerEvent)
      expect(await node.flush()).toEqual(ZERO)
      expect(s.hits).toHaveLength(0)
    },
  )

  it('drops an email-like userId but keeps the event anonymous', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', userId: 'ana@example.test', accountId: 'acc_1' })
    await node.flush()
    expect('userId' in s.events()[0]).toBe(false)
    expect(s.events()[0].accountId).toBe('acc_1')
  })

  it('drops an email-like accountId together with accountName', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', userId: 'usr_1', accountId: 'a@b.co', accountName: 'Acme' })
    await node.flush()
    expect(s.events()[0]).not.toHaveProperty('accountId')
    expect(s.events()[0]).not.toHaveProperty('accountName')
    expect(s.events()[0].userId).toBe('usr_1')
  })

  it('cleans accountName like a text property', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', accountId: 'acc_1', accountName: 'x'.repeat(300) })
    node.track({ name: 'c_d', accountId: 'acc_1', accountName: 'ana@example.test' })
    node.track({ name: 'e_f', accountId: 'acc_1', accountName: 5 as never })
    await node.flush()
    const [a, b, c] = s.events()
    expect(a.accountName).toBe('x'.repeat(200))
    expect(b).not.toHaveProperty('accountName')
    expect(c).not.toHaveProperty('accountName')
  })

  it('cleans props: invalid names, emails and non-primitives are dropped', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', props: { ok: 1, Bad: 2, mail: 'ana@example.test', nested: {} as never, nan: NaN } })
    await node.flush()
    expect(s.events()[0].props).toEqual({ ok: 1 })
  })

  it('copies at call time: later changes by the caller do not alter the event', async () => {
    const s = await serve()
    const node = make(s.host)
    const props: Record<string, string> = { plan: 'pro' }
    const ev: ServerEvent = { name: 'a_b', userId: 'usr_1', props, ts: new Date('2026-01-01T00:00:00.000Z') }
    node.track(ev)
    props.plan = 'free'
    props.extra = 'x'
    ev.userId = 'usr_2'
    ev.name = 'changed'
    ev.ts!.setTime(0)
    await node.flush()
    expect(s.events()[0]).toMatchObject({ name: 'a_b', userId: 'usr_1', props: { plan: 'pro' }, ts: '2026-01-01T00:00:00.000Z' })
  })

  it('drops an appVersion that looks like an email address', async () => {
    const s = await serve()
    const node = make(s.host, { appVersion: 'dev%40example.com' })
    node.track({ name: 'a_b' })
    await node.flush()
    expect('appVersion' in s.events()[0]).toBe(false)
  })

  it('trims appVersion to 64 characters', async () => {
    const s = await serve()
    const node = make(s.host, { appVersion: 'v'.repeat(100) })
    node.track({ name: 'a_b' })
    await node.flush()
    expect(s.events()[0].appVersion).toBe('v'.repeat(64))
  })

  it('sums accepted and rejected from the responses', async () => {
    const s = await serve((hit, res) => {
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ accepted: hit.body.events.length - 1, rejected: [{ id: 'x', reason: 'unknown_event' }] }))
    })
    const node = make(s.host)
    for (let i = 0; i < 60; i++) node.track({ name: 'a_b' })
    expect(await node.flush()).toEqual({ accepted: 58, rejected: 2, failed: 0 })
  })

  it('an empty queue makes no request', async () => {
    const s = await serve()
    expect(await make(s.host).flush()).toEqual(ZERO)
    expect(s.hits).toHaveLength(0)
  })
})

describe('hostile input', () => {
  it.each([null, undefined, 'str', 7, true, [], () => {}])('track(%#) does not throw and sends nothing', async (ev) => {
    const s = await serve()
    const node = make(s.host)
    expect(() => node.track(ev as never)).not.toThrow()
    expect(await node.flush()).toEqual(ZERO)
  })

  it('a throwing getter on one field loses that field, not the event or the others', async () => {
    const s = await serve()
    const node = make(s.host)
    const boom = () => {
      throw new Error('boom')
    }
    const ev = {
      name: 'a_b',
      userId: 'usr_1',
      get accountId() { return boom() },
      get props() { return boom() },
      get id() { return boom() },
      get ts() { return boom() },
      get actor() { return boom() },
    }
    expect(() => node.track(ev as never)).not.toThrow()
    node.track({ get name() { return boom() } } as never)
    await node.flush()
    expect(s.events()).toHaveLength(1)
    expect(s.events()[0]).toMatchObject({ name: 'a_b', userId: 'usr_1', actor: 'user' })
    expect(s.events()[0].id).toMatch(UUID)
  })

  it('a throwing prop getter loses only that prop', async () => {
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b', props: { ok: 1, get bad(): number { throw new Error('boom') } } })
    await node.flush()
    expect(s.events()[0].props).toEqual({ ok: 1 })
  })

  it('a proxy that throws on every access does not break the next events', async () => {
    const s = await serve()
    const node = make(s.host)
    const proxy = new Proxy({}, { get() { throw new Error('boom') }, ownKeys() { throw new Error('boom') } })
    expect(() => node.track(proxy as never)).not.toThrow()
    node.track({ name: 'a_b', props: proxy as never })
    await node.flush()
    expect(s.events()).toHaveLength(1)
    expect(s.events()[0]).not.toHaveProperty('props')
  })
})

describe('batching', () => {
  it('sends 120 events in 3 parallel requests of 50, 50 and 20', async () => {
    // the server answers only once all 3 requests are in: a sequential sender would time out
    const waiting: (() => void)[] = []
    const s = await serve((hit, res, n) => {
      waiting.push(() => accept(hit, res, n))
      if (waiting.length === 3) waiting.forEach((f) => f())
    })
    const node = make(s.host, { timeoutMs: 2000 })
    for (let i = 0; i < 120; i++) node.track({ name: 'a_b', id: `e${i}` })
    expect(await node.flush()).toEqual({ accepted: 120, rejected: 0, failed: 0 })
    expect(s.hits.map((h) => h.body.events.length).sort()).toEqual([20, 50, 50])
    expect(new Set(s.events().map((e) => e.id)).size).toBe(120)
  })

  it('a batch that fails does not affect the others', async () => {
    const s = await serve((hit, res, n) => (hit.body.events[0].id === 'e0' ? (res.writeHead(400), res.end()) : accept(hit, res, n)))
    const node = make(s.host)
    for (let i = 0; i < 60; i++) node.track({ name: 'a_b', id: `e${i}` })
    expect(await node.flush()).toEqual({ accepted: 10, rejected: 0, failed: 50 })
  })

  it('keeps 1000 events and drops the oldest after that', async () => {
    const s = await serve()
    const node = make(s.host)
    for (let i = 0; i < 1005; i++) node.track({ name: 'a_b', id: `e${i}` })
    expect(await node.flush()).toEqual({ accepted: 1000, rejected: 0, failed: 0 })
    const ids = new Set(s.events().map((e) => e.id))
    expect(ids.size).toBe(1000)
    expect(ids.has('e4')).toBe(false)
    expect(ids.has('e5')).toBe(true)
    expect(ids.has('e1004')).toBe(true)
  })
})

describe('batch size', () => {
  it('splits 50 events of 20 multibyte properties so every body stays within 200,000 bytes', async () => {
    const s = await serve()
    const node = make(s.host)
    const props = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, '日'.repeat(200)]))
    for (let i = 0; i < 50; i++) node.track({ name: 'a_b', id: `e${i}`, props })
    expect(await node.flush()).toEqual({ accepted: 50, rejected: 0, failed: 0 })
    expect(s.hits.length).toBeGreaterThan(1)
    for (const h of s.hits) expect(h.bytes).toBeLessThanOrEqual(200_000)
    expect(s.events().map((e) => e.id).sort()).toEqual(Array.from({ length: 50 }, (_, i) => `e${i}`).sort())
    expect(s.events()[0].props.p0).toBe('日'.repeat(200))
  })
})

describe('concurrent flushes', () => {
  it('never send an event twice and each waits for the ones in progress', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const s = await serve((hit, res, n) => void gate.then(() => accept(hit, res, n)))
    const node = make(s.host)
    node.track({ name: 'a_b', id: 'e1' })
    node.track({ name: 'a_b', id: 'e2' })
    const f1 = node.flush()
    node.track({ name: 'a_b', id: 'e3' })
    const f2 = node.flush()
    const f3 = node.flush()
    const done: string[] = []
    void f1.then(() => done.push('f1'))
    void f2.then(() => done.push('f2'))
    void f3.then(() => done.push('f3'))
    await vi.waitFor(() => expect(s.hits).toHaveLength(2))
    await new Promise((r) => setTimeout(r, 50))
    expect(done).toEqual([]) // f3 had nothing to send itself but still waits
    release()
    const results = await Promise.all([f1, f2, f3])
    expect(results).toEqual([{ accepted: 2, rejected: 0, failed: 0 }, { accepted: 1, rejected: 0, failed: 0 }, ZERO])
    expect(s.events().map((e) => e.id).sort()).toEqual(['e1', 'e2', 'e3'])
  })
})

describe('wire format', () => {
  it('names the SDK and its real version in every request', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const s = await serve()
    const node = make(s.host)
    node.track({ name: 'a_b' })
    await node.flush()
    expect(s.hits[0]!.body.sdk).toEqual({ name: '@periscat/node', version: pkg.version })
  })
})

describe('failures', () => {
  it('retries once after 200 ms, resolves failed, and the next flush sends only the new event', async () => {
    let healthy = false
    const calls = fakeService(() => ({ status: healthy ? 202 : 500 }))
    const node = createPeriscat({ key: KEY })
    expect((await flushOne(node, 'old')).result).toEqual({ accepted: 0, rejected: 0, failed: 1 })
    expect(calls).toHaveLength(2)
    expect(calls[1]!.at - calls[0]!.at).toBe(200)

    healthy = true
    calls.length = 0
    expect((await flushOne(node, 'new')).result).toEqual({ accepted: 1, rejected: 0, failed: 0 })
    expect(calls.flatMap((c) => c.events.map((e) => e.id))).toEqual(['new'])
  })

  it('does not retry a 4xx', async () => {
    const s = await serve((_h, res) => (res.writeHead(401), res.end()))
    const node = make(s.host)
    node.track({ name: 'a_b' })
    expect(await node.flush()).toEqual({ accepted: 0, rejected: 0, failed: 1 })
    expect(s.hits).toHaveLength(1)
  })

  it('resolves failed when nothing is listening', async () => {
    const s = await serve()
    const host = s.host
    servers.pop()!.close()
    await new Promise((r) => setTimeout(r, 20))
    const node = make(host)
    node.track({ name: 'a_b' })
    expect(await node.flush()).toEqual({ accepted: 0, rejected: 0, failed: 1 })
  })

  it('resolves failed when there is no global fetch', async () => {
    vi.stubGlobal('fetch', undefined)
    const node = make('http://127.0.0.1:1')
    node.track({ name: 'a_b' })
    expect(await node.flush()).toEqual({ accepted: 0, rejected: 0, failed: 1 })
  })

  it('a server that never answers: the first flush ends at the 2 s budget, the next ones at 500 ms', async () => {
    const calls = fakeService(() => undefined)
    const node = createPeriscat({ key: KEY })
    // timeoutMs is the total: the retry and its wait are inside it
    expect(await flushOne(node)).toEqual({ result: { accepted: 0, rejected: 0, failed: 1 }, ms: 2000 })
    expect(calls).toHaveLength(1)
    for (let i = 0; i < 2; i++) expect(await flushOne(node)).toEqual({ result: { accepted: 0, rejected: 0, failed: 1 }, ms: 500 })
    expect(calls.map((c) => c.abortedAfter)).toEqual([2000, 500, 500]) // one attempt per flush, no retry
  })

  it('delivers normally once the server recovers, and a delivered flush ends the short mode', async () => {
    let mode: 'hang' | 'ok' = 'hang'
    fakeService(() => (mode === 'ok' ? { status: 202 } : undefined))
    const node = createPeriscat({ key: KEY, timeoutMs: 800 })
    expect((await flushOne(node)).ms).toBe(800) // failed: short mode
    mode = 'ok'
    expect((await flushOne(node)).result).toEqual({ accepted: 1, rejected: 0, failed: 0 })
    mode = 'hang'
    expect((await flushOne(node)).ms).toBe(800) // the full budget again, not 500 ms
  })

  it('failures in short mode do not renew the window: a slow but healthy service gets a full attempt again', async () => {
    let down = true
    fakeService(() => (down ? { status: 503 } : { status: 202, ms: 700 }))
    const node = createPeriscat({ key: KEY })
    expect((await flushOne(node)).result).toEqual({ accepted: 0, rejected: 0, failed: 1 })
    down = false
    const failed: number[] = []
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(7500) // with the 2500 of the flush before it: one flush every 10 s
      failed.push((await flushOne(node)).result.failed)
    }
    // the window opened at 0.2 s: the flushes at 10, 20 and 30 s are inside it, the one at 40 s is not
    expect(failed).toEqual([1, 1, 1, 0, 0, 0, 0, 0, 0, 0])
  })

  it('with timeoutMs under a second, an instant 503 still gets its retry', async () => {
    const calls = fakeService((n) => ({ status: n === 1 ? 503 : 202 }))
    const node = createPeriscat({ key: KEY, timeoutMs: 900 })
    expect((await flushOne(node)).result).toEqual({ accepted: 1, rejected: 0, failed: 0 })
    expect(calls).toHaveLength(2)
    expect(calls[1]!.at - calls[0]!.at).toBe(200)
  })

  it('the short mode lasts 30 s', async () => {
    vi.useFakeTimers()
    const aborts: number[] = []
    vi.stubGlobal('fetch', (_u: string, init: RequestInit) =>
      new Promise((_res, rej) => {
        const t0 = Date.now()
        init.signal!.addEventListener('abort', () => (aborts.push(Date.now() - t0), rej(new Error('aborted'))))
      }),
    )
    const node = createPeriscat({ key: KEY })
    const one = async () => {
      node.track({ name: 'a_b' })
      const p = node.flush()
      await vi.advanceTimersByTimeAsync(2500)
      await p
    }
    await one()
    await one()
    await vi.advanceTimersByTimeAsync(20_000)
    await one()
    expect(aborts).toEqual([2000, 500, 500])
    await vi.advanceTimersByTimeAsync(31_000)
    await one()
    expect(aborts.at(-1)).toBe(2000)
  })

  it('a fast failure still gets its retry inside the budget', async () => {
    let n = 0
    const s = await serve((hit, res, k) => (n++ === 0 ? (res.writeHead(500), res.end()) : accept(hit, res, k)))
    const node = make(s.host)
    node.track({ name: 'a_b' })
    expect(await node.flush()).toEqual({ accepted: 1, rejected: 0, failed: 0 })
    expect(s.hits).toHaveLength(2)
  })

  it('honors timeoutMs and ignores an invalid one', async () => {
    const calls = fakeService(() => undefined)
    expect((await flushOne(createPeriscat({ key: KEY, timeoutMs: 100 }))).ms).toBe(100)
    expect((await flushOne(createPeriscat({ key: KEY, timeoutMs: -5 }))).ms).toBe(2000)
    expect(calls.map((c) => c.abortedAfter)).toEqual([100, 2000])
  })
})

describe('rejected key (401, 403)', () => {
  it.each([401, 403])('after a %i it drops the queue and makes no more requests', async (status) => {
    let release!: (r: Response) => void
    const fetch = vi.fn(() => new Promise<Response>((r) => (release = r)))
    vi.stubGlobal('fetch', fetch)
    const node = createPeriscat({ key: KEY })
    node.track({ name: 'a_b' })
    const first = node.flush()
    node.track({ name: 'c_d' }) // queued while the first request is out
    release(new Response('', { status }))
    expect(await first).toEqual({ accepted: 0, rejected: 0, failed: 2 })
    expect(() => node.track({ name: 'e_f' })).not.toThrow()
    expect(await node.flush()).toEqual(ZERO)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('warns once with debug, without the key', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', async () => new Response('', { status: 401 }))
    const node = createPeriscat({ key: KEY, debug: true })
    for (let i = 0; i < 120; i++) node.track({ name: 'a_b' }) // three requests, all rejected
    await node.flush()
    node.track({ name: 'a_b' })
    await node.flush()
    const lines = warn.mock.calls.map((c) => String(c[0]))
    expect(lines.filter((l) => /sending stopped/.test(l))).toHaveLength(1)
    expect(JSON.stringify(lines)).not.toContain(KEY)
  })
})

describe('429', () => {
  const answer = (status: number, events: number, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify({ accepted: events, rejected: [] }), { status, headers })

  it('keeps the events, makes no request during Retry-After and then sends them', async () => {
    vi.useFakeTimers()
    const sent: string[][] = []
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
      const ids = JSON.parse(String(init.body)).events.map((e: any) => e.id)
      sent.push(ids)
      return answer(sent.length === 1 ? 429 : 202, ids.length, { 'Retry-After': '10' })
    })
    const node = createPeriscat({ key: KEY })
    node.track({ name: 'a_b', id: 'one' })
    expect(await node.flush()).toEqual(ZERO)
    expect(vi.getTimerCount()).toBe(0)
    node.track({ name: 'a_b', id: 'two' })
    expect(await node.flush()).toEqual(ZERO)
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await node.flush()).toEqual({ accepted: 2, rejected: 0, failed: 0 })
    expect(sent[1]).toEqual(['one', 'two'])
  })

  it('keeps at most 1000 events, the newest ones', async () => {
    vi.useFakeTimers()
    let status = 429
    const sent: string[] = []
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
      const events = JSON.parse(String(init.body)).events
      if (status === 429) await held
      else sent.push(...events.map((e: any) => e.id))
      return answer(status, events.length)
    })
    const node = createPeriscat({ key: KEY })
    for (let i = 0; i < 100; i++) node.track({ name: 'a_b', id: 'old' + i })
    const first = node.flush()
    for (let i = 0; i < 950; i++) node.track({ name: 'a_b', id: 'new' + i })
    release()
    await first
    status = 202
    await vi.advanceTimersByTimeAsync(2000)
    expect((await node.flush()).accepted).toBe(1000)
    expect([sent[0], sent[49], sent[50], sent.at(-1)]).toEqual(['old50', 'old99', 'new0', 'new949'])
  })

  it('a flush with everything held back does not end the short mode', async () => {
    // 1: down (two attempts). 2: the short attempt of the next flush gets a 429. Then silence.
    const calls = fakeService((n) => (n <= 2 ? { status: 503 } : n === 3 ? { status: 429 } : undefined))
    const node = createPeriscat({ key: KEY })
    await flushOne(node)
    await flushOne(node)
    expect((await flushOne(node)).ms).toBe(500)
    expect(calls).toHaveLength(4)
  })

  it('does not put the client in the short mode', async () => {
    const calls = fakeService((n) => (n === 1 ? { status: 429 } : undefined))
    const node = createPeriscat({ key: KEY })
    await flushOne(node)
    expect((await flushOne(node)).ms).toBe(2000)
    expect(calls).toHaveLength(2)
  })
})

describe('server control', () => {
  const service = (control: object) => {
    vi.useFakeTimers()
    const sent: string[][] = []
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
      const ids = JSON.parse(String(init.body)).events.map((e: any) => e.id)
      sent.push(ids)
      return new Response(JSON.stringify({ accepted: ids.length, rejected: [], ...(sent.length === 1 && { control }) }), { status: 202 })
    })
    return sent
  }

  it('stop drops the queue and makes no more requests', async () => {
    const sent = service({ stop: true })
    const node = createPeriscat({ key: KEY })
    node.track({ name: 'a_b' })
    const first = node.flush()
    node.track({ name: 'c_d' })
    expect(await first).toEqual({ accepted: 1, rejected: 0, failed: 1 })
    node.track({ name: 'e_f' })
    expect(await node.flush()).toEqual(ZERO)
    expect(sent).toHaveLength(1)
  })

  it('does not queue again what was held back when the client is stopped meanwhile', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () =>
      ++calls === 1
        ? new Response('{"accepted":1,"rejected":[],"control":{"minIntervalSeconds":5}}', { status: 202 })
        : new Response('', { status: 401 }),
    )
    vi.useFakeTimers()
    const node = createPeriscat({ key: KEY })
    node.track({ name: 'a_b' })
    await node.flush()
    for (let i = 0; i < 70; i++) node.track({ name: 'a_b' })
    await vi.advanceTimersByTimeAsync(5000)
    // two batches: the first gets the 401, the second is held by the interval
    expect(await node.flush()).toEqual({ accepted: 0, rejected: 0, failed: 70 })
    await vi.advanceTimersByTimeAsync(5000)
    expect(await node.flush()).toEqual(ZERO)
    expect(calls).toBe(2)
  })

  it('minIntervalSeconds keeps the events queued and then sends one batch per interval', async () => {
    const sent = service({ minIntervalSeconds: 20 })
    const node = createPeriscat({ key: KEY })
    node.track({ name: 'a_b' })
    await node.flush()
    for (let i = 0; i < 70; i++) node.track({ name: 'a_b', id: 'e' + i })
    expect(await node.flush()).toEqual(ZERO)
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await node.flush()).toEqual({ accepted: 50, rejected: 0, failed: 0 })
    expect(await node.flush()).toEqual(ZERO)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await node.flush()).toEqual({ accepted: 20, rejected: 0, failed: 0 })
    expect(sent.slice(1).flat()).toEqual(Array.from({ length: 70 }, (_, i) => 'e' + i))
  })
})

describe('timers and global fetch', () => {
  it('has no timer outside flush and none left after it', async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({ accepted: 1, rejected: [] }), { status: 202 })
    })
    const node = createPeriscat({ key: KEY, host: 'https://example.test/' })
    node.track({ name: 'a_b' })
    expect(vi.getTimerCount()).toBe(0)
    expect(await node.flush()).toEqual({ accepted: 1, rejected: 0, failed: 0 })
    expect(calls).toEqual(['https://example.test/v1/events'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('has no timer left after a failed flush with its retry', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }))
    const node = createPeriscat({ key: KEY })
    node.track({ name: 'a_b' })
    const p = node.flush()
    await vi.advanceTimersByTimeAsync(200)
    expect(await p).toEqual({ accepted: 0, rejected: 0, failed: 1 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses https://in.periscat.com as the default host', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => (calls.push(url), new Response('{}', { status: 202 })))
    const node = createPeriscat({ key: KEY })
    node.track({ name: 'a_b' })
    await node.flush()
    expect(calls).toEqual(['https://in.periscat.com/v1/events'])
  })
})

describe('debug', () => {
  const asText = (spy: ReturnType<typeof vi.spyOn>) => JSON.stringify(spy.mock.calls)

  it('is silent by default', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const s = await serve((_h, res) => (res.writeHead(500), res.end()))
    for (const node of [createPeriscat({ key: 'nope' }), make(s.host)]) {
      node.track({ name: 'a_b' })
      node.track(null as never)
      await node.flush()
    }
    expect(warn).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('warns about invalid ids without printing them', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = await serve()
    const node = make(s.host, { debug: true })
    node.track({ name: 'a_b', userId: 'ana@example.com', accountId: 'acc%40example.com', id: 'x@y.co' })
    expect(warn).toHaveBeenCalledTimes(3)
    expect(asText(warn)).not.toMatch(/ana|example|x@y/)
    await node.flush()
    expect(s.events()[0].userId).toBeUndefined()
  })

  it('warns without the key, ids or event data', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    createPeriscat({ key: 'psc_pub_leak123', debug: true })
    const s = await serve((_h, res) => (res.writeHead(500), res.end()))
    const node = make(s.host, { debug: true })
    node.track({ name: 'secret_event', id: 'secret-id', userId: 'secret-user', props: { v: 'secret-prop' } })
    node.track(null as never)
    await node.flush()
    expect(warn.mock.calls.length).toBeGreaterThanOrEqual(2)
    const text = asText(warn)
    for (const leak of ['leak123', KEY, 'secret_event', 'secret-id', 'secret-user', 'secret-prop', s.host]) {
      expect(text).not.toContain(leak)
    }
  })
})

describe('queue overflow warning', () => {
  const fill = (node: PeriscatNode, n: number) => {
    for (let i = 0; i < n; i++) node.track({ name: 'a_b', id: `secret-${i}`, userId: 'secret-user', props: { v: 'secret-prop' } })
  }

  it('warns once per fill with debug and says nothing about the events', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = await serve()
    const node = make(s.host, { debug: true })
    fill(node, 1000)
    expect(warn).not.toHaveBeenCalled()
    fill(node, 1005)
    expect(warn).toHaveBeenCalledTimes(1)
    const text = JSON.stringify(warn.mock.calls)
    for (const leak of ['secret', KEY, s.host]) expect(text).not.toContain(leak)
    await node.flush()
    fill(node, 1001)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('is silent without debug', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = await serve()
    fill(make(s.host), 1100)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('process lifetime', () => {
  const src = new URL('./index.ts', import.meta.url).href
  const run = (code: string) =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', 'globalThis.__SDK_VERSION__ = "0.0.0"\n' + code], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (c) => (out += c))
      child.stderr.on('data', (c) => (err += c))
      child.on('close', (c) => resolve({ code: c, out, err }))
    })
  // the child runs the TypeScript source, which needs Node 22.18 or newer (see engines in the root package.json)
  const expectRun = (r: { code: number | null; out: string; err: string }, out: string) => {
    expect({ code: r.code, out: r.out }, `child stderr: ${r.err || '(empty)'}`).toEqual({ code: 0, out })
  }

  it('exits by itself when flush is never called', async () => {
    const r = await run(`import { createPeriscat } from ${JSON.stringify(src)}
const n = createPeriscat({ key: 'psc_sec_test', host: 'http://127.0.0.1:1' })
n.track({ name: 'a_b' }); console.log('tracked')`)
    expectRun(r, 'tracked\n')
  }, 12_000)

  it('exits by itself after a flush that retried against a failing server', async () => {
    const s = await serve((_h, res) => (res.writeHead(500), res.end()))
    const r = await run(`import { createPeriscat } from ${JSON.stringify(src)}
const n = createPeriscat({ key: 'psc_sec_test', host: ${JSON.stringify(s.host)} })
n.track({ name: 'a_b' }); console.log(JSON.stringify(await n.flush()))`)
    expectRun(r, '{"accepted":0,"rejected":0,"failed":1}\n')
  }, 12_000)

  it('exits by itself after a flush against a server that never answers', async () => {
    const s = await serve(() => {})
    const r = await run(`import { createPeriscat } from ${JSON.stringify(src)}
const n = createPeriscat({ key: 'psc_sec_test', host: ${JSON.stringify(s.host)}, timeoutMs: 300 })
n.track({ name: 'a_b' }); console.log(JSON.stringify(await n.flush()))`)
    expectRun(r, '{"accepted":0,"rejected":0,"failed":1}\n')
  }, 12_000)
})
