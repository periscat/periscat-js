import {
  cleanId,
  cleanProps,
  cleanText,
  isValidName,
  normalizeHost,
  pauseLeft,
  sendBatch,
  splitBatches,
  type Actor,
  type Outcome,
  type PeriscatEvent,
  type Props,
  type SendResult,
  type Transport,
} from '@periscat/core'

export type { Actor, Props, SendResult }

export interface NodeOptions {
  /** Secret key, starts with `psc_sec_`. Without it the client does nothing. */
  key?: string | undefined
  /** Destination host, default `https://in.periscat.com`. */
  host?: string | undefined
  appVersion?: string | undefined
  /** Print warnings to the console. Never includes the key, ids or event data. */
  debug?: boolean
  /** Total time budget of one flush, retry and its wait included, default 2000 ms. */
  timeoutMs?: number
}

export interface ServerEvent {
  name: string
  userId?: string
  accountId?: string
  accountName?: string
  actor?: Actor
  props?: Props
  /** Keep it (and `id`) when retrying so the event is not duplicated. */
  ts?: Date
  id?: string
}

export interface PeriscatNode {
  track(event: ServerEvent): void
  /**
   * Sends what is queued. Never rejects; failed events are dropped and counted in `failed`.
   * While the service asks to wait (a 429 or a minimum interval) the events stay queued and are not counted in any
   * field: they go out with a later flush, and are lost if the process ends or the function is not invoked again.
   */
  flush(): Promise<SendResult>
}

declare const __SDK_VERSION__: string // replaced at build time with the version in package.json

const RESERVED = ['page_viewed', 'session_started']
const QUEUE_MAX = 1000
const BATCH_BYTES = 200_000
const BATCH_EVENTS = 50
const TIMEOUT_MS = 2000
const SHORT_MS = 500 // single attempt while Periscat looks down
const SHORT_WINDOW_MS = 30_000
const RETRY_WAIT_MS = 200
const MAX_TIMER_MS = 2_147_483_647
const NONE: SendResult = { accepted: 0, rejected: 0, failed: 0 }

const read = (obj: object, key: string): unknown => {
  try {
    return (obj as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

export function createPeriscat(options: NodeOptions): PeriscatNode {
  try {
    return build(options)
  } catch {
    return { track() {}, flush: () => Promise.resolve({ ...NONE }) }
  }
}

function build(options: NodeOptions): PeriscatNode {
  const opt = (k: keyof NodeOptions) => (options && typeof options === 'object' ? read(options, k) : undefined)
  const debug = opt('debug') === true
  const warn = (msg: string) => {
    if (!debug) return
    try {
      console.warn(`[periscat] ${msg}`)
    } catch {}
  }
  const key = opt('key')
  if (typeof key !== 'string' || !key.startsWith('psc_sec_')) {
    warn(typeof key === 'string' && key.startsWith('psc_pub_') ? 'public keys must not be used on the server' : 'missing or invalid key')
    return { track() {}, flush: () => Promise.resolve({ ...NONE }) }
  }
  const appVersion = opt('appVersion')
  const version = cleanText(appVersion, 64)
  const timeout = opt('timeoutMs')
  const transport: Transport = {
    url: normalizeHost(opt('host')) + '/v1/events',
    key,
    mode: 'secret',
    sdk: { name: '@periscat/node', version: __SDK_VERSION__ },
    fetch: (input, init) => globalThis.fetch(input, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    waitMs: RETRY_WAIT_MS, // the single retry waits a fixed time
    now: () => new Date(),
    timeoutMs: typeof timeout === 'number' && timeout > 0 ? Math.min(timeout, MAX_TIMER_MS) : TIMEOUT_MS,
    gate: {},
  }

  let queue: PeriscatEvent[] = []
  let shortUntil = 0 // after a full flush with failures, flushes make one short attempt until this time
  let overflowed = false // the overflow warning is printed once per fill
  const inProgress = new Set<Promise<unknown>>()
  let discarded = 0 // queued events dropped when the client was stopped, not yet counted by a flush
  transport.onStop = () => {
    discarded = queue.length
    queue = []
    warn('sending stopped: key rejected or stopped by the server')
  }

  const make = (ev: object): PeriscatEvent | undefined => {
    const name = read(ev, 'name')
    if (!isValidName(name) || RESERVED.includes(name)) return undefined
    let ts = new Date()
    try {
      const given = read(ev, 'ts')
      if (given instanceof Date && !isNaN(given.getTime())) ts = new Date(given.getTime())
    } catch {}
    const given = cleanId(read(ev, 'id'))
    if (!given && read(ev, 'id') !== undefined) warn('invalid id replaced')
    const e: PeriscatEvent = {
      id: given ?? crypto.randomUUID(),
      name,
      ts: ts.toISOString(),
      actor: read(ev, 'actor') === 'system' ? 'system' : 'user',
    }
    const userId = cleanId(read(ev, 'userId'))
    if (userId) e.userId = userId
    else if (read(ev, 'userId') !== undefined) warn('invalid userId ignored')
    const accountId = cleanId(read(ev, 'accountId'))
    if (!accountId && read(ev, 'accountId') !== undefined) warn('invalid accountId ignored')
    if (accountId) {
      e.accountId = accountId
      const accountName = cleanProps({ n: read(ev, 'accountName') })?.n
      if (typeof accountName === 'string') e.accountName = accountName
    }
    const props = cleanProps(read(ev, 'props'))
    if (props) e.props = props
    if (version) e.appVersion = version
    return e
  }

  // splitBatches drops what it cannot measure; if it throws, keep what can be batched
  const plan = (events: PeriscatEvent[]): PeriscatEvent[][] => {
    try {
      return splitBatches(events, BATCH_BYTES, BATCH_EVENTS)
    } catch {
      const ok = events.filter((e) => {
        try {
          splitBatches([e], BATCH_BYTES, BATCH_EVENTS)
          return true
        } catch {
          return false
        }
      })
      try {
        return splitBatches(ok, BATCH_BYTES, BATCH_EVENTS)
      } catch {
        return []
      }
    }
  }

  const deliver = async (events: PeriscatEvent[]): Promise<SendResult> => {
    const batches = plan(events)
    const short = Date.now() < shortUntil
    const budget = short ? Math.min(SHORT_MS, transport.timeoutMs) : transport.timeoutMs
    const t: Transport = { ...transport, timeoutMs: budget }
    const results = await Promise.all(
      batches.map((b) => sendBatch(t, b, { retries: short ? 0 : 1, budgetMs: budget }).catch((): Outcome => ({ accepted: 0, rejected: 0, failed: b.length }))),
    )
    const batched = batches.reduce((n, b) => n + b.length, 0)
    // events that could not be batched were dropped by the planner: they count as failed
    const total: SendResult = { accepted: 0, rejected: 0, failed: events.length - batched + discarded }
    discarded = 0
    for (const r of results) {
      total.accepted += r.accepted
      total.rejected += r.rejected
      total.failed += r.failed
    }
    // held back (429 or minimum interval): those events go back ahead of the newer ones, within the queue limit
    const held = batches.filter((_, i) => results[i]!.limited).flat()
    // unless the client was stopped meanwhile: then they are dropped like the rest of the queue
    if (transport.gate.stopped) total.failed += held.length
    else queue = held.concat(queue).slice(-QUEUE_MAX)
    // a short attempt that fails does not extend the window: a slow service would never get a full one again
    if (total.failed) {
      if (!short) shortUntil = Date.now() + SHORT_WINDOW_MS
    } else if (total.accepted + total.rejected) shortUntil = 0 // not when everything was held back
    if (total.failed) warn(`${total.failed} event(s) could not be delivered and were dropped`)
    return total
  }

  return {
    track(event) {
      try {
        if (transport.gate.stopped) return
        if (!event || typeof event !== 'object') return warn('event ignored')
        const e = make(event)
        if (!e) return warn('event ignored: invalid or reserved name')
        queue.push(e)
        if (queue.length > QUEUE_MAX) {
          queue.splice(0, queue.length - QUEUE_MAX)
          if (!overflowed) warn(`queue full, the oldest events are dropped (limit ${QUEUE_MAX})`)
          overflowed = true
        }
      } catch {
        warn('internal error')
      }
    },
    async flush() {
      try {
        const earlier = [...inProgress]
        let events: PeriscatEvent[] = []
        // while a wait lasts (429 or minimum interval), the events stay queued
        if (!pauseLeft(transport)) {
          events = queue
          queue = []
          overflowed = false
        }
        const own = deliver(events)
        inProgress.add(own)
        try {
          const [result] = await Promise.all([own, ...earlier])
          return result
        } finally {
          inProgress.delete(own)
        }
      } catch {
        return { ...NONE }
      }
    },
  }
}
