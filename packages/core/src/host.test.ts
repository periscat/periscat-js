import { describe, expect, it } from 'vitest'
import { normalizeHost } from './host.ts'

describe('normalizeHost', () => {
  it('defaults to the hosted endpoint', () => {
    expect(normalizeHost(undefined)).toBe('https://in.periscat.com')
    expect(normalizeHost(42)).toBe('https://in.periscat.com')
  })
  it('removes trailing slashes only', () => {
    expect(normalizeHost('https://x.test///')).toBe('https://x.test')
    expect(normalizeHost('https://x.test/base/')).toBe('https://x.test/base')
    expect(normalizeHost('https://x.test')).toBe('https://x.test')
  })
})
