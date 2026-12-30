import test from 'node:test'
import assert from 'node:assert/strict'
import { McpServer } from '@modelcontextprotocol/server'
import { registerTools } from '@open-pencil/mcp'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import { createMcpRpcSender } from '../src/mcp/adapter.ts'
import {
  applyTargetPage,
  filterRecentDocuments,
  getOwningPageId,
  normalizeGetPageTreeArgs,
  resolveStrictPageId,
  resolveSwitchPageTarget,
} from '../src/mcp/page-target.ts'
import { routeTool } from '../src/stdio/route.ts'
import { routeRpc } from '../src/stdio/router.ts'
import {
  LIST_RECENT_DOCUMENTS_SCHEMA,
  wrapSpec62ToolRegistration,
} from '../src/stdio/spec62/patch.ts'
import { registerSpec62McpTools } from '../src/stdio/spec62/tools.ts'
import { registerPrototypeMcpTools } from '../src/editor/prototype/mcp/tools.ts'
import { registerTransactionMcpTools } from '../src/mcp/transaction-tools.ts'
import { ENHANCED_CORE_TOKEN_TOOLS, registerTokensMcpTools } from '../src/editor/tokens/mcp/tools.ts'
import { registerComponentMcpTools } from '../src/editor/components/mcp/tools.ts'

function makeFakeDoc() {
  const nodes = new Map([
    ['0:1', { id: '0:1', name: 'Page 1', type: 'CANVAS', parentId: null }],
    ['0:2', { id: '0:2', name: 'Components', type: 'CANVAS', parentId: null }],
    ['1:1', { id: '1:1', name: 'Header', type: 'FRAME', parentId: '0:1' }],
    ['2:1', { id: '2:1', name: 'Button', type: 'COMPONENT', parentId: '0:2' }],
  ])
  const pages = [nodes.get('0:1'), nodes.get('0:2')]
  const graph = {
    getPages: () => pages,
    getNode: (id) => nodes.get(id) ?? null,
  }
  const figma = {
    currentPage: nodes.get('0:1'),
    getNodeById: (id) => nodes.get(id) ?? null,
  }
  return { graph, figma, nodes }
}

test('page addressing: resolveStrictPageId validates CANVAS IDs strictly', () => {
  const { graph } = makeFakeDoc()
  assert.equal(resolveStrictPageId(graph, undefined, 'app.fig'), undefined)
  assert.equal(resolveStrictPageId(graph, '0:2', 'app.fig'), '0:2')
  // Empty string is INVALID_ARGUMENT, never treated as absent.
  assert.throws(() => resolveStrictPageId(graph, '', 'app.fig'), /INVALID_ARGUMENT/)
  assert.throws(() => resolveStrictPageId(graph, '   ', 'app.fig'), /INVALID_ARGUMENT/)
  // Names are NOT accepted in page_id.
  assert.throws(
    () => resolveStrictPageId(graph, 'Components', 'app.fig'),
    /PAGE_NOT_FOUND.*Page "Components" not found in document "app\.fig"/,
  )
  // Non-CANVAS node ID is PAGE_NOT_FOUND.
  assert.throws(
    () => resolveStrictPageId(graph, '2:1', 'app.fig'),
    /PAGE_NOT_FOUND.*Page "2:1" not found in document "app\.fig"/,
  )
})

test('page addressing: applyTargetPage switches figma.currentPage and checks PAGE_MISMATCH', () => {
  const { graph, figma } = makeFakeDoc()
  assert.equal(getOwningPageId(graph, '2:1'), '0:2')
  const applied = applyTargetPage(graph, figma, { page_id: '0:2', root_id: '2:1' }, { documentId: 'app.fig' })
  assert.equal(applied, '0:2')
  assert.equal(figma.currentPage.id, '0:2')

  // Cross-page node argument throws PAGE_MISMATCH.
  assert.throws(
    () => applyTargetPage(graph, figma, { page_id: '0:2', root_id: '1:1' }, { documentId: 'app.fig' }),
    /PAGE_MISMATCH.*Node "1:1" is not on page "0:2"/,
  )

  // Omitting page_id uses fallbackCurrentPageId.
  applyTargetPage(graph, figma, {}, { fallbackCurrentPageId: '0:1' })
  assert.equal(figma.currentPage.id, '0:1')
})

test('switch_page: resolves page/page_id and detects conflicts', () => {
  const { graph } = makeFakeDoc()
  assert.deepEqual(resolveSwitchPageTarget(graph, { page_id: '0:2' }, 'app.fig'), {
    id: '0:2',
    name: 'Components',
  })
  assert.deepEqual(resolveSwitchPageTarget(graph, { page: 'Components' }, 'app.fig'), {
    id: '0:2',
    name: 'Components',
  })
  assert.deepEqual(resolveSwitchPageTarget(graph, { page: 'Components', page_id: '0:2' }, 'app.fig'), {
    id: '0:2',
    name: 'Components',
  })
  assert.throws(
    () => resolveSwitchPageTarget(graph, { page: 'Page 1', page_id: '0:2' }, 'app.fig'),
    /ARGUMENT_CONFLICT.*"page" and "page_id" disagree/,
  )
  assert.throws(() => resolveSwitchPageTarget(graph, {}, 'app.fig'), /INVALID_ARGUMENT/)
  assert.throws(() => resolveSwitchPageTarget(graph, { page_id: '1:1' }, 'app.fig'), /PAGE_NOT_FOUND/)
})

test('get_page_tree: normalizes depth / max_depth aliases and rejects conflicts', () => {
  assert.deepEqual(normalizeGetPageTreeArgs({ max_depth: 2 }), { depth: 2 })
  assert.deepEqual(normalizeGetPageTreeArgs({ depth: 2, max_depth: 2 }), { depth: 2 })
  assert.throws(
    () => normalizeGetPageTreeArgs({ depth: 2, max_depth: 3 }),
    /ARGUMENT_CONFLICT.*"depth" and "max_depth" disagree/,
  )
  assert.throws(() => normalizeGetPageTreeArgs({ max_depth: 0 }), /INVALID_ARGUMENT/)
})

test('list_recent_documents: filters by document_id/path, returns [] when missing, ignores agent_name', () => {
  const files = [
    { path: 'a.fig', name: 'a.fig', updated_at: '2026-01-01T00:00:00.000Z' },
    { path: 'b.fig', name: 'b.fig', updated_at: '2026-01-02T00:00:00.000Z' },
  ]
  assert.deepEqual(filterRecentDocuments(files, {}), files)
  assert.deepEqual(filterRecentDocuments(files, { agent_name: 'qa' }), files)
  assert.deepEqual(filterRecentDocuments(files, { document_id: 'b.fig' }), [files[1]])
  assert.deepEqual(filterRecentDocuments(files, { path: './a.fig' }), [files[0]])
  assert.deepEqual(filterRecentDocuments(files, { document_id: 'missing.fig' }), [])
  assert.throws(
    () => filterRecentDocuments(files, { document_id: 'a.fig', path: 'b.fig' }),
    /DOCUMENT_MISMATCH/,
  )
})

test('transport: adapter.ts and router.ts forward page_id on tool RPC calls', async () => {
  let seenArgs = null
  const send = createMcpRpcSender({
    listDocuments: () => [],
    openDocument: async (p) => ({ path: p, name: p, open: true, active: true, dirty: false }),
    closeDocument: async () => {},
    activateDocument: async () => {},
    createDocument: async (p) => ({ path: p, name: p, open: true, active: true, dirty: false }),
    saveDocument: async () => {},
    listRecentDocuments: () => [
      { path: 'a.fig', name: 'a.fig', updated_at: '2026-01-01T00:00:00.000Z' },
      { path: 'b.fig', name: 'b.fig', updated_at: '2026-01-02T00:00:00.000Z' },
    ],
    undo: async () => false,
    redo: async () => false,
    getSettings: () => ({}),
    updateSettings: async (p) => p,
    getCodegenPrompt: async () => '',
    executeCoreTool: async (_cmd, toolArgs) => {
      seenArgs = toolArgs
      return { ok: true }
    },
  })

  await send({ command: 'tool', args: { name: 'query_nodes', document_id: 'a.fig', page_id: '0:2', args: { selector: '//FRAME' } } })
  assert.equal(seenArgs.page_id, '0:2')

  const filtered = await send({ command: 'list_recent_documents', args: { document_id: 'a.fig', agent_name: 'a' } })
  assert.equal(filtered.result.files.length, 1)
  assert.equal(filtered.result.files[0].path, 'a.fig')

  let diskToolArgs = null
  await routeRpc(
    {
      blankDocument: async () => new Uint8Array(),
      liveReachable: async () => false,
      routeTool,
      callLive: async () => ({}),
      vault: {
        listDesignFiles: () => ['a.fig'],
        listRecentFiles: () => [{ path: 'a.fig', name: 'a.fig', updated_at: '2026-01-01T00:00:00.000Z' }],
        createDocumentFile: () => 'x.fig',
        readDocumentFile: () => ({ file: 'a.fig', data: new Uint8Array() }),
        writeDocumentFile: () => {},
      },
      executeTool: async (_data, _ext, _tool, toolArgs) => {
        diskToolArgs = toolArgs
        return { output: {} }
      },
    },
    0,
    { command: 'tool', args: { name: 'query_nodes', document_id: 'a.fig', page_id: '0:2', args: { selector: '//FRAME' } } },
  )
  assert.equal(diskToolArgs.page_id, '0:2')

  await assert.rejects(
    () =>
      routeRpc(
        {
          blankDocument: async () => new Uint8Array(),
          liveReachable: async () => false,
          routeTool,
          callLive: async () => ({}),
          vault: {
            listDesignFiles: () => ['a.fig'],
            listRecentFiles: () => [],
            createDocumentFile: () => 'x.fig',
            readDocumentFile: () => ({ file: 'a.fig', data: new Uint8Array() }),
            writeDocumentFile: () => {},
          },
          executeTool: async () => ({ output: {} }),
        },
        0,
        { command: 'switch_page', args: { page_id: '0:2' } },
      ),
    /needs Obsidian to be running/,
  )
})

const R2_PATH_TOOLS = new Set([
  'create_document',
  'open_document',
  'save_document',
  'close_document',
  'activate_document',
  'undo',
  'redo',
  'list_recent_documents',
  'export_image',
  'export_pdf',
  'export_svg',
  'export_jsx',
  'export_css',
  'export_html',
  'export_tailwind',
  'export_tokens',
  'export_code',
  'export_design_tokens',
  'get_jsx',
])

const VECTOR_PATH_TOOLS = new Set([
  'create_vector',
  'set_path',
])

const R4_NO_DOC_TOOLS = new Set([
  'get_settings',
  'update_settings',
  'list_documents',
  'get_codegen_prompt',
  'get_authoring_reference',
  'commit_transaction',
  'rollback_transaction',
  'list_libraries',
])

test('schema parity: all registered tools match R1-R4 rules and Spec 65 key contracts', () => {
  const registered = new Map()
  const fakeServer = {
    server: { getClientVersion: () => ({ name: 'parity-test' }) },
    registerTool(name, config, cb) {
      registered.set(name, { config, cb })
      return { enabled: true, enable() {}, disable() {}, remove() {}, update() {} }
    },
  }
  const sendRPC = async () => ({ ok: true, result: {} })
  const callText = async () => ({ content: [{ type: 'text', text: '{}' }] })
  const wrapped = wrapSpec62ToolRegistration(fakeServer, sendRPC)
  registerTools(wrapped, {
    policy: { disabledTools: [...ENHANCED_CORE_TOKEN_TOOLS], allowEval: false, scope: 'document' },
    mcpRoot: ['/tmp'],
    sendRPC,
  })
  // Mirror src/editor/index.ts override for list_recent_documents schema.
  fakeServer.registerTool(
    'list_recent_documents',
    { description: 'List recent', inputSchema: toolStandardJSONSchema(LIST_RECENT_DOCUMENTS_SCHEMA) },
    callText,
  )
  registerPrototypeMcpTools(fakeServer, callText)
  registerTransactionMcpTools(fakeServer, callText)
  registerTokensMcpTools(fakeServer, callText)
  registerComponentMcpTools(fakeServer, callText)
  registerSpec62McpTools(fakeServer, callText)

  const propsOf = (name) => {
    const entry = registered.get(name)
    assert.ok(entry, `tool ${name} should be registered`)
    const schema = entry.config.inputSchema
    if (schema && typeof schema.toJSONSchema === 'function') {
      return Object.keys(schema.toJSONSchema().properties ?? {})
    }
    if (schema && typeof schema === 'object' && 'properties' in schema) {
      return Object.keys(schema.properties ?? {})
    }
    if (schema && schema['~standard']?.jsonSchema?.input) {
      return Object.keys(schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }).properties ?? {})
    }
    return []
  }

  // Specific Spec 65 contracts.
  assert.equal(propsOf('get_node').includes('path'), false, 'get_node must not declare path')
  assert.equal(propsOf('get_node').includes('document_id'), true, 'get_node must declare document_id')
  assert.equal(propsOf('spec62_get_node').includes('path'), false, 'spec62_get_node must not declare path')
  assert.equal(propsOf('list_components').includes('path'), false, 'list_components must not declare path')
  assert.equal(propsOf('get_page_tree').includes('depth'), true)
  assert.equal(propsOf('get_page_tree').includes('max_depth'), true)
  assert.equal(propsOf('get_page_tree').includes('page_id'), true)
  assert.equal(propsOf('switch_page').includes('page'), true)
  assert.equal(propsOf('switch_page').includes('page_id'), true)
  assert.equal(propsOf('list_recent_documents').includes('document_id'), true)
  assert.equal(propsOf('list_recent_documents').includes('path'), true)
  assert.equal(propsOf('list_recent_documents').includes('agent_name'), true)

  // R1-R4 classification across every registered tool.
  const counts = { R1: 0, R2: 0, R3: 0, R4: 0 }
  const unclassified = []
  for (const name of registered.keys()) {
    const keys = propsOf(name)
    const hasDoc = keys.includes('document_id')
    const hasPath = keys.includes('path')
    if (hasDoc && hasPath && R2_PATH_TOOLS.has(name)) {
      counts.R3 += 1
    } else if (hasPath && R2_PATH_TOOLS.has(name)) {
      counts.R2 += 1
    } else if (hasDoc && !hasPath) {
      counts.R1 += 1
    } else if (hasDoc && hasPath && VECTOR_PATH_TOOLS.has(name)) {
      // Vector `path` is SVG path data, not a document/file path.
      counts.R1 += 1
    } else if (!hasDoc && !hasPath && R4_NO_DOC_TOOLS.has(name)) {
      counts.R4 += 1
    } else {
      unclassified.push({ name, hasDoc, hasPath })
    }
  }
  console.log('Spec 65 R1-R4 counts:', counts, 'total:', registered.size)
  assert.deepEqual(unclassified, [], `Unclassified tools: ${JSON.stringify(unclassified)}`)
})
