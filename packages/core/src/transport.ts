import type { PeriscatEvent, Batch, SendResult } from './types.ts'

/** What the service has answered so far: shared by every send of one client. */
export interface Gate {
  /** The key was rejected (401 or 403): nothing else is sent. */
  stopped?: boolean
  /** After a 429, no request before this time (epoch ms). */
  until?: number
  /** 429 answers in a row, the base of the backoff. */
  strikes?: number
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
  /** Called once, when the key is rejected. */
  onStop?: () => void
}

const DELAYS = [1000, 4000, 16000]
const MAX_PAUSE = 300_000

/** How long a 429 still holds requests back, in ms. */
export const pauseLeft = (t: Transport): number => (t.gate.until ? Math.max(0, t.gate.until - t.now().getTime()) : 0)

// Retry-After (seconds or an HTTP date) plus up to 1 s; without a usable one, exponential backoff with full jitter
function pause(t: Transport, header: string | null) {
  const g = t.gate
  const now = t.now().getTime()
  // answers to requests that left together are one step of the backoff
  if (!pauseLeft(t)) g.strikes = (g.strikes ?? 0) + 1
  const asked = /^\d+$/.test(header ?? '') ? Number(header) * 1000 : Date.parse(header ?? '') - now
  const wait = asked > 0 ? Math.min(asked, MAX_PAUSE) + Math.random() * 1000 : Math.random() * Math.min(MAX_PAUSE, 1000 * 2 ** (g.strikes! - 1))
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
      if (pauseLeft(t)) return limited
      const batch: Batch = { v: 1, sentAt: t.now().toISOString(), sdk: t.sdk, events }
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
        if (res.status >= 200 && res.status < 300) {
          t.gate.strikes = 0
          let data: any
          try {
            data = JSON.parse(await res.text())
          } catch {}
          const ok = Number.isInteger(data?.accepted) && data.accepted >= 0 && Array.isArray(data.rejected)
          return ok ? { accepted: data.accepted, rejected: data.rejected.length, failed: 0 } : { accepted: n, rejected: 0, failed: 0 }
        }
        if (res.status === 429) {
          pause(t, res.headers.get('Retry-After'))
          return limited
        }
        if ((res.status === 401 || res.status === 403) && !t.gate.stopped) {
          t.gate.stopped = true
          t.onStop?.()
        }
        if (res.status < 500 && res.status !== 408) return failed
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
