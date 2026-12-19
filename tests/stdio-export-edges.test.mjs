// Spec 35 edge cases on the disk path (Obsidian closed): an oversized scale, a path outside the vault, and .pen files.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { freePort, pluginVault, repo, startBin } from './support/stdio-vault.mjs'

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

// A new .pen is a blank pen.dev document: it reads back through the stdio bin (the core reads .pen, cannot write it).
test('a new .pen file reads back: get_page_tree answers with its page', { skip }, async () => {
  const s = await start()
  try {
    const c = await s.tool('create_document', { path: 'design/p.pen' })
    assert.equal(c.isError, false, c.text)
    const tree = await s.tool('get_page_tree', { document_id: 'design/p.pen' })
    assert.equal(tree.isError, false, tree.text)
    assert.equal(JSON.parse(tree.text).page, 'Page 1')
  } finally {
    s.stop()
  }
})

// The shipped .pen sample from smoke/fixtures exports to a PNG on the disk path, so .pen export works like .fig.
test('export_image of a shipped .pen sample returns a PNG', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const sample = path.join(repo, 'smoke', 'fixtures', 'pencil_button.pen')
  fs.mkdirSync(path.join(vault, 'design'), { recursive: true })
  fs.copyFileSync(sample, path.join(vault, 'design', 'button.pen'))
  const s = startBin(bin, await freePort())
  await s.initialize()
  try {
    const r = await s.tool('export_image', { document_id: 'design/button.pen' })
    assert.equal(r.isError, false, r.text)
    const block = r.raw.result.content.find((c) => c.type === 'image')
    assert.equal(Buffer.from(block.data, 'base64').subarray(0, 4).toString('hex'), '89504e47')
  } finally {
    s.stop()
  }
})
