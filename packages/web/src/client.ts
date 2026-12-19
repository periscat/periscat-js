import {
  cleanId,
  cleanProps,
  cleanText,
  isValidName,
  normalizeHost,
  normalizePath,
  sendBatch,
  splitBatches,
  type AtalvikEvent,
  type Props,
  type Transport,
} from '@atalvik/core'
import { createIdentity, type Site } from './identity.ts'

export interface WebOptions {
  key?: string | undefined
  site?: Site
  appVersion?: string | undefined
  host?: string | undefined
  consent?: boolean
  debug?: boolean
  autoPageViews?: boolean
  routePattern?: () => string | undefined
}
export interface AtalvikWeb {
  identify(userId: string): void
  setAccount(accountId: string, accountName?: string): void
  track(name: string, props?: Props): void
  page(pattern?: string): void
  setConsent(granted: boolean): void
  reset(): void
  flush(): Promise<void>
}
export interface ClientEnv {
  fetch: typeof fetch
  storage?: Storage
  uuid: () => string
  now: () => number
  path: () => string
  privacySignal: boolean
  sleep: (ms: number) => Promise<void>
  setTimer: (fn: () => void, ms: number) => () => void
}
export type Client = AtalvikWeb & { flushOnExit(): void }

export const NOOP: Client = {
  identify() {},
  setAccount() {},
  track() {},
  page() {},
  setConsent() {},
  reset() {},
  flush: () => Promise.resolve(),
  flushOnExit() {},
}
const RESERVED = ['page_viewed', 'session_started']
const QUEUE_MAX = 200
const SEND_AT = 20
const DELAY = 5000
const EXIT_BYTES = 60_000
const ENVELOPE = 512
const BATCH_MAX = 50

// user/acct: epochs (bumped by reset / account change) the event was queued in
interface Entry {
  e: AtalvikEvent
  user: number
  acct: number
}

/** True for the inert client returned when the options leave the SDK disabled. */
export const isDisabled = (client: Client): boolean => client === NOOP

export function createClient(options: WebOptions, env: ClientEnv): Client {
  try {
    return build({ ...options }, env)
  } catch {
    return NOOP
  }
}

function build(o: WebOptions, env: ClientEnv): Client {
  const warn = (msg: string) => o.debug && console.warn(`[atalvik] ${msg}`)
  const site: Site = o.site === 'app' ? 'app' : 'public'
  const key = o.key
  if (typeof key !== 'string' || !key.startsWith('atk_pub_')) {
    warn(typeof key === 'string' && key.startsWith('atk_sec_') ? 'secret keys must not be used in the browser' : 'missing or invalid key')
    return NOOP
  }
  if (site === 'public' && env.privacySignal) {
    warn('privacy signal detected, disabled')
    return NOOP
  }
  const appVersion = cleanText(o.appVersion, 64)
  const routePattern = o.routePattern
  const transport: Transport = {
    url: normalizeHost(o.host) + '/v1/events',
    key,
    mode: 'public',
    fetch: env.fetch,
    sleep: env.sleep,
    now: () => new Date(env.now()),
    timeoutMs: 10_000,
  }
  const identity = createIdentity({ site, consent: o.consent === true, ...(env.storage && { storage: env.storage }), uuid: env.uuid, now: env.now })

  let queue: Entry[] = []
  let flight: Entry[] = []
  const exited = new Set<string>() // in-flight ids already sent by flushOnExit
  let cycle: Promise<void> | undefined
  let cancel: (() => void) | undefined
  let userId: string | undefined
  let accountId: string | undefined
  let accountName: string | undefined
  let userEpoch = 0
  let acctEpoch = 0
  let outstanding = 0 // keepalive bytes of exit requests not yet settled
  let lastPath: string | undefined
  let consented = o.consent === true // public site: a stored identifier is in effect
  let withdrawals = 0 // bumped when consent is withdrawn; sends started earlier stop

  const pattern = (given?: string): string => {
    let p = given
    if (p === undefined) {
      try {
        p = routePattern?.()
      } catch {}
    }
    return normalizePath(typeof p === 'string' ? p : env.path())
  }

  const make = (name: string, sessionId: string, path: string, props?: Props): AtalvikEvent => {
    const e: AtalvikEvent = { id: env.uuid(), name, ts: new Date(env.now()).toISOString(), actor: 'user', sessionId, path }
    if (userId) e.userId = userId
    else Object.assign(e, identity.current())
    if (accountId) e.accountId = accountId
    if (accountName) e.accountName = accountName
    accountName = undefined
    if (props) e.props = props
    if (appVersion) e.appVersion = appVersion
    return e
  }

  const arm = () => {
    cancel ??= env.setTimer(() => {
      cancel = undefined
      void send()
    }, DELAY)
  }
  const send = (): Promise<void> => {
    if (cycle) return cycle
    cancel?.()
    cancel = undefined
    if (!queue.length) return Promise.resolve()
    flight = queue
    queue = []
    const events = flight.map((x) => x.e)
    const started = withdrawals
    const cancelled = () => started !== withdrawals
    const run = async () => {
      try {
        for (const g of splitBatches(events, 200_000, BATCH_MAX)) {
          if (cancelled()) break
          await sendBatch(transport, g, { cancelled })
          const done = new Set(g)
          flight = flight.filter((x) => !done.has(x.e))
        }
      } catch {}
    }
    return (cycle = run().then(() => {
      flight = []
      exited.clear()
      cycle = undefined
      if (queue.length >= SEND_AT) void send()
      else if (queue.length) arm()
    }))
  }
  const enqueue = (...events: AtalvikEvent[]) => {
    for (const e of events) queue.push({ e, user: userEpoch, acct: acctEpoch })
    if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX)
    if (queue.length >= SEND_AT) void send()
    else arm()
  }
  const emit = (name: string, path: string, props?: Props) => {
    const { sessionId, isNew } = identity.touchSession()
    const out = []
    if (isNew) out.push(make('session_started', sessionId, path))
    out.push(make(name, sessionId, path, props))
    enqueue(...out)
  }

  const reset = () => {
    userId = accountId = accountName = lastPath = undefined
    userEpoch++
    acctEpoch++
    identity.reset()
  }

  const api: Client = {
    identify(raw) {
      const id = cleanId(raw)
      if (!id || id === userId) return
      if (userId) reset()
      userId = id
      if (site !== 'app') return
      for (const x of queue) {
        if (x.user !== userEpoch || x.e.userId) continue
        x.e.userId = id
        delete x.e.anonymousId
        delete x.e.idMode
      }
    },
    setAccount(raw, name) {
      const id = cleanId(raw)
      if (!id) return
      if (accountId && accountId !== id) acctEpoch++
      const same = id === accountId
      accountId = id
      const n = cleanProps({ n: name })?.n
      if (name !== undefined || !same) accountName = typeof n === 'string' ? n : undefined
      if (site !== 'app') return
      for (const x of queue) if (x.acct === acctEpoch && !x.e.accountId) x.e.accountId = id
    },
    track(name, props) {
      if (!isValidName(name) || RESERVED.includes(name)) return
      emit(name, pattern(), cleanProps(props))
    },
    page(given) {
      const raw = env.path()
      if (raw === lastPath) return
      lastPath = raw
      emit('page_viewed', pattern(given))
    },
    setConsent(granted) {
      identity.setConsent(!!granted)
      if (site !== 'public') return
      if (granted) consented = true
      else if (consented) {
        // everything pending was made under the stored identifier or session: drop it all and stop its retries
        consented = false
        withdrawals++
        queue = []
        flight = []
        exited.clear()
        cancel?.()
        cancel = undefined
      }
    },
    reset,
    async flush() {
      if (cycle) await cycle
      await send()
    },
    flushOnExit() {
      const pending = [...flight.filter((x) => !exited.has(x.e.id)), ...queue]
      const enc = new TextEncoder()
      const chosen: { x: Entry; size: number }[] = []
      let bytes = outstanding
      for (const x of pending) {
        const size = enc.encode(JSON.stringify(x.e)).length + 1
        const head = chosen.length % BATCH_MAX ? 0 : ENVELOPE
        if (bytes + size + head > EXIT_BYTES) break
        bytes += size + head
        chosen.push({ x, size })
      }
      const set = new Set(chosen.map((c) => c.x))
      for (const { x } of chosen) if (flight.includes(x)) exited.add(x.e.id)
      queue = queue.filter((x) => !set.has(x))
      for (let i = 0; i < chosen.length; i += BATCH_MAX) {
        const part = chosen.slice(i, i + BATCH_MAX)
        const cost = ENVELOPE + part.reduce((a, c) => a + c.size, 0)
        outstanding += cost
        void sendBatch(transport, part.map((c) => c.x.e), { keepalive: true, retries: 0 }).then(() => (outstanding -= cost))
      }
    },
  }
  const guarded = (fn: (...a: any[]) => any) => (...a: any[]) => {
    try {
      const r = fn(...a)
      return r instanceof Promise ? r.catch(() => {}) : r
    } catch {
      warn('internal error')
    }
  }
  return Object.fromEntries(Object.entries(api).map(([k, f]) => [k, guarded(f)])) as unknown as Client
}
