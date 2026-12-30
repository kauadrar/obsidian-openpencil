// The document flow over the RPC router (spec 34 / live MCP bug): create or open a document, then create a shape, read
// the page tree and save. Each core-tool call must reach the right document; document commands must answer. Runs the
// adapter against a plugin-like host backed by a vault map, with the headless executor.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createMcpRpcSender } from '../src/mcp/adapter.ts'
import { buildSaveProof } from '../src/mcp/save-proof.ts'
import { executeHeadlessTool } from '../src/stdio/headless.ts'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { createDocumentGraph } from '@open-pencil/core'

async function blankFig() {
  return new Uint8Array(await exportFigFile(createDocumentGraph('design', 'light'), { documentName: 'Blank' }))
}

function pluginLikeHost() {
  const vault = new Map()
  const tabs = new Set()
  const summary = (p) => ({ path: p, name: p, open: tabs.has(p), active: tabs.has(p), dirty: false })
  return {
    vault,
    host: {
      listDocuments: () => [...vault.keys()].map(summary),
      openDocument: async (p) => {
        if (!vault.has(p)) throw new Error(`Design file not found: ${p}`)
        tabs.add(p)
        return summary(p)
      },
      closeDocument: async (p) => tabs.delete(p),
      activateDocument: async () => {},
      createDocument: async (p) => {
        const name = p.endsWith('.fig') ? p : `${p}.fig`
        vault.set(name, await blankFig())
        tabs.add(name)
        return summary(name)
      },
      saveDocument: async (p) => {
        if (!vault.has(p)) throw new Error(`Design file not found: ${p}`)
        return await buildSaveProof({ path: p, source: 'live', data: vault.get(p), ext: 'fig' })
      },
      listRecentDocuments: () => [],
      undo: async () => false,
      redo: async () => false,
      getSettings: () => ({}),
      updateSettings: async () => ({}),
      getCodegenPrompt: async () => '',
      executeCoreTool: async (command, args, documentPath) => {
        if (!documentPath) throw new Error('No active design document. Pass document_id/path or open a .fig/.pen file.')
        if (!vault.has(documentPath)) throw new Error(`Design file not found: ${documentPath}`)
        const res = await executeHeadlessTool(vault.get(documentPath), 'fig', command, args)
        if (res.updatedBytes) vault.set(documentPath, res.updatedBytes)
        return res.output
      },
    },
  }
}

const tool = (name, args, document_id) => ({ command: 'tool', args: { name, args, document_id } })

test('create a document, add a shape, read the page, and save: each step reaches the same document', async () => {
  const { host, vault } = pluginLikeHost()
  const rpc = createMcpRpcSender(host)
  const created = await rpc({ command: 'create_document', args: { path: 'flow.fig' } })
  assert.equal(created.result.path, 'flow.fig')

  const listed = await rpc({ command: 'list_documents', args: {} })
  assert.deepEqual(listed.result.documents.map((d) => d.path), ['flow.fig'])

  await rpc(tool('create_shape', { type: 'RECTANGLE', x: 10, y: 10, width: 40, height: 40 }, 'flow.fig'))
  const page = await rpc(tool('get_page_tree', {}, 'flow.fig'))
  assert.equal(page.result.children.length, 1, 'the shape is on the page')
  assert.equal(page.result.children[0].type, 'RECTANGLE')

  const saved = await rpc({ command: 'save_document', args: { path: 'flow.fig' } })
  assert.equal(saved.result.saved, true)
  assert.ok(vault.get('flow.fig').byteLength > 0, 'the saved file is not empty')
})

test('open an existing document, then work on it by document_id', async () => {
  const { host, vault } = pluginLikeHost()
  vault.set('existing.fig', await blankFig())
  const rpc = createMcpRpcSender(host)
  await rpc({ command: 'open_document', args: { path: 'existing.fig' } })
  await rpc(tool('create_shape', { type: 'ELLIPSE', x: 0, y: 0, width: 20, height: 20 }, 'existing.fig'))
  const page = await rpc(tool('get_page_tree', {}, 'existing.fig'))
  assert.equal(page.result.children[0].type, 'ELLIPSE')
})

test('a core-tool call with no document says so, rather than guessing one', async () => {
  const { host } = pluginLikeHost()
  const rpc = createMcpRpcSender(host)
  await assert.rejects(rpc(tool('get_page_tree', {}, undefined)), /No active design document/)
})
