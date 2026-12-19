import { afterEach, describe, expect, it, vi } from 'vitest'

const load = async () => (await import('./index.ts')).createAtalvik

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('without a browser', () => {
  it('returns an inert client when there is no window', async () => {
    expect(typeof window).toBe('undefined')
    const client = (await load())({ key: 'atk_pub_test' })
    client.track('a_b')
    client.identify('usr_1')
    await expect(client.flush()).resolves.toBeUndefined()
  })

  it('returns an inert client when fetch or crypto.randomUUID are missing', async () => {
    const win = { fetch: undefined, crypto: {}, document: {}, addEventListener: vi.fn(), history: {} }
    vi.stubGlobal('window', win)
    const client = (await load())({ key: 'atk_pub_test' })
    client.track('a_b')
    await expect(client.flush()).resolves.toBeUndefined()
    expect(win.addEventListener).not.toHaveBeenCalled()
  })
})
