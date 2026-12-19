// Spec 35 edge cases on the disk path (Obsidian closed): an oversized scale, a path outside the vault, and .pen files.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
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

// Known gap: create_document writes .fig bytes for any extension (src/stdio/router.ts, blankDocument), so a new .pen
// cannot be read back. Spec 35 requires .pen to match .fig. Open until Product Manager decides how new .pen starts.
test('export_image on a new .pen file returns a PNG', { skip, todo: 'create_document writes .fig bytes for .pen paths' }, async () => {
  const s = await start()
  try {
    await s.tool('create_document', { path: 'design/p.pen' })
    await s.tool('create_shape', { document_id: 'design/p.pen', type: 'RECTANGLE', name: 'Box', x: 0, y: 0, width: 50, height: 40 })
    const r = await s.tool('export_image', { document_id: 'design/p.pen' })
    assert.equal(r.isError, false, r.text)
  } finally {
    s.stop()
  }
})
