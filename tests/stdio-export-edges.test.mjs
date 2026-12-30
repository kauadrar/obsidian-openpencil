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
    assert.match(r.text, /INVALID_VALUE.*between 0\.01 and 4/)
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

// The core (0.17.0, and 0.18.0 too) reads .pen but cannot write it, so create_document refuses a new .pen with the
// Product Manager's message and writes no file (spec 35, decisions).
test('create_document on a new .pen refuses with the fixed message and writes no file', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBin(bin, await freePort())
  await s.initialize()
  try {
    const c = await s.tool('create_document', { path: 'design/p.pen' })
    assert.equal(c.isError, true)
    assert.equal(JSON.parse(c.text).error, 'OpenPencil cannot create .pen files yet. Create a .fig file instead.')
    assert.equal(fs.existsSync(path.join(vault, 'design', 'p.pen')), false)
  } finally {
    s.stop()
  }
})

// An empty .fig has nothing to draw, so export_image answers with the core's error, not a blank PNG (spec 35 decisions).
test('export_image on an empty .fig returns the error, not an image', { skip }, async () => {
  const s = await start()
  try {
    const made = await s.tool('create_document', { path: 'design/empty.fig' })
    assert.equal(made.isError, false, made.text)
    const r = await s.tool('export_image', { document_id: 'design/empty.fig' })
    assert.equal(r.isError, true, 'an empty export is a failure, not a success')
    assert.equal(JSON.parse(r.text).code, 'NOTHING_TO_EXPORT')
    assert.equal(r.raw.result.content.some((c) => c.type === 'image'), false)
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
