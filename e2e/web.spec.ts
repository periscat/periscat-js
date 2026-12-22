import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const API = `http://127.0.0.1:${process.env.E2E_API_PORT ?? '47832'}`

interface Received {
  batches: { body: string; bytes: number; cookie?: string; referer?: string }[]
  options: number
}
const received = async (request: APIRequestContext) => (await (await request.get(`${API}/received`)).json()) as Received
const eventsOf = (r: Received) => r.batches.flatMap((b) => JSON.parse(b.body).events as any[])
const setMode = (request: APIRequestContext, mode: string) => request.post(`${API}/mode`, { data: { mode } })
const flush = (page: Page) =>
  page.evaluate(() => Promise.all([(window as any).periscat.flush(), (window as any).periscat2?.flush()]))
const open = async (page: Page, query = '') => {
  await page.goto(`/?host=${encodeURIComponent(API)}${query}`)
  await page.waitForFunction(() => (window as any).ready)
}
const names = (r: Received) => eventsOf(r).map((e) => e.name)
const paths = (r: Received) => eventsOf(r).filter((e) => e.name === 'page_viewed').map((e) => e.path)

// a cookie for the receiver's host: a request that carried it would show up in the receiver
test.beforeEach(async ({ request, context }) => {
  await request.post(`${API}/reset`)
  await context.addCookies([{ name: 'sid', value: 'secret', url: API }])
})

const expectCleanRequests = (r: Received) => {
  expect(r.batches.length).toBeGreaterThan(0)
  expect(r.options).toBe(0)
  expect(r.batches.every((b) => b.cookie === undefined)).toBe(true)
}

test('records the first load and every navigation', async ({ page, request }) => {
  await open(page)
  await page.evaluate(() => history.pushState(null, '', '/pushed'))
  await page.waitForTimeout(50)
  await page.evaluate(() => history.replaceState(null, '', '/replaced'))
  await page.waitForTimeout(50)
  await page.goBack()
  await page.waitForTimeout(50)
  await flush(page)
  const r = await received(request)
  expect(names(r).filter((n) => n === 'session_started')).toHaveLength(1)
  expect(paths(r)).toEqual(['/', '/pushed', '/replaced', '/'])
})

test('a hash router counts a view per route with routePattern', async ({ page, request }) => {
  await open(page, '&hash=1')
  await page.evaluate(() => (location.hash = '#/ventas/1'))
  await page.waitForTimeout(50)
  await page.evaluate(() => (location.hash = '#/ventas'))
  await page.waitForTimeout(50)
  await page.goBack()
  await page.waitForTimeout(50)
  await flush(page)
  expect(paths(await received(request))).toEqual(['/', '/ventas/:id', '/ventas', '/ventas/:id'])
})

test('creating the client twice records one view per navigation', async ({ page, request }) => {
  await open(page, '&twice=1')
  await page.evaluate(() => history.pushState(null, '', '/once'))
  await page.waitForTimeout(50)
  await flush(page)
  expect(paths(await received(request))).toEqual(['/', '/once'])
  expect(await page.evaluate(() => (window as any).periscat2 === (window as any).periscat)).toBe(true)
})

test('leaving before the 5 s timer delivers what is pending', async ({ page, request }) => {
  await open(page)
  await page.evaluate(() => (window as any).periscat.track('before_exit'))
  await page.goto('about:blank')
  await expect.poll(async () => names(await received(request))).toEqual(['session_started', 'page_viewed', 'before_exit'])
  expectCleanRequests(await received(request))
})

test('leaving with 150 KB pending delivers the oldest events up to 60 KB', async ({ page, request }) => {
  await setMode(request, 'hang')
  const errors: Error[] = []
  page.on('pageerror', (e) => errors.push(e))
  await open(page)
  await page.evaluate(() => {
    const filler = 'x'.repeat(200)
    const props = Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`p${i}`, filler]))
    for (let i = 0; i < 40; i++) (window as any).periscat.track('bulk_event', { ...props, i })
  })
  await expect.poll(async () => (await received(request)).batches.length).toBeGreaterThan(0)
  expect((await received(request)).options).toBe(0)
  await request.post(`${API}/reset`)
  await setMode(request, 'hang')
  await page.goto('about:blank')
  await expect.poll(async () => (await received(request)).batches.length).toBeGreaterThan(0)
  const r = await received(request)
  const bulk = eventsOf(r).filter((e) => e.name === 'bulk_event')
  const total = r.batches.reduce((a, b) => a + b.bytes, 0)
  expect(total).toBeLessThanOrEqual(60_000)
  expect(bulk.length).toBeGreaterThan(5)
  expect(bulk.length).toBeLessThan(40)
  expect(bulk.map((e) => e.props.i)).toEqual(bulk.map((_, i) => i))
  expectCleanRequests(r)
  expect(errors).toEqual([])
})

for (const mode of ['error', 'drop']) {
  test(`the page keeps working when the receiver answers with ${mode}`, async ({ page, request }) => {
    const errors: Error[] = []
    page.on('pageerror', (e) => errors.push(e))
    await setMode(request, mode)
    await open(page)
    await page.evaluate(() => void (window as any).periscat.flush())
    await expect.poll(async () => (await received(request)).batches.length).toBeGreaterThan(1) // a retry happened
    await page.click('#click')
    await page.click('#click')
    await expect(page.locator('#count')).toHaveText('2')
    await page.evaluate(() => (window as any).periscat.track('after_failure'))
    expect(errors).toEqual([])
  })
}

// the page sets referrer policy unsafe-url and its URL has query parameters, so any Referer would carry them
test('sends no Referer even when the page policy is unsafe-url', async ({ page, request }) => {
  await open(page, '&utm_source=mail&token=secret-value')
  await flush(page)
  const r = await received(request)
  expect(await page.evaluate(() => document.referrer === '' && location.search.includes('token='))).toBe(true)
  expect(r.batches.length).toBeGreaterThan(0)
  expect(r.batches.map((b) => b.referer)).toEqual(r.batches.map(() => undefined))
})

test('sends no preflight request and no cookie', async ({ page, request }) => {
  const methods: string[] = []
  page.on('request', (req) => methods.push(req.method()))
  await open(page)
  await flush(page)
  const r = await received(request)
  expectCleanRequests(r)
  expect(methods).not.toContain('OPTIONS')
})
