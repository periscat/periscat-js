import type { Props } from './types.ts'

const NAME = /^[a-z][a-z0-9_]{0,63}$/
const EMAIL = /[^\s@]@[^\s@]+\.[^\s@]/
const JWT = /eyJ(?:[\w-]*\.[\w-]|[\w-]{200})/

export const isValidName = (name: unknown): name is string => typeof name === 'string' && NAME.test(name)

export function cleanId(id: unknown): string | undefined {
  const s = typeof id === 'number' && isFinite(id) ? String(id) : id
  return typeof s === 'string' && s.trim() !== '' && s.length <= 128 && !s.includes('@') ? s : undefined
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
        const head = v.slice(0, 1000)
        if (EMAIL.test(head) || JWT.test(head)) continue
        v = head.slice(0, 200)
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
  const segs = String(path).split(/[?#]/)[0]!.split('/').filter(Boolean).map((raw) => {
    let d = raw
    try {
      d = decodeURIComponent(raw)
    } catch {}
    return /^\d+$/.test(d) || d.length > 24 || /@|%40/i.test(raw + d) ? ':id' : raw
  })
  return '/' + segs.join('/')
}
