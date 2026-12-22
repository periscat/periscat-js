// Runs the built @periscat/node (ESM and CJS) against a local server. CI runs it on Node 20, the oldest supported.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const dist = fileURLToPath(new URL('../packages/node/dist/', import.meta.url))
const esm = await import(pathToFileURL(dist + 'index.js').href)
const cjs = createRequire(import.meta.url)(dist + 'index.cjs')

const requests = []
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const body = JSON.parse(raw)
    requests.push({ url: req.url, auth: req.headers.authorization, body })
    res.writeHead(202, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ accepted: body.events.length, rejected: [] }))
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const host = `http://127.0.0.1:${server.address().port}`

try {
  for (const [label, lib] of [['esm', esm], ['cjs', cjs]]) {
    requests.length = 0
    const periscat = lib.createPeriscat({ key: 'psc_sec_smoke', host })
    periscat.track({ name: 'smoke_checked', userId: 'usr_1', props: { runtime: process.version } })
    assert.deepEqual(await periscat.flush(), { accepted: 1, rejected: 0, failed: 0 }, label)
    assert.equal(requests.length, 1, label)
    assert.equal(requests[0].url, '/v1/events', label)
    assert.equal(requests[0].auth, 'Bearer psc_sec_smoke', label)
    assert.equal(requests[0].body.events[0].name, 'smoke_checked', label)
  }
  console.log(`smoke-node: ok on ${process.version}`)
} finally {
  server.closeAllConnections()
  server.close()
}
