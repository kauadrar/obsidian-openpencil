// The RPC router for the stdio bin. Document commands go to the running plugin when its endpoint answers, so the open
// tabs are the ones that change; with Obsidian closed they work on the vault's files on disk. Core tools run on the
// document the call names (live when Obsidian is open, else on disk, saved back when changed). The router takes its
// dependencies as arguments, so it loads on its own and the test runner can exercise the whole flow without the bin.

import type { Route } from './route-types'
import type { RecentFile } from './vault-files'

// The core reads .pen but cannot write it, so a new .pen is refused (spec 35). Same text as the plugin's createDocument.
const PEN_CREATE_REFUSAL = 'OpenPencil cannot create .pen files yet. Create a .fig file instead.'

export interface VaultOps {
  listDesignFiles: () => string[]
  listRecentFiles: () => RecentFile[]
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

/** Document commands: live when Obsidian answers, else on disk. */
export const DOCUMENT_FILE_COMMANDS: ReadonlySet<string> = new Set([
  'create_document',
  'open_document',
  'save_document',
  'close_document',
  'list_documents',
  'list_recent_documents',
])

export const OPEN_CLOSED_MESSAGE =
  'Obsidian is not running, so no tab was opened. Calls that pass document_id still work on the file on disk.'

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

/**
 * The app's result from a plugin's MCP reply. The plugin answers with `content` text holding the JSON of its result;
 * an `isError` reply becomes a thrown error with the plugin's message.
 */
export function appResult(mcp: unknown): unknown {
  const reply = (mcp ?? {}) as { isError?: boolean; content?: Array<{ text?: string }> }
  const text = reply.content?.[0]?.text ?? ''
  if (reply.isError) throw new Error(text || 'Plugin error')
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * The plain output of a core tool, from the plugin's MCP reply (spec 38). The plugin wraps each result as MCP content:
 * JSON text, or an image block for export_image. registerTools wraps the router's value once more, so this returns
 * the tool's own output, the same shape the disk path returns: an image as { mimeType, base64, byteLength }, other
 * results as their parsed JSON, and text that is not JSON as the text. An `isError` reply throws the plugin's message.
 */
export function coreOutput(mcp: unknown): unknown {
  const reply = (mcp ?? {}) as { isError?: boolean; content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }> }
  const blocks = Array.isArray(reply.content) ? reply.content : []
  if (blocks.length === 0) throw new Error('The plugin returned no result for this tool')
  if (reply.isError) throw new Error(pluginErrorText(blocks[0].text))
  // registerTools sends one image block per result; forward any companion warnings JSON block if present (spec 62).
  const image = blocks.find((b) => b.type === 'image' && typeof b.data === 'string')
  if (image) {
    const base = { mimeType: image.mimeType, base64: image.data, byteLength: Buffer.byteLength(image.data as string, 'base64') }
    const textBlock = blocks.find((b) => b.type === 'text' && typeof b.text === 'string')
    if (textBlock?.text) {
      try {
        const parsed = JSON.parse(textBlock.text) as { warnings?: unknown }
        if (Array.isArray(parsed.warnings) && parsed.warnings.length > 0) {
          return { ...base, warnings: parsed.warnings }
        }
      } catch {
        // Ignore non-JSON companion text blocks.
      }
    }
    return base
  }
  const text = blocks[0].text ?? ''
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * The core's failure convention: a tool that cannot do its job returns `{ error }` as its result (for example
 * export_image on an empty document), with no `isError` flag. That is a failure, so it throws like an `isError` reply.
 */
function failedOutput(output: unknown): unknown {
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const keys = Object.keys(output)
    const error = (output as { error?: unknown }).error
    if (keys.length === 1 && keys[0] === 'error' && typeof error === 'string' && error) throw new Error(error)
  }
  return output
}

/** The message in a plugin error reply: its JSON `error` field when it has one, else the text itself. */
function pluginErrorText(text: string | undefined): string {
  if (!text) return 'Plugin error'
  try {
    const parsed = JSON.parse(text) as { error?: unknown }
    if (typeof parsed.error === 'string' && parsed.error) return parsed.error
  } catch {
    // Not JSON: the text is the message.
  }
  return text
}

/** A document command, answered on disk (Obsidian is closed). */
async function documentCommand(deps: RouterDeps, command: string, args: Record<string, unknown>): Promise<unknown> {
  const { vault } = deps
  switch (command) {
    case 'list_documents':
      return { documents: vault.listDesignFiles().map((path) => ({ path, name: path.split('/').pop(), open: false, active: false, dirty: false })) }
    case 'list_recent_documents': {
      const files = vault.listRecentFiles()
      const filter = args.document_id ?? args.path
      if (typeof filter === 'string' && filter.trim()) {
        const target = filter.trim()
        const match = files.find((f) => f.path === target || f.name === target)
        if (!match) {
          throw new Error(
            `NOT_FOUND: Recent document '${target}' not found. Call list_recent_documents with no arguments to see recent files.`,
          )
        }
        return { files: [match] }
      }
      return { files }
    }
    case 'create_document': {
      const requested = String(args.path ?? args.name ?? args.file ?? '')
      if (requested.toLowerCase().endsWith('.pen')) throw new Error(PEN_CREATE_REFUSAL)
      const path = vault.createDocumentFile(requested, await deps.blankDocument())
      return { path, name: path.split('/').pop(), open: false, active: false, dirty: false }
    }
    case 'open_document': {
      // No tab can open with Obsidian closed, so this never reports success. A missing file still says so by name.
      vault.readDocumentFile(args.path ?? args.document_id ?? args.file)
      throw new Error(OPEN_CLOSED_MESSAGE)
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
  const live = await deps.liveReachable(port)

  if (command !== 'tool' && DOCUMENT_FILE_COMMANDS.has(command)) {
    if (live) return { ok: true, result: appResult(await deps.callLive(port, command, args)) }
    return { ok: true, result: await documentCommand(deps, command, args) }
  }

  const route = deps.routeTool(tool, live)
  if (route.kind === 'live') {
    const liveArgs = command === 'tool' && document !== undefined ? { ...args, document_id: document } : args
    return { ok: true, result: failedOutput(coreOutput(await deps.callLive(port, tool, liveArgs))) }
  }
  if (route.kind === 'unavailable') throw new Error(route.message)

  // A core tool on disk: run it on the document it names, and save the file when the tool changed it.
  const { file, data } = deps.vault.readDocumentFile(document)
  const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
  const result = await deps.executeTool(data, ext, tool, args)
  const output = failedOutput(result.output)
  if (result.updatedBytes) deps.vault.writeDocumentFile(file, result.updatedBytes)
  return { ok: true, result: output }
}
