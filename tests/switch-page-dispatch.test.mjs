// Live QA of 0.6.2-beta.9, round 2, through the live HTTP server and the spawned stdio bin: switch_page only reports
// success when the page on screen changed, get_page_tree takes `page_id`, and the refusal to write SVG/JSX says what works.
// The stdio cases need `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { loadTab } from '../src/mcp/deferred-tab.ts'
import { startLiveServer } from './support/live-server.mjs'
import { freePort, pluginVault, repo, startBin } from './support/stdio-vault.mjs'

const skip = !fs.existsSync(path.join(repo, 'bin/openpencil-mcp.mjs')) && 'run npm run build:stdio first'
const ACTIVE = 'Design/active.fig'
const OTHER = 'Design/other.fig'

/** A vault with two documents of two pages each; page N holds one frame named `Frame N`. */
async function fixture() {
  const { vault, bin } = pluginVault()
  fs.mkdirSync(path.join(vault, 'Design'))
  for (const file of [ACTIVE, OTHER]) {
    const graph = createDocumentGraph()
    const pages = [graph.getPages()[0], graph.addPage('Second')]
    pages.forEach((page, i) => graph.createNode('FRAME', page.id, { name: `Frame ${i + 1}`, width: 100, height: 100 }))
    fs.writeFileSync(path.join(vault, file), await exportFigFile(graph, { documentName: path.basename(file, '.fig') }))
  }
  return { vault, bin }
}

function json(reply) {
  assert.equal(reply.isError, false, reply.text)
  return JSON.parse(reply.text)
}

/** The id of the page named `name`, as a reader of the saved file sees it. */
async function pageId(client, name) {
  const { pages } = json(await client.tool('list_pages', { document_id: OTHER }))
  return pages.find((p) => p.name === name).id
}

async function checkSwitched(client, id) {
  const out = json(await client.tool('switch_page', { document_id: OTHER, page: 'Second' }))
  assert.deepEqual([out.page, out.id, out.changed], ['Second', id, true])
  assert.equal(json(await client.tool('get_current_page', { document_id: OTHER })).id, id)
  assert.match((await client.tool('get_page_tree', { document_id: OTHER })).text, /Frame 2/)
}

/** get_page_tree with `page_id` reads that page and reports it as the target (Spec 65 R4), live and on disk. */
async function checkPageTree(client, id, document = { document_id: OTHER }) {
  const tree = await client.tool('get_page_tree', { ...document, page_id: id, max_depth: 1 })
  const { target } = json(tree)
  assert.deepEqual(target, { document_id: OTHER, page_id: id, source: 'named' })
  assert.match(tree.text, /Frame 2/)
  assert.doesNotMatch(tree.text, /Frame 1/)
}

for (const how of ['closed file', 'open tab']) {
  const openTab = how === 'open tab'
  test(`get_page_tree takes page_id: live HTTP and stdio routed to it, ${how}`, { skip }, async () => {
    const { vault, bin } = await fixture()
    const server = await startLiveServer({ vault, activePath: OTHER, openTab, name: openTab ? 'tree-tab' : 'tree-disk' })
    const stdio = startBin(bin, server.port)
    try {
      await stdio.initialize()
      const id = await pageId(server, 'Second')
      await checkPageTree(server, id)
      assert.equal(json(await server.tool('get_page_tree', { document_id: OTHER, page_id: id })).target.page_id, id)
      await checkPageTree(stdio, id)
    } finally {
      stdio.stop()
      await server.stop()
    }
  })
}

test('get_page_tree takes page_id: stdio on disk', { skip }, async () => {
  const { vault, bin } = await fixture()
  const stdio = startBin(bin, await freePort())
  try {
    await stdio.initialize()
    await checkPageTree(stdio, await pageId(stdio, 'Second'))
  } finally {
    stdio.stop()
  }
})

test('switch_page on a background tab not loaded yet loads it and switches, HTTP and stdio', { skip }, async () => {
  for (const transport of ['http', 'stdio']) {
    const { vault, bin } = await fixture()
    const server = await startLiveServer({ vault, activePath: ACTIVE, openTab: true, deferredTab: OTHER, name: 'deferred' })
    const stdio = startBin(bin, server.port)
    try {
      await stdio.initialize()
      const client = transport === 'http' ? server : stdio
      await checkSwitched(client, await pageId(client, 'Second'))
    } finally {
      stdio.stop()
      await server.stop()
    }
  }
})

test('switch_page on a document with no tab is an error, not changed:true', { skip }, async () => {
  const { vault, bin } = await fixture()
  const server = await startLiveServer({ vault, activePath: ACTIVE, openTab: true, name: 'no-tab' })
  const stdio = startBin(bin, server.port)
  try {
    await stdio.initialize()
    for (const client of [server, stdio]) {
      const out = await client.tool('switch_page', { document_id: OTHER, page: 'Second' })
      assert.equal(out.isError, true, out.text)
      assert.match(out.text, /DOC_NOT_OPEN/)
    }
  } finally {
    stdio.stop()
    await server.stop()
  }
})

test('switch_page is an error when the editor drops the switch', async () => {
  const { vault } = await fixture()
  const server = await startLiveServer({ vault, activePath: OTHER, openTab: true, name: 'dropped' })
  try {
    server.editor.switchPage = async () => {}
    const out = await server.tool('switch_page', { page: 'Second' })
    assert.equal(out.isError, true, out.text)
    assert.match(out.text, /did not become active/)
  } finally {
    await server.stop()
  }
})

test('loadTab loads the deferred tab that holds the file, and only that one', async () => {
  const loaded = []
  const leaf = (file) => ({ getViewState: () => ({ state: { file } }), loadIfDeferred: async () => void loaded.push(file) })
  const leaves = [leaf(ACTIVE), leaf(OTHER)]
  assert.equal(await loadTab(leaves, OTHER), leaves[1])
  assert.equal(await loadTab(leaves, 'Design/closed.fig'), undefined)
  assert.deepEqual(loaded, [OTHER])
})

test('export_svg and get_jsx with path while Obsidian runs name the two ways that work', { skip }, async () => {
  const { vault, bin } = await fixture()
  const server = await startLiveServer({ vault, activePath: ACTIVE, name: 'path-refusal' })
  const stdio = startBin(bin, server.port)
  try {
    await stdio.initialize()
    for (const client of [server, stdio]) {
      for (const [tool, file, nodes] of [['export_svg', 'a.svg', { ids: ['0:3'] }], ['get_jsx', 'a.jsx', { id: '0:3' }]]) {
        // `overwrite` is in the schema of both servers, so a call that passes it gets the same answer.
        const out = await client.tool(tool, { document_id: ACTIVE, ...nodes, path: file, overwrite: true })
        const listed = (await client.call('tools/list', {})).result.tools.find((entry) => entry.name === tool)
        assert.equal(listed.inputSchema.properties.overwrite.type, 'boolean')
        assert.equal(JSON.parse(out.text).code, 'PATH_WRITE_UNAVAILABLE', out.text)
        assert.match(out.text, /Omit path, or use the stdio MCP server with Obsidian closed\./)
        assert.ok(!fs.existsSync(path.join(vault, file)))
      }
    }
  } finally {
    stdio.stop()
    await server.stop()
  }
})
