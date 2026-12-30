// The built stdio bin runs from a plugin-shaped folder with no node_modules (spec 34): this is the layout a user's
// vault has. It copies bin/, data/ and the wasm into a temp folder outside the repo and starts the bin there.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeTempDir, removeTempDir, trackChild } from './support/temp-dir.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const built = fs.existsSync(path.join(repo, 'bin/openpencil-mcp.mjs'))

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true })
  for (const name of fs.readdirSync(src)) {
    const from = path.join(src, name)
    const to = path.join(dst, name)
    if (fs.statSync(from).isDirectory()) copyTree(from, to)
    else fs.copyFileSync(from, to)
  }
}

test('the built bin starts from a copied plugin folder with no node_modules, and lists its tools', { skip: !built && 'run npm run build:stdio first' }, async () => {
  const plugin = makeTempDir('plugin-standalone-')
  copyTree(path.join(repo, 'bin'), path.join(plugin, 'bin'))
  copyTree(path.join(repo, 'data'), path.join(plugin, 'data'))
  assert.equal(fs.existsSync(path.join(plugin, 'node_modules')), false, 'no node_modules beside the bin')

  const p = trackChild(spawn('node', [path.join(plugin, 'bin/openpencil-mcp.mjs'), '--port', '39991'], { cwd: plugin, stdio: ['pipe', 'pipe', 'pipe'] }))
  let stderr = ''
  p.stderr.on('data', (d) => (stderr += d))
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
        // partial line
      }
    }
    buf = buf.slice(buf.lastIndexOf('\n') + 1)
  })
  const call = (id, method, params) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no reply to ${method}: ${stderr.slice(0, 300)}`)), 20000)
      waiters.set(id, (j) => {
        clearTimeout(t)
        resolve(j)
      })
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  try {
    const init = await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    assert.equal(init.result.serverInfo.name, 'openpencil')
    const list = await call(2, 'tools/list', {})
    assert.ok(list.result.tools.length > 100)
    assert.equal(stderr.includes('Cannot find module'), false, stderr.slice(0, 200))
  } finally {
    p.kill()
    removeTempDir(plugin)
  }
})
