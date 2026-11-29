// The stdio bridge end to end (spec 34): spawns the built bin over stdio from a plugin-shaped vault, lists its tools,
// refuses a live-only call when no plugin answers, reads a .fig from disk, and sends a live call with no auth header.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

/** A blank .fig on disk, made with the core's own export, at the vault root. */
async function blankFig(vault, repo) {
  const core = await import(path.join(repo, 'node_modules/@open-pencil/core/dist/io/formats/fig/index.js'))
  const { createDocumentGraph } = await import(path.join(repo, 'node_modules/@open-pencil/core/dist/index.js'))
  const bytes = await core.exportFigFile(createDocumentGraph('design', 'light'), { documentName: 'Blank' })
  const file = path.join(vault, 'blank.fig')
  fs.writeFileSync(file, Buffer.from(bytes))
  return 'blank.fig'
}

test('the stdio bin lists tools, refuses live-only calls with no plugin, and reads a .fig from disk', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const doc = await blankFig(vault, path.resolve(import.meta.dirname, '..'))
  const s = startBin(bin, await freePort())
  try {
    const init = await s.initialize()
    assert.equal(init.result.serverInfo.name, 'openpencil')
    const list = await s.call('tools/list', {})
    assert.ok(list.result.tools.length > 100, 'tools are listed')
    assert.ok(list.result.tools.some((t) => t.name === 'get_node'))

    const live = await s.tool('set_selection', { ids: ['1:2'] })
    assert.equal(live.isError, true)
    assert.match(live.text, /needs Obsidian to be running/)

    const disk = await s.tool('get_page_tree', { document_id: doc })
    assert.equal(disk.isError, false, disk.text)
    assert.match(disk.text, /"page"/)
  } finally {
    s.stop()
  }
})

test('a live call goes to the endpoint with no Authorization header', { skip }, async () => {
  const seen = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push(req.headers.authorization ?? null)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'LIVE' }] } }))
    })
  })
  const port = await freePort()
  await new Promise((r) => srv.listen(port, '127.0.0.1', r))
  const { bin } = pluginVault()
  const s = startBin(bin, port)
  try {
    await s.initialize()
    const r = await s.call('tools/call', { name: 'set_selection', arguments: { ids: ['1:2'] } })
    assert.ok(r.result, 'a live call returns the plugin answer')
    assert.ok(seen.length > 0, 'the endpoint was called')
    assert.ok(seen.every((h) => h === null), 'no Authorization header was sent')
  } finally {
    s.stop()
    srv.close()
  }
})
