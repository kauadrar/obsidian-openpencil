// The stdio MCP entry point (spec 34). Clients launch it with command and args. It lists the OpenPencil tools,
// routes each call to the running plugin or to the .fig on disk (see route.ts and bridge.ts), and never sends an
// auth header. Node-only: bundled into bin/openpencil-mcp.mjs.
import { join } from 'node:path'
import { configuredPort, pluginDirFromBin } from './paths'
import { createDocumentFile, listDesignFiles, readDocumentFile, resolveVaultRoot, writeDocumentFile } from './vault-files'
import { blankFigBytes } from './blank-fig'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { registerTools } from '@open-pencil/mcp'
import { executeHeadlessTool } from './headless'

/** The real implementations the router runs with: the vault's files on disk, and the live plugin. */
function routerDeps(vaultRoot: string): RouterDeps {
  return {
    liveReachable,
    routeTool,
    callLive,
    vault: {
      listDesignFiles: () => listDesignFiles(vaultRoot),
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
  const pluginDir = pluginDirFromBin(import.meta.url)
  const port = configuredPort(argValue('--port'), pluginDir)
  // The vault root: derived from the plugin folder (the bin lives in <vault>/.obsidian/plugins/<id>/bin). --vault overrides.
  const vaultRoot = resolveVaultRoot(argValue('--vault'), pluginDir)
  const server = new McpServer({ name: 'openpencil', version: '0.5.0' })

  // The same registration as the plugin's MCP server, so the tool names and schemas match. Each call goes to
  // sendRPC, which routes it to the live plugin or to the file on disk.
  registerTools(server, {
    policy: stdioPolicy(),
    mcpRoot: vaultRoot,
    sendRPC: async (body) => routeRpc(routerDeps(vaultRoot), port, body),
  })

  await server.connect(new StdioServerTransport())
}

main().catch((err) => {
  process.stderr.write(`openpencil-mcp: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
