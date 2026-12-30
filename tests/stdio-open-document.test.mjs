// open_document through the spawned bin (spec 36). With a plugin endpoint answering, the call goes to the plugin as
// open_document and its result comes back. With none answering, the call fails and says Obsidian is not running, so no
// `opened: true` is ever reported for a tab that did not open. Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

/** A stand-in for the plugin's MCP endpoint: a session, then tools/call answered with the app result as text. */
function fakePlugin(port, seen) {
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const msg = JSON.parse(body || '{}')
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'fake-session' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } }))
      }
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202)
        return res.end()
      }
      if (msg.method === 'tools/call') {
        seen.push({ name: msg.params.name, args: msg.params.arguments })
        res.writeHead(200, { 'content-type': 'application/json' })
        const text = JSON.stringify({ path: 'Notes/a.fig', name: 'a.fig', open: true, active: true, dirty: false })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } }))
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
    })
  })
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)))
}

test('open_document with the plugin answering calls the plugin, and succeeds', { skip }, async () => {
  const { vault, bin } = pluginVault()
  fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true })
  const port = await freePort()
  const seen = []
  const srv = await fakePlugin(port, seen)
  const s = startBin(bin, port)
  try {
    await s.initialize()
    const r = await s.tool('open_document', { path: 'Notes/a.fig' })
    assert.equal(r.isError, false, r.text)
    // @open-pencil/mcp 0.19.0 may send list_documents first to resolve the document kind.
    const calls = seen.filter((c) => c.name === 'open_document')
    assert.equal(calls.length, 1, 'one call reached the plugin')
    assert.equal(calls[0].name, 'open_document')
    // The SDK resolves the path to an absolute one on this computer; the plugin strips the vault folder itself.
    assert.ok(path.isAbsolute(calls[0].args.path), 'path sent to the plugin is absolute')
    assert.ok(calls[0].args.path.endsWith(path.join('Notes', 'a.fig')))
    assert.match(r.text, /"opened":\s*true/, 'a live open that succeeded reports opened: true')
  } finally {
    s.stop()
    srv.close()
  }
})

test('open_document with the plugin not answering fails and says Obsidian is not running', { skip }, async () => {
  const { vault, bin } = pluginVault()
  fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'Notes', 'a.fig'), '')
  const s = startBin(bin, await freePort())
  try {
    await s.initialize()
    const r = await s.tool('open_document', { path: 'Notes/a.fig' })
    assert.equal(r.isError, true, 'never reports a tab opened while Obsidian is closed')
    assert.match(r.text, /Obsidian is not running, so no tab was opened/)
    assert.doesNotMatch(r.text, /"opened":\s*true/)
  } finally {
    s.stop()
  }
})

test('open_document with the plugin not answering names a missing file', { skip }, async () => {
  const { bin } = pluginVault()
  const s = startBin(bin, await freePort())
  try {
    await s.initialize()
    const r = await s.tool('open_document', { path: 'missing.fig' })
    assert.equal(r.isError, true)
    assert.match(r.text, /missing\.fig/)
  } finally {
    s.stop()
  }
})
