// The plugin's live HTTP MCP server, as Obsidian runs it: McpServerController with the editor's own registerMcpTools
// and createMcpRpcSender, over a host that does what src/main.ts does. The editor is bundled from source for Node
// (Vue components and asset URLs stubbed), so no prior build of it is needed.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { createEditor } from '@open-pencil/core'
import { parseFigFile } from '@open-pencil/core/io/formats/fig'
import { createMcpRpcSender } from '../../src/mcp/adapter.ts'
import { loadTab } from '../../src/mcp/deferred-tab.ts'
import { McpServerController } from '../../src/mcp/server.ts'
import { writeVaultExportFileAtomic } from '../../src/export/vault-write.ts'
import { createNodeBatchIo } from '../../src/stdio/export-paths.ts'
import { freePort, repo } from './stdio-vault.mjs'

async function loadEditorModule(name) {
  const outfile = path.join(repo, 'build/test', `editor-${name}.mjs`)
  const mcpSrc = path.join(repo, 'node_modules/@open-pencil/mcp/src')
  await build({
    entryPoints: [path.join(repo, 'src/editor/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile,
    logLevel: 'error',
    plugins: [
      {
        name: 'node-editor',
        setup(b) {
          b.onResolve({ filter: /^#mcp\// }, (a) => ({ path: path.join(mcpSrc, `${a.path.slice(5)}.ts`) }))
          b.onResolve({ filter: /\.(vue|css)$|\?url$|runtime-assets\/install$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: "export default ''", loader: 'js' }))
        },
      },
    ],
  })
  return import(pathToFileURL(outfile).href)
}

/** POSTs one JSON-RPC message and reads the reply, sent as JSON or as one server-sent event. */
function httpClient(url) {
  let session
  let id = 0
  const post = async (message) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    })
    session = res.headers.get('mcp-session-id') ?? session
    const text = await res.text()
    const data = text.split('\n').find((line) => line.startsWith('data:'))
    return data ? JSON.parse(data.slice(5)) : text ? JSON.parse(text) : null
  }
  const call = (method, params) => post({ id: ++id, method, params })
  const tool = async (name, args) => {
    const r = await call('tools/call', { name, arguments: args })
    const content = r.result?.content ?? []
    return { isError: r.result?.isError === true, text: content.find((c) => c.type === 'text')?.text ?? r.error?.message ?? '', raw: r }
  }
  const initialize = async () => {
    await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    await post({ method: 'notifications/initialized' })
  }
  return { call, tool, initialize }
}

/**
 * Starts the server over `vault`. `activePath` is the document in the active tab. With `openTab` it is served from an
 * editor, as an open view is; otherwise every document is read headless from disk. `deferredTab` is a document held by
 * a background tab whose view Obsidian has not loaded yet.
 */
export async function startLiveServer({ vault, activePath, openTab = false, deferredTab, name }) {
  const mod = await loadEditorModule(name)
  const root = fs.realpathSync(vault)
  const read = (file) => new Uint8Array(fs.readFileSync(path.join(root, file)))
  const openEditor = async (file) => createEditor({ graph: await parseFigFile(read(file).buffer) })
  const views = new Map()
  const editor = openTab ? await openEditor(activePath) : null
  if (editor) views.set(activePath, editor)
  const leaves = deferredTab
    ? [
        {
          getViewState: () => ({ state: { file: deferredTab } }),
          loadIfDeferred: async () => {
            if (!views.has(deferredTab)) views.set(deferredTab, await openEditor(deferredTab))
          },
        },
      ]
    : []
  const ctx = {
    writeExportFile: (rel, bytes, options) => writeVaultExportFileAtomic(root, rel, bytes, options),
    batchIo: async () => createNodeBatchIo([root]),
  }
  const sendRPC = createMcpRpcSender({
    getSettings: () => ({ capabilities: ['export_write'] }),
    executeCoreTool: async (command, args, documentPath = activePath) => {
      const context = { ...ctx, documentPath, documentName: path.basename(documentPath, '.fig') }
      if (!views.has(documentPath) && command === 'switch_page') await loadTab(leaves, documentPath)
      const view = views.get(documentPath)
      if (view) return (await mod.executeEditorTool(view, command, args, context)).output
      if (!fs.existsSync(path.join(root, documentPath))) throw new Error(`Design file not found: ${documentPath}`)
      return (await mod.executeHeadlessTool(read(documentPath), 'fig', command, args, context)).output
    },
  })
  const controller = new McpServerController({ sendRPC, loadRegisterTools: async () => mod.registerMcpTools })
  const port = await freePort()
  const status = await controller.start(port)
  if (!status.running) throw new Error(status.error)
  const client = httpClient(status.address)
  await client.initialize()
  return { ...client, port, editor, stop: () => controller.stop() }
}
