// The spawned stdio bin against the live HTTP server: an error routed to the plugin reaches the client with its
// `code` and details, and every reply made from the file on disk names its target (Spec 65).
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
const FILE = 'Design/two.fig'

/** A vault with one document of two pages; the frame on the second page is wider than the one on the first. */
async function fixture() {
  const { vault, bin } = pluginVault()
  fs.mkdirSync(path.join(vault, 'Design'))
  const graph = createDocumentGraph()
  const pages = [graph.getPages()[0], graph.addPage('Second')]
  pages.forEach((page, i) => graph.createNode('FRAME', page.id, { name: `Frame ${i + 1}`, width: 100 * (i + 1), height: 100 }))
  fs.writeFileSync(path.join(vault, FILE), await exportFigFile(graph, { documentName: 'two' }))
  return { vault, bin }
}

function json(reply) {
  assert.equal(reply.isError, false, reply.text)
  return JSON.parse(reply.text)
}

test('stdio routed to live keeps the code and details of a plugin error', { skip }, async () => {
  const { vault, bin } = await fixture()
  const server = await startLiveServer({ vault, activePath: FILE, name: 'error-details' })
  const stdio = startBin(bin, server.port)
  try {
    await stdio.initialize()
    const failing = [
      ['get_jsx', { document_id: FILE, id: '0:3', path: 'a.jsx' }],
      ['export_svg', { document_id: FILE, ids: ['0:3'], path: 'a.svg' }],
    ]
    for (const [tool, args] of failing) {
      const live = await server.tool(tool, args)
      const out = await stdio.tool(tool, args)
      assert.deepEqual([out.isError, live.isError], [true, true], out.text)
      const reply = JSON.parse(out.text)
      assert.deepEqual(reply, JSON.parse(live.text), tool)
      assert.equal(reply.code, 'PATH_WRITE_UNAVAILABLE')
      assert.ok(reply.path, out.text)
    }
  } finally {
    stdio.stop()
    await server.stop()
  }
})

test('stdio disk replies carry the target they ran on', { skip }, async () => {
  const { bin } = await fixture()
  const stdio = startBin(bin, await freePort())
  try {
    await stdio.initialize()
    const named = { document_id: FILE, page_id: null, source: 'named' }
    const second = json(await stdio.tool('list_pages', { document_id: FILE })).pages.find((p) => p.name === 'Second').id
    const onSecond = { ...named, page_id: second }

    const first = json(await stdio.tool('get_page_tree', { document_id: FILE }))
    assert.deepEqual(first.target, named)
    assert.deepEqual(json(await stdio.tool('get_page_tree', { document_id: FILE, page_id: second })).target, onSecond)
    assert.deepEqual(json(await stdio.tool('save_document', { document_id: FILE })).target, named)
    assert.deepEqual(json(await stdio.tool('close_document', { document_id: FILE })).target, named)

    // The exports run outside the router: they read the requested page, and say so.
    const image = json(await stdio.tool('export_image', { document_id: FILE, page_id: second, path: 'second.png' }))
    assert.deepEqual(image.target, onSecond)
    assert.equal(image.originalSize.w, 200)
    const pdf = json(await stdio.tool('export_pdf', { document_id: FILE, page_id: second, path: 'second.pdf' }))
    assert.deepEqual(pdf.target, onSecond)
    assert.deepEqual(json(await stdio.tool('verify_screens', { document_id: FILE, ids: [first.children[0].id] })).target, named)

    const missing = await stdio.tool('export_image', { document_id: FILE, page_id: '9:9' })
    assert.equal(missing.isError, true, missing.text)
    assert.equal(JSON.parse(missing.text).code, 'PAGE_NOT_FOUND')
    const node = await stdio.tool('verify_screens', { document_id: FILE, ids: ['9:9'] })
    assert.deepEqual([JSON.parse(node.text).code, JSON.parse(node.text).id], ['NODE_NOT_FOUND', '9:9'], node.text)
  } finally {
    stdio.stop()
  }
})
