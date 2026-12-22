import { normalizeHost } from '@periscat/core'
import { createClient, isDisabled, NOOP, type PeriscatWeb, type Client, type ClientEnv, type WebOptions } from './client.ts'

export type { Props } from '@periscat/core'
export type { PeriscatWeb, WebOptions }

const instances = new Map<string, { client: Client; options: WebOptions }>()
const SETTINGS = ['site', 'consent', 'appVersion', 'autoPageViews', 'routePattern'] as const

function readStorage(w: Window): Storage | undefined {
  try {
    return w.localStorage ?? undefined
  } catch {
    return undefined
  }
}

function privacySignal(n: Navigator & { globalPrivacyControl?: boolean }): boolean {
  return n.doNotTrack === '1' || n.doNotTrack === 'yes' || n.globalPrivacyControl === true
}

function browserEnv(w: Window): ClientEnv | undefined {
  const storage = readStorage(w)
  const c = w.crypto
  if (typeof w.fetch !== 'function' || typeof c?.randomUUID !== 'function') return undefined
  return {
    fetch: (input, init) => w.fetch(input, init),
    ...(storage && { storage }),
    uuid: () => c.randomUUID(),
    now: () => Date.now(),
    path: () => w.location.pathname,
    privacySignal: privacySignal(w.navigator),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return () => clearTimeout(t)
    },
  }
}

export function createPeriscat(options: WebOptions): PeriscatWeb {
  try {
    const w = typeof window === 'undefined' ? undefined : window
    const env = w && browserEnv(w)
    if (!w || !env) return NOOP
    const id = `${options?.key}|${normalizeHost(options?.host)}`
    const known = instances.get(id)
    if (known) {
      if (options.debug === true && SETTINGS.some((k) => (k === 'site' ? known.options.site === 'app' !== (options.site === 'app') : known.options[k] !== options[k])))
        console.warn('[periscat] createPeriscat was called again with the same key and host but other options; the first client is kept and the new options are ignored')
      return known.client
    }
    const client = createClient(options, env)
    if (isDisabled(client)) return client
    instances.set(id, { client, options: { ...options } })
    watch(w, client, options.autoPageViews !== false)
    return client
  } catch {
    return NOOP
  }
}

function watch(w: Window, client: Client, views: boolean) {
  const waiting = new Set<() => void>()
  const view = () => {
    const t = setTimeout(run, 0) // routers update their state after pushState returns
    function run() {
      clearTimeout(t)
      waiting.delete(run)
      client.page()
    }
    waiting.add(run)
  }
  const leave = () => {
    waiting.forEach((run) => run())
    client.flushOnExit()
  }
  w.addEventListener('pagehide', leave)
  w.document.addEventListener('visibilitychange', () => w.document.visibilityState === 'hidden' && leave())
  if (!views) return
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = w.history[name]
    w.history[name] = function (this: History, ...args: Parameters<History[typeof name]>) {
      const result = original.apply(this, args)
      try {
        view()
      } catch {}
      return result
    }
  }
  w.addEventListener('popstate', view)
  w.addEventListener('pageshow', (e) => (e as PageTransitionEvent).persisted && client.revive())
  view()
}
