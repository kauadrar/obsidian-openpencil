// Live calls must carry the document they work on (spec 34, the live document bug). The router is given a recording
// callLive and a reachable endpoint: the document_id of a core-tool call must reach the plugin, or the plugin cannot
// tell which document to use. Disk calls keep their document too.
import test from 'node:test'
import assert from 'node:assert/strict'
import { routeRpc } from '../src/stdio/router.ts'

function deps(extra = {}) {
  const live = []
  return {
    live,
    deps: {
      liveReachable: async () => true,
      routeTool: (tool, isLive) => (isLive ? { kind: 'live' } : { kind: 'disk' }),
      callLive: async (_port, tool, args) => {
        live.push({ tool, args })
        return { content: [{ type: 'text', text: 'ok' }] }
      },
      documentPath: (root, name) => `${root}/${name}`,
      runOnDisk: async () => ({ ok: true }),
      ...extra,
    },
  }
}

test('a live core-tool call sends its document_id to the plugin', async () => {
  const { live, deps: d } = deps()
  await routeRpc(d, 3978, '/vault/Design', { command: 'tool', args: { name: 'get_page_tree', args: {}, document_id: 'flow.fig' } })
  assert.equal(live.length, 1)
  assert.equal(live[0].tool, 'get_page_tree')
  assert.equal(live[0].args.document_id, 'flow.fig', 'the plugin receives the document')
})

test('a live document command (create, open, list, save) reaches the plugin with its path', async () => {
  const { live, deps: d } = deps({ routeTool: () => ({ kind: 'live' }) })
  await routeRpc(d, 3978, '/vault/Design', { command: 'create_document', args: { path: 'new.fig' } })
  assert.equal(live[0].tool, 'create_document')
  assert.equal(live[0].args.path, 'new.fig')
})

test('a disk call reads the document it names, under the design folder', async () => {
  const seen = []
  const { deps: d } = deps({
    liveReachable: async () => false,
    documentPath: (root, name) => `${root}/${name}`,
    runOnDisk: async (tool, args, file) => {
      seen.push(file)
      return { ok: true }
    },
  })
  await routeRpc(d, 3978, '/vault/Design', { command: 'tool', args: { name: 'get_page_tree', args: {}, document_id: 'flow.fig' } })
  assert.deepEqual(seen, ['/vault/Design/flow.fig'])
})
