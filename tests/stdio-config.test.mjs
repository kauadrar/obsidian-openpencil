import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { configuredPort, pluginDirFromBin, vaultFromPluginDir } from '../src/stdio/paths.ts'
import { makeTempDir, removeTempDir } from './support/temp-dir.mjs'

test('the plugin folder and the vault are found from the bin path', () => {
  const bin = 'file:///Users/me/vault/.obsidian/plugins/openpencil-editor/bin/openpencil-mcp.mjs'
  const pluginDir = pluginDirFromBin(bin)
  assert.equal(pluginDir, '/Users/me/vault/.obsidian/plugins/openpencil-editor')
  assert.equal(vaultFromPluginDir(pluginDir), '/Users/me/vault')
})

test('--port wins when valid; otherwise the plugin setting; otherwise 3978', () => {
  const dir = makeTempDir('plugin-')
  const empty = makeTempDir('plugin-empty-')
  try {
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ mcpPort: 4123 }))
    assert.equal(configuredPort('5000', dir), 5000)
    assert.equal(configuredPort(undefined, dir), 4123)
    assert.equal(configuredPort('abc', dir), 4123)
    assert.equal(configuredPort(undefined, empty), 3978)
  } finally {
    removeTempDir(dir)
    removeTempDir(empty)
  }
})
