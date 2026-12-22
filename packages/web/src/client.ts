import {
  cleanId,
  cleanProps,
  cleanText,
  isValidName,
  normalizeHost,
  normalizePath,
  pauseLeft,
  sendBatch,
  splitBatches,
  type PeriscatEvent,
  type Props,
  type Transport,
} from '@periscat/core'
import { SDK } from './sdk.ts'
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
export interface PeriscatWeb {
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
export type Client = PeriscatWeb & { flushOnExit(): void; revive(): void }

export const NOOP: Client = {
  identify() {},
  setAccount() {},
  track() {},
  page() {},
  setConsent() {},
  reset() {},
  flush: () => Promise.resolve(),
  flushOnExit() {},
  revive() {},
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
  e: PeriscatEvent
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
  const warn = (msg: string) => o.debug && console.warn(`[periscat] ${msg}`)
  const site: Site = o.site === 'app' ? 'app' : 'public'
  const key = o.key
  if (typeof key !== 'string' || !key.startsWith('psc_pub_')) {
    warn(typeof key === 'string' && key.startsWith('psc_sec_') ? 'secret key in the browser' : 'invalid key')
    return NOOP
  }
  if (site === 'public' && env.privacySignal) {
    warn('privacy signal, disabled')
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
    sdk: SDK,
    gate: {},
  }
  const identity = createIdentity({ site, consent: typeof o.consent === 'boolean' ? o.consent : undefined, ...(env.storage && { storage: env.storage }), uuid: env.uuid, now: env.now })

  let queue: Entry[] = []
  let flight: Entry[] = []
  const exited = new Set<string>() // in-flight ids already sent by flushOnExit
  let cycle: Promise<void> | undefined
  let cancel: (() => void) | undefined
  let userId: string | undefined
  let accountId: string | undefined
  let accountName: string | undefined
  let carrier: { e: PeriscatEvent; n: string } | undefined
  let userEpoch = 0
  let acctEpoch = 0
  let outstanding = 0 // keepalive bytes of exit requests not yet settled
  let lastPath: string | undefined
  let consented = o.consent === true // public site: a stored identifier is in effect
  let withdrawals = 0 // bumped when consent is withdrawn; sends started earlier stop
  let left = false // an exit send went out under a minimum interval and nothing was recorded since

  const pattern = (given?: string): string => {
    let p = given
    if (p === undefined) {
      try {
        p = routePattern?.()
      } catch {}
    }
    return typeof p === 'string' ? normalizePath(p, true) : normalizePath(env.path())
  }

  // the account name rides on the first event that gets the account id; if a withdrawal discards it, it is pending again
  const carry = (e: PeriscatEvent) => {
    if (!accountName) return
    e.accountName = accountName
    carrier = { e, n: accountName }
    accountName = undefined
  }
  const make = (name: string, sessionId: string, path: string, props?: Props): PeriscatEvent => {
    const e: PeriscatEvent = { id: env.uuid(), name, ts: new Date(env.now()).toISOString(), actor: 'user', sessionId, path }
    if (userId) e.userId = userId
    else Object.assign(e, identity.current())
    if (accountId) e.accountId = accountId
    if (accountId) carry(e)
    if (props) e.props = props
    if (appVersion) e.appVersion = appVersion
    return e
  }

  const arm = (ms = DELAY) => {
    cancel ??= env.setTimer(() => {
      cancel = undefined
      void send()
    }, ms)
  }
  const drop = () => {
    queue = []
    flight = []
    exited.clear()
    cancel?.()
    cancel = undefined
  }
  transport.onStop = () => {
    drop()
    warn('stopped: key or server')
  }
  const send = (): Promise<void> => {
    if (cycle) return cycle
    cancel?.()
    cancel = undefined
    if (!queue.length) return Promise.resolve()
    const wait = pauseLeft(transport)
    if (wait) {
      arm(wait)
      return Promise.resolve()
    }
    flight = queue
    queue = []
    const events = flight.map((x) => x.e)
    const started = withdrawals
    const cancelled = () => started !== withdrawals
    const run = async () => {
      try {
        for (const g of splitBatches(events, 200_000, BATCH_MAX)) {
          if (cancelled()) break
          if ((await sendBatch(transport, g, { cancelled })).limited) {
            // a 429: what was not sent waits in the queue, unless consent was withdrawn meanwhile
            if (!cancelled()) queue = flight.filter((x) => !exited.has(x.e.id)).concat(queue).slice(-QUEUE_MAX)
            break
          }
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
      else if (queue.length) arm(pauseLeft(transport) || DELAY)
    }))
  }
  const enqueue = (...events: PeriscatEvent[]) => {
    if (transport.gate.stopped) return
    left = false
    for (const e of events) queue.push({ e, user: userEpoch, acct: acctEpoch })
    if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX)
    if (queue.length >= SEND_AT) void send()
    else arm()
  }
  // consent withdrawn (here or in another tab): everything pending was made under the stored identifier or session
  const withdraw = () => {
    if (!consented) return
    consented = false
    withdrawals++
    if (carrier && [...queue, ...flight].some((x) => x.e === carrier!.e)) accountName = carrier.n
    carrier = undefined
    drop()
  }
  const emit = (name: string, path: string, props?: Props) => {
    if (identity.sync()) withdraw()
    const { sessionId, isNew } = identity.touchSession()
    const out = []
    if (isNew) out.push(make('session_started', sessionId, path))
    out.push(make(name, sessionId, path, props))
    enqueue(...out)
  }

  const reset = () => {
    userId = accountId = accountName = carrier = lastPath = undefined
    userEpoch++
    acctEpoch++
    identity.reset()
  }

  const api: Client = {
    identify(raw) {
      const id = cleanId(raw)
      if (!id) {
        warn('invalid user id')
        if (userId) reset() // never let later events go to the previous person
        return
      }
      if (id === userId) return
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
      if (!id) {
        warn('invalid account id')
        if (accountId) acctEpoch++
        accountId = accountName = carrier = undefined
        return
      }
      if (accountId && accountId !== id) {
        acctEpoch++
        carrier = undefined
      }
      const same = id === accountId
      accountId = id
      const n = cleanProps({ n: name })?.n
      if (name !== undefined || !same) accountName = typeof n === 'string' ? n : undefined
      if (site !== 'app') return
      for (const x of queue) {
        if (x.acct !== acctEpoch || x.e.accountId) continue
        x.e.accountId = id
        carry(x.e)
      }
    },
    track(name, props) {
      if (!isValidName(name) || RESERVED.includes(name)) return
      emit(name, pattern(), cleanProps(props))
    },
    page(given) {
      const path = pattern(given)
      const key = `${env.path()}\n${path}` // the same URL under another pattern is another screen (hash routers, wizards)
      if (key === lastPath) return
      lastPath = key
      emit('page_viewed', path)
    },
    /** A page restored from the back/forward cache is a new view even at the same path. */
    revive() {
      lastPath = undefined
      api.page()
    },
    setConsent(granted) {
      identity.setConsent(!!granted)
      if (site !== 'public') return
      if (granted) consented = true
      else withdraw()
    },
    reset,
    async flush() {
      if (cycle) await cycle
      await send()
    },
    flushOnExit() {
      // pagehide and visibilitychange both fire on unload: under a minimum interval, one batch for the two
      if (left || transport.gate.stopped || pauseLeft(transport, true)) return
      left = !!transport.gate.interval
      const pending = [...flight.filter((x) => !exited.has(x.e.id)), ...queue]
      const enc = new TextEncoder()
      const chosen: { x: Entry; size: number }[] = []
      let bytes = outstanding
      for (const x of pending) {
        const size = enc.encode(JSON.stringify(x.e)).length + 1
        const head = chosen.length % BATCH_MAX ? 0 : ENVELOPE
        // with a minimum interval only one request leaves
        if (bytes + size + head > EXIT_BYTES || (transport.gate.interval && chosen.length === BATCH_MAX)) break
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
