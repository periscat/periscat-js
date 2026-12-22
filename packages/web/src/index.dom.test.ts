// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pristine = { push: history.pushState, replace: history.replaceState }
let fetchMock: ReturnType<typeof vi.fn>
let n = 0
const host = () => `https://t${++n}.example.test`
const load = async () => (await import('./index.ts')).createPeriscat
const tick = () => new Promise((r) => setTimeout(r, 0))
const events = () => fetchMock.mock.calls.flatMap((c) => JSON.parse(String(c[1]?.body)).events) as any[]
const views = () => events().filter((e) => e.name === 'page_viewed')

const added: [EventTarget, string, EventListener][] = []
const track = (target: EventTarget) => {
  const add = target.addEventListener.bind(target)
  vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: EventListener) => {
    added.push([target, type, fn])
    add(type, fn)
  }) as never)
}

beforeEach(() => {
  track(window)
  track(document)
  fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  history.replaceState(null, '', '/start')
})
afterEach(() => {
  added.splice(0).forEach(([t, type, fn]) => t.removeEventListener(type, fn))
  vi.restoreAllMocks()
  history.pushState = pristine.push
  history.replaceState = pristine.replace
  vi.unstubAllGlobals()
  vi.resetModules()
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true })
})

describe('createPeriscat in a browser', () => {
  it('returns the same instance for the same key and host', async () => {
    const create = await load()
    const h = host()
    expect(create({ key: 'psc_pub_a', host: h })).toBe(create({ key: 'psc_pub_a', host: h }))
    expect(create({ key: 'psc_pub_a', host: h })).not.toBe(create({ key: 'psc_pub_a', host: host() }))
  })

  it.each([
    ['omitted', undefined],
    ['the default', 'https://in.periscat.com'],
    ['the default with a trailing slash', 'https://in.periscat.com//'],
  ])('shares one instance when the host is %s', async (_n, h) => {
    const create = await load()
    const a = create({ key: 'psc_pub_a' })
    const b = create({ key: 'psc_pub_a', ...(h && { host: h }) })
    expect(b).toBe(a)
    expect(create({ key: 'psc_pub_a', host: 'https://other.example.test' })).not.toBe(a)
  })

  it('records one view for the first load and one per navigation, once per instance', async () => {
    const create = await load()
    const h = host()
    const client = create({ key: 'psc_pub_a', host: h })
    const again = create({ key: 'psc_pub_a', host: h })
    await tick()
    history.pushState(null, '', '/one')
    history.replaceState(null, '', '/two')
    history.replaceState(null, '', '/two')
    await tick()
    history.pushState(null, '', '/three')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await tick()
    await Promise.all([client.flush(), again.flush()])
    expect(views().map((e) => e.path)).toEqual(['/start', '/two', '/three'])
  })

  it('reads the route after the router has updated it, not inside pushState', async () => {
    const create = await load()
    const client = create({ key: 'psc_pub_a', host: host() })
    await tick()
    history.pushState(null, '', '/before')
    history.pushState(null, '', '/after')
    await tick()
    await client.flush()
    expect(views().map((e) => e.path)).toEqual(['/start', '/after'])
  })

  it('keeps the original behaviour of history methods', async () => {
    const original = vi.fn(function (this: unknown) {
      return 'result'
    })
    history.pushState = original as never
    const create = await load()
    create({ key: 'psc_pub_a', host: host() })
    expect(history.pushState).not.toBe(original)
    expect((history.pushState as any)({ a: 1 }, '', '/x')).toBe('result')
    expect(original).toHaveBeenCalledWith({ a: 1 }, '', '/x')
    expect(original.mock.contexts[0]).toBe(history)
    const boom = new Error('boom')
    history.replaceState = (() => {
      throw boom
    }) as never
    vi.resetModules()
    ;(await load())({ key: 'psc_pub_b', host: host() })
    expect(() => history.replaceState(null, '', '/y')).toThrow(boom)
    await tick()
  })

  it('does not patch history nor add listeners when disabled, and a later valid call works', async () => {
    const create = await load()
    const add = vi.mocked(window.addEventListener)
    const h = host()
    create({ host: h })
    create({ key: 'wrong', host: h })
    create({ key: 'psc_sec_x', host: h })
    expect(history.pushState).toBe(pristine.push)
    expect(history.replaceState).toBe(pristine.replace)
    expect(add).not.toHaveBeenCalled()
    const client = create({ key: 'psc_pub_a', host: h })
    expect(history.pushState).not.toBe(pristine.push)
    await tick()
    await client.flush()
    expect(views()).toHaveLength(1)
  })

  it('does not cache a disabled client: the same key and host works once the signal is off', async () => {
    const create = await load()
    const h = host()
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true })
    const off = create({ key: 'psc_pub_a', host: h })
    Object.defineProperty(navigator, 'doNotTrack', { value: '0', configurable: true })
    const on = create({ key: 'psc_pub_a', host: h })
    expect(on).not.toBe(off)
    await tick()
    await on.flush()
    expect(views()).toHaveLength(1)
  })

  it.each(['1', 'yes'])('is disabled on a public site with doNotTrack %s', async (value) => {
    Object.defineProperty(navigator, 'doNotTrack', { value, configurable: true })
    ;(await load())({ key: 'psc_pub_a', host: host() })
    expect(history.pushState).toBe(pristine.push)
  })

  it('is disabled on a public site with Global Privacy Control', async () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true })
    ;(await load())({ key: 'psc_pub_a', host: host() })
    Reflect.deleteProperty(navigator, 'globalPrivacyControl')
    expect(history.pushState).toBe(pristine.push)
  })

  it('does not patch history with autoPageViews false but still flushes on exit', async () => {
    const client = (await load())({ key: 'psc_pub_a', host: host(), autoPageViews: false })
    expect(history.pushState).toBe(pristine.push)
    client.track('a_b')
    window.dispatchEvent(new Event('pagehide'))
    expect(events().map((e) => e.name)).toEqual(['session_started', 'a_b'])
    expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBe(true)
  })

  it('records a view still waiting in its timer before flushing on pagehide', async () => {
    ;(await load())({ key: 'psc_pub_a', host: host() })
    window.dispatchEvent(new Event('pagehide'))
    expect(views().map((e) => e.path)).toEqual(['/start'])
    await tick()
    expect(views()).toHaveLength(1)
  })

  it('flushes on visibilitychange to hidden only', async () => {
    ;(await load())({ key: 'psc_pub_a', host: host() })
    await tick()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchMock).not.toHaveBeenCalled()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(views()).toHaveLength(1)
  })

  it('works when reading localStorage throws', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    const client = (await load())({ key: 'psc_pub_a', host: host() })
    await tick()
    await client.flush()
    expect(views()).toHaveLength(1)
  })

  it('counts a view when a page returns from the back/forward cache, even at the same path', async () => {
    ;(await load())({ key: 'psc_pub_a', host: host() })
    await tick()
    const show = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
    show(false)
    await tick()
    expect(views()).toHaveLength(0) // nothing sent yet, nothing new queued
    show(true)
    await tick()
    document.dispatchEvent(new Event('visibilitychange')) // visible again does not count
    window.dispatchEvent(new Event('pagehide'))
    expect(views().map((e) => e.path)).toEqual(['/start', '/start'])
  })

  it('does not count pageshow views with autoPageViews false', async () => {
    ;(await load())({ key: 'psc_pub_a', host: host(), autoPageViews: false })
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await tick()
    window.dispatchEvent(new Event('pagehide'))
    expect(views()).toHaveLength(0)
  })

  describe('a second call with the same key and host but other options', () => {
    const warns = () => vi.spyOn(console, 'warn').mockImplementation(() => {})
    it('warns under debug, returns the first client and prints no values', async () => {
      const warn = warns()
      const create = await load()
      const h = host()
      const first = create({ key: 'psc_pub_a', host: h, site: 'app', appVersion: 'v-secret-1' })
      const second = create({ key: 'psc_pub_a', host: h, site: 'public', appVersion: 'v-secret-2', debug: true })
      expect(second).toBe(first)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|psc_pub_a|t\d+\.example/)
    })

    it('stays silent without debug and when the options are the same', async () => {
      const warn = warns()
      const create = await load()
      const h = host()
      const rp = () => '/x'
      create({ key: 'psc_pub_a', host: h, routePattern: rp, debug: true })
      create({ key: 'psc_pub_a', host: h, routePattern: rp, debug: true })
      create({ key: 'psc_pub_a', host: h, routePattern: () => '/x' })
      expect(warn).not.toHaveBeenCalled()
    })
  })
})
