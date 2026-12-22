import { cleanId, type IdMode } from '@periscat/core'

export type Site = 'public' | 'app'
export interface IdentityDeps {
  site: Site
  consent: boolean | undefined // undefined: not known yet
  storage?: Storage
  uuid: () => string
  now: () => number
}
export interface Identity {
  current(): { anonymousId: string; idMode: IdMode }
  touchSession(): { sessionId: string; isNew: boolean }
  /** Compares our stored id with storage before an event: 'withdrawn' when another tab withdrew consent. */
  sync(): 'withdrawn' | undefined
  setConsent(granted: boolean): void
  reset(): void
}

interface Session {
  id: string
  last: number
}

const ANON = 'periscat_anon'
const SESSION = 'periscat_session'
const TIMEOUT = 30 * 60_000
const SKEW = 60_000 // a clock may step back this much without ending the session

export function createIdentity(deps: IdentityDeps): Identity {
  const { site, uuid, now, storage } = deps
  let persist = site === 'app' || deps.consent === true
  let known = site === 'app' || deps.consent !== undefined
  let stored = false
  let anon = ''
  let session: Session | undefined
  let trusted = true // storage copy of the session can be read back as ours
  let someoneElses = false // reset() while nothing was stored: what storage holds is the previous person's

  const read = (key: string): string | null => {
    try {
      return storage?.getItem(key) ?? null
    } catch {
      return null
    }
  }
  const write = (key: string, value: string): boolean => {
    try {
      storage?.setItem(key, value)
    } catch {}
    return read(key) === value
  }
  const saveSession = () => (trusted = write(SESSION, JSON.stringify(session)))
  const active = (s: Session, t: number) => s.last - t <= SKEW && t - s.last < TIMEOUT
  const remove = (key: string) => {
    try {
      storage?.removeItem(key)
    } catch {}
  }
  const readSession = (): Session | undefined => {
    try {
      const s = JSON.parse(read(SESSION) as string)
      if (typeof s?.id === 'string' && cleanId(s.id) && Number.isFinite(s.last)) return s
    } catch {}
  }
  const storedAnon = () => {
    const v = read(ANON)
    return v !== null && cleanId(v) ? v : undefined
  }
  const saveAnon = () => (stored = write(ANON, anon))
  const clear = () => {
    remove(ANON)
    remove(SESSION)
  }

  anon = (persist && storedAnon()) || uuid()
  if (persist) saveAnon()
  else if (known) clear() // at creation only an explicit "no" deletes; unknown leaves storage alone

  return {
    current: () => ({ anonymousId: anon, idMode: stored ? 'stored' : 'memory' }),
    touchSession() {
      const t = now()
      const s = (persist && trusted && readSession()) || session
      const isNew = !s || !active(s, t)
      session = { id: isNew ? uuid() : s.id, last: t }
      if (persist) saveSession()
      return { sessionId: session.id, isNew }
    },
    sync() {
      if (!persist || !stored) return
      let v: string | null
      try {
        v = storage!.getItem(ANON)
      } catch {
        return // unreadable is not the same as missing
      }
      if (v === anon) return
      if (v !== null && cleanId(v)) {
        anon = v // another tab reset or took over: follow it with its session, never write ours back
        session = readSession()
      } else if (v === null && site === 'public') {
        persist = false
        stored = false
        clear()
        anon = uuid()
        session = undefined
        return 'withdrawn'
      } else {
        anon = uuid()
        session = undefined
        remove(SESSION)
        saveAnon()
      }
    },
    setConsent(granted) {
      if (site === 'app' || (granted ? persist : !persist && known)) return
      persist = known = granted
      if (granted) {
        if (someoneElses) remove(SESSION)
        else anon = storedAnon() ?? anon
        saveAnon()
        const other = readSession()
        trusted = true
        someoneElses = false
        if (other && active(other, now())) session = other
        else if (session) saveSession()
      } else {
        clear()
        if (stored) {
          anon = uuid()
          session = undefined
        }
        stored = false
      }
    },
    reset() {
      anon = uuid()
      session = undefined
      trusted = false
      if (persist) {
        remove(SESSION)
        saveAnon()
      } else {
        someoneElses = true
        if (!known) clear() // signing out: the next load must not find it. Deleting is all that happens here
      }
    },
  }
}
