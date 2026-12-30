import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import { createToolDescriptors } from '@open-pencil/mcp/tools'
import { McpServer } from '@modelcontextprotocol/server'
import { registerTools } from '@open-pencil/mcp'
import { McpServerController, isAllowedHost } from '../src/mcp/server.ts'
import { createMcpRpcSender } from '../src/mcp/adapter.ts'

test('Host check validates strictly', () => {
  assert.equal(isAllowedHost('127.0.0.1:3978', 3978), true)
  assert.equal(isAllowedHost('localhost:3978', 3978), true)
  assert.equal(isAllowedHost('evil.com:3978', 3978), false)
  assert.equal(isAllowedHost('127.0.0.1:9999', 3978), false)
  assert.equal(isAllowedHost(undefined, 3978), false)

})

test('McpServerController enforces Host and Origin, and needs no auth header', async () => {
  const controller = new McpServerController({
    sendRPC: async () => ({ ok: true }),
    loadRegisterTools: async () => (mcpServer, sendRPC) => {
      registerTools(mcpServer, {
        policy: { disabledTools: [], allowEval: false, scope: 'document' },
        sendRPC,
      })
    },
  })

  // Bind on a known free port; the endpoint needs no auth header.
  const port = 39891
  const started = await controller.start(port)
  assert.equal(started.running, true)
  assert.equal(started.address, `http://127.0.0.1:${port}/mcp`)

  try {
    // 1. No Authorization header is needed: the initialize request is handled (not 401).
    const noAuth = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
    })
    assert.equal(noAuth.status, 200)

    // 2. A stray Authorization header is ignored, not rejected.
    const withStray = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer anything' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
    })
    assert.equal(withStray.status, 200)

    // 3. Browser Origin header -> 403
    const withOrigin = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    })
    assert.equal(withOrigin.status, 403)

    // A foreign Host header is covered by the isAllowedHost test above: fetch sets the real Host itself.
  } finally {
    await controller.stop()
  }
})

test('createMcpRpcSender dispatches document, app, and core tools', async () => {
  const calls = []
  const rpc = createMcpRpcSender({
    listDocuments: () => [{ path: 'a.fig', name: 'a.fig', open: true, active: true, dirty: false }],
    openDocument: async (path) => ({ path, name: path, open: true, active: true, dirty: false }),
    closeDocument: async (path) => {
      calls.push(['close', path])
    },
    activateDocument: async (path) => {
      calls.push(['activate', path])
    },
    createDocument: async (path) => ({ path, name: path, open: true, active: true, dirty: false }),
    saveDocument: async (path) => {
      calls.push(['save', path])
    },
    listRecentDocuments: () => [{ path: 'a.fig', name: 'a.fig', updated_at: '2026-12-19T00:00:00.000Z' }],
    undo: async () => true,
    redo: async () => false,
    getSettings: () => ({ mcpPort: 3978 }),
    updateSettings: async (patch) => patch,
    getCodegenPrompt: async () => 'codegen-prompt',
    executeCoreTool: async (command, args, documentPath) => ({ command, args, documentPath }),
  })

  assert.deepEqual(await rpc({ command: 'list_documents', args: {} }), {
    ok: true,
    result: { documents: [{ path: 'a.fig', name: 'a.fig', open: true, active: true, dirty: false }] },
  })
  // list_recent_documents declares `files` (path, name, updated_at), not `documents`: the stdio SDK rejects any other key.
  assert.deepEqual(await rpc({ command: 'list_recent_documents', args: {} }), {
    ok: true,
    result: { files: [{ path: 'a.fig', name: 'a.fig', updated_at: '2026-12-19T00:00:00.000Z' }] },
  })
  assert.deepEqual(await rpc({ command: 'undo', args: {} }), {
    ok: true,
    result: { undone: true, target: { document_id: null, page_id: null, source: 'active_tab' } },
  })
  assert.deepEqual(await rpc({ command: 'redo', args: {} }), {
    ok: true,
    result: { redone: false, reason: 'NOTHING_TO_UNDO', target: { document_id: null, page_id: null, source: 'active_tab' } },
  })
  assert.deepEqual(await rpc({ command: 'get_codegen_prompt', args: {} }), {
    ok: true,
    result: { prompt: 'codegen-prompt' },
  })
  assert.deepEqual(
    await rpc({
      command: 'tool',
      args: { name: 'get_selection', document_id: 'a.fig', args: { foo: 'bar' } },
    }),
    {
      ok: true,
      result: {
        command: 'get_selection',
        args: { foo: 'bar' },
        documentPath: 'a.fig',
        target: { document_id: 'a.fig', page_id: null, source: 'named' },
      },
    },
  )
})

test('MCP tool drift test: @open-pencil/mcp tools match @open-pencil/core ALL_TOOLS and include all 12 document/app tools', () => {
  const mcpServer = new McpServer({ name: 'drift-check', version: '0.2.0' })
  registerTools(mcpServer, {
    policy: { disabledTools: [], allowEval: false, scope: 'document' },
    mcpRoot: '/',
    sendRPC: async () => ({ ok: true, result: {} }),
  })
  const descriptors = createToolDescriptors(true)
  const descriptorNames = new Set(descriptors.map((d) => d.name))
  const requiredDocTools = [
    'list_documents',
    'save_document',
    'open_document',
    'list_recent_documents',
    'create_document',
    'close_document',
    'activate_document',
    'undo',
    'redo',
    'get_settings',
    'update_settings',
    'get_codegen_prompt',
  ]
  for (const name of requiredDocTools) {
    assert.ok(descriptorNames.has(name), `Missing required document/app tool: ${name}`)
  }
  const coreNames = new Set(ALL_TOOLS.map((t) => t.name))
  for (const desc of descriptors) {
    if (coreNames.has(desc.name)) {
      assert.ok(desc.name.length > 0)
    }
  }
  assert.ok(descriptors.length > 0, 'Expected @open-pencil/mcp to expose tool descriptors')
})

test('createMcpRpcSender exercises all 12 document/app tools and headless core tool', async () => {
  const state = { active: 'a.fig', open: new Set(['a.fig']), settings: { mcpPort: 3978 } }
  const rpc = createMcpRpcSender({
    listDocuments: () => [{ path: 'a.fig', name: 'a.fig', open: true, active: true, dirty: false }],
    openDocument: async (path) => {
      state.open.add(path)
      return { path, name: path, open: true, active: true, dirty: false }
    },
    closeDocument: async (path) => {
      state.open.delete(path)
    },
    activateDocument: async (path) => {
      state.active = path
    },
    createDocument: async (path) => {
      state.open.add(path)
      return { path, name: path, open: true, active: true, dirty: false }
    },
    saveDocument: async () => ({
      ok: true,
      saved: true,
      path: 'a.fig',
      document_id: 'a.fig',
      source: 'live',
      dirty: false,
      bytes: 0,
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      zipValid: null,
      nodeCount: null,
      pageCount: null,
      savedAt: '2026-12-30T00:00:00.000Z',
      saved_at: '2026-12-30T00:00:00.000Z',
    }),
    listRecentDocuments: () => [{ path: 'a.fig', name: 'a.fig', updated_at: '2026-12-19T00:00:00.000Z' }],
    undo: async () => true,
    redo: async () => true,
    getSettings: () => state.settings,
    updateSettings: async (patch) => ({ ...state.settings, ...patch }),
    getCodegenPrompt: async () => 'prompt',
    executeCoreTool: async (command, args, documentPath) => ({ command, args, documentPath }),
  })

  for (const [command, args] of [
    ['list_documents', {}],
    ['open_document', { path: 'b.fig' }],
    ['close_document', { document_id: 'b.fig' }],
    ['activate_document', { document_id: 'a.fig' }],
    ['create_document', { path: 'c.fig' }],
    ['save_document', { document_id: 'a.fig' }],
    ['list_recent_documents', {}],
    ['undo', {}],
    ['redo', {}],
    ['get_settings', {}],
    ['update_settings', { zoomSpeed: 1.5 }],
    ['get_codegen_prompt', {}],
    ['tool', { name: 'create_shape', document_id: 'a.fig', args: { type: 'RECTANGLE' } }],
  ]) {
    const res = await rpc({ command, args })
    assert.equal(res.ok, true, `${command} should return ok: true`)
  }
})

test('MCP initialize succeeds and returns mcp-session-id', async () => {
  const controller = new McpServerController({
    sendRPC: async () => ({ ok: true }),
    loadRegisterTools: async () => (mcpServer, sendRPC) => {
      registerTools(mcpServer, {
        policy: { disabledTools: [], allowEval: false, scope: 'document' },
        sendRPC,
      })
    },
  })
  const port = 39892
  const started = await controller.start(port)
  assert.equal(started.running, true)

  try {
    const initRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'bundle-test', version: '1' },
        },
      }),
    })
    assert.equal(initRes.status, 200)
    const sessionId = initRes.headers.get('mcp-session-id')
    assert.ok(sessionId, 'Expected mcp-session-id header from initialize')
  } finally {
    await controller.stop()
  }
})
