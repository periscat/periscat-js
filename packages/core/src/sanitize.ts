import type { Props } from './types.ts'

const NAME = /^[a-z][a-z0-9_]{0,63}$/
const EMAIL = /[^\s@]@[^\s@]+\.[^\s@]/
const JWT = /eyJ(?:[\w-]*\.[\w-]|[\w-]{200})/

export const isValidName = (name: unknown): name is string => typeof name === 'string' && NAME.test(name)

export function cleanId(id: unknown): string | undefined {
  const s = typeof id === 'number' && isFinite(id) ? String(id) : id
  return typeof s === 'string' && s.trim() !== '' && s.length <= 128 && !s.includes('@') ? s : undefined
}

/** Text kept as a value: cut to `max`, or undefined when it looks like an email address (also `%40`-encoded) or a JWT. */
export function cleanText(v: unknown, max = 200): string | undefined {
  if (typeof v !== 'string') return undefined
  const head = v.slice(0, 1000)
  if (EMAIL.test(head.replace(/%40/gi, '@')) || JWT.test(head)) return undefined
  return head.slice(0, max)
}

export function cleanProps(props: unknown): Props | undefined {
  const out: Props = {}
  let n = 0
  try {
    if (typeof props !== 'object' || !props || Array.isArray(props)) return undefined
    for (const k of Object.keys(props)) {
      if (n === 20) break
      if (!isValidName(k)) continue
      let v: unknown
      try {
        v = (props as Record<string, unknown>)[k]
      } catch {
        continue
      }
      if (typeof v === 'string') {
        v = cleanText(v)
        if (v === undefined) continue
      } else if (typeof v === 'number' ? !isFinite(v) : typeof v !== 'boolean') continue
      out[k] = v as Props[string]
      n++
    }
  } catch {
    return undefined
  }
  return n ? out : undefined
}

export function normalizePath(path: string): string {
  const hashless = String(path).split('#')[0]!
  let end = hashless.length
  for (let i = hashless.indexOf('?'); i >= 0; i = hashless.indexOf('?', i + 1)) {
    // a "?" ending a route parameter (`:lang?`) marks it optional; any other one starts the query
    const segment = hashless.slice(hashless.lastIndexOf('/', i - 1) + 1, i)
    if (/^:\w+$/.test(segment) && (i + 1 === hashless.length || hashless[i + 1] === '/')) continue
    end = i
    break
  }
  const segs = hashless.slice(0, end).split('/').filter(Boolean).map((seg) => {
    const raw = seg.replace(/^(:\w+)\?$/, '$1')
    let d = raw
    try {
      d = decodeURIComponent(raw)
    } catch {}
    return /^\d+$/.test(d) || d.length > 24 || /@|%40/i.test(raw + d) ? ':id' : raw
  })
  return '/' + segs.join('/')
}
