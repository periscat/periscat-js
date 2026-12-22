import { afterEach, describe, expect, it, vi } from 'vitest'

const load = async () => (await import('./index.ts')).createPeriscat

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('without a browser', () => {
  it('returns an inert client when there is no window', async () => {
    expect(typeof window).toBe('undefined')
    const client = (await load())({ key: 'psc_pub_test' })
    client.track('a_b')
    client.identify('usr_1')
    await expect(client.flush()).resolves.toBeUndefined()
  })

  it.each([
    ['fetch', { fetch: undefined, crypto: { randomUUID: () => 'id' } }],
    ['crypto.randomUUID', { fetch: () => {}, crypto: {} }],
  ])('returns an inert client when %s is missing', async (_n, parts) => {
    const win = {
      ...parts,
      navigator: {},
      location: { pathname: '/' },
      document: { addEventListener: vi.fn() },
      history: { pushState: vi.fn(), replaceState: vi.fn() },
      addEventListener: vi.fn(),
    }
    vi.stubGlobal('window', win)
    const client = (await load())({ key: 'psc_pub_test' })
    client.track('a_b')
    await expect(client.flush()).resolves.toBeUndefined()
    expect(win.addEventListener).not.toHaveBeenCalled()
    expect(win.document.addEventListener).not.toHaveBeenCalled()
  })
})
