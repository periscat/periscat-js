// Two local origins: the page (PAGE_PORT) and the event receiver (API_PORT).
// They are different origins on purpose, so the browser applies real CORS rules.
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const PAGE_PORT = Number(process.env.E2E_PAGE_PORT ?? 47831)
const API_PORT = Number(process.env.E2E_API_PORT ?? 47832)
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

type Mode = 'ok' | 'error' | 'drop' | 'hang'
const state = { mode: 'ok' as Mode, batches: [] as { body: string; bytes: number; cookie: string | undefined; referer: string | undefined }[], options: 0 }
const sockets = new Set<Socket>()

const text = (res: ServerResponse, status: number, body: string | Buffer, type: string, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'Content-Type': type, ...headers })
  res.end(body)
}
const read = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(Buffer.concat(chunks)))
  })

const page = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  if (path === '/periscat.js') return text(res, 200, readFileSync(here('../packages/web/dist/index.js')), 'text/javascript')
  text(res, 200, readFileSync(here('./page.html')), 'text/html')
})

const api = createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*' }
  const path = (req.url ?? '/').split('?')[0]
  if (req.method === 'OPTIONS') {
    state.options++
    return text(res, 204, '', 'text/plain', { ...cors, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' })
  }
  if (path === '/v1/events' && req.method === 'POST') {
    const buf = await read(req)
    state.batches.push({ body: buf.toString('utf8'), bytes: buf.length, cookie: req.headers.cookie, referer: req.headers.referer })
    if (state.mode === 'drop') return void req.socket.destroy()
    if (state.mode === 'hang') return
    if (state.mode === 'error') return text(res, 500, '{}', 'application/json', cors)
    const events = (JSON.parse(buf.toString('utf8')).events ?? []).length
    return text(res, 200, JSON.stringify({ accepted: events, rejected: [] }), 'application/json', cors)
  }
  if (path === '/received') return text(res, 200, JSON.stringify({ batches: state.batches, options: state.options }), 'application/json')
  if (path === '/mode' && req.method === 'POST') {
    state.mode = JSON.parse((await read(req)).toString('utf8')).mode
    return text(res, 200, '{}', 'application/json')
  }
  if (path === '/reset' && req.method === 'POST') {
    state.mode = 'ok'
    state.batches = []
    state.options = 0
    return text(res, 200, '{}', 'application/json')
  }
  text(res, 404, '{}', 'application/json')
})

const servers: Server[] = [page, api]
for (const s of servers) s.on('connection', (c) => (sockets.add(c), c.on('close', () => sockets.delete(c))))
page.listen(PAGE_PORT, '127.0.0.1')
api.listen(API_PORT, '127.0.0.1')

const stop = () => {
  sockets.forEach((s) => s.destroy())
  servers.forEach((s) => s.close())
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
