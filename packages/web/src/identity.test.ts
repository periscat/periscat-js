import { describe, expect, it } from 'vitest'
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
    consent: false,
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

  it('public without consent removes leftover atalvik keys', () => {
    const { make, storage } = setup()
    storage.setItem('atalvik_anon', 'old')
    storage.setItem('atalvik_session', '{"id":"s","last":1}')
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
    expect(storage.getItem('atalvik_anon')).toBe(before)
  })

  it('setConsent(true) keeps the in-memory id and persists it', () => {
    const { make, storage } = setup()
    const id = make()
    const session = id.touchSession().sessionId
    const anon = id.current().anonymousId
    id.setConsent(true)
    expect(id.current()).toEqual({ anonymousId: anon, idMode: 'stored' })
    expect(storage.getItem('atalvik_anon')).toBe(anon)
    expect(JSON.parse(storage.getItem('atalvik_session')!).id).toBe(session)
  })

  it('setConsent(true) lets an existing stored id win', () => {
    const { make, storage } = setup()
    const id = make()
    storage.setItem('atalvik_anon', 'stored-id')
    id.setConsent(true)
    expect(id.current().anonymousId).toBe('stored-id')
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
    storage.setItem('atalvik_session', JSON.stringify({ id: 'future', last: clock.t() + 10 * MIN }))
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
    storage.setItem('atalvik_session', raw)
    const s = make().touchSession()
    expect(s.isNew).toBe(true)
    expect(JSON.parse(storage.getItem('atalvik_session')!).id).toBe(s.sessionId)
  })

  it.each(['', 'a@b.co', 'x'.repeat(129)])('invalid stored anonymous id %j is replaced', (raw) => {
    const { make, storage } = setup({ consent: true })
    storage.setItem('atalvik_anon', raw)
    const id = make()
    expect(id.current().anonymousId).not.toBe(raw)
    expect(storage.getItem('atalvik_anon')).toBe(id.current().anonymousId)
  })

  it('a stale stored session with a failing setItem keeps one id across calls', () => {
    const { make, storage, clock } = setup({ consent: true })
    storage.setItem('atalvik_session', JSON.stringify({ id: 'old', last: clock.t() - 60 * MIN }))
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
    storage.setItem('atalvik_session', JSON.stringify({ id: 'tab-b', last: clock.t() }))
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
    storage.setItem('atalvik_session', JSON.stringify({ id: 'tab-b', last: clock.t() + delta }))
    id.setConsent(true)
    expect(JSON.parse(storage.getItem('atalvik_session')!).id).toBe(mine)
  })

  it('a valid stored id with a failing setItem is still stored', () => {
    const { make, storage } = setup({ site: 'app' })
    storage.setItem('atalvik_anon', 'kept')
    storage.setItem = () => {
      throw new Error('full')
    }
    expect(make().current()).toEqual({ anonymousId: 'kept', idMode: 'stored' })
  })
})
