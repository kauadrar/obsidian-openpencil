// Every error worded 'CODE: message' also carries `code`, on the live HTTP server and the stdio bin, and the live
// server honours `page_id` when it exports a document that is not open in a tab.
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

function coded(reply, code) {
  assert.equal(reply.isError, true, reply.text)
  const body = JSON.parse(reply.text)
  assert.equal(body.code, code, reply.text)
  assert.ok(body.error.startsWith(`${code}: `), reply.text)
  return body
}

test('live HTTP and stdio errors carry the code beside the unchanged message', { skip }, async () => {
  const { vault, bin } = await fixture()
  const server = await startLiveServer({ vault, activePath: FILE, name: 'error-code' })
  const live = startBin(bin, server.port)
  const disk = startBin(bin, await freePort())
  try {
    await live.initialize()
    await disk.initialize()
    const d = { document_id: FILE }
    // A JSON reply, a thrown error and a reply a tool words as bare text.
    const failing = [
      ['get_page_tree', { ...d, page_id: '9:9' }, 'PAGE_NOT_FOUND'],
      ['get_node', { ...d, id: '0:3', page_id: '9:9' }, 'PAGE_NOT_FOUND'],
      ['get_page_tree', { ...d, depth: 1, max_depth: 2 }, 'ARGUMENT_CONFLICT'],
    ]
    for (const [tool, args, code] of failing) {
      const http = coded(await server.tool(tool, args), code)
      assert.deepEqual(coded(await live.tool(tool, args), code), http, tool)
      coded(await disk.tool(tool, args), code)
    }

    const switched = coded(await server.tool('switch_page', { ...d, page_id: '0:1' }), 'DOC_NOT_OPEN')
    assert.equal(switched.error, `DOC_NOT_OPEN: "${FILE}" must be open in an OpenPencil tab to run "switch_page"`)
    assert.deepEqual(coded(await live.tool('switch_page', { ...d, page_id: '0:1' }), 'DOC_NOT_OPEN'), switched)
    coded(await disk.tool('switch_page', { ...d, page_id: '0:1' }), 'OBSIDIAN_NOT_RUNNING')

    // An error without a code is left as it was.
    const plain = await server.tool('get_page_tree', { document_id: 'Design/no.fig' })
    assert.deepEqual(JSON.parse(plain.text), { error: 'Design file not found: Design/no.fig' })
  } finally {
    live.stop()
    disk.stop()
    await server.stop()
  }
})

test('live exports of a document with no tab run on the requested page', { skip }, async () => {
  const { vault } = await fixture()
  const server = await startLiveServer({ vault, activePath: FILE, name: 'export-page' })
  try {
    const pages = await server.tool('list_pages', { document_id: FILE })
    const second = JSON.parse(pages.text).pages.find((p) => p.name === 'Second').id
    for (const tool of ['export_image', 'export_pdf']) {
      coded(await server.tool(tool, { document_id: FILE, page_id: '9:9' }), 'PAGE_NOT_FOUND')
    }
    const image = await server.tool('export_image', { document_id: FILE, page_id: second })
    assert.equal(image.isError, false, image.text)
    assert.equal(JSON.parse(image.raw.result.content.find((c) => c.type === 'text').text).originalSize?.w, 200, image.text)
  } finally {
    await server.stop()
  }
})

test('export_frames names an unknown page, and a result over the size limit has a code', { skip }, async () => {
  const { vault, bin } = await fixture()
  const big = createDocumentGraph()
  const page = big.getPages()[0].id
  for (let i = 0; i < 4000; i++) big.createNode('RECTANGLE', page, { name: `Layer ${i} ${'x'.repeat(300)}`, width: 10, height: 10 })
  fs.writeFileSync(path.join(vault, 'Design/big.fig'), await exportFigFile(big, { documentName: 'big' }))
  const server = await startLiveServer({ vault, activePath: FILE, name: 'page-and-size' })
  const live = startBin(bin, server.port)
  const disk = startBin(bin, await freePort())
  try {
    await live.initialize()
    await disk.initialize()
    for (const client of [server, live, disk]) {
      const exported = await client.tool('export_frames', { document_id: FILE, page_id: '9:9', output_dir: 'out' })
      assert.equal(exported.isError, true, exported.text)
      assert.equal(JSON.parse(exported.text).code, 'PAGE_NOT_FOUND', exported.text)

      const tree = await client.tool('get_page_tree', { document_id: 'Design/big.fig' })
      assert.equal(tree.isError, true, tree.text.slice(0, 200))
      const body = JSON.parse(tree.text)
      assert.equal(body.code, 'RESULT_TOO_LARGE', tree.text)
      assert.match(body.error, /^Result from "get_page_tree" is too large/)
    }
  } finally {
    live.stop()
    disk.stop()
    await server.stop()
  }
})
