import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createServer } from 'vite'

const root = path.resolve(import.meta.dirname, '..')

function listenOrigin(server) {
  const address = server.httpServer.address()
  assert.equal(typeof address, 'object')
  assert.ok(address)
  const host = address.address.includes(':') ? `[${address.address}]` : address.address
  return `http://${host}:${address.port}`
}

async function withDevServer(fn) {
  const server = await createServer({
    configFile: path.join(root, 'vite.config.js'),
    root,
    server: { port: 0, strictPort: true },
    logLevel: 'silent',
  })
  await server.listen()
  try {
    await fn(server, listenOrigin(server))
  } finally {
    await server.close()
  }
}

function virtualModuleRequest(id) {
  return `/@id/${encodeURI(id)}?import`
}

test('__vite-browser-external does not evaluate request data on the dev server', async () => {
  const marker = path.join(os.tmpdir(), `vite-rce-marker-${process.pid}-${Date.now()}.txt`)
  const markerBody = 'executed-by-dev-server'
  fs.rmSync(marker, { force: true })
  const payload =
    '`);import.meta.glob(\'*.js\',{eager:(globalThis.process.getBuiltinModule(\'fs\').writeFileSync(' +
    JSON.stringify(marker) +
    ',' +
    JSON.stringify(markerBody) +
    '),true)});//'
  try {
    await withDevServer(async (_server, origin) => {
      const response = await fetch(origin + virtualModuleRequest(`__vite-browser-external:${payload}`))
      await response.text()
      assert.equal(
        fs.existsSync(marker),
        false,
        'request suffix was evaluated as JavaScript in the dev server process',
      )
    })
  } finally {
    fs.rmSync(marker, { force: true })
  }
})

test('__vite-optional-peer-dep does not add an outside file to the dev server allow list', async () => {
  const secretPath = path.join(os.tmpdir(), `vite-outside-root-${process.pid}-${Date.now()}.txt`)
  const secret = 'outside-root-file-body'
  assert.equal(secretPath.includes(':'), false)
  fs.writeFileSync(secretPath, secret)
  const peer = '`);import ' + JSON.stringify(secretPath) + ';//'
  const outsideUrl = `/@fs${secretPath}`
  try {
    await withDevServer(async (_server, origin) => {
      const before = await fetch(origin + outsideUrl)
      const beforeBody = await before.text()
      assert.equal(before.status, 403)
      assert.equal(beforeBody.includes(secret), false)

      const injected = await fetch(
        origin + virtualModuleRequest(`__vite-optional-peer-dep:${peer}:`),
      )
      await injected.text()

      const after = await fetch(origin + outsideUrl)
      const afterBody = await after.text()
      assert.equal(after.status, 403)
      assert.equal(afterBody.includes(secret), false)
    })
  } finally {
    fs.rmSync(secretPath, { force: true })
  }
})
