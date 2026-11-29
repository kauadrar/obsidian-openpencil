// The stdio MCP entry point (spec 34). Clients launch it with command and args. It lists the OpenPencil tools,
// routes each call to the running plugin or to the .fig on disk (see route.ts and bridge.ts), and never sends an
// auth header. Node-only: bundled into bin/openpencil-mcp.mjs.
import { readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { registerTools } from '@open-pencil/mcp'
import { executeHeadlessTool } from './headless'
import { documentPath, liveReachable, runOnDisk } from './bridge'
import { routeTool } from './route'

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** Tools the stdio server offers: all of them, with eval only when OPENPENCIL_MCP_EVAL=1 (as the SDK's bridge does). */
function stdioPolicy(): { disabledTools: string[]; allowEval: boolean; scope: 'document' } {
  const disabled = (process.env.OPENPENCIL_MCP_DISABLED_TOOLS ?? '').split(',').map((t) => t.trim()).filter(Boolean)
  return { disabledTools: disabled, allowEval: process.env.OPENPENCIL_MCP_EVAL === '1', scope: 'document' }
}

/** The port: --port, else the plugin's saved setting (data.json), else the default 3978. */
function configuredPort(): number {
  const fromArg = Number.parseInt(argValue('--port') ?? '', 10)
  if (Number.isInteger(fromArg) && fromArg >= 1024 && fromArg <= 65535) return fromArg
  const vault = argValue('--vault') ?? process.env.OPENPENCIL_VAULT
  if (vault) {
    try {
      const data = JSON.parse(readFileSync(`${vault}/.obsidian/plugins/openpencil-editor/data.json`, 'utf8'))
      if (Number.isInteger(data.mcpPort)) return data.mcpPort
    } catch {
      // No saved settings: the default applies.
    }
  }
  return 3978
}

async function main(): Promise<void> {
  const port = configuredPort()
  const root = argValue('--root') ?? process.cwd()
  const server = new McpServer({ name: 'openpencil', version: '0.5.0' })

  // The same registration as the plugin's MCP server, so the tool names and schemas match. Each call goes to
  // sendRPC, which routes it to the live plugin or to the file on disk.
  registerTools(server, {
    policy: stdioPolicy(),
    mcpRoot: root,
    sendRPC: async (body) => routeRpc(port, root, body),
  })

  await server.connect(new StdioServerTransport())
}

/**
 * One RPC from the tool layer. Live calls go to the plugin's endpoint with no auth header; disk calls run on the
 * file the call names, through the headless executor. Returns the RPC result shape the tool layer expects.
 */
async function routeRpc(port: number, root: string, body: Record<string, unknown>): Promise<unknown> {
  // A core tool arrives as command 'tool' with its name and arguments inside args (see the plugin's adapter).
  const command = typeof body.command === 'string' ? body.command : ''
  const outer = (body.args ?? {}) as Record<string, unknown>
  const tool = command === 'tool' ? String(outer.name ?? '') : command
  const args = (command === 'tool' ? ((outer.args ?? {}) as Record<string, unknown>) : outer)
  const document = command === 'tool' ? outer.document_id : args.document_id
  const live = await liveReachable(port)
  const route = routeTool(tool, live)
  if (route.kind === 'live') {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
    })
    // The plugin answers with a JSON-RPC envelope; its result is what the client should see.
    const envelope = (await res.json()) as { result?: unknown; error?: { message?: string } }
    if (envelope.error) throw new Error(envelope.error.message ?? 'Plugin error')
    return { ok: true, result: envelope.result }
  }
  if (route.kind === 'unavailable') throw new Error(route.message)
  const file = documentPath(root, document ?? args.path)
  const output = await runOnDisk(tool, args, file, executeHeadlessTool)
  return { ok: true, result: output }
}

main().catch((err) => {
  process.stderr.write(`openpencil-mcp: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
