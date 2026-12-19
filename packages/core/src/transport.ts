import type { AtalvikEvent, Batch, SendResult } from './types.ts'

export interface Transport {
  url: string
  key: string
  mode: 'public' | 'secret'
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
  now: () => Date
  timeoutMs: number
}

const DELAYS = [1000, 4000, 16000]

export async function sendBatch(
  t: Transport,
  events: AtalvikEvent[],
  opts: { keepalive?: boolean; retries?: number; cancelled?: () => boolean } = {},
): Promise<SendResult> {
  const n = events.length
  const failed = { accepted: 0, rejected: 0, failed: n }
  if (!n) return { accepted: 0, rejected: 0, failed: 0 }
  const { fetch } = t
  const pub = t.mode === 'public'
  const retries = opts.retries ?? 3
  try {
    for (let i = 0; i <= retries; i++) {
      if (i) await t.sleep(DELAYS[Math.min(i, DELAYS.length) - 1]!)
      if (opts.cancelled?.()) return failed
      const batch: Batch = { v: 1, sentAt: t.now().toISOString(), events }
      if (pub) batch.key = t.key
      const body = JSON.stringify(batch)
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), t.timeoutMs)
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
          let data: any
          try {
            data = JSON.parse(await res.text())
          } catch {}
          const ok = Number.isInteger(data?.accepted) && data.accepted >= 0 && Array.isArray(data.rejected)
          return ok ? { accepted: data.accepted, rejected: data.rejected.length, failed: 0 } : { accepted: n, rejected: 0, failed: 0 }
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
