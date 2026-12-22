import type { PeriscatEvent, Batch, SendResult } from './types.ts'

/** What the service has answered so far: shared by every send of one client. */
export interface Gate {
  /** The key was rejected (401 or 403) or the server said to stop: nothing else is sent. */
  stopped?: boolean
  /** After a 429, no request before this time (epoch ms). */
  until?: number
  /** 429 answers in a row, the base of the backoff. */
  strikes?: number
  /** Minimum ms between requests, asked by the server. */
  interval?: number
  /** When the last request left (epoch ms). */
  last?: number
}

/** `limited`: not sent because of a 429; the caller keeps the events. */
export type Outcome = SendResult & { limited?: boolean }

export interface Transport {
  url: string
  key: string
  mode: 'public' | 'secret'
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
  now: () => Date
  timeoutMs: number
  /** One fixed wait before every retry; without it, 1, 4 and 16 s. */
  waitMs?: number
  /** Which SDK and version sends: part of every request. */
  sdk: { name: string; version: string }
  gate: Gate
  /** Called once, when the client is stopped. */
  onStop?: () => void
}

const DELAYS = [1000, 4000, 16000]
const MAX_PAUSE = 300_000

/** How long requests are still held back (429 or minimum interval), in ms. The exit send of a page skips the interval. */
export function pauseLeft(t: Transport, exit?: boolean): number {
  const g = t.gate
  if (!g.until && !g.interval) return 0
  const now = t.now().getTime()
  // a clock set back must not stretch a wait (nor overflow setTimeout): what is stored is pulled back with it
  g.until = Math.min(g.until ?? 0, now + MAX_PAUSE + 5000)
  g.last = Math.min(g.last!, now)
  return Math.max(0, g.until - now, !exit && g.interval ? g.last + g.interval - now : 0)
}

// Retry-After (seconds or an HTTP date) plus up to 1 s; without a usable one, exponential backoff with full jitter,
// in the browser on top of its 5 s cadence: a 429 must never make it send sooner than usual
function pause(t: Transport, header: string | null) {
  const g = t.gate
  const now = t.now().getTime()
  // answers to requests that left together are one step of the backoff
  if (!(g.until! > now)) g.strikes = (g.strikes ?? 0) + 1
  const asked = /^\d+$/.test(header ?? '') ? Number(header) * 1000 : Date.parse(header ?? '') - now
  const wait = asked > 0 ? Math.min(asked, MAX_PAUSE) + Math.random() * 1000 : (t.mode === 'public' ? 5000 : 0) + Math.random() * Math.min(MAX_PAUSE, 1000 * 2 ** (g.strikes! - 1))
  g.until = Math.max(g.until ?? 0, now + wait)
}

export async function sendBatch(
  t: Transport,
  events: PeriscatEvent[],
  opts: { keepalive?: boolean; retries?: number; cancelled?: () => boolean; budgetMs?: number } = {},
): Promise<Outcome> {
  const n = events.length
  const failed = { accepted: 0, rejected: 0, failed: n }
  if (!n) return { accepted: 0, rejected: 0, failed: 0 }
  const limited = { accepted: 0, rejected: 0, failed: 0, limited: true }
  const { fetch } = t
  const pub = t.mode === 'public'
  const retries = opts.retries ?? 3
  // budgetMs: all attempts and waits together; each attempt gets what is left, up to timeoutMs
  const start = Date.now()
  const left = () => (opts.budgetMs === undefined ? Infinity : opts.budgetMs - (Date.now() - start))
  try {
    for (let i = 0; i <= retries; i++) {
      if (i) {
        const wait = Math.random() * (t.waitMs ?? DELAYS[Math.min(i, DELAYS.length) - 1]!)
        if (left() <= wait) break
        await t.sleep(wait)
      }
      if (t.gate.stopped || opts.cancelled?.()) return failed
      if (pauseLeft(t, opts.keepalive)) return limited // keepalive: the exit send
      const at = t.now()
      t.gate.last = at.getTime()
      const batch: Batch = { v: 1, sentAt: at.toISOString(), sdk: t.sdk, events }
      if (pub) batch.key = t.key
      const body = JSON.stringify(batch)
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), Math.max(1, Math.min(t.timeoutMs, left())))
      try {
        const res = await fetch(t.url, {
          method: 'POST',
          headers: pub
            ? { 'Content-Type': 'text/plain' }
            : { 'Content-Type': 'application/json', Authorization: `Bearer ${t.key}` },
          body,
          ...(pub ? { credentials: 'omit' as const, referrerPolicy: 'no-referrer' as const } : {}),
          signal: ctl.signal,
          ...(opts.keepalive ? { keepalive: true } : {}),
        })
        let data: any
        try {
          data = JSON.parse(await res.text())
        } catch {}
        // `control` may come with any status
        const { stop, minIntervalSeconds: seconds } = data?.control ?? {}
        if (Number.isFinite(seconds)) t.gate.interval = Math.min(3600, Math.max(5, seconds)) * 1000
        if (!t.gate.stopped && (stop === true || res.status === 401 || res.status === 403)) {
          t.gate.stopped = true
          try {
            t.onStop?.() // must not turn an answer into a network error
          } catch {}
        }
        if (res.status >= 200 && res.status < 300) {
          t.gate.strikes = 0
          const ok = Number.isInteger(data?.accepted) && data.accepted >= 0 && Array.isArray(data.rejected)
          return ok ? { accepted: data.accepted, rejected: data.rejected.length, failed: 0 } : { accepted: n, rejected: 0, failed: 0 }
        }
        if (res.status === 429) {
          pause(t, res.headers.get('Retry-After'))
          return t.gate.stopped ? failed : limited
        }
        if (t.gate.stopped || (res.status < 500 && res.status !== 408)) return failed
      } catch {
        // network error or timeout: retry
      } finally {
        clearTimeout(timer)
        ctl.abort() // frees the connection; a 2xx body has been read by now
      }
    }
  } catch {
    // serialization or sleep failure
  }
  return failed
}
