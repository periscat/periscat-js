import { expect, test, vi } from 'vitest'
import { cleanId, cleanProps, cleanText, isValidName, normalizePath } from './sanitize.ts'

// The cost of the value checks is bounded by the text they are given, so the test looks at that and not at
// a stopwatch: the longest string any regular expression was asked to test.
function longestTested(run: () => void): number {
  const spy = vi.spyOn(RegExp.prototype, 'test')
  let lengths: number[]
  try {
    run()
  } finally {
    lengths = spy.mock.calls.map(([text]) => String(text).length)
    spy.mockRestore()
  }
  return Math.max(...lengths)
}

test('isValidName', () => {
  expect(isValidName('venta_creada')).toBe(true)
  for (const bad of ['Venta', '1venta', 'venta-creada', '', 'a'.repeat(65), null]) expect(isValidName(bad)).toBe(false)
})
test('cleanId rejects personal or unusable ids', () => {
  expect(cleanId('usr_81')).toBe('usr_81')
  expect(cleanId(81)).toBe('81')
  for (const bad of ['ana@example.com', '', '   ', 'x'.repeat(129), null, {}, NaN]) expect(cleanId(bad)).toBeUndefined()
})
test('cleanProps keeps only safe values', () => {
  expect(cleanProps({ metodo: 'tarjeta', total: 12.5, nuevo: true })).toEqual({ metodo: 'tarjeta', total: 12.5, nuevo: true })
  expect(cleanProps({ a: 'ana@example.com', b: 'eyJhbGciOi.eyJzdWIi.c2ln', c: NaN, d: null, e: {}, 'Mala-Clave': 1 })).toBeUndefined()
  expect(cleanProps({ nota: 'x'.repeat(300) })).toEqual({ nota: 'x'.repeat(200) })
  expect(Object.keys(cleanProps(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`p${i}`, i])))!)).toHaveLength(20)
})
test('cleanProps survives a throwing getter', () => {
  expect(cleanProps({ get a() { throw new Error('x') } })).toBeUndefined()
  expect(cleanProps({ get a() { throw new Error('x') }, b: 1 })).toEqual({ b: 1 })
})
test('cleanProps survives a throwing proxy', () => {
  const p = new Proxy({}, { ownKeys() { throw new Error('x') } })
  expect(cleanProps(p)).toBeUndefined()
  expect(cleanProps(null)).toBeUndefined()
  expect(cleanProps([1, 2])).toBeUndefined()
})
test('normalizePath', () => {
  expect(normalizePath('/ventas/123?email=a@b.c#x')).toBe('/ventas/:id')
  expect(normalizePath('/c/3f2504e0-4f89-41d3-9a0c-0305e82c3301/editar/')).toBe('/c/:id/editar')
  expect(normalizePath('/t/' + 'a'.repeat(25))).toBe('/t/:id')
  expect(normalizePath('/u/ana@example.com')).toBe('/u/:id')
  expect(normalizePath('/u/ana%40example.com')).toBe('/u/:id')
  expect(normalizePath('')).toBe('/')
})

test('cleanId rejects any id containing @', () => {
  for (const bad of ['ana@localhost', '@ana', 'ana@']) expect(cleanId(bad)).toBeUndefined()
})
test('normalizePath keeps short words, replaces long segments, never decodes output', () => {
  expect(normalizePath('/configuracion-general')).toBe('/configuracion-general')
  expect(normalizePath('/t/' + 'a'.repeat(24))).toBe('/t/' + 'a'.repeat(24))
  expect(normalizePath('/t/' + 'a'.repeat(25))).toBe('/t/:id')
  expect(normalizePath('/buscar/x%3Fq=ana%23y')).toBe('/buscar/x%3Fq=ana%23y')
  expect(normalizePath('/f/a%2F123')).toBe('/f/a%2F123')
  expect(normalizePath('/u/ana%40b.co%')).toBe('/u/:id')
})
test('cleanProps value checks are linear and cover the kept text', () => {
  let out: unknown
  expect(longestTested(() => (out = cleanProps({ a: 'a@'.repeat(50000), b: 'x'.repeat(100000) })))).toBe(1000)
  expect(out).toEqual({ a: 'a@'.repeat(100), b: 'x'.repeat(200) })
  expect(cleanProps({ a: 'x'.repeat(198) + 'a@b.co' })).toBeUndefined()
})
test('cleanProps drops JWTs anywhere in the text', () => {
  expect(cleanProps({ a: 'Bearer eyJhbGciOi.eyJzdWIi.c2ln' })).toBeUndefined()
  expect(cleanProps({ a: 'eyJhbGciOi.eyJzdWIi.c2ln\n' })).toBeUndefined()
  expect(cleanProps({ a: 'eyJhbGciOi.eyJ' + 'z'.repeat(2000) + '.sig' })).toBeUndefined()
})
test('cleanProps drops JWTs with a long first block and stays fast', () => {
  const long = 'eyJ' + 'h'.repeat(1200) + '.eyJzdWIi.c2ln'
  expect(cleanProps({ a: long })).toBeUndefined()
  expect(cleanProps({ a: 'x'.repeat(199) + long })).toBeUndefined()
  expect(cleanProps({ a: 'eyJhbGciOi.eyJzdWIi.c2ln' })).toBeUndefined()
  let out: unknown = 'unset'
  expect(longestTested(() => (out = cleanProps({ a: 'eyJ'.repeat(33334) })))).toBe(1000)
  expect(out).toBeUndefined()
})

test('cleanProps drops percent-encoded emails and stays linear', () => {
  expect(cleanProps({ a: 'user%40example.com' })).toBeUndefined()
  expect(cleanProps({ a: 'ask USER%40Example.COM now' })).toBeUndefined()
  expect(cleanProps({ a: '50%40off' })).toEqual({ a: '50%40off' })
  let out: object = {}
  const longest = longestTested(() => (out = cleanProps({ a: '%40'.repeat(200000), b: 'a%40'.repeat(100000) })!))
  expect(longest).toBe(1000) // the values were checked, not only the one-letter keys, and only their first 1000 chars
  expect(Object.keys(out)).toEqual(['a', 'b']) // not emails: kept
})
test('cleanText applies the same filter and cut', () => {
  expect(cleanText('1.2.3', 64)).toBe('1.2.3')
  expect(cleanText('v'.repeat(100), 64)).toBe('v'.repeat(64))
  expect(cleanText('dev@example.com', 64)).toBeUndefined()
  expect(cleanText('dev%40example.com', 64)).toBeUndefined()
  expect(cleanText('eyJhbGciOi.eyJzdWIi.c2ln', 64)).toBeUndefined()
  expect(cleanText(12, 64)).toBeUndefined()
})
test('normalizePath keeps optional route parameters and still cuts a real query', () => {
  expect(normalizePath('/:lang?/users/:id')).toBe('/:lang/users/:id')
  expect(normalizePath('/users/:id/:tab?')).toBe('/users/:id/:tab')
  expect(normalizePath('/:a?/:b?')).toBe('/:a/:b')
  expect(normalizePath('/users/:id?tab=1')).toBe('/users/:id')
  expect(normalizePath('/users/42?x=/y')).toBe('/users/:id')
  expect(normalizePath('/users/:id?#top')).toBe('/users/:id')
  expect(normalizePath('/search?q=ana@example.com')).toBe('/search')
})

test('a supplied pattern keeps long literal segments and masks digits, uuids, emails and long segments with a digit', () => {
  expect(normalizePath('/clientes/organizacion-internacional-de-comercio?q=1#h', true)).toBe('/clientes/organizacion-internacional-de-comercio')
  expect(normalizePath('/a/550e8400-e29b-41d4-a716-446655440000/12/x@y.co/z%40y.co', true)).toBe('/a/:id/:id/:id/:id')
  expect(normalizePath('/a/abcdefghijklmnopqrstuvwx9', true)).toBe('/a/:id')
  expect(normalizePath('/clientes/organizacion-internacional-de-comercio')).toBe('/clientes/:id')
})

test('cleanId rejects an encoded @', () => {
  expect(cleanId('ana%40example.com')).toBeUndefined()
  expect(cleanId('a%40b')).toBeUndefined()
  expect(cleanId('usr_1')).toBe('usr_1')
})
