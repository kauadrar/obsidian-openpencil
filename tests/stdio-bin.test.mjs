// The stdio bridge end to end (spec 34): spawns the built bin over stdio, lists its tools, checks a live-only tool
// refuses cleanly with Obsidian closed, and reads a .fig from disk. Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bin = path.join(root, 'bin/openpencil-mcp.mjs')
const built = fs.existsSync(bin)

/** A minimal .fig for the disk read, built with the core's own document and export. */
async function makeFig(dir) {
  const core = await import(path.join(root, 'node_modules/@open-pencil/core/dist/io/formats/fig/index.js'))
  const { createDocumentGraph } = await import(path.join(root, 'node_modules/@open-pencil/core/dist/index.js'))
  const bytes = await core.exportFigFile(createDocumentGraph('design', 'light'), { documentName: 'Blank' })
  const file = path.join(dir, 'blank.fig')
  fs.writeFileSync(file, Buffer.from(bytes))
  return file
}

function session(args) {
  const p = spawn('node', [bin, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  const waiters = new Map()
  p.stdout.on('data', (d) => {
    buf += d
    for (const line of buf.split('\n')) {
      if (!line.trim()) continue
      try {
        const j = JSON.parse(line)
        if (j.id !== undefined && waiters.has(j.id)) {
          waiters.get(j.id)(j)
          waiters.delete(j.id)
        }
      } catch {
        // not a complete line yet
      }
    }
    buf = buf.slice(buf.lastIndexOf('\n') + 1)
  })
  const call = (id, method, params) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no reply to ${method}`)), 20000)
      waiters.set(id, (j) => {
        clearTimeout(t)
        resolve(j)
      })
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  return { p, call }
}

test('the stdio bin lists tools, refuses live-only calls with Obsidian closed, and reads a .fig from disk', { skip: !built && 'run npm run build:stdio first' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stdio-bin-'))
  const fig = await makeFig(dir)
  assert.ok(fig, 'a blank .fig can be made with the core')
  const s = session(['--port', '39996', '--root', dir])
  try {
    const init = await s.call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    assert.equal(init.result.serverInfo.name, 'openpencil')
    const list = await s.call(2, 'tools/list', {})
    assert.ok(list.result.tools.length > 100, 'tools are listed')
    assert.ok(list.result.tools.some((t) => t.name === 'get_node'))

    const live = await s.call(3, 'tools/call', { name: 'set_selection', arguments: { ids: ['1:2'] } })
    assert.equal(live.result.isError, true)
    assert.match(live.result.content[0].text, /needs Obsidian to be running/)

    const disk = await s.call(4, 'tools/call', { name: 'get_page_tree', arguments: { document_id: path.basename(fig) } })
    assert.notEqual(disk.result.isError, true, disk.result.content?.[0]?.text)
    assert.match(disk.result.content[0].text, /"page"/)
  } finally {
    s.p.kill()
  }
})

test('a live call goes to the endpoint with no Authorization header', { skip: !built && 'run npm run build:stdio first' }, async () => {
  const http = await import('node:http')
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
  await new Promise((r) => srv.listen(39997, '127.0.0.1', r))
  const s = session(['--port', '39997', '--root', os.tmpdir()])
  try {
    await s.call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    const r = await s.call(2, 'tools/call', { name: 'set_selection', arguments: { ids: ['1:2'] } })
    assert.ok(r.result, 'a live call returns the plugin answer')
    assert.ok(seen.length > 0, 'the endpoint was called')
    assert.ok(seen.every((h) => h === null), 'no Authorization header was sent')
  } finally {
    s.p.kill()
    srv.close()
  }
})
