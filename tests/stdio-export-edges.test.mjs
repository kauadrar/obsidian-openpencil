// Spec 35 edge cases on the disk path (Obsidian closed): an oversized scale, a path outside the vault, and .pen files.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

async function start() {
  const port = await freePort()
  const { bin } = pluginVault()
  const s = startBin(bin, port)
  await s.initialize()
  return s
}

test('export_image refuses a scale above the limit with the limit named', { skip }, async () => {
  const s = await start()
  try {
    await s.tool('create_document', { path: 'design/big.fig' })
    await s.tool('create_shape', { document_id: 'design/big.fig', type: 'RECTANGLE', name: 'Box', x: 0, y: 0, width: 100, height: 100 })
    const r = await s.tool('export_image', { document_id: 'design/big.fig', scale: 50 })
    assert.equal(r.isError, true)
    assert.match(r.text, /scale.*<=4/)
  } finally {
    s.stop()
  }
})

test('export_image of a path outside the vault is refused and names the path', { skip }, async () => {
  const s = await start()
  try {
    const r = await s.tool('export_image', { document_id: '../outside.fig' })
    assert.equal(r.isError, true)
    assert.match(r.text, /outside the vault/)
  } finally {
    s.stop()
  }
})

// The core in use (0.17.0, and 0.18.0 too) can read .pen but not write it, so a new .pen is refused with a clear error and
// no file is left behind. Until Product Manager picks a .pen writer (spec 35 open point), this is the behaviour.
test('create_document on a new .pen refuses with a clear message and writes no file', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBin(bin, await freePort())
  await s.initialize()
  try {
    const c = await s.tool('create_document', { path: 'design/p.pen' })
    assert.equal(c.isError, true)
    assert.match(c.text, /cannot write \.pen files/)
    assert.equal(fs.existsSync(path.join(vault, 'design', 'p.pen')), false)
  } finally {
    s.stop()
  }
})
