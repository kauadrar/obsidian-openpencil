// Routing of the stdio bin's RPCs (spec 34, specs 36 and 37). Document commands go to the running plugin when its endpoint
// answers, so open tabs change; with Obsidian closed they work on the vault's files on disk. A live core-tool call must
// carry the document it works on. The router takes injected dependencies, so no bin is started here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { OPEN_CLOSED_MESSAGE, appResult, routeRpc } from '../src/stdio/router.ts'

const mcpText = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })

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
        return mcpText({ ok: true })
      },
      blankDocument: async () => new Uint8Array([1, 2, 3]),
      vault: {
        listDesignFiles: () => ['flow.fig'],
        listRecentFiles: () => [{ path: 'flow.fig', name: 'flow.fig', updated_at: '2026-12-19T00:00:00.000Z' }],
        createDocumentFile: (name) => `${name}`,
        readDocumentFile: (name) => {
          disk.read.push(name)
          if (name === 'missing.fig') throw new Error('Design file not found: missing.fig')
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

test('open_document with Obsidian open goes to the plugin, and the app result is unwrapped', async () => {
  const { live, deps: d } = deps({
    callLive: async (_p, tool, args) => {
      live.push({ tool, args })
      return mcpText({ path: 'flow.fig', name: 'flow.fig', open: true, active: true, dirty: false })
    },
  })
  const out = await routeRpc(d, 3978, { command: 'open_document', args: { path: 'flow.fig' } })
  assert.deepEqual(live, [{ tool: 'open_document', args: { path: 'flow.fig' } }])
  assert.deepEqual(out, { ok: true, result: { path: 'flow.fig', name: 'flow.fig', open: true, active: true, dirty: false } })
})

test('a plugin error on a live document command is thrown, not reported as success', async () => {
  const { deps: d } = deps({
    callLive: async () => ({ isError: true, content: [{ type: 'text', text: 'Design file not found: x.fig' }] }),
  })
  await assert.rejects(routeRpc(d, 3978, { command: 'open_document', args: { path: 'x.fig' } }), /Design file not found: x\.fig/)
})

test('open_document with Obsidian closed never reports success', async () => {
  const { deps: d, disk } = deps({ liveReachable: async () => false })
  await assert.rejects(routeRpc(d, 3978, { command: 'open_document', args: { path: 'flow.fig' } }), (err) => {
    assert.equal(err.message, OPEN_CLOSED_MESSAGE)
    return true
  })
  assert.deepEqual(disk.read, ['flow.fig'], 'the file is checked first')
})

test('open_document of a missing file names the path, with Obsidian closed too', async () => {
  const { deps: d } = deps({ liveReachable: async () => false })
  await assert.rejects(routeRpc(d, 3978, { command: 'open_document', args: { path: 'missing.fig' } }), /missing\.fig/)
})

test('list_recent_documents with Obsidian closed returns the declared files shape', async () => {
  const { deps: d } = deps({ liveReachable: async () => false })
  const out = await routeRpc(d, 3978, { command: 'list_recent_documents', args: {} })
  assert.deepEqual(out, {
    ok: true,
    result: { files: [{ path: 'flow.fig', name: 'flow.fig', updated_at: '2026-12-19T00:00:00.000Z' }] },
  })
})

test('list_recent_documents with Obsidian open goes to the plugin', async () => {
  const { live, deps: d } = deps({
    callLive: async (_p, tool, args) => {
      live.push({ tool, args })
      return mcpText({ files: [] })
    },
  })
  const out = await routeRpc(d, 3978, { command: 'list_recent_documents', args: {} })
  assert.equal(live[0].tool, 'list_recent_documents')
  assert.deepEqual(out, { ok: true, result: { files: [] } })
})

test('a disk call that changes the document saves the file back', async () => {
  const { disk, deps: d } = deps({
    liveReachable: async () => false,
    executeTool: async () => ({ output: { ok: true }, updatedBytes: new Uint8Array([7]) }),
  })
  await routeRpc(d, 3978, { command: 'tool', args: { name: 'create_shape', args: {}, document_id: 'flow.fig' } })
  assert.deepEqual(disk.wrote, ['/vault/flow.fig'])
})

test('appResult returns the JSON of a plugin reply, and throws on an error reply', () => {
  assert.deepEqual(appResult(mcpText({ a: 1 })), { a: 1 })
  assert.throws(() => appResult({ isError: true, content: [{ type: 'text', text: 'boom' }] }), /boom/)
})
