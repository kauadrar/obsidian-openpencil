import test from 'node:test'
import assert from 'node:assert/strict'
import { buildClientConfig } from '../src/mcp/client-config.ts'

test('the snippet launches the stdio bin with the port and no auth header', () => {
  const text = buildClientConfig({ vaultBase: '/Users/me/vault', pluginDir: '.obsidian/plugins/openpencil-editor', port: 3978 })
  const cfg = JSON.parse(text).mcpServers['openpencil-obsidian']
  assert.equal(cfg.command, 'node')
  assert.deepEqual(cfg.args, ['/Users/me/vault/.obsidian/plugins/openpencil-editor/bin/openpencil-mcp.mjs', '--port', '3978'])
  assert.equal(cfg.type, undefined)
  assert.equal(cfg.headers, undefined)
  assert.doesNotMatch(text, /authorization|bearer|token/i)
})

test('the snippet passes the vault path so the disk fallback finds the design files', () => {
  const text = buildClientConfig({ vaultBase: '/Users/me/vault', pluginDir: 'p', port: 3978, vaultPath: '/Users/me/vault' })
  assert.deepEqual(JSON.parse(text).mcpServers['openpencil-obsidian'].args.slice(-2), ['--vault', '/Users/me/vault'])
})

test('the snippet follows a changed port', () => {
  const text = buildClientConfig({ vaultBase: '', pluginDir: 'p', port: 4000 })
  assert.deepEqual(JSON.parse(text).mcpServers['openpencil-obsidian'].args.slice(1), ['--port', '4000'])
})
