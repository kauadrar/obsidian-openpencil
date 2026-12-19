// Raster and vector export through the spawned stdio bin on the disk path (Obsidian closed), spec 35. The headless
// executor rasterises with the core's CanvasKit renderer. Image replies come back as MCP image content blocks.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

/** The first image block of an export reply: its bytes, MIME type and the PNG size when it is a PNG. */
function imageOf(raw) {
  const block = raw.result.content.find((c) => c.type === 'image')
  assert.ok(block, 'the reply has an image block')
  const data = Buffer.from(block.data, 'base64')
  const isPng = data.subarray(0, 4).toString('hex') === '89504e47'
  return {
    data,
    mimeType: block.mimeType,
    pngWidth: isPng ? data.readUInt32BE(16) : null,
    pngHeight: isPng ? data.readUInt32BE(20) : null,
  }
}

async function startWithRect(docPath) {
  const port = await freePort()
  const { bin } = pluginVault()
  const s = startBin(bin, port)
  await s.initialize()
  const created = await s.tool('create_document', { path: docPath })
  assert.equal(created.isError, false, created.text)
  const rect = await s.tool('create_shape', { document_id: docPath, type: 'RECTANGLE', name: 'Box', x: 10, y: 10, width: 120, height: 80 })
  assert.equal(rect.isError, false, rect.text)
  return s
}

test('export_image on a closed file returns a PNG of the node size', { skip }, async () => {
  const s = await startWithRect('design/one-rect.fig')
  try {
    const r = await s.tool('export_image', { document_id: 'design/one-rect.fig' })
    assert.equal(r.isError, false, r.text)
    const img = imageOf(r.raw)
    assert.equal(img.mimeType, 'image/png')
    assert.equal(img.pngWidth, 120)
    assert.equal(img.pngHeight, 80)
    assert.doesNotMatch(r.text, /not available in this environment/)
  } finally {
    s.stop()
  }
})

test('export_image honours scale on PNG', { skip }, async () => {
  const s = await startWithRect('design/scaled.fig')
  try {
    const r = await s.tool('export_image', { document_id: 'design/scaled.fig', scale: 2 })
    assert.equal(r.isError, false, r.text)
    const img = imageOf(r.raw)
    assert.equal(img.pngWidth, 240)
    assert.equal(img.pngHeight, 160)
  } finally {
    s.stop()
  }
})

test('export_image returns valid JPG and WEBP files', { skip }, async () => {
  const s = await startWithRect('design/formats.fig')
  try {
    const jpg = imageOf((await s.tool('export_image', { document_id: 'design/formats.fig', format: 'JPG' })).raw)
    assert.equal(jpg.mimeType, 'image/jpeg')
    assert.deepEqual([...jpg.data.subarray(0, 3)], [0xff, 0xd8, 0xff], 'JPEG signature')
    const webp = imageOf((await s.tool('export_image', { document_id: 'design/formats.fig', format: 'WEBP' })).raw)
    assert.equal(webp.mimeType, 'image/webp')
    assert.equal(webp.data.subarray(0, 4).toString(), 'RIFF')
    assert.equal(webp.data.subarray(8, 12).toString(), 'WEBP')
  } finally {
    s.stop()
  }
})

test('export_image names an unknown node id and a missing file', { skip }, async () => {
  const s = await startWithRect('design/ids.fig')
  try {
    const bad = await s.tool('export_image', { document_id: 'design/ids.fig', ids: ['1:999'] })
    assert.match(bad.text, /Node \\"1:999\\" not found|1:999/)
    const gone = await s.tool('export_image', { document_id: 'design/none.fig' })
    assert.equal(gone.isError, true)
    assert.match(gone.text, /none\.fig/)
  } finally {
    s.stop()
  }
})

test('export_svg and export_pdf on a closed file each return their result', { skip }, async () => {
  const s = await startWithRect('design/other.fig')
  try {
    const svg = await s.tool('export_svg', { document_id: 'design/other.fig' })
    assert.equal(svg.isError, false, svg.text)
    assert.match(JSON.parse(svg.text).svg, /<svg/)
    const pdf = await s.tool('export_pdf', { document_id: 'design/other.fig' })
    assert.equal(pdf.isError, false, pdf.text)
    assert.equal(Buffer.from(JSON.parse(pdf.text).base64, 'base64').subarray(0, 4).toString(), '%PDF')
  } finally {
    s.stop()
  }
})

test('render draws JSX into a closed file without the raster path', { skip }, async () => {
  const s = await startWithRect('design/render.fig')
  try {
    const r = await s.tool('render', { document_id: 'design/render.fig', jsx: '<Frame width={200} height={100}><Rectangle width={50} height={50} fill="#f00" /></Frame>' })
    assert.equal(r.isError, false, r.text)
    assert.equal(JSON.parse(r.text).type, 'FRAME')
  } finally {
    s.stop()
  }
})
