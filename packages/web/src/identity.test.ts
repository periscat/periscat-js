import { describe, expect, it, vi } from 'vitest'
import { createIdentity, type IdentityDeps } from './identity.ts'

const MIN = 60_000

function fakeStorage(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init))
  const s = {
    data,
    get length() {
      return data.size
    },
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
  }
  return s
}

function setup(over: Partial<IdentityDeps> = {}) {
  let n = 0
  let t = 1_000_000
  const clock = { t: () => t, set: (v: number) => (t = v) }
  const storage = fakeStorage()
  const deps: IdentityDeps = {
    site: 'public',
    consent: false as boolean | undefined,
    storage,
    uuid: () => `id-${++n}`,
    now: clock.t,
    ...over,
  }
  return { deps, storage, clock, make: (o: Partial<IdentityDeps> = {}) => createIdentity({ ...deps, ...o }) }
}

describe('createIdentity', () => {
  it('public without consent stays in memory and writes nothing', () => {
    const { make, storage } = setup()
    const id = make()
    expect(id.current().idMode).toBe('memory')
    id.touchSession()
    expect(storage.data.size).toBe(0)
  })

  it('public without consent removes leftover periscat keys', () => {
    const { make, storage } = setup()
    storage.setItem('periscat_anon', 'old')
    storage.setItem('periscat_session', '{"id":"s","last":1}')
    storage.setItem('other', 'x')
    make()
    expect([...storage.data.keys()]).toEqual(['other'])
  })

  it.each([
    ['public with consent', { site: 'public' as const, consent: true }],
    ['app', { site: 'app' as const, consent: false }],
  ])('%s is stored and shared across instances', (_n, over) => {
    const { make } = setup(over)
    const a = make()
    expect(a.current().idMode).toBe('stored')
    expect(make().current().anonymousId).toBe(a.current().anonymousId)
  })

  it('setConsent(false) in public clears keys and changes the id', () => {
    const { make, storage } = setup({ consent: true })
    const id = make()
    const sess = id.touchSession().sessionId
    const before = id.current().anonymousId
    id.setConsent(false)
    expect(storage.data.size).toBe(0)
    expect(id.touchSession().sessionId).not.toBe(sess)
    expect(id.current().anonymousId).not.toBe(before)
    expect(id.current().idMode).toBe('memory')
    id.touchSession()
    expect(storage.data.size).toBe(0)
  })

  it('setConsent has no effect in app', () => {
    const { make, storage } = setup({ site: 'app' })
    const id = make()
    const before = id.current().anonymousId
    id.setConsent(false)
    expect(id.current()).toEqual({ anonymousId: before, idMode: 'stored' })
    expect(storage.getItem('periscat_anon')).toBe(before)
  })

  it('setConsent(true) keeps the in-memory id and persists it', () => {
    const { make, storage } = setup()
    const id = make()
    const session = id.touchSession().sessionId
    const anon = id.current().anonymousId
    id.setConsent(true)
    expect(id.current()).toEqual({ anonymousId: anon, idMode: 'stored' })
    expect(storage.getItem('periscat_anon')).toBe(anon)
    expect(JSON.parse(storage.getItem('periscat_session')!).id).toBe(session)
  })

  it('setConsent(true) lets an existing stored id win', () => {
    const { make, storage } = setup()
    const id = make()
    storage.setItem('periscat_anon', 'stored-id')
    id.setConsent(true)
    expect(id.current().anonymousId).toBe('stored-id')
  })

  it.each([
    ['with an event after the reset', true],
    ['with no event after the reset', false],
  ])('public, consent unknown: after reset, setConsent(true) adopts neither the stored id nor the session (%s)', (_n, event) => {
    const { make, storage, clock } = setup({ consent: undefined })
    storage.setItem('periscat_anon', 'previous-person')
    storage.setItem('periscat_session', JSON.stringify({ id: 'previous-session', last: clock.t() }))
    const id = make()
    id.reset()
    const own = id.current().anonymousId
    const session = event ? id.touchSession().sessionId : undefined
    id.setConsent(true)
    expect(id.current()).toEqual({ anonymousId: own, idMode: 'stored' })
    expect(storage.data.get('periscat_anon')).toBe(own)
    const next = id.touchSession()
    expect(next.sessionId).not.toBe('previous-session')
    if (session) expect(next.sessionId).toBe(session)
    expect(make({ consent: true }).touchSession()).toEqual({ sessionId: next.sessionId, isNew: false })
  })

  it('a reset is forgotten once consent is given: a later grant adopts what is stored again', () => {
    const { make, storage } = setup({ consent: undefined })
    const id = make()
    id.reset()
    id.setConsent(true)
    id.setConsent(false)
    storage.setItem('periscat_anon', 'from-another-tab')
    id.setConsent(true)
    expect(id.current().anonymousId).toBe('from-another-tab')
  })

  it('setConsent with the value already in effect does nothing', () => {
    const { make } = setup({ consent: true })
    const id = make()
    const before = id.current().anonymousId
    id.setConsent(true)
    expect(id.current().anonymousId).toBe(before)
    const pub = make({ consent: false })
    const b = pub.current().anonymousId
    pub.setConsent(false)
    expect(pub.current().anonymousId).toBe(b)
  })

  it('keeps the session before 30 minutes and renews at 30', () => {
    const { make, clock } = setup({ consent: true })
    const id = make()
    const first = id.touchSession()
    expect(first.isNew).toBe(true)
    clock.set(clock.t() + 30 * MIN - 1000)
    expect(id.touchSession()).toEqual({ sessionId: first.sessionId, isNew: false })
    clock.set(clock.t() + 30 * MIN)
    const next = id.touchSession()
    expect(next.isNew).toBe(true)
    expect(next.sessionId).not.toBe(first.sessionId)
  })

  it('sessions work the same after a reload when stored', () => {
    const { make, clock } = setup({ consent: true })
    const first = make().touchSession()
    clock.set(clock.t() + 29 * MIN + 59_000)
    expect(make().touchSession()).toEqual({ sessionId: first.sessionId, isNew: false })
    clock.set(clock.t() + 30 * MIN)
    expect(make().touchSession().isNew).toBe(true)
  })

  it('works the same in memory', () => {
    const { make, clock } = setup()
    const id = make()
    const first = id.touchSession()
    clock.set(clock.t() + 29 * MIN + 59_000)
    expect(id.touchSession().sessionId).toBe(first.sessionId)
    clock.set(clock.t() + 30 * MIN)
    expect(id.touchSession().isNew).toBe(true)
  })

  it('two tabs share one session', () => {
    const { make } = setup({ consent: true })
    const a = make()
    const b = make()
    const s = a.touchSession()
    expect(b.touchSession()).toEqual({ sessionId: s.sessionId, isNew: false })
  })

  it('a last in the future starts a new session', () => {
    const { make, storage, clock } = setup({ consent: true })
    storage.setItem('periscat_session', JSON.stringify({ id: 'future', last: clock.t() + 10 * MIN }))
    const s = make().touchSession()
    expect(s.isNew).toBe(true)
    expect(s.sessionId).not.toBe('future')
  })

  it('reset changes anonymousId and sessionId', () => {
    const { make } = setup({ consent: true })
    const id = make()
    const s = id.touchSession().sessionId
    const a = id.current().anonymousId
    id.reset()
    expect(id.current().anonymousId).not.toBe(a)
    expect(id.touchSession().sessionId).not.toBe(s)
    expect(make().current().anonymousId).toBe(id.current().anonymousId)
  })

  it('without storage it works from memory', () => {
    const { deps } = setup({ site: 'app' })
    const { storage: _unused, ...noStorage } = deps
    const id = createIdentity(noStorage)
    expect(id.current().idMode).toBe('memory')
    const s = id.touchSession()
    expect(id.touchSession()).toEqual({ sessionId: s.sessionId, isNew: false })
    expect(() => {
      id.setConsent(true)
      id.reset()
    }).not.toThrow()
  })

  it('getItem that throws does not throw', () => {
    const storage = fakeStorage()
    storage.getItem = () => {
      throw new Error('blocked')
    }
    const { make } = setup({ site: 'app', storage })
    const id = make()
    expect(id.current().idMode).toBe('memory')
    expect(id.touchSession().isNew).toBe(true)
  })

  it('setItem that throws reports memory', () => {
    const storage = fakeStorage()
    storage.setItem = () => {
      throw new Error('full')
    }
    const { make } = setup({ site: 'app', storage })
    const id = make()
    expect(id.current().idMode).toBe('memory')
    expect(() => id.touchSession()).not.toThrow()
  })

  it('setItem that silently drops the write reports memory', () => {
    const storage = fakeStorage()
    storage.setItem = () => {}
    const { make } = setup({ site: 'app', storage })
    expect(make().current().idMode).toBe('memory')
  })

  it('removeItem that throws does not throw', () => {
    const storage = fakeStorage()
    storage.removeItem = () => {
      throw new Error('x')
    }
    const { make } = setup({ storage })
    expect(() => make().setConsent(true)).not.toThrow()
  })

  it.each([
    ['not json', 'oops'],
    ['wrong shape', '{"id":5,"last":"x"}'],
    ['null', 'null'],
    ['id with @', '{"id":"a@b.co","last":1000000}'],
    ['id too long', JSON.stringify({ id: 'x'.repeat(129), last: 1_000_000 })],
    ['empty id', '{"id":"","last":1000000}'],
    ['non finite last', '{"id":"s","last":null}'],
  ])('corrupt session (%s) starts a new one', (_n, raw) => {
    const { make, storage } = setup({ consent: true })
    storage.setItem('periscat_session', raw)
    const s = make().touchSession()
    expect(s.isNew).toBe(true)
    expect(JSON.parse(storage.getItem('periscat_session')!).id).toBe(s.sessionId)
  })

  it.each(['', 'a@b.co', 'x'.repeat(129)])('invalid stored anonymous id %j is replaced', (raw) => {
    const { make, storage } = setup({ consent: true })
    storage.setItem('periscat_anon', raw)
    const id = make()
    expect(id.current().anonymousId).not.toBe(raw)
    expect(storage.getItem('periscat_anon')).toBe(id.current().anonymousId)
  })

  it('a stale stored session with a failing setItem keeps one id across calls', () => {
    const { make, storage, clock } = setup({ consent: true })
    storage.setItem('periscat_session', JSON.stringify({ id: 'old', last: clock.t() - 60 * MIN }))
    storage.setItem = () => {
      throw new Error('full')
    }
    const id = make()
    const a = id.touchSession()
    expect(a.isNew).toBe(true)
    expect(id.touchSession()).toEqual({ sessionId: a.sessionId, isNew: false })
    expect(id.touchSession()).toEqual({ sessionId: a.sessionId, isNew: false })
  })

  it('reset with a failing removeItem still yields a new session', () => {
    const { make, storage } = setup({ consent: true })
    const id = make()
    const s = id.touchSession().sessionId
    storage.removeItem = () => {
      throw new Error('x')
    }
    id.reset()
    expect(id.touchSession().sessionId).not.toBe(s)
  })

  it('tabs share the session again once setItem recovers', () => {
    const { make, storage } = setup({ consent: true })
    const setItem = storage.setItem
    storage.setItem = () => {
      throw new Error('full')
    }
    const a = make()
    const b = make()
    a.touchSession()
    storage.setItem = setItem
    const s = a.touchSession()
    expect(b.touchSession()).toEqual({ sessionId: s.sessionId, isNew: false })
  })

  it('setConsent(true) adopts a valid active stored session', () => {
    const { make, storage, clock } = setup()
    const id = make()
    id.touchSession()
    storage.setItem('periscat_session', JSON.stringify({ id: 'tab-b', last: clock.t() }))
    id.setConsent(true)
    expect(id.touchSession()).toEqual({ sessionId: 'tab-b', isNew: false })
  })

  it.each([
    ['expired', -31 * MIN],
    ['in the future', 5 * MIN],
  ])('setConsent(true) overwrites a stored session that is %s', (_n, delta) => {
    const { make, storage, clock } = setup()
    const id = make()
    const mine = id.touchSession().sessionId
    storage.setItem('periscat_session', JSON.stringify({ id: 'tab-b', last: clock.t() + delta }))
    id.setConsent(true)
    expect(JSON.parse(storage.getItem('periscat_session')!).id).toBe(mine)
  })

  it('a valid stored id with a failing setItem is still stored', () => {
    const { make, storage } = setup({ site: 'app' })
    storage.setItem('periscat_anon', 'kept')
    storage.setItem = () => {
      throw new Error('full')
    }
    expect(make().current()).toEqual({ anonymousId: 'kept', idMode: 'stored' })
  })

  describe('consent not known yet', () => {
    const SPIED = ['getItem', 'setItem', 'removeItem'] as const
    it('public with consent omitted neither reads, writes nor deletes until a reset', () => {
      const { make, storage } = setup({ consent: undefined })
      storage.setItem('periscat_anon', 'old')
      storage.setItem('periscat_session', '{"id":"s","last":1000000}')
      const spies = SPIED.map((k) => vi.spyOn(storage, k))
      const id = make()
      id.touchSession()
      expect(id.current().idMode).toBe('memory')
      expect(id.current().anonymousId).not.toBe('old')
      for (const s of spies) expect(s).not.toHaveBeenCalled()
      expect(storage.data.get('periscat_anon')).toBe('old')
    })

    // sign out is reset() and a redirect: when consent is restored later, it is the next load that hears of it
    it('reset deletes the stored id and session, so the next load does not adopt them', () => {
      const { make, storage, clock } = setup({ consent: undefined })
      storage.setItem('periscat_anon', 'previous-person')
      storage.setItem('periscat_session', JSON.stringify({ id: 'previous-session', last: clock.t() }))
      storage.setItem('other', 'x')
      const spies = SPIED.map((k) => vi.spyOn(storage, k))
      make().reset()
      const [get, set, remove] = spies
      expect(get).not.toHaveBeenCalled()
      expect(set).not.toHaveBeenCalled()
      expect(remove!.mock.calls.map(([key]) => key).sort()).toEqual(['periscat_anon', 'periscat_session'])
      expect([...storage.data.keys()]).toEqual(['other'])

      const next = make()
      next.setConsent(true)
      expect(next.current().anonymousId).not.toBe('previous-person')
      expect(next.touchSession().sessionId).not.toBe('previous-session')
    })

    it('an explicit false still deletes the keys at creation', () => {
      const { make, storage } = setup({ consent: false })
      storage.setItem('periscat_anon', 'old')
      make()
      expect(storage.data.size).toBe(0)
    })

    it('setConsent(false) deletes the keys even when consent was unknown', () => {
      const { make, storage } = setup({ consent: undefined })
      storage.setItem('periscat_anon', 'old')
      storage.setItem('periscat_session', '{"id":"s","last":1000000}')
      const id = make()
      id.setConsent(false)
      expect(storage.data.size).toBe(0)
      expect(id.current().idMode).toBe('memory')
    })

    it('two loads that answer the banner later end up with one id and one session', () => {
      const { make, storage } = setup({ consent: undefined })
      const a = make()
      a.touchSession()
      const b = make()
      b.touchSession()
      expect(storage.data.size).toBe(0)
      a.setConsent(true)
      b.setConsent(true)
      expect(b.current().anonymousId).toBe(a.current().anonymousId)
      expect(b.touchSession().isNew).toBe(false)
      expect(b.touchSession().sessionId).toBe(a.touchSession().sessionId)
      expect(storage.getItem('periscat_anon')).toBe(a.current().anonymousId)
    })
  })

  it('a clock that steps back up to 60 s keeps the session; more starts a new one', () => {
    const { make, clock } = setup({ consent: true })
    const id = make()
    const first = id.touchSession()
    clock.set(clock.t() - 60_000)
    expect(id.touchSession()).toEqual({ sessionId: first.sessionId, isNew: false })
    clock.set(clock.t() - 61_000)
    expect(id.touchSession().isNew).toBe(true)
  })

  describe('other tabs', () => {
    const tabs = (over: Partial<IdentityDeps> = {}) => {
      const s = setup({ consent: true, ...over })
      return { ...s, a: s.make(), b: s.make() }
    }

    it('public: withdrawal in tab A is not undone by tab B', () => {
      const { a, b, storage } = tabs()
      b.touchSession()
      const old = b.current().anonymousId
      a.setConsent(false)
      expect(b.sync()).toBe('withdrawn')
      expect(b.current().idMode).toBe('memory')
      expect(b.current().anonymousId).not.toBe(old)
      b.touchSession()
      expect(storage.data.size).toBe(0)
      expect(b.sync()).toBe(undefined)
    })

    it('app: an id someone cleared is created again, with a new session', () => {
      const { a, b, storage } = tabs({ site: 'app' })
      const s = b.touchSession().sessionId
      const old = b.current().anonymousId
      storage.removeItem('periscat_anon')
      expect(a.sync()).toBe(undefined)
      expect(b.sync()).toBe(undefined)
      expect(b.current().anonymousId).not.toBe(old)
      expect(storage.getItem('periscat_anon')).toBe(b.current().anonymousId)
      expect(b.touchSession().sessionId).not.toBe(s)
    })

    it('reset() in A: B adopts the new id and never writes its old session back', () => {
      const { a, b, make, storage } = tabs({ site: 'app' })
      const s1 = a.touchSession().sessionId
      b.touchSession()
      a.reset()
      expect(storage.getItem('periscat_anon')).toBe(a.current().anonymousId)
      b.sync()
      expect(b.current().anonymousId).toBe(a.current().anonymousId)
      const sb = b.touchSession().sessionId
      expect(sb).not.toBe(s1)
      const reloaded = make()
      reloaded.sync()
      expect(reloaded.current().anonymousId).toBe(a.current().anonymousId)
      expect(reloaded.touchSession().sessionId).not.toBe(s1)
      expect(JSON.parse(storage.getItem('periscat_session')!).id).not.toBe(s1)
    })

    it('a different id is adopted with the stored session', () => {
      const { b, storage, clock } = tabs({ site: 'app' })
      b.touchSession()
      storage.setItem('periscat_anon', 'other')
      storage.setItem('periscat_session', JSON.stringify({ id: 'theirs', last: clock.t() }))
      b.sync()
      expect(b.current().anonymousId).toBe('other')
      expect(b.touchSession()).toEqual({ sessionId: 'theirs', isNew: false })
    })

    it('a storage that can be read but not written is not a withdrawal and does not renew the session', () => {
      const s = setup({ consent: true })
      const b = s.make()
      s.storage.data.clear()
      s.storage.setItem = () => {
        throw new Error('full')
      }
      const c = s.make() // stored stays false: nothing could be written
      const first = c.touchSession().sessionId
      expect(c.sync()).toBe(undefined)
      expect(c.touchSession().sessionId).toBe(first)
      expect(c.touchSession().isNew).toBe(false)
      expect(b.sync()).toBe('withdrawn') // b had stored its id: the clear counts for it
    })

    it('a getItem that throws is not a withdrawal', () => {
      const { b, storage } = tabs()
      const old = b.current().anonymousId
      storage.getItem = () => {
        throw new Error('blocked')
      }
      expect(b.sync()).toBe(undefined)
      expect(b.current().anonymousId).toBe(old)
    })

    it('costs one extra read per check in the normal case', () => {
      const { b, storage } = tabs()
      const get = vi.spyOn(storage, 'getItem')
      b.sync()
      expect(get).toHaveBeenCalledTimes(1)
    })
  })
})
