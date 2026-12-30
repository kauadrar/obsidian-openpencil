// Shared by the stdio tests: a plugin-shaped vault (<vault>/.obsidian/plugins/openpencil/bin) with the built bin copied
// in, and a session that talks to it over stdin/stdout. The bin derives its vault from its own location, so the vault
// here is the real layout, not a --root flag. Needs `npm run build:stdio` first.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeTempDir, trackChild } from './temp-dir.mjs'

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** A new vault with the built bin under its plugin folder. Returns the vault root and the bin's path. */
export function pluginVault() {
  const vault = makeTempDir('op-vault-')
  const plugin = path.join(vault, '.obsidian', 'plugins', 'openpencil')
  fs.mkdirSync(plugin, { recursive: true })
  fs.cpSync(path.join(repo, 'bin'), path.join(plugin, 'bin'), { recursive: true })
  fs.cpSync(path.join(repo, 'data'), path.join(plugin, 'data'), { recursive: true })
  return { vault, bin: path.join(plugin, 'bin', 'openpencil-mcp.mjs') }
}

/** A port nothing is listening on, so the bin takes the disk path (Obsidian may be open on its default port). */
export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

/** Starts the bin and returns a `call(method, params)` that resolves with the JSON-RPC reply, plus `stop()`. */
export function startBin(bin, port, args = []) {
  const p = trackChild(spawn(process.execPath, [bin, '--port', String(port), ...args], { stdio: ['pipe', 'pipe', 'pipe'] }))
  let buf = ''
  let id = 0
  const waiters = new Map()
  p.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (!line.trim()) continue
      const j = JSON.parse(line)
      if (j.id !== undefined && waiters.has(j.id)) {
        waiters.get(j.id)(j)
        waiters.delete(j.id)
      }
    }
  })
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const reqId = ++id
      const t = setTimeout(() => reject(new Error(`no reply to ${method}`)), 30000)
      waiters.set(reqId, (j) => {
        clearTimeout(t)
        resolve(j)
      })
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params }) + '\n')
    })
  const notify = (method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  const tool = async (name, args) => {
    const r = await call('tools/call', { name, arguments: args })
    return { isError: r.result?.isError === true, text: r.result?.content?.[0]?.text ?? '', raw: r }
  }
  const initialize = async () => {
    const init = await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    notify('notifications/initialized', {})
    return init
  }
  return { call, tool, initialize, stop: () => p.kill() }
}
