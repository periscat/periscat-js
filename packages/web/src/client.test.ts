/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createClient, type ClientEnv, type WebOptions } from './client.ts'

const KEY = 'psc_pub_test'

function fakeStorage() {
  const data = new Map<string, string>()
  return {
    data,
    get length() {
      return data.size
    },
    getItem: vi.fn((k: string) => data.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void data.set(k, String(v))),
    removeItem: vi.fn((k: string) => void data.delete(k)),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
  }
}

function setup(options: Partial<WebOptions> = {}, over: Partial<ClientEnv> = {}) {
  let n = 0
  let t = Date.UTC(2026, 0, 1)
  const state = { path: '/home', fail: false }
  const timers: { fn: () => void; ms: number; live: boolean }[] = []
  const storage = fakeStorage()
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    state.fail ? new Response('', { status: 400 }) : new Response('{}', { status: 200 }),
  )
  const env: ClientEnv = {
    fetch: fetchMock as unknown as typeof fetch,
    storage,
    uuid: () => `id-${++n}`,
    now: () => t,
    path: () => state.path,
    privacySignal: false,
    sleep: async () => {},
    setTimer: (fn, ms) => {
      const x = { fn, ms, live: true }
      timers.push(x)
      return () => void (x.live = false)
    },
    ...over,
  }
  const client = createClient({ key: KEY, ...options }, env)
  const fire = () => timers.filter((x) => x.live).forEach((x) => ((x.live = false), x.fn()))
  const bodies = () => fetchMock.mock.calls.map((c) => JSON.parse(String(c[1]?.body)))
  const sent = () => bodies().flatMap((b) => b.events) as any[]
  return { client, env, fetchMock, storage, timers, fire, bodies, sent, state, tick: (ms: number) => (t += ms) }
}

describe('disabled client', () => {
  it.each([
    ['no key', { key: undefined }, {}],
    ['wrong key', { key: 'nope' }, {}],
    ['secret key', { key: 'psc_sec_test' }, {}],
    ['privacy signal in public', {}, { privacySignal: true }],
  ])('%s: touches neither fetch nor storage', async (_n, opts, env) => {
    const s = setup(opts as Partial<WebOptions>, env)
    s.client.identify('usr_1')
    s.client.setAccount('acc_1', 'Acme')
    s.client.track('a_b')
    s.client.page()
    s.client.setConsent(true)
    s.client.reset()
    s.client.flushOnExit()
    await s.client.flush()
    expect(s.fetchMock).not.toHaveBeenCalled()
    expect(s.storage.getItem).not.toHaveBeenCalled()
    expect(s.storage.setItem).not.toHaveBeenCalled()
    expect(s.storage.removeItem).not.toHaveBeenCalled()
  })

  it('privacy signal does not disable site app', async () => {
    const s = setup({ site: 'app' }, { privacySignal: true })
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_b'])
  })

  it('secret key warns with debug and never prints the key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setup({ key: 'psc_sec_test', debug: true })
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('psc_sec_test')
    warn.mockRestore()
  })

  it('stays silent without debug', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setup({ key: 'psc_sec_test' })
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('wire format', () => {
  it('names the SDK and its real version in every request', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const s = setup()
    s.client.track('a_b')
    await s.client.flush()
    expect(s.bodies()[0].sdk).toEqual({ name: '@periscat/web', version: pkg.version })
  })
})

describe('sending', () => {
  it('posts to host + /v1/events in public mode', async () => {
    const s = setup({ host: 'https://example.test/' })
    s.client.track('a_b')
    await s.client.flush()
    const [url, init] = s.fetchMock.mock.calls[0]!
    expect(url).toBe('https://example.test/v1/events')
    expect(init?.keepalive).toBeUndefined()
    expect(s.bodies()[0].key).toBe(KEY)
  })

  it('defaults the host', async () => {
    const s = setup()
    s.client.track('a_b')
    await s.client.flush()
    expect(s.fetchMock.mock.calls[0]![0]).toBe('https://in.periscat.com/v1/events')
  })

  it('sends after 5 s', async () => {
    const s = setup()
    s.client.track('a_b')
    expect(s.timers.filter((t) => t.live).map((t) => t.ms)).toEqual([5000])
    expect(s.fetchMock).not.toHaveBeenCalled()
    s.fire()
    await vi.waitFor(() => expect(s.fetchMock).toHaveBeenCalledTimes(1))
  })

  it('sends at 20 events without waiting', async () => {
    const s = setup()
    for (let i = 0; i < 19; i++) s.client.track('e_x') // 19 + session_started = 20
    await vi.waitFor(() => expect(s.fetchMock).toHaveBeenCalledTimes(1))
    expect(s.sent()).toHaveLength(20)
  })

  it('one cycle in flight; events meanwhile wait and go in the next cycle', async () => {
    const s = setup()
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_one')
    const f = s.client.flush()
    s.client.track('b_two')
    s.client.track('c_three')
    const g = s.client.flush()
    await Promise.resolve()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    release(new Response('{}', { status: 200 }))
    await Promise.all([f, g])
    expect(s.fetchMock).toHaveBeenCalledTimes(2)
    expect(s.bodies()[0].events).toHaveLength(2)
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_one', 'b_two', 'c_three'])
  })

  it('flush resolves after pending events were tried, even on failure', async () => {
    const s = setup()
    s.state.fail = true
    s.client.track('a_b')
    await s.client.flush()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps 200 queued events; the 201st drops the oldest', async () => {
    const s = setup()
    s.fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    s.client.track('a_b')
    void s.client.flush() // stuck in flight, so everything below stays queued
    for (let i = 0; i < 201; i++) s.client.track('n_x', { i })
    s.fetchMock.mockClear()
    const seen = new Map<string, any>()
    for (let k = 0; k < 20; k++) {
      s.client.flushOnExit()
      for (const e of s.sent()) seen.set(e.id, e)
      s.fetchMock.mockClear()
    }
    const is = [...seen.values()].filter((e) => e.name === 'n_x').map((e) => e.props.i)
    expect(is).toHaveLength(200)
    expect(Math.min(...is)).toBe(1)
  })
})

describe('send cycle', () => {
  it('a timer firing mid-cycle does not stall later events', async () => {
    const s = setup()
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_b')
    const f = s.client.flush()
    s.client.track('c_d') // arms a timer while the cycle runs
    s.fire() // fires mid-cycle: must not leave a stale handle
    release(new Response('{}', { status: 200 }))
    await f
    await vi.waitFor(() => expect(s.timers.filter((t) => t.live)).toHaveLength(1))
    s.fire()
    await vi.waitFor(() => expect(s.fetchMock).toHaveBeenCalledTimes(2))
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_b', 'c_d'])
  })
})

describe('events', () => {
  it('first event of a session is preceded by session_started with the same sessionId', async () => {
    const s = setup()
    s.client.track('a_b', { plan: 'pro', bad: { x: 1 } as any })
    s.client.track('c_d')
    await s.client.flush()
    const ev = s.sent()
    expect(ev.map((e) => e.name)).toEqual(['session_started', 'a_b', 'c_d'])
    expect(ev.map((e) => e.actor)).toEqual(['user', 'user', 'user'])
    expect(ev[0].sessionId).toBe(ev[1].sessionId)
    expect(ev[1].props).toEqual({ plan: 'pro' })
    expect(ev[1].anonymousId).toBeTruthy()
    expect(ev[1].idMode).toBe('memory')
    expect(new Set(ev.map((e) => e.id)).size).toBe(3)
  })

  it('carries appVersion and the current path on every event', async () => {
    const s = setup({ appVersion: '1.2.3' })
    s.state.path = '/ventas/42'
    s.client.track('a_b')
    await s.client.flush()
    for (const e of s.sent()) {
      expect(e.path).toBe('/ventas/:id')
      expect(e.appVersion).toBe('1.2.3')
    }
  })

  it('ignores invalid and reserved names', async () => {
    const s = setup()
    for (const n of ['page_viewed', 'session_started', 'Bad Name', '', 5 as any]) s.client.track(n)
    await s.client.flush()
    expect(s.fetchMock).not.toHaveBeenCalled()
  })

  it('page uses the given pattern, then routePattern, then the normalized path', async () => {
    const s = setup({ routePattern: () => '/rp/:x' })
    s.state.path = '/ventas/1'
    s.client.page('/ventas/:id')
    s.state.path = '/ventas/2'
    s.client.page()
    await s.client.flush()
    expect(s.sent().filter((e) => e.name === 'page_viewed').map((e) => e.path)).toEqual(['/ventas/:id', '/rp/:x'])
  })

  it.each([
    ['throws', () => { throw new Error('x') }],
    ['undefined', () => undefined],
  ])('falls back to the normalized path when routePattern %s', async (_n, rp) => {
    const s = setup({ routePattern: rp as any })
    s.state.path = '/ventas/7'
    s.client.page()
    await s.client.flush()
    expect(s.sent().find((e) => e.name === 'page_viewed').path).toBe('/ventas/:id')
  })

  it('dedupes consecutive views of the same raw path, not of the same pattern', async () => {
    const s = setup()
    s.state.path = '/ventas/1'
    s.client.page()
    s.client.page()
    s.state.path = '/ventas/2'
    s.client.page()
    s.state.path = '/ventas/1'
    s.client.page()
    await s.client.flush()
    expect(s.sent().filter((e) => e.name === 'page_viewed')).toHaveLength(3)
  })

  it('normalizes patterns too', async () => {
    const s = setup()
    s.client.page('/u/123/x')
    await s.client.flush()
    expect(s.sent().find((e) => e.name === 'page_viewed').path).toBe('/u/:id/x')
  })

  it('survives hostile input', async () => {
    const s = setup()
    const bad = { toString: () => { throw new Error('boom') } }
    const circ: any = {}
    circ.self = circ
    expect(() => {
      s.client.page(bad as any)
      s.client.track('a_b', circ)
      s.client.setAccount(bad as any, bad as any)
      s.client.identify(bad as any)
      s.client.track('a_b', { get x() { throw new Error('g') } } as any)
    }).not.toThrow()
    await expect(s.client.flush()).resolves.toBeUndefined()
  })

  it('options are copied at creation', async () => {
    const opts: WebOptions = { key: KEY, host: 'https://one.test' }
    const s = setup()
    const c = createClient(opts, s.env)
    opts.host = 'https://two.test'
    c.track('a_b')
    await c.flush()
    expect(s.fetchMock.mock.calls[0]![0]).toBe('https://one.test/v1/events')
  })
})

describe('account', () => {
  it('session_started is first after setAccount and carries accountName', async () => {
    const s = setup()
    s.client.setAccount('acc_1', 'Acme')
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent().map((e) => [e.name, e.accountName])).toEqual([['session_started', 'Acme'], ['a_b', undefined]])
  })

  it('keeps the pending name when the same account is set again without one', async () => {
    const s = setup()
    s.client.setAccount('acc_1', 'Acme')
    s.client.setAccount('acc_1')
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent()[0].accountName).toBe('Acme')
  })

  it('drops the pending name when the account changes without a new one', async () => {
    const s = setup()
    s.client.setAccount('acc_1', 'Acme')
    s.client.setAccount('acc_2')
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent().every((e) => e.accountName === undefined)).toBe(true)
  })

  it('accountName goes only on the first event after setAccount; accountId on all', async () => {
    const s = setup()
    s.client.track('a_b')
    s.client.setAccount('acc_1', 'Acme')
    s.client.track('c_d')
    s.client.track('e_f')
    await s.client.flush()
    const [, , c, e] = s.sent()
    expect(c.accountName).toBe('Acme')
    expect(e.accountName).toBeUndefined()
    expect(c.accountId).toBe('acc_1')
    expect(e.accountId).toBe('acc_1')
  })

  it('drops an account name that looks like an email, and an invalid id clears the account with its name', async () => {
    const s = setup()
    s.client.setAccount('acc_1', 'ana@example.com')
    s.client.track('a_b')
    s.client.setAccount('x@y.co', 'Ignored')
    s.client.track('c_d')
    await s.client.flush()
    const ev = s.sent()
    expect(ev.every((e) => e.accountName === undefined)).toBe(true)
    expect(ev.find((e) => e.name === 'c_d').accountId).toBeUndefined()
  })

  it('app stamps queued events without account; public does not', async () => {
    for (const site of ['app', 'public'] as const) {
      const s = setup({ site })
      s.client.track('a_b')
      s.client.setAccount('acc_1')
      await s.client.flush()
      expect(s.sent().map((e) => e.accountId)).toEqual(site === 'app' ? ['acc_1', 'acc_1'] : [undefined, undefined])
    }
  })

  it.each([undefined, 'x@y.co'])('setAccount(%s) with no account set does not stop a later one from stamping', async (none) => {
    const s = setup({ site: 'app' })
    s.client.track('a_b')
    s.client.setAccount(none as any)
    s.client.setAccount('acc_1', 'Acme')
    await s.client.flush()
    expect(s.sent().map((e) => [e.accountId, e.accountName])).toEqual([
      ['acc_1', 'Acme'],
      ['acc_1', undefined],
    ])
  })

  it('a changed account does not restamp earlier events', async () => {
    const s = setup({ site: 'app' })
    s.client.setAccount('acc_1')
    s.client.track('a_b')
    s.client.setAccount('acc_2')
    s.client.track('c_d')
    await s.client.flush()
    expect(s.sent().map((e) => e.accountId)).toEqual(['acc_1', 'acc_1', 'acc_2'])
  })
})

describe('identity and person change', () => {
  it('app: identify stamps pending events and drops anonymous fields', async () => {
    const s = setup({ site: 'app' })
    s.client.track('a_b')
    s.client.identify('usr_1')
    s.client.track('c_d')
    await s.client.flush()
    for (const e of s.sent()) {
      expect(e.userId).toBe('usr_1')
      expect(e.anonymousId).toBeUndefined()
      expect(e.idMode).toBeUndefined()
    }
  })

  it('public: identify does not touch pending events but marks later ones', async () => {
    const s = setup()
    s.client.track('a_b')
    s.client.identify('usr_1')
    s.client.track('c_d')
    await s.client.flush()
    const ev = s.sent()
    expect(ev[1].userId).toBeUndefined()
    expect(ev[1].anonymousId).toBeTruthy()
    expect(ev[2].userId).toBe('usr_1')
    expect(ev[2].anonymousId).toBeUndefined()
  })

  it('does not stamp events already in flight', async () => {
    const s = setup({ site: 'app' })
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_b')
    const f = s.client.flush()
    s.client.identify('usr_1')
    release(new Response('{}', { status: 200 }))
    await f
    expect(s.sent().every((e) => e.userId === undefined)).toBe(true)
  })

  it('identify with an email is ignored', async () => {
    const s = setup({ site: 'app' })
    s.client.identify('ana@example.com')
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent().every((e) => e.userId === undefined && e.anonymousId)).toBe(true)
  })

  it('identify again with the same user changes nothing', async () => {
    const s = setup({ site: 'app' })
    s.client.identify('usr_1')
    s.client.track('a_b')
    s.client.identify('usr_1')
    await s.client.flush()
    expect(s.sent().map((e) => e.userId)).toEqual(['usr_1', 'usr_1'])
    expect(s.sent()[0].sessionId).toBe(s.sent()[1].sessionId)
  })

  it.each(['app', 'public'] as const)('%s: reset between people keeps each event with its own user', async (site) => {
    const s = setup({ site })
    s.client.identify('usr_1')
    s.client.track('a_uno')
    s.client.reset()
    s.client.identify('usr_2')
    s.client.track('b_dos')
    await s.client.flush()
    const ev = s.sent()
    expect(ev.filter((e) => e.name === 'a_uno').map((e) => e.userId)).toEqual(['usr_1'])
    expect(ev.filter((e) => e.name === 'b_dos').map((e) => e.userId)).toEqual(['usr_2'])
    expect(ev.filter((e) => e.userId === 'usr_1').every((e) => e.name !== 'b_dos')).toBe(true)
    expect(ev.map((e) => e.userId)).not.toContain(undefined)
  })

  it('person change holds when the first send fails and is retried', async () => {
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementationOnce(async () => new Response('', { status: 503 }))
    s.client.identify('usr_1')
    s.client.track('a_uno')
    const f = s.client.flush()
    s.client.reset()
    s.client.identify('usr_2')
    s.client.track('b_dos')
    await f
    await s.client.flush()
    const calls = s.bodies().map((b) => b.events.map((e: any) => `${e.name}:${e.userId}`))
    expect(calls[0]).toEqual(calls[1]) // retry resends the same events
    expect(calls[0]).toEqual(['session_started:usr_1', 'a_uno:usr_1'])
    expect(calls.at(-1)).toEqual(['session_started:usr_2', 'b_dos:usr_2'])
    expect(calls.flat()).not.toContain('a_uno:usr_2')
    expect(calls.flat()).toContain('b_dos:usr_2')
  })

  it('identify of another user without reset resets by itself', async () => {
    const s = setup({ site: 'app' })
    s.client.identify('usr_1')
    s.client.track('a_uno')
    s.client.identify('usr_2')
    s.client.track('b_dos')
    await s.client.flush()
    const ev = s.sent()
    expect(ev.filter((e) => e.name === 'a_uno')[0].userId).toBe('usr_1')
    expect(ev.filter((e) => e.name === 'b_dos')[0].userId).toBe('usr_2')
    expect(ev.find((e) => e.name === 'b_dos').sessionId).not.toBe(ev.find((e) => e.name === 'a_uno').sessionId)
  })

  it('reset clears user and account for later events and does not restamp queued ones', async () => {
    const s = setup({ site: 'app' })
    s.client.track('a_one')
    s.client.reset()
    s.client.identify('usr_2')
    s.client.setAccount('acc_2')
    s.client.track('b_two')
    s.client.reset()
    s.client.track('c_three')
    await s.client.flush()
    const by = (n: string) => s.sent().find((e) => e.name === n)
    expect(by('a_one').userId).toBeUndefined()
    expect(by('a_one').accountId).toBeUndefined()
    expect(by('b_two').userId).toBe('usr_2')
    expect(by('b_two').accountId).toBe('acc_2')
    expect(by('c_three').userId).toBeUndefined()
    expect(by('c_three').accountId).toBeUndefined()
  })

  it('reset drops a pending account name', async () => {
    const s = setup()
    s.client.setAccount('acc_1', 'Acme')
    s.client.reset()
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent().every((e) => e.accountName === undefined)).toBe(true)
  })
})

describe('consent', () => {
  it('public: withdrawing consent drops queued events with a stored id', async () => {
    const s = setup({ consent: true })
    s.client.track('a_b')
    s.client.setConsent(false)
    s.client.track('c_d')
    await s.client.flush()
    const ev = s.sent()
    expect(ev.map((e) => e.name)).toContain('c_d')
    expect(ev.map((e) => e.name)).not.toContain('a_b')
    expect(ev.every((e) => e.idMode === 'memory')).toBe(true)
  })

  it('public: withdrawing consent also drops queued identified events, which carry the stored session', async () => {
    const s = setup({ consent: true })
    s.client.identify('usr_1')
    s.client.track('a_b')
    s.client.setConsent(false)
    await s.client.flush()
    expect(s.fetchMock).not.toHaveBeenCalled()
    s.client.track('c_d')
    await s.client.flush()
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'c_d'])
    expect(s.sent().every((e) => e.idMode === 'memory' || e.userId === 'usr_1')).toBe(true)
  })

  it('public: withdrawing consent stops the retries of a batch in flight', async () => {
    const gates: (() => void)[] = []
    const s = setup({ consent: true }, { sleep: () => new Promise<void>((r) => gates.push(r)) })
    s.fetchMock.mockImplementation(async () => new Response('', { status: 503 }))
    s.client.track('a_b')
    const p = s.client.flush()
    await vi.waitFor(() => expect(gates).toHaveLength(1)) // first attempt failed, waiting to retry
    s.client.setConsent(false)
    gates.forEach((g) => g())
    await p
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('public: withdrawing consent skips the batches of the cycle that had not started', async () => {
    const s = setup({ consent: true })
    let release!: () => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = () => r(new Response('{}', { status: 200 })))))
    for (let i = 0; i < 20; i++) s.client.track('a_b') // starts cycle 1 (20 events)
    for (let i = 0; i < 120; i++) s.client.track('c_d') // waits behind cycle 1
    const held: (() => void)[] = []
    s.fetchMock.mockImplementation(() => new Promise<Response>((r) => held.push(() => r(new Response('{}', { status: 200 })))))
    release()
    await vi.waitFor(() => expect(s.fetchMock).toHaveBeenCalledTimes(2)) // cycle 2, first of three batches
    s.client.setConsent(false)
    held.forEach((h) => h())
    await new Promise((r) => setTimeout(r, 10))
    expect(s.fetchMock).toHaveBeenCalledTimes(2)
  })

  it('public: after withdrawing consent, flushOnExit does not resend what was in flight', async () => {
    const s = setup({ consent: true })
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}))
    s.client.track('a_b')
    void s.client.flush()
    s.client.track('b_c')
    s.fetchMock.mockClear()
    s.client.setConsent(false)
    s.client.flushOnExit()
    expect(s.fetchMock).not.toHaveBeenCalled()
  })

  it('public: events tracked after withdrawing consent are sent, with a memory id', async () => {
    const s = setup({ consent: true })
    s.client.track('a_b')
    s.client.setConsent(false)
    s.client.track('c_d')
    s.client.flushOnExit()
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'c_d'])
    expect(s.sent().every((e) => e.idMode === 'memory')).toBe(true)
  })

  it('app: setConsent(false) changes nothing', async () => {
    const s = setup({ site: 'app' })
    s.client.identify('usr_1')
    s.client.track('a_b')
    s.client.setConsent(false)
    await s.client.flush()
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_b'])
    expect(s.sent().every((e) => e.userId === 'usr_1')).toBe(true)
  })

  it('public: setConsent(false) without consent in effect keeps the queue', async () => {
    const s = setup()
    s.client.track('a_b')
    s.client.setConsent(false)
    await s.client.flush()
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_b'])
  })

  it('appVersion goes through the text filter', async () => {
    const s = setup({ appVersion: 'dev%40example.com' })
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent().every((e) => e.appVersion === undefined)).toBe(true)
  })
})

describe('flushOnExit', () => {
  it('calls fetch synchronously with keepalive and no retries', () => {
    const s = setup()
    s.client.track('a_b')
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    expect(s.fetchMock.mock.calls[0]![1]?.keepalive).toBe(true)
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_b'])
  })

  it('does not retry failures', async () => {
    const s = setup()
    s.state.fail = true
    s.fetchMock.mockImplementation(async () => new Response('', { status: 503 }))
    s.client.track('a_b')
    s.client.flushOnExit()
    await new Promise((r) => setTimeout(r, 0))
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sends in-flight events first, then the queue, with the same ids', async () => {
    const s = setup()
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}))
    s.client.track('a_one')
    void s.client.flush()
    const inFlight = s.sent().map((e) => e.id)
    s.client.track('b_two')
    s.fetchMock.mockClear()
    s.client.flushOnExit()
    const ev = s.sent()
    expect(ev.map((e) => e.name)).toEqual(['session_started', 'a_one', 'b_two'])
    expect(ev.slice(0, 2).map((e) => e.id)).toEqual(inFlight)
  })

  it('a second call does not resend what the first sent', () => {
    const s = setup()
    s.client.track('a_b')
    s.client.flushOnExit()
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    s.client.track('c_d')
    s.client.flushOnExit()
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_b', 'c_d'])
  })

  it('sends at most 60000 bytes in total and 50 events per request; the rest stays queued', async () => {
    const s = setup()
    s.fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    s.client.track('a_b')
    void s.client.flush() // hold the cycle so the exit flush is the only sender
    const big = 'x'.repeat(200)
    for (let i = 0; i < 400; i++) s.client.track('m_x', { t: big })
    s.fetchMock.mockClear()
    s.client.flushOnExit()
    const total = s.fetchMock.mock.calls.reduce((a, c) => a + new TextEncoder().encode(String(c[1]?.body)).length, 0)
    expect(total).toBeLessThanOrEqual(60_000)
    expect(total).toBeGreaterThan(50_000)
    expect(s.fetchMock.mock.calls.length).toBeGreaterThan(1)
    for (const b of s.bodies()) expect(b.events.length).toBeLessThanOrEqual(50)
  })

  it('does not resend delivered groups of a multi-batch cycle', async () => {
    const s = setup()
    let release!: (r: Response) => void
    let n = 0
    s.fetchMock.mockImplementation(() => {
      n++
      if (n === 1) return new Promise<Response>((r) => (release = r))
      return n === 2 ? Promise.resolve(new Response('{}', { status: 200 })) : new Promise<Response>(() => {})
    })
    s.client.track('a_b')
    void s.client.flush()
    for (let i = 0; i < 120; i++) s.client.track('n_x', { i })
    release(new Response('{}', { status: 200 }))
    await vi.waitFor(() => expect(s.fetchMock).toHaveBeenCalledTimes(3))
    s.fetchMock.mockClear()
    s.client.flushOnExit()
    const is = s.sent().map((e) => e.props?.i)
    expect(is).toHaveLength(70)
    expect(Math.min(...is)).toBe(50)
  })

  it('counts exit bytes still outstanding and releases them as requests settle', async () => {
    const s = setup()
    const open: ((r: Response) => void)[] = []
    let n = 0
    s.fetchMock.mockImplementation(() => new Promise<Response>((r) => void (n++ ? open.push(r) : 0)))
    s.client.track('a_b')
    void s.client.flush() // first request hangs for good
    const big = 'x'.repeat(200)
    for (let i = 0; i < 400; i++) s.client.track('m_x', { t: big })
    s.fetchMock.mockClear()
    s.client.flushOnExit()
    const bytes = () => s.fetchMock.mock.calls.reduce((a, c) => a + new TextEncoder().encode(String(c[1]?.body)).length, 0)
    const first = bytes()
    expect(first).toBeGreaterThan(50_000)
    const firstIds = new Set(s.sent().map((e) => e.id))
    s.fetchMock.mockClear()
    s.client.flushOnExit() // second call before the first settles
    expect(s.fetchMock).not.toHaveBeenCalled()
    open.forEach((r) => r(new Response('{}', { status: 200 })))
    await new Promise((r) => setTimeout(r, 0))
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalled()
    expect(bytes()).toBeLessThanOrEqual(60_000)
    const later = s.sent().map((e) => e.id)
    expect(later.length).toBeGreaterThan(0)
    expect(later.filter((id) => firstIds.has(id))).toEqual([])
  })
})

function pair(options: Partial<WebOptions> = {}) {
  const storage = fakeStorage()
  const tab = (tag: string) => {
    let k = 0
    return setup(options, { storage, uuid: () => `${tag}-${++k}` })
  }
  return { storage, a: tab('a'), b: tab('b'), tab }
}
const last = (s: ReturnType<typeof setup>, name: string) => s.sent().filter((e) => e.name === name).at(-1)

describe('consent not known yet', () => {
  it('public without consent never reads or writes storage, and deletes only on reset', async () => {
    const s = setup()
    s.client.track('a_b')
    s.client.identify('usr_1')
    expect(s.storage.removeItem).not.toHaveBeenCalled()
    s.client.reset()
    await s.client.flush()
    for (const f of [s.storage.getItem, s.storage.setItem]) expect(f).not.toHaveBeenCalled()
    expect(s.storage.removeItem.mock.calls.map(([key]) => key).sort()).toEqual(['periscat_anon', 'periscat_session'])
    s.storage.removeItem.mockClear()
    s.client.setConsent(false) // the one explicit answer that deletes
    expect(s.storage.removeItem).toHaveBeenCalled()
    expect(s.sent().every((e) => e.idMode === 'memory' || e.userId)).toBe(true)
  })

  it('two loads that answer the banner later share one id and one session', async () => {
    const { a, b, storage } = pair()
    a.client.track('a_b')
    b.client.track('a_b')
    expect(storage.data.size).toBe(0)
    a.client.setConsent(true)
    b.client.setConsent(true)
    a.client.track('c_d')
    b.client.track('c_d')
    await Promise.all([a.client.flush(), b.client.flush()])
    const [x, y] = [last(a, 'c_d'), last(b, 'c_d')]
    expect(y.anonymousId).toBe(x.anonymousId)
    expect(y.sessionId).toBe(x.sessionId)
    expect(y.idMode).toBe('stored')
  })
})

describe('other tabs', () => {
  it('public: withdrawal in tab A is not undone by tab B', async () => {
    const { a, b, storage } = pair({ consent: true })
    a.client.track('x_y')
    b.client.track('before')
    a.client.setConsent(false)
    expect(storage.data.size).toBe(0)
    b.client.track('after')
    await b.client.flush()
    expect(b.sent().map((e) => e.name)).toEqual(['session_started', 'after']) // 'before' was discarded, a new session started
    expect(b.sent().every((e) => e.idMode === 'memory')).toBe(true)
    expect(storage.data.size).toBe(0)
  })

  it('public: tab B stops the retries of a cycle when it notices the withdrawal', async () => {
    const gates: (() => void)[] = []
    const { a, tab, storage } = pair({ consent: true })
    const b = setup({ consent: true }, { storage, sleep: () => new Promise<void>((r) => gates.push(r)) })
    b.fetchMock.mockImplementation(async () => new Response('', { status: 503 }))
    b.client.track('a_b')
    const p = b.client.flush()
    await vi.waitFor(() => expect(gates).toHaveLength(1))
    a.client.setConsent(false)
    b.client.track('c_d')
    gates.forEach((g) => g())
    await p
    expect(b.fetchMock).toHaveBeenCalledTimes(1)
    void tab
  })

  it('app: reset() in A, an event in B, reload of A, and person 2 does not get person 1 session', async () => {
    const { a, b, storage, tab } = pair({ site: 'app' })
    a.client.identify('p1')
    b.client.identify('p1')
    a.client.track('a_b')
    b.client.track('a_b')
    await Promise.all([a.client.flush(), b.client.flush()])
    const session1 = last(a, 'a_b').sessionId
    expect(last(b, 'a_b').sessionId).toBe(session1)
    a.client.reset()
    expect(storage.data.get('periscat_anon')).toBeDefined()
    b.client.track('c_d')
    await b.client.flush()
    expect(last(b, 'c_d').sessionId).not.toBe(session1)
    const a2 = tab('a2')
    a2.client.identify('p2')
    a2.client.track('e_f')
    await a2.client.flush()
    expect(a2.sent().every((e) => e.userId === 'p2' && e.sessionId !== session1)).toBe(true)
    expect(JSON.parse(storage.data.get('periscat_session')!).id).not.toBe(session1)
  })

  it('app: an id that someone cleared is created again with a new session', async () => {
    const { b, storage } = pair({ site: 'app' })
    b.client.track('a_b')
    storage.data.delete('periscat_anon')
    b.client.track('c_d')
    await b.client.flush()
    expect(storage.data.get('periscat_anon')).toBeDefined()
    expect(b.sent().map((e) => e.name)).toEqual(['session_started', 'a_b', 'session_started', 'c_d'])
  })

  it('a readable but unwritable storage does not create a new session per event', async () => {
    const { b, storage } = pair({ consent: true })
    storage.data.clear()
    storage.setItem.mockImplementation(() => {
      throw new Error('full')
    })
    const c = setup({ consent: true }, { storage })
    c.client.track('a_b')
    c.client.track('c_d')
    c.client.track('e_f')
    await c.client.flush()
    expect(c.sent().filter((e) => e.name === 'session_started')).toHaveLength(1)
    void b
  })
})

describe('screens', () => {
  it('page(/a) then page(/b) at one URL are two views; the same call twice is one', async () => {
    const s = setup()
    s.client.page('/a')
    s.client.page('/a')
    s.client.page('/b')
    await s.client.flush()
    expect(s.sent().filter((e) => e.name === 'page_viewed').map((e) => e.path)).toEqual(['/a', '/b'])
  })

  it('/ventas/1 then /ventas/2 stay two views', async () => {
    const s = setup()
    s.state.path = '/ventas/1'
    s.client.page()
    s.state.path = '/ventas/2'
    s.client.page()
    await s.client.flush()
    expect(s.sent().filter((e) => e.name === 'page_viewed')).toHaveLength(2)
  })

  it('a supplied pattern keeps long literal segments; a raw path does not', async () => {
    const s = setup()
    s.client.page('/clientes/organizacion-internacional-de-comercio?x=1#h')
    s.state.path = '/clientes/organizacion-internacional-de-comercio'
    s.client.page()
    await s.client.flush()
    expect(s.sent().filter((e) => e.name === 'page_viewed').map((e) => e.path)).toEqual([
      '/clientes/organizacion-internacional-de-comercio',
      '/clientes/:id',
    ])
  })

  it.each([
    ['/u/123/x', '/u/:id/x'],
    ['/u/550e8400-e29b-41d4-a716-446655440000', '/u/:id'],
    ['/u/ana@example.com', '/u/:id'],
    ['/u/ana%40example.com', '/u/:id'],
    ['/u/abcdefghijklmnopqrstuvwx9', '/u/:id'],
    ['/u/abcdefghijklmnopqrstuvwxy', '/u/abcdefghijklmnopqrstuvwxy'],
  ])('supplied pattern %s becomes %s', async (given, expected) => {
    const s = setup()
    s.client.page(given)
    await s.client.flush()
    expect(s.sent().find((e) => e.name === 'page_viewed').path).toBe(expected)
  })

  it('routePattern results keep long literal segments too', async () => {
    const s = setup({ routePattern: () => '/configuracion-de-notificaciones-avanzadas' })
    s.client.page()
    await s.client.flush()
    expect(s.sent().find((e) => e.name === 'page_viewed').path).toBe('/configuracion-de-notificaciones-avanzadas')
  })
})

describe('invalid ids', () => {
  it('identify with an invalid id clears the previous user, as reset does', async () => {
    const s = setup({ site: 'app' })
    s.client.identify('p1')
    s.client.setAccount('acc_1')
    s.client.identify('ana@example.com')
    s.client.track('a_b')
    await s.client.flush()
    const e = last(s, 'a_b')
    expect(e.userId).toBeUndefined()
    expect(e.accountId).toBeUndefined()
    expect(e.anonymousId).toBeDefined()
  })

  it('setAccount with an invalid id clears the account', async () => {
    const s = setup({ site: 'app' })
    s.client.setAccount('acc_1', 'Acme')
    s.client.setAccount('x@y.co')
    s.client.track('a_b')
    await s.client.flush()
    expect(s.sent().every((e) => e.accountId === undefined && e.accountName === undefined)).toBe(true)
  })

  it('warns under debug without printing the value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = setup({ debug: true })
    s.client.identify('ana@example.com')
    s.client.setAccount('secret%40example.com')
    expect(warn).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/ana|secret|example/)
    warn.mockRestore()
  })

  it('stays silent without debug', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = setup()
    s.client.identify('ana@example.com')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('accountName on stamped events', () => {
  it('app: goes on the first stamped event, not on a later one', async () => {
    const s = setup({ site: 'app' })
    s.client.track('a_b')
    s.client.setAccount('acc_1', 'Acme')
    s.client.track('c_d')
    await s.client.flush()
    expect(s.sent().map((e) => [e.name, e.accountName])).toEqual([
      ['session_started', 'Acme'],
      ['a_b', undefined],
      ['c_d', undefined],
    ])
  })

  it('public: a withdrawal that discards the carrier makes the name pending again', async () => {
    const s = setup({ consent: true })
    s.client.setAccount('acc_1', 'Acme')
    s.client.track('a_b')
    s.client.setConsent(false)
    s.client.track('c_d')
    await s.client.flush()
    expect(s.sent().map((e) => [e.name, e.accountName])).toEqual([
      ['session_started', 'Acme'],
      ['c_d', undefined],
    ])
  })

  it('public: a delivered carrier is not repeated after a withdrawal', async () => {
    const s = setup({ consent: true })
    s.client.setAccount('acc_1', 'Acme')
    s.client.track('a_b')
    await s.client.flush()
    s.client.setConsent(false)
    s.client.track('c_d')
    await s.client.flush()
    expect(s.sent().filter((e) => e.accountName)).toHaveLength(1)
  })
})

describe('events while a cancelled cycle waits to retry', () => {
  it('are delivered', async () => {
    const gates: (() => void)[] = []
    const s = setup({ consent: true }, { sleep: () => new Promise<void>((r) => gates.push(r)) })
    s.fetchMock.mockImplementationOnce(async () => new Response('', { status: 503 }))
    s.client.track('a_b')
    const p = s.client.flush()
    await vi.waitFor(() => expect(gates).toHaveLength(1))
    s.client.setConsent(false)
    s.client.track('c_d')
    gates.forEach((g) => g())
    await p
    await s.client.flush()
    expect(s.sent().map((e) => e.name)).toContain('c_d')
  })
})

describe('rejected key (401, 403)', () => {
  const rejected = (status: number) => async () => new Response('', { status })

  it.each([401, 403])('after a %i it drops the queue and sends nothing else in this page', async (status) => {
    const s = setup({ site: 'app' })
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_b')
    const first = s.client.flush()
    s.client.track('c_d')
    release(new Response('', { status }))
    await first
    s.client.track('e_f')
    s.client.identify('usr_1')
    s.client.setAccount('acc_1')
    s.client.page()
    for (let i = 0; i < 30; i++) s.client.track('g_h')
    s.fire()
    await expect(s.client.flush()).resolves.toBeUndefined()
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    expect(s.timers.filter((x) => x.live)).toEqual([])
  })

  it('does not send the remaining batches of the cycle', async () => {
    const s = setup({ site: 'app' })
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_b')
    const first = s.client.flush()
    for (let i = 0; i < 120; i++) s.client.track('c_d')
    release(new Response('{}', { status: 200 }))
    s.fetchMock.mockImplementation(rejected(401))
    await first
    await s.client.flush()
    expect(s.fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a 401 on the exit send stops the client too', async () => {
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementation(rejected(401))
    s.client.track('a_b')
    s.client.flushOnExit()
    await new Promise((r) => setTimeout(r, 0))
    s.client.track('c_d')
    await s.client.flush()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('warns once with debug, without the key, and is silent without it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const quiet = setup({ site: 'app' })
    quiet.fetchMock.mockImplementation(rejected(403))
    quiet.client.track('a_b')
    await quiet.client.flush()
    expect(warn).not.toHaveBeenCalled()
    const s = setup({ site: 'app', debug: true })
    s.fetchMock.mockImplementation(rejected(403))
    for (let i = 0; i < 60; i++) s.client.track('a_b') // two exit requests, both rejected
    s.client.flushOnExit()
    await new Promise((r) => setTimeout(r, 0))
    await s.client.flush()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY)
    warn.mockRestore()
  })
})

describe('429', () => {
  const limited = async () => new Response('', { status: 429, headers: { 'Retry-After': '60' } })
  const live = (s: ReturnType<typeof setup>) => s.timers.filter((x) => x.live).map((x) => x.ms)
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('keeps the events, waits what Retry-After says and then sends the same ones', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementationOnce(limited)
    s.client.track('a_b')
    await s.client.flush()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    expect(live(s)).toEqual([60_000])
    for (let i = 0; i < 25; i++) s.client.track('c_d') // over the send threshold
    await s.client.flush()
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    expect(live(s)).toEqual([60_000])
    s.tick(60_000)
    s.fire()
    await settle()
    await s.client.flush()
    const [first, ...rest] = s.bodies()
    const again = rest.flatMap((b) => b.events.map((e: any) => e.id))
    expect(again.slice(0, 2)).toEqual(first.events.map((e: any) => e.id))
    expect(again).toHaveLength(27)
    random.mockRestore()
  })

  it('keeps at most 200 events, the newest ones', async () => {
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementationOnce(limited)
    s.client.track('a_b')
    const p = s.client.flush()
    for (let i = 0; i < 200; i++) s.client.track('c_d', { i })
    await p
    s.tick(400_000)
    await s.client.flush()
    const kept = s.bodies().slice(1).flatMap((b) => b.events)
    expect(kept).toHaveLength(200)
    expect(kept.at(-1).props).toEqual({ i: 199 })
    expect(kept[0].props).toEqual({ i: 0 })
  })

  it('does not bring back events discarded by a consent withdrawal', async () => {
    const s = setup({ consent: true })
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_b')
    const p = s.client.flush()
    s.client.setConsent(false)
    release(await limited())
    await p
    s.tick(400_000)
    await s.client.flush()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not repeat what an exit send already took', async () => {
    const s = setup({ site: 'app' })
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_b')
    const p = s.client.flush()
    s.client.flushOnExit()
    release(await limited())
    await p
    s.tick(400_000)
    await s.client.flush()
    expect(s.fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('server control', () => {
  const answer = (control: object) => async () => new Response(JSON.stringify({ control }), { status: 200 })

  it('stop drops the queue and nothing else is sent in this page', async () => {
    const s = setup({ site: 'app' })
    let release!: (r: Response) => void
    s.fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)))
    s.client.track('a_b')
    const first = s.client.flush()
    s.client.track('c_d')
    release(await answer({ stop: true })())
    await first
    s.client.track('e_f')
    await s.client.flush()
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    expect(s.timers.filter((x) => x.live)).toEqual([])
  })

  it('minIntervalSeconds holds the events and sends them when it has passed', async () => {
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementationOnce(answer({ minIntervalSeconds: 60 }))
    s.client.track('a_b')
    await s.client.flush()
    for (let i = 0; i < 25; i++) s.client.track('c_d')
    s.tick(59_000)
    await s.client.flush()
    expect(s.fetchMock).toHaveBeenCalledTimes(1)
    expect(s.timers.filter((x) => x.live).map((x) => x.ms)).toEqual([1000])
    s.tick(1000)
    await s.client.flush()
    expect(s.sent().filter((e) => e.name === 'c_d')).toHaveLength(25)
  })

  it('sends one batch per interval and keeps the rest', async () => {
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementationOnce(answer({ minIntervalSeconds: 10 }))
    s.client.track('a_b')
    await s.client.flush()
    for (let i = 0; i < 120; i++) s.client.track('c_d')
    for (let i = 0; i < 3; i++) {
      s.tick(10_000)
      await s.client.flush()
      expect(s.fetchMock).toHaveBeenCalledTimes(2 + i)
    }
    expect(s.sent().filter((e) => e.name === 'c_d')).toHaveLength(120)
  })

  it('the exit send takes one batch once an interval is set, and leaves the rest queued', async () => {
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementationOnce(answer({ minIntervalSeconds: 10 }))
    s.client.track('a_b')
    await s.client.flush()
    for (let i = 0; i < 70; i++) s.client.track('c_d')
    s.tick(10_000)
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalledTimes(2)
    s.tick(10_000)
    await s.client.flush()
    expect(s.sent().filter((e) => e.name === 'c_d')).toHaveLength(70)
  })
})

describe('429 without a readable Retry-After', () => {
  it.each([0, 0.5])('never sends sooner than the 5 s cadence (jitter %d)', async (jitter) => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(jitter)
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementation(async () => new Response('', { status: 429 }))
    for (let i = 0; i < 25; i++) s.client.track('a_b')
    await s.client.flush()
    for (let round = 1; round <= 4; round++) {
      const waits = s.timers.filter((x) => x.live).map((x) => x.ms)
      expect(waits).toHaveLength(1)
      expect(waits[0]).toBeGreaterThanOrEqual(5000)
      s.tick(4999)
      s.client.track('c_d') // over the send threshold: still nothing before the wait ends
      await s.client.flush()
      expect(s.fetchMock).toHaveBeenCalledTimes(round)
      s.tick(waits[0]!)
      await s.client.flush()
    }
    random.mockRestore()
  })
})

describe('exit send with a minimum interval', () => {
  const interval = async () => new Response('{"control":{"minIntervalSeconds":60}}', { status: 200 })
  const started = async () => {
    const s = setup({ site: 'app' })
    s.fetchMock.mockImplementationOnce(interval)
    s.client.track('a_b')
    await s.client.flush()
    return s
  }
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('sends one batch inside the window, and only one for the two events of an unload', async () => {
    const s = await started()
    for (let i = 0; i < 70; i++) s.client.track('c_d')
    s.client.flushOnExit() // visibilitychange
    s.client.flushOnExit() // pagehide
    expect(s.fetchMock).toHaveBeenCalledTimes(2)
    expect(s.bodies()[1].events).toHaveLength(50)
    expect(s.fetchMock.mock.calls[1]![1]!.keepalive).toBe(true)
  })

  it('allows another one the next time the page is hidden with new events', async () => {
    const s = await started()
    s.client.track('c_d')
    s.client.flushOnExit()
    await settle()
    s.client.track('e_f')
    s.client.flushOnExit()
    expect(s.sent().map((e) => e.name)).toEqual(['session_started', 'a_b', 'c_d', 'e_f'])
  })

  it('does not send during a 429 wait', async () => {
    const s = await started()
    s.tick(60_000)
    s.fetchMock.mockImplementationOnce(async () => new Response('', { status: 429, headers: { 'Retry-After': '30' } }))
    s.client.track('c_d')
    await s.client.flush()
    s.client.flushOnExit()
    expect(s.fetchMock).toHaveBeenCalledTimes(2)
  })
})
