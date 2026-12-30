// Release blockers of 0.6.2-beta.9, through the live HTTP server and the spawned stdio bin:
// an export's `path` is the file to write and never the document; export_frames and verify_screens exist on both;
// export metadata reports the rendered bounds, overflow of an unclipped frame included.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { startLiveServer } from './support/live-server.mjs'
import { freePort, pluginVault, repo, startBin } from './support/stdio-vault.mjs'

const skip = !fs.existsSync(path.join(repo, 'bin/openpencil-mcp.mjs')) && 'run npm run build:stdio first'
const DOC = 'Design/overflow.fig'
const BATCH = ['export_frames', 'verify_screens']
const solid = (r, g, b) => [{ type: 'SOLID', color: { r, g, b, a: 1 }, opacity: 1, visible: true }]

/** A vault with one 200x120 unclipped frame whose child reaches y=276, so its rendered bounds are 200x276. */
async function fixture() {
  const { vault, bin } = pluginVault()
  const graph = createDocumentGraph()
  const page = graph.getPages()[0]
  const frame = graph.createNode('FRAME', page.id, { name: 'Card', width: 200, height: 120, clipsContent: false, fills: solid(1, 1, 1) })
  graph.createNode('RECTANGLE', frame.id, { name: 'Tail', x: 20, y: 200, width: 100, height: 76, fills: solid(1, 0, 0) })
  fs.mkdirSync(path.join(vault, 'Design'))
  fs.writeFileSync(path.join(vault, DOC), await exportFigFile(graph, { documentName: 'overflow' }))
  return { vault, bin }
}

/** The fixture's frame id as a reader of the saved file sees it. */
async function frameId(client) {
  const out = await client.tool('find_nodes', { document_id: DOC, name: 'Card' })
  const id = /"id":\s*"([^"]+)"/.exec(out.text)?.[1]
  assert.ok(id, out.text)
  return id
}

const pngSize = (bytes) => ({ w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) })

function json(reply) {
  assert.equal(reply.isError, false, reply.text)
  return JSON.parse(reply.text)
}

/** export_image and export_pdf with a `path`, with and without naming the document. */
async function checkPathExports(client, vault, id, prefix, documents) {
  for (const [label, target] of documents) {
    const png = `${prefix}/${label}.png`
    const image = json(await client.tool('export_image', { ...target, ids: [id], path: png }))
    assert.equal(image.ok, true, JSON.stringify(image))
    assert.equal(image.path, png)
    assert.deepEqual(image.originalSize, { w: 200, h: 276 })
    assert.deepEqual(image.outputSize, { w: 200, h: 276 })
    assert.deepEqual(pngSize(fs.readFileSync(path.join(vault, png))), { w: 200, h: 276 })

    const pdf = `${prefix}/${label}.pdf`
    const out = json(await client.tool('export_pdf', { ...target, ids: [id], path: pdf }))
    assert.equal(out.ok, true, JSON.stringify(out))
    assert.equal(fs.readFileSync(path.join(vault, pdf)).subarray(0, 4).toString(), '%PDF')
  }
}

/** originalSize × actualScale = outputSize, and maxEdge measures the same rendered bounds. */
async function checkOverflowScale(client, id) {
  const meta = (reply) => {
    assert.equal(reply.isError, false, reply.text)
    return JSON.parse(reply.raw.result.content.find((c) => c.type === 'text').text)
  }
  const doubled = meta(await client.tool('export_image', { document_id: DOC, ids: [id], scale: 2 }))
  assert.deepEqual(doubled.originalSize, { w: 200, h: 276 })
  assert.deepEqual(doubled.outputSize, { w: 400, h: 552 })
  const capped = meta(await client.tool('export_image', { document_id: DOC, ids: [id], maxEdge: 138 }))
  assert.equal(capped.scaled, true)
  assert.equal(capped.actualScale, 0.5)
  assert.deepEqual(capped.outputSize, { w: 100, h: 138 })
}

/** export_frames, then verify_screens against what it wrote. */
async function checkBatch(client, id, dir) {
  const out = json(await client.tool('export_frames', { document_id: DOC, ids: [id], output_dir: dir, name_pattern: '{name}' }))
  assert.equal(out.ok, 1, JSON.stringify(out))
  assert.deepEqual(out.files[0].originalSize, { width: 200, height: 276 })
  assert.deepEqual(out.files[0].outputSize, { width: 200, height: 276 })

  const report = json(await client.tool('verify_screens', { path: DOC, ids: [id], baseline_dir: dir, checks: ['diff'] }))
  assert.equal(report.checks.diff.status, 'pass', JSON.stringify(report))

  const noDocument = await client.tool('export_frames', { output_dir: dir })
  assert.equal(noDocument.isError, true)
  assert.match(noDocument.text, /DOCUMENT_REQUIRED/)
}

for (const openTab of [false, true]) {
  const how = openTab ? 'an open tab' : 'a closed file'
  test(`live HTTP server, ${how}: export path, batch tools and rendered bounds`, async () => {
    const { vault } = await fixture()
    const server = await startLiveServer({ vault, activePath: DOC, openTab, name: openTab ? 'tab' : 'disk' })
    try {
      const id = openTab
        ? server.editor.graph.getChildren(server.editor.state.currentPageId)[0].id
        : await frameId(server)
      await checkPathExports(server, vault, id, 'exports/http', [['named', { document_id: DOC }], ['active', {}]])
      await checkOverflowScale(server, id)
      await checkBatch(server, id, 'shots')
    } finally {
      await server.stop()
    }
  })
}

test('stdio on disk: export path, batch tools and rendered bounds', { skip }, async () => {
  const { vault, bin } = await fixture()
  const stdio = startBin(bin, await freePort())
  try {
    await stdio.initialize()
    const id = await frameId(stdio)
    await checkPathExports(stdio, vault, id, 'exports/stdio', [['named', { document_id: DOC }]])
    await checkOverflowScale(stdio, id)
    await checkBatch(stdio, id, 'shots')
  } finally {
    stdio.stop()
  }
})

test('stdio routed to the live server: export path, and the same batch tools with the same schemas', { skip }, async () => {
  const { vault, bin } = await fixture()
  const server = await startLiveServer({ vault, activePath: DOC, name: 'routed' })
  const stdio = startBin(bin, server.port)
  try {
    await stdio.initialize()
    const id = await frameId(stdio)
    await checkPathExports(stdio, vault, id, 'exports/routed', [['named', { document_id: DOC }]])

    const listed = async (client) => (await client.call('tools/list', {})).result.tools
    const [http, local] = [await listed(server), await listed(stdio)]
    for (const name of BATCH) {
      const [a, b] = [http, local].map((tools) => tools.find((t) => t.name === name))
      assert.ok(a && b, `${name} must be listed on both`)
      assert.deepEqual(a.inputSchema, b.inputSchema)
      assert.equal(a.description, b.description)
    }
    assert.deepEqual(http.map((t) => t.name).sort(), local.map((t) => t.name).sort())
  } finally {
    stdio.stop()
    await server.stop()
  }
})

test('export_svg over stdio writes to `path` and does not take it for the document', { skip }, async () => {
  const { vault, bin } = await fixture()
  const stdio = startBin(bin, await freePort())
  try {
    await stdio.initialize()
    const id = await frameId(stdio)
    const out = await stdio.tool('export_svg', { document_id: DOC, ids: [id], path: 'card.svg' })
    assert.equal(out.isError, false, out.text)
    assert.match(fs.readFileSync(path.join(vault, 'card.svg'), 'utf8'), /<svg/)
  } finally {
    stdio.stop()
  }
})
