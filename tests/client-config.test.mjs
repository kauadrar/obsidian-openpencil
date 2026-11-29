import test from 'node:test'
import assert from 'node:assert/strict'
import { buildClientConfig } from '../src/mcp/client-config.ts'

const pluginDir = '/Users/me/vault/.obsidian/plugins/openpencil-editor'

test('the snippet launches the bin from the plugin folder, with no auth header and no vault argument', () => {
  const text = buildClientConfig({ pluginDir })
  const cfg = JSON.parse(text).mcpServers['openpencil-obsidian']
  assert.equal(cfg.command, 'node')
  assert.deepEqual(cfg.args, [`${pluginDir}/bin/openpencil-mcp.mjs`])
  assert.equal(cfg.headers, undefined)
  assert.equal(cfg.type, undefined)
  assert.doesNotMatch(text, /authorization|bearer|token|--vault/i)
})

test('an explicit port is passed as --port; without one the plugin setting applies', () => {
  assert.deepEqual(JSON.parse(buildClientConfig({ pluginDir, port: 4000 })).mcpServers['openpencil-obsidian'].args.slice(1), ['--port', '4000'])
  assert.equal(JSON.parse(buildClientConfig({ pluginDir })).mcpServers['openpencil-obsidian'].args.includes('--port'), false)
})
