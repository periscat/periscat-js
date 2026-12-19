import { cleanId, type IdMode } from '@atalvik/core'

export type Site = 'public' | 'app'
export interface IdentityDeps {
  site: Site
  consent: boolean
  storage?: Storage
  uuid: () => string
  now: () => number
}
export interface Identity {
  current(): { anonymousId: string; idMode: IdMode }
  touchSession(): { sessionId: string; isNew: boolean }
  setConsent(granted: boolean): void
  reset(): void
}

interface Session {
  id: string
  last: number
}

const ANON = 'atalvik_anon'
const SESSION = 'atalvik_session'
const TIMEOUT = 30 * 60_000

export function createIdentity(deps: IdentityDeps): Identity {
  const { site, uuid, now, storage } = deps
  let persist = site === 'app' || deps.consent
  let stored = false
  let anon = ''
  let session: Session | undefined
  let trusted = true // storage copy of the session can be read back as ours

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
  const active = (s: Session, t: number) => s.last <= t && t - s.last < TIMEOUT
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
  else clear()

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
    setConsent(granted) {
      if (site === 'app' || granted === persist) return
      persist = granted
      if (granted) {
        anon = storedAnon() ?? anon
        saveAnon()
        const other = readSession()
        trusted = true
        if (other && active(other, now())) session = other
        else if (session) saveSession()
      } else {
        clear()
        stored = false
        anon = uuid()
        session = undefined
      }
    },
    reset() {
      anon = uuid()
      session = undefined
      remove(SESSION)
      trusted = false
      if (persist) saveAnon()
    },
  }
}
