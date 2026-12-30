import test from 'node:test'
import assert from 'node:assert/strict'
import { createLiveStateTracker, routeRpc } from '../src/stdio/router.ts'
import { LIVE_ONLY_TOOLS, routeTool } from '../src/stdio/route.ts'
import { configuredProbeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS } from '../src/stdio/bridge.ts'
import { createMcpRpcSender } from '../src/mcp/adapter.ts'
import { resolveTarget } from '../src/mcp/target.ts'
import { mcpError } from '../src/mcp/errors.ts'
import { enqueueEditorOp } from '../src/editor/prototype/mcp/write.ts'

const mcpText = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })

function makeDeps(overrides = {}) {
  const wrote = []
  const liveCalls = []
  const sleeps = []
  return {
    wrote,
    liveCalls,
    sleeps,
    deps: {
      blankDocument: async () => new Uint8Array([1, 2, 3]),
      liveReachable: async () => true,
      routeTool,
      callLive: async (_port, tool, args) => {
        liveCalls.push({ tool, args })
        return mcpText({ ok: true })
      },
      vault: {
        listDesignFiles: () => ['Design/Home.fig'],
        listRecentFiles: () => [],
        createDocumentFile: (name) => name,
        readDocumentFile: (name) => ({ file: `/vault/${name}`, data: new Uint8Array([1, 2, 3, 4]) }),
        writeDocumentFile: (file, data) => wrote.push({ file, bytes: data.byteLength }),
      },
      executeTool: async () => ({ output: { mutated: true }, updatedBytes: new Uint8Array([9, 9]) }),
      retryDelaysMs: [10, 20],
      sleep: async (ms) => sleeps.push(ms),
      ...overrides,
    },
  }
}

test('F5: disk fallback refuses to write when probe fails within 60s of live contact', async () => {
  let now = 10_000
  const liveness = createLiveStateTracker(() => now)
  liveness.recordLive(now)
  now += 5_000 // 5s after last live reply (< 60s)

  const { wrote, sleeps, deps } = makeDeps({
    liveReachable: async () => false,
    liveness,
    now: () => now,
  })

  await assert.rejects(
    routeRpc(deps, 3978, { command: 'tool', args: { name: 'create_shape', args: {}, document_id: 'Design/Home.fig' } }),
    /EDITOR_BUSY/,
  )
  assert.equal(wrote.length, 0, 'must never write to disk while plugin was recently live')
  assert.deepEqual(sleeps, [10, 20], 'retries probe with bounded backoff before failing')
})

test('F6: save_document refuses with EDITOR_BUSY instead of reporting saved:true when recently live', async () => {
  let now = 10_000
  const liveness = createLiveStateTracker(() => now)
  liveness.recordLive(now)
  now += 2_000

  const { deps } = makeDeps({
    liveReachable: async () => false,
    liveness,
    now: () => now,
  })

  await assert.rejects(
    routeRpc(deps, 3978, { command: 'save_document', args: { path: 'Design/Home.fig' } }),
    /EDITOR_BUSY/,
  )
})

test('R9: when probe fails after >60s offline, live-only tool returns OBSIDIAN_NOT_RUNNING', () => {
  const busy = routeTool('set_selection', false, true)
  assert.equal(busy.kind, 'unavailable')
  assert.match(busy.message, /^EDITOR_BUSY:/)

  const closed = routeTool('set_selection', false, false)
  assert.equal(closed.kind, 'unavailable')
  assert.match(closed.message, /^OBSIDIAN_NOT_RUNNING:/)
  assert.match(closed.message, /needs Obsidian to be running/)
})

test('R9: configuredProbeTimeoutMs defaults to 2000ms and respects OPENPENCIL_MCP_PROBE_MS', () => {
  assert.equal(configuredProbeTimeoutMs({}), DEFAULT_PROBE_TIMEOUT_MS)
  assert.equal(DEFAULT_PROBE_TIMEOUT_MS, 2000)
  assert.equal(configuredProbeTimeoutMs({ OPENPENCIL_MCP_PROBE_MS: '50' }), 50)
  assert.equal(configuredProbeTimeoutMs({ OPENPENCIL_MCP_PROBE_MS: 'bad' }), 2000)
})

test('R3: list_documents on disk reports mounted:false and source:disk', async () => {
  const { deps } = makeDeps({ liveReachable: async () => false })
  const res = await routeRpc(deps, 3978, { command: 'list_documents', args: {} })
  assert.deepEqual(res.result.documents, [
    {
      path: 'Design/Home.fig',
      name: 'Home.fig',
      open: false,
      active: false,
      dirty: false,
      mounted: false,
      source: 'disk',
    },
  ])
})

test('R2: reads retry on EDITOR_NOT_MOUNTED and TIMEOUT; writes never retry on TIMEOUT', async () => {
  let readAttempts = 0
  const readCtx = makeDeps({
    callLive: async () => {
      readAttempts += 1
      if (readAttempts < 3) throw mcpError('EDITOR_NOT_MOUNTED', 'still mounting')
      return mcpText({ ok: true })
    },
    isToolMutating: () => false,
  })
  const readRes = await routeRpc(readCtx.deps, 3978, { command: 'tool', args: { name: 'get_node', args: {}, document_id: 'a.fig' } })
  assert.equal(readRes.ok, true)
  assert.equal(readAttempts, 3)

  let writeAttempts = 0
  const writeCtx = makeDeps({
    callLive: async () => {
      writeAttempts += 1
      throw mcpError('TIMEOUT', 'timed out', { retryable: false, mayHaveApplied: true })
    },
    isToolMutating: () => true,
  })
  await assert.rejects(
    routeRpc(writeCtx.deps, 3978, { command: 'tool', args: { name: 'create_shape', args: {}, document_id: 'a.fig' } }),
    /TIMEOUT/,
  )
  assert.equal(writeAttempts, 1, 'writes must NEVER be retried after TIMEOUT')
})

test('R2: reads cap TIMEOUT retries at 1; writes never retry on TIMEOUT', async () => {
  let readAttempts = 0
  const readCtx = makeDeps({
    callLive: async () => {
      readAttempts += 1
      throw mcpError('TIMEOUT', 'timed out', { retryable: true })
    },
    isToolMutating: () => false,
    retryDelaysMs: [10, 20, 30, 40],
  })
  await assert.rejects(
    routeRpc(readCtx.deps, 3978, { command: 'tool', args: { name: 'get_node', args: {}, document_id: 'a.fig' } }),
    /TIMEOUT/,
  )
  assert.equal(readAttempts, 2, 'read retries TIMEOUT at most once (2 total attempts)')
})

test('R5: disk save_document when genuinely closed returns noOp:true and clear note', async () => {
  const { deps } = makeDeps({ liveReachable: async () => false })
  const res = await routeRpc(deps, 3978, { command: 'save_document', args: { path: 'Design/Home.fig' } })
  assert.equal(res.ok, true)
  assert.equal(res.result.saved, true)
  assert.equal(res.result.source, 'disk')
  assert.equal(res.result.noOp, true)
  assert.match(res.result.note, /no new write occurred/)
})

test('R2: enqueueEditorOp serializes calls per editor in FIFO order and runs different editors in parallel', async () => {
  const editorA = {}
  const editorB = {}
  const order = []
  const delay = (ms) => new Promise((r) => setTimeout(r, ms))

  await Promise.all([
    enqueueEditorOp(editorA, async () => {
      order.push('A1-start')
      await delay(30)
      order.push('A1-end')
    }),
    enqueueEditorOp(editorA, async () => {
      order.push('A2-start')
      await delay(5)
      order.push('A2-end')
    }),
    enqueueEditorOp(editorB, async () => {
      order.push('B1-start')
      await delay(5)
      order.push('B1-end')
    }),
  ])

  assert.ok(order.indexOf('A1-end') < order.indexOf('A2-start'), 'A2 must wait for A1')
  assert.ok(order.indexOf('B1-end') < order.indexOf('A1-end'), 'editorB runs concurrently with editorA')
})

test('R4: resolveTarget accepts matching document_id/path and rejects mismatch with TARGET_MISMATCH', () => {
  const same = resolveTarget({ document_id: 'Design\\Home.fig', path: './Design/Home.fig', page_id: 'p1' })
  assert.equal(same.documentPath, 'Design/Home.fig')
  assert.equal(same.pageId, 'p1')
  assert.equal(same.source, 'named')

  assert.throws(
    () => resolveTarget({ document_id: 'a.fig', path: 'b.fig' }),
    /TARGET_MISMATCH/,
  )

  const active = resolveTarget({})
  assert.equal(active.documentPath, undefined)
  assert.equal(active.source, 'active_tab')
})

test('R4 & R6: createMcpRpcSender attaches target metadata and undo/redo reason', async () => {
  const rpc = createMcpRpcSender({
    listDocuments: () => [],
    openDocument: async (p) => ({ path: p, name: p, open: true, active: true, dirty: false, mounted: true, source: 'live' }),
    closeDocument: async () => {},
    activateDocument: async () => {},
    createDocument: async (p) => ({ path: p, name: p, open: true, active: true, dirty: false, mounted: true, source: 'live' }),
    saveDocument: async () => {},
    listRecentDocuments: () => [],
    undo: async () => false,
    redo: async () => ({ ok: false, reason: 'NOT_MOUNTED', documentId: 'a.fig', source: 'named' }),
    getSettings: () => ({}),
    updateSettings: async (p) => p,
    getCodegenPrompt: async () => '',
    executeCoreTool: async (command, args, documentPath) => ({ command, args, documentPath }),
  })

  const activeCall = await rpc({ command: 'tool', args: { name: 'get_selection', args: {} } })
  assert.deepEqual(activeCall.result.target, { document_id: null, page_id: null, source: 'active_tab' })

  const namedCall = await rpc({ command: 'tool', args: { name: 'get_selection', document_id: 'a.fig', args: { page_id: 'p1' } } })
  assert.deepEqual(namedCall.result.target, { document_id: 'a.fig', page_id: 'p1', source: 'named' })

  await assert.rejects(
    rpc({ command: 'save_document', args: { document_id: 'a.fig', path: 'b.fig' } }),
    /TARGET_MISMATCH/,
  )

  const undoRes = await rpc({ command: 'undo', args: {} })
  assert.equal(undoRes.result.undone, false)
  assert.equal(undoRes.result.reason, 'NOTHING_TO_UNDO')
  assert.equal(undoRes.result.target.source, 'active_tab')

  const redoRes = await rpc({ command: 'redo', args: { document_id: 'a.fig' } })
  assert.equal(redoRes.result.redone, false)
  assert.equal(redoRes.result.reason, 'NOT_MOUNTED')
  assert.equal(redoRes.result.target.source, 'named')
})

test('R7: transaction tools are registered in LIVE_ONLY_TOOLS', () => {
  for (const name of ['begin_transaction', 'commit_transaction', 'rollback_transaction']) {
    assert.equal(LIVE_ONLY_TOOLS.has(name), true, name)
  }
})
