// The RPC router for the stdio bin (spec 34). Document commands work on the vault's files on disk. Core tools run on the
// document the call names (its document_id or path, under the vault), and save back when they change it. Live-only tools
// go to the running plugin when Obsidian is open. The router takes its dependencies as arguments, so it loads on its own
// and the test runner can exercise the whole flow without starting the bin.

import type { Route } from './route-types'

export interface VaultOps {
  listDesignFiles: () => string[]
  createDocumentFile: (name: string, bytes: Uint8Array) => string
  readDocumentFile: (name: unknown) => { file: string; data: Uint8Array }
  writeDocumentFile: (file: string, data: Uint8Array) => void
}

export interface RouterDeps {
  blankDocument: () => Promise<Uint8Array>
  liveReachable: (port: number) => Promise<boolean>
  routeTool: (tool: string, live: boolean) => Route
  callLive: (port: number, tool: string, args: unknown) => Promise<unknown>
  vault: VaultOps
  /** Runs one core tool on the bytes of a document. Returns the tool's output and any bytes it changed. */
  executeTool: (data: Uint8Array, ext: 'fig' | 'pen', tool: string, args: Record<string, unknown>) => Promise<{ output: unknown; updatedBytes?: Uint8Array }>
}

export const DOCUMENT_FILE_COMMANDS: ReadonlySet<string> = new Set([
  'create_document',
  'open_document',
  'save_document',
  'close_document',
  'list_documents',
  'list_recent_documents',
])

/** Splits an RPC body into the tool, its arguments and the document it names. */
function unwrap(body: Record<string, unknown>): { command: string; tool: string; args: Record<string, unknown>; document: unknown } {
  const command = typeof body.command === 'string' ? body.command : ''
  const outer = (body.args ?? {}) as Record<string, unknown>
  if (command === 'tool') {
    const args = (outer.args ?? {}) as Record<string, unknown>
    return { command, tool: String(outer.name ?? ''), args, document: outer.document_id ?? args.document_id ?? args.path }
  }
  return { command, tool: command, args: outer, document: outer.document_id ?? outer.path }
}

/** A document command, answered on disk. */
async function documentCommand(deps: RouterDeps, command: string, args: Record<string, unknown>): Promise<unknown> {
  const { vault } = deps
  switch (command) {
    case 'list_documents':
      return { documents: vault.listDesignFiles().map((path) => ({ path, name: path.split('/').pop(), open: false, active: false, dirty: false })) }
    case 'list_recent_documents':
      return { documents: vault.listDesignFiles() }
    case 'create_document': {
      const path = vault.createDocumentFile(String(args.path ?? args.name ?? args.file ?? ''), await deps.blankDocument())
      return { path, name: path.split('/').pop(), open: true, active: true, dirty: false }
    }
    case 'open_document': {
      const { file } = vault.readDocumentFile(args.path ?? args.document_id ?? args.file)
      return { path: file, opened: true }
    }
    case 'save_document': {
      // Documents are saved as they change (a core tool writes the file back), so saving confirms the file is there.
      const { file } = vault.readDocumentFile(args.path ?? args.document_id ?? args.file)
      return { saved: true, path: file }
    }
    case 'close_document':
      return { closed: true, path: String(args.path ?? args.document_id ?? '') }
    default:
      throw new Error(`Unknown document command: ${command}`)
  }
}

/** One RPC from the tool layer. */
export async function routeRpc(deps: RouterDeps, port: number, body: Record<string, unknown>): Promise<unknown> {
  const { command, tool, args, document } = unwrap(body)

  if (command !== 'tool' && DOCUMENT_FILE_COMMANDS.has(command)) {
    return { ok: true, result: await documentCommand(deps, command, args) }
  }

  const live = await deps.liveReachable(port)
  const route = deps.routeTool(tool, live)
  if (route.kind === 'live') {
    const liveArgs = command === 'tool' && document !== undefined ? { ...args, document_id: document } : args
    return { ok: true, result: await deps.callLive(port, tool, liveArgs) }
  }
  if (route.kind === 'unavailable') throw new Error(route.message)

  // A core tool on disk: run it on the document it names, and save the file when the tool changed it.
  const { file, data } = deps.vault.readDocumentFile(document)
  const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
  const result = await deps.executeTool(data, ext, tool, args)
  if (result.updatedBytes) deps.vault.writeDocumentFile(file, result.updatedBytes)
  return { ok: true, result: result.output }
}
