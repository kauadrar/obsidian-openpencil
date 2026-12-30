// The stdio MCP entry point (spec 34). Clients launch it with command and args. It lists the OpenPencil tools,
// routes each call to the running plugin or to the .fig on disk (see route.ts and bridge.ts), and never sends an
// auth header. Node-only: bundled into bin/openpencil-mcp.mjs.
import { join } from 'node:path'
import { configuredExportRoots, configuredPort, pluginDirFromBin } from './paths'
import { createDocumentFile, listDesignFiles, listRecentDesignFiles, readDocumentFile, resolveVaultRoot, writeDocumentFile } from './vault-files'
import { blankFigBytes } from './blank-fig'
import { setCanvasKitLocator } from '@open-pencil/core/canvaskit'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { registerTools } from '@open-pencil/mcp'
import { installFontTool } from '../font-tool.ts'
import { registerPrototypeMcpTools } from '../editor/prototype/mcp/tools.ts'
import { executeHeadlessTool } from './headless'
import { resolveExportRoots } from './export-paths'
import { registerExportAndVerifyTools, wrapExportToolRegistration } from './export-tools'

/** The real implementations the router runs with: the vault's files on disk, and the live plugin. */
function routerDeps(vaultRoot: string): RouterDeps {
  return {
    liveReachable,
    routeTool,
    callLive,
    vault: {
      listDesignFiles: () => listDesignFiles(vaultRoot),
      listRecentFiles: () => listRecentDesignFiles(vaultRoot),
      createDocumentFile: (name, bytes) => createDocumentFile(vaultRoot, name, bytes),
      readDocumentFile: (name) => readDocumentFile(vaultRoot, name),
      writeDocumentFile,
    },
    executeTool: executeHeadlessTool,
    blankDocument: blankFigBytes,
  }
}

import { liveReachable } from './bridge'
import { routeTool } from './route'
import { routeRpc, type RouterDeps } from './router'
import { callLive } from './session'

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** Tools the stdio server offers: all of them, with eval only when OPENPENCIL_MCP_EVAL=1 (as the SDK's bridge does). */
function stdioPolicy(): { disabledTools: string[]; allowEval: boolean; scope: 'document' } {
  const disabled = (process.env.OPENPENCIL_MCP_DISABLED_TOOLS ?? '').split(',').map((t) => t.trim()).filter(Boolean)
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

  // Allowed write roots: [vaultRoot, ...exportRoots (from data.json & OPENPENCIL_MCP_ROOT), <tmp>/openpencil-exports].
  const allowedRoots = resolveExportRoots(vaultRoot, {
    configuredRoots: configuredExportRoots(pluginDir),
    envRoot: process.env.OPENPENCIL_MCP_ROOT,
  })
  const spec63Ctx = {
    vaultRoot,
    allowedRoots,
    isLive: () => liveReachable(port),
  }

  // The same registration as the plugin's MCP server, so the tool names and schemas match. Each call goes to
  // sendRPC, which routes it to the live plugin or to the file on disk. export_image & export_pdf are wrapped
  // with Spec 63 scale disclosure, safe path writes, and inline PDF guard.
  const sendRPC = async (body: Record<string, unknown>) => routeRpc(routerDeps(vaultRoot), port, body)
  const wrappedServer = wrapExportToolRegistration(server, spec63Ctx)
  registerTools(wrappedServer, {
    policy: stdioPolicy(),
    mcpRoot: allowedRoots,
    sendRPC,
  })

  // Spec 63 batch export & screen verification gate tools.
  registerExportAndVerifyTools(server, spec63Ctx)

  // Spec 55 prototype_* tools share the same definitions as the HTTP endpoint and route to the live plugin.
  const callDocTool = async (command: string, args: Record<string, unknown>) => {
    const res = (await sendRPC({ command, args })) as { ok?: boolean; result?: unknown; error?: string }
    if (res.ok === false) {
      return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
  }
  registerPrototypeMcpTools(server, callDocTool)

  const transport = new StdioServerTransport()
  await server.connect(transport)
  runRequestsInOrder(transport)
}

/**
 * Runs the client's requests one at a time, in the order they arrive. A client may send a create and a shape before the
 * create's reply, and the SDK can start the shape first; the shape must find the file the create made. Each request
 * waits until its reply is sent. Notifications do not wait.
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
