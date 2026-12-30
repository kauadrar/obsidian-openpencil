// The stdio MCP entry point (spec 34 / spec 57 / spec 63). Clients launch it with command and args. It lists the
// OpenPencil tools, routes each call to the running plugin or to the .fig on disk (see route.ts and bridge.ts), and
// never sends an auth header. Node-only: bundled into bin/openpencil-mcp.mjs.
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { configuredExportRoots, configuredPort, pluginDirFromBin } from './paths'
import { createDocumentFile, linkedOutsideVault, listDesignFiles, listRecentDesignFiles, readDocumentFile, resolveVaultRoot, writeDocumentFile } from './vault-files'
import { blankFigBytes } from './blank-fig'
import { guardFileOutputs } from './file-outputs'
import { setCanvasKitLocator } from '@open-pencil/core/canvaskit'
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import { parseFigFile } from '@open-pencil/core/io/formats/fig'
import { penFormat } from '@open-pencil/core/io'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { registerTools } from '@open-pencil/mcp'
import { installFontTool } from '../font-tool.ts'
import { checkGlyphs, createGraphGlyphChecker, installSpec62ToolPatches, registerSpec62McpTools, wrapSpec62ToolRegistration } from './spec62/index.ts'
import { EXPORT_WRITE_CAPABILITY } from '../export/spec69.ts'
import { registerPrototypeMcpTools } from '../editor/prototype/mcp/tools.ts'
import { registerTransactionMcpTools } from '../mcp/transaction-tools.ts'
import { ENHANCED_CORE_TOKEN_TOOLS, registerTokensMcpTools } from '../editor/tokens/mcp/tools.ts'
import {
  ENHANCED_CORE_COMPONENT_TOOLS,
  registerComponentMcpTools,
} from '../editor/components/mcp/tools.ts'
import { executeHeadlessTool } from './headless'
import { liveReachable } from './bridge'
import { addErrorCodes } from '../mcp/error-code'
import { addBaseVersion } from '../mcp/base-version.ts'
import { keepErrorPayloads } from './error-payload'
import { routeTool } from './route'
import { createLiveStateTracker, routeRpc, type RouterDeps } from './router'
import { callLive } from './session'
import { resolveExportRoots } from './export-paths'
import { registerExportAndVerifyTools, wrapExportToolRegistration } from './export-tools'

const MUTATING_TOOLS = new Set(ALL_TOOLS.filter((t) => t.mutates).map((t) => t.name))
const liveness = createLiveStateTracker()

async function parseCounts(data: Uint8Array, ext: 'fig' | 'pen'): Promise<{ nodeCount: number; pageCount: number }> {
  let graph
  if (ext === 'fig') {
    graph = await parseFigFile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  } else {
    if (!penFormat.readDocument) throw new Error('OpenPencil cannot read .pen files.')
    graph = (await penFormat.readDocument({ data })).graph
  }
  const pages = graph.getPages()
  let nodeCount = 0
  for (const page of pages) {
    const stack = [...graph.getChildren(page.id).map((n) => n.id)]
    while (stack.length > 0) {
      const id = stack.pop()!
      nodeCount += 1
      const node = graph.getNode(id)
      if (node) stack.push(...node.childIds)
    }
  }
  return { nodeCount, pageCount: pages.length }
}

/** The real implementations the router runs with: the vault's files on disk, and the live plugin. */
function routerDeps(vaultRoot: string): RouterDeps {
  return {
    liveReachable,
    routeTool,
    callLive,
    liveness,
    isToolMutating: (tool) => MUTATING_TOOLS.has(tool),
    parseCounts,
    vault: {
      lockScope: vaultRoot,
      listDesignFiles: () => listDesignFiles(vaultRoot),
      listRecentFiles: () => listRecentDesignFiles(vaultRoot),
      createDocumentFile: (name, bytes) => createDocumentFile(vaultRoot, name, bytes),
      readDocumentFile: (name) => readDocumentFile(vaultRoot, name),
      writeDocumentFile: (file, data) => writeDocumentFile(vaultRoot, file, data),
    },
    executeTool: (data, ext, tool, args, documentPath) => {
      let savedAt: string | undefined
      if (tool === 'prototype_audit' && documentPath) {
        try {
          savedAt = statSync(resolve(vaultRoot, documentPath)).mtime.toISOString()
        } catch {
          savedAt = undefined
        }
      }
      return executeHeadlessTool(data, ext, tool, args, { vaultRoot, documentPath, savedAt })
    },
    blankDocument: blankFigBytes,
  }
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** Tools the stdio server offers: all of them, with eval only when OPENPENCIL_MCP_EVAL=1 (as the SDK's bridge does). */
function stdioPolicy(): { disabledTools: string[]; allowEval: boolean; scope: 'document' } {
  const disabled = (process.env.OPENPENCIL_MCP_DISABLED_TOOLS ?? '').split(',').map((t) => t.trim()).filter(Boolean)
  for (const name of ENHANCED_CORE_TOKEN_TOOLS) {
    if (!disabled.includes(name)) disabled.push(name)
  }
  for (const name of ENHANCED_CORE_COMPONENT_TOOLS) {
    if (!disabled.includes(name)) disabled.push(name)
  }
  return { disabledTools: disabled, allowEval: process.env.OPENPENCIL_MCP_EVAL === '1', scope: 'document' }
}

async function main(): Promise<void> {
  // CanvasKit's binary is shipped beside the bin (bin/canvaskit.wasm, see scripts/build-stdio.mjs), not in node_modules.
  setCanvasKitLocator((file) => new URL(`./${file}`, import.meta.url).href)
  const pluginDir = pluginDirFromBin(import.meta.url)
  const port = configuredPort(argValue('--port'), pluginDir)
  // The vault root: derived from the plugin folder (the bin lives in <vault>/.obsidian/plugins/<id>/bin). --vault overrides.
  const vaultRoot = resolveVaultRoot(argValue('--vault'), pluginDir)
  const server = new McpServer({ name: 'openpencil', version: '0.5.0' })

  // The font tool's description and its installed-font listing (spec 49). Installed before registration, since
  // `tools/list` reads the descriptions once, at registration time.
  installFontTool()
  installSpec62ToolPatches()

  const exportRoots = configuredExportRoots(pluginDir)
  // Allowed write roots: [vaultRoot, ...exportRoots (from data.json & OPENPENCIL_MCP_ROOT), <tmp>/openpencil-exports].
  const allowedRoots = resolveExportRoots(vaultRoot, {
    configuredRoots: exportRoots,
    envRoot: process.env.OPENPENCIL_MCP_ROOT,
  })
  const liveSupportsExportWrite = async (): Promise<boolean> => {
    try {
      const reply = (await callLive(port, 'get_settings', {})) as {
        isError?: boolean
        content?: Array<{ text?: string }>
      }
      if (reply?.isError) return false
      const text = reply?.content?.[0]?.text
      if (!text) return false
      const parsed = JSON.parse(text) as { capabilities?: unknown }
      return Array.isArray(parsed.capabilities) && parsed.capabilities.includes(EXPORT_WRITE_CAPABILITY)
    } catch {
      return false
    }
  }
  const spec63Ctx = {
    vaultRoot,
    allowedRoots,
    exportRoots,
    isLive: () => liveReachable(port),
    liveSupportsExportWrite,
    glyphChecker: createGraphGlyphChecker(),
    checkGlyphsFn: (graph: unknown, ids: readonly string[]) => checkGlyphs(graph as never, ids),
  }

  // The same registration as the plugin's MCP server, so the tool names and schemas match. Each call goes to
  // sendRPC, which routes it to the live plugin or to the file on disk. export_image & export_pdf are wrapped
  // with Spec 63 scale disclosure, safe path writes, and inline PDF guard.
  // Both must run before any tool is registered: they keep `code` and details on the error replies. addErrorCodes
  // goes first, so it sees each reply last.
  addErrorCodes(server)
  const route = (body: Record<string, unknown>) => routeRpc(routerDeps(vaultRoot), port, body)
  const sendRPC = keepErrorPayloads(server, guardFileOutputs({ vaultRoot, allowedRoots, exportRoots }, route))
  addBaseVersion(server, sendRPC)
  const wrappedServer = wrapSpec62ToolRegistration(wrapExportToolRegistration(server, spec63Ctx), sendRPC)
  const origWrapRegister = wrappedServer.registerTool.bind(wrappedServer)
  const stdioServerForCore = Object.create(wrappedServer) as McpServer
  stdioServerForCore.registerTool = ((
    name: string,
    config: Record<string, unknown>,
    cb: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>,
  ) => {
    if (name === 'save_document') {
      const saveSchema = v.strictObject({
        document_id: v.optional(v.string()),
        path: v.optional(v.string()),
        page_id: v.optional(v.string()),
        agent_name: v.optional(v.string()),
      })
      return (origWrapRegister as Function)(
        name,
        { ...config, inputSchema: toolStandardJSONSchema(saveSchema) },
        async (args: Record<string, unknown>) => {
          const res = (await sendRPC({ command: 'save_document', args })) as { ok?: boolean; result?: unknown; error?: string }
          if (res.ok === false) {
            return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
          }
          return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
        },
      )
    }
    if (name === 'create_document') {
      return (origWrapRegister as Function)(name, config, async (args: Record<string, unknown>, extra: unknown) => {
        const linked = linkedOutsideVault(vaultRoot, args.path)
        if (linked === null) return cb(args, extra)
        const { agent_name: _an, ...rpcArgs } = args
        // Errors are worded as the SDK words them.
        const failed = (error: string) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ error }) }], isError: true })
        try {
          const res = (await sendRPC({ command: 'create_document', args: { ...rpcArgs, path: linked } })) as { ok?: boolean; error?: string }
          if (res.ok === false) return failed(res.error ?? 'Unknown error')
          return { content: [{ type: 'text' as const, text: JSON.stringify({ created: true }) }] }
        } catch (err) {
          return failed(err instanceof Error ? err.message : String(err))
        }
      })
    }
    return (origWrapRegister as Function)(name, config, cb)
  }) as McpServer['registerTool']
  registerTools(stdioServerForCore, {
    policy: stdioPolicy(),
    mcpRoot: allowedRoots,
    sendRPC,
  })

  // Spec 63 batch export & screen verification gate tools.
  registerExportAndVerifyTools(server, spec63Ctx)

  // Spec 55 prototype_* tools and Spec 57 transaction tools share definitions with the HTTP endpoint.
  const callDocTool = async (command: string, args: Record<string, unknown>) => {
    try {
      const res = (await sendRPC({ command, args })) as { ok?: boolean; result?: unknown; error?: string }
      if (res.ok === false) {
        return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
      }
      const r = res.result as { __mcpImage?: boolean; data?: string; mimeType?: string; meta?: unknown } | undefined
      if (r && r.__mcpImage === true && typeof r.data === 'string' && typeof r.mimeType === 'string') {
        return {
          content: [
            { type: 'image' as const, data: r.data, mimeType: r.mimeType },
            { type: 'text' as const, text: JSON.stringify(r.meta ?? {}) },
          ],
        }
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
    } catch (err) {
      return {
        content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      }
    }
  }
  const callTextDocTool = async (command: string, args: Record<string, unknown>) => {
    try {
      const res = (await sendRPC({ command, args })) as { ok?: boolean; result?: unknown; error?: string }
      if (res.ok === false) {
        return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
    } catch (err) {
      return {
        content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      }
    }
  }
  registerPrototypeMcpTools(server, callDocTool)
  registerTransactionMcpTools(server, callTextDocTool)
  registerTokensMcpTools(server, callTextDocTool)
  registerComponentMcpTools(server, callTextDocTool)
  registerSpec62McpTools(server, callTextDocTool)

  const transport = new StdioServerTransport()
  await server.connect(transport)
  runRequestsInOrder(transport)
}

/**
 * Runs the client's requests one at a time, in the order they arrive.
 */
function runRequestsInOrder(transport: StdioServerTransport): void {
  type Msg = { id?: string | number; method?: string }
  const dispatch = transport.onmessage as ((message: Msg, extra?: unknown) => void) | undefined
  if (!dispatch) throw new Error('transport has no message handler')
  const replied = new Map<string | number, () => void>()
  const send = transport.send.bind(transport)
  transport.send = (message) => {
    const id = (message as Msg).id
    if (id !== undefined && replied.has(id)) {
      replied.get(id)?.()
      replied.delete(id)
    }
    return send(message)
  }
  let chain: Promise<void> = Promise.resolve()
  transport.onmessage = (message: Msg, extra?: unknown) => {
    chain = chain.then(
      () =>
        new Promise<void>((resolve) => {
          const isRequest = message.method !== undefined && message.id !== undefined
          if (isRequest) replied.set(message.id as string | number, resolve)
          else resolve()
          dispatch(message, extra)
        }),
    )
  }
}

main().catch((err) => {
  process.stderr.write(`openpencil-mcp: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
