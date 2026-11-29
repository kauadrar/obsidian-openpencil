// Routing of the stdio bin's RPCs (spec 34). A core-tool call that goes live must carry the document it works on, or the
// plugin cannot tell which document to use. Document commands (create, open, save, list) always work on the vault's
// files on disk, with or without Obsidian open. The router takes injected dependencies, so no bin is started here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { routeRpc } from '../src/stdio/router.ts'

function deps(extra = {}) {
  const live = []
  const disk = { read: [], wrote: [] }
  return {
    live,
    disk,
    deps: {
      liveReachable: async () => true,
      routeTool: (tool, isLive) => (isLive ? { kind: 'live' } : { kind: 'disk' }),
      callLive: async (_port, tool, args) => {
        live.push({ tool, args })
        return { content: [{ type: 'text', text: 'ok' }] }
      },
      blankDocument: async () => new Uint8Array([1, 2, 3]),
      vault: {
        listDesignFiles: () => ['flow.fig'],
        createDocumentFile: (name) => `${name}`,
        readDocumentFile: (name) => {
          disk.read.push(name)
          return { file: `/vault/${name}`, data: new Uint8Array([9]) }
        },
        writeDocumentFile: (file) => disk.wrote.push(file),
      },
      executeTool: async () => ({ output: { ok: true } }),
      ...extra,
    },
  }
}

test('a live core-tool call sends its document_id to the plugin', async () => {
  const { live, deps: d } = deps()
  await routeRpc(d, 3978, { command: 'tool', args: { name: 'get_page_tree', args: {}, document_id: 'flow.fig' } })
  assert.equal(live.length, 1)
  assert.equal(live[0].tool, 'get_page_tree')
  assert.equal(live[0].args.document_id, 'flow.fig', 'the plugin receives the document')
})

test('a document command stays on disk even when Obsidian is open', async () => {
  const { live, disk, deps: d } = deps()
  const out = await routeRpc(d, 3978, { command: 'create_document', args: { path: 'Notes/new.fig' } })
  assert.equal(live.length, 0, 'nothing is sent to the plugin')
  assert.equal(out.result.path, 'Notes/new.fig')
  assert.equal(disk.read.length, 0)
})

test('a disk call reads the document it names, from the vault root', async () => {
  const { disk, deps: d } = deps({ liveReachable: async () => false })
  await routeRpc(d, 3978, { command: 'tool', args: { name: 'get_page_tree', args: {}, document_id: 'flow.fig' } })
  assert.deepEqual(disk.read, ['flow.fig'])
})

test('a disk call that changes the document saves the file back', async () => {
  const { disk, deps: d } = deps({
    liveReachable: async () => false,
    executeTool: async () => ({ output: { ok: true }, updatedBytes: new Uint8Array([7]) }),
  })
  await routeRpc(d, 3978, { command: 'tool', args: { name: 'create_shape', args: {}, document_id: 'flow.fig' } })
  assert.deepEqual(disk.wrote, ['/vault/flow.fig'])
})
