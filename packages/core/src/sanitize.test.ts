import { expect, test } from 'vitest'
import { cleanId, cleanProps, isValidName, normalizePath } from './sanitize.ts'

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
