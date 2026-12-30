import { mcpError } from './errors.ts'
import type { SaveProof } from './save-proof.ts'
import { attachTarget, buildTargetMetadata, resolveTarget, targetArgs } from './target.ts'
import { filterRecentDocuments } from './page-target.ts'
import { checkBaseVersion, isFailedOutput, withVersion, type DocumentVersions } from './versions.ts'

export type RPCSender = (body: Record<string, unknown>) => Promise<unknown>

export interface McpDocumentSummary {
  path: string
  name: string
  open: boolean
  active: boolean
  dirty: boolean
  mounted?: boolean
  source?: 'live' | 'disk'
  window_focused?: boolean
}

/** One recently used design file, in the shape list_recent_documents declares (`files`, newest first). */
export interface McpRecentFile {
  path: string
  name: string
  updated_at: string
}

export interface UndoRedoResult {
  ok: boolean
  reason?: 'NOTHING_TO_UNDO' | 'NOT_MOUNTED'
  documentId?: string | null
  source?: 'named' | 'active_tab'
}

export interface McpHost {
  listDocuments(): McpDocumentSummary[]
  openDocument(path: string): Promise<McpDocumentSummary>
  closeDocument(path: string, unsaved?: string): Promise<void>
  activateDocument(path: string): Promise<void>
  createDocument(path: string): Promise<McpDocumentSummary>
  saveDocument(path: string): Promise<SaveProof | void>
  listRecentDocuments(): McpRecentFile[]
  undo(path?: string): Promise<boolean | UndoRedoResult>
  redo(path?: string): Promise<boolean | UndoRedoResult>
  getSettings(): Record<string, unknown>
  updateSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>>
  getCodegenPrompt(): Promise<string>
  /** `onMutated` is called when the tool changed the document. */
  executeCoreTool(
    command: string,
    args: Record<string, unknown>,
    documentPath?: string,
    onMutated?: () => void,
  ): Promise<unknown>
  versioning?: {
    versions: DocumentVersions
    /** The document a call runs on: the named one, else the active tab's. */
    key(path: string | undefined): string | undefined
    /** Identifies the file's content on disk; undefined while a view holds the document. */
    stamp(key: string): string | undefined
    transactionId(key: string): string | undefined
  }
  writeExportFile?(
    relPath: string,
    bytes: Uint8Array,
    options: { format: 'png' | 'jpg' | 'webp' | 'svg' | 'pdf'; overwrite?: boolean },
  ): Promise<{ ok: true; path: string; bytes: number } | { ok: false; code: string; error: string; message: string; details?: Record<string, unknown> }>
  beginTransaction?(path: string | undefined, name?: unknown, pageId?: string): Promise<{ transaction_id: string; name: string; started_at: string }>
  commitTransaction?(transactionId: unknown): Promise<{ committed: true; transaction_id: string; steps: number }>
  rollbackTransaction?(transactionId: unknown): Promise<{ rolled_back: true; transaction_id: string; steps: number }>
}

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw mcpError('INVALID_ARGUMENT', `Missing or invalid "${field}"`)
  }
  return value.trim()
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * Runs a call that may change a document, one at a time per document: refuses a stale `base_version` before anything
 * runs, and reports the transaction id and new version of a change.
 */
async function versioned(
  host: McpHost,
  path: string | undefined,
  args: Record<string, unknown>,
  run: (args: Record<string, unknown>, path: string | undefined, onMutated: () => void) => Promise<unknown>,
): Promise<unknown> {
  const { base_version, ...rest } = args
  const versioning = host.versioning
  const key = versioning?.key(path)
  if (!versioning || !key) return await run(rest, path, () => {})
  const { versions } = versioning
  return await versions.lock(key, async () => {
    checkBaseVersion(base_version, versions.current(key, versioning.stamp(key)), key)
    let mutated = false
    // Keep the caller's target (the active view itself) unless the active tab moved on while waiting.
    const output = await run(rest, versioning.key(path) === key ? path : key, () => {
      mutated = true
    })
    if (!mutated || isFailedOutput(output)) return output
    const named = optionalString(rest.transaction_id) ?? versioning.transactionId(key)
    return withVersion(output, versions.bump(key), named)
  })
}

export function createMcpRpcSender(host: McpHost): RPCSender {
  return async (body: Record<string, unknown>): Promise<unknown> => {
    const command = typeof body.command === 'string' ? body.command : ''
    const args =
      body.args && typeof body.args === 'object' && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {}

    let result: unknown
    switch (command) {
      case 'list_documents':
        result = { documents: host.listDocuments() }
        break

      case 'open_document': {
        const resolved = resolveTarget(args)
        const path = asString(resolved.documentPath, 'path')
        result = await host.openDocument(path)
        break
      }

      case 'close_document': {
        const resolved = resolveTarget(args)
        const path = asString(resolved.documentPath, 'path')
        const unsaved = optionalString(args.unsaved)
        await host.closeDocument(path, unsaved)
        result = { closed: true, path, target: buildTargetMetadata(path, resolved.pageId, 'named') }
        break
      }

      case 'activate_document': {
        const resolved = resolveTarget(args)
        const path = asString(resolved.documentPath, 'path')
        await host.activateDocument(path)
        result = { activated: true, path, target: buildTargetMetadata(path, resolved.pageId, 'named') }
        break
      }

      case 'create_document': {
        const path = asString(args.path ?? args.name ?? args.file, 'path')
        result = await host.createDocument(path)
        break
      }

      case 'save_document': {
        const resolved = resolveTarget(args)
        const path = asString(resolved.documentPath, 'path')
        const proof = await host.saveDocument(path)
        const target = buildTargetMetadata(path, resolved.pageId, 'named')
        if (!proof || typeof proof !== 'object' || typeof proof.sha256 !== 'string' || typeof proof.bytes !== 'number') {
          throw mcpError('SAVE_FAILED', `save_document for "${path}" did not return a save proof (sha256/bytes)`)
        }
        result = {
          ...proof,
          ok: true,
          saved_at: proof.saved_at ?? proof.savedAt,
          target,
        }
        break
      }

      case 'list_recent_documents':
        result = { files: filterRecentDocuments(host.listRecentDocuments(), args) }
        break

      case 'undo':
      case 'redo': {
        const resolved = resolveTarget(args)
        const done = command === 'undo' ? 'undone' : 'redone'
        result = await versioned(host, resolved.documentPath, args, async (_args, path, onMutated) => {
          const out = await host[command](path)
          const target = buildTargetMetadata(
            typeof out === 'object' ? (out.documentId ?? resolved.documentPath) : resolved.documentPath,
            resolved.pageId,
            resolved.source,
          )
          if (typeof out === 'boolean' ? out : out.ok) {
            onMutated()
            return { [done]: true, target }
          }
          const reason = typeof out === 'object' ? out.reason : undefined
          return { [done]: false, reason: reason ?? 'NOTHING_TO_UNDO', target }
        })
        break
      }

      case 'begin_transaction': {
        if (!host.beginTransaction) {
          throw mcpError('INVALID_ARGUMENT', 'transactions are not supported by this host')
        }
        const resolved = resolveTarget(args)
        result = await host.beginTransaction(resolved.documentPath, args.name, resolved.pageId)
        break
      }

      case 'commit_transaction': {
        if (!host.commitTransaction) {
          throw mcpError('INVALID_ARGUMENT', 'transactions are not supported by this host')
        }
        result = await host.commitTransaction(args.transaction_id)
        break
      }

      case 'rollback_transaction': {
        if (!host.rollbackTransaction) {
          throw mcpError('INVALID_ARGUMENT', 'transactions are not supported by this host')
        }
        result = await host.rollbackTransaction(args.transaction_id)
        break
      }

      case 'get_settings':
        result = host.getSettings()
        break

      case 'update_settings':
        result = await host.updateSettings(args)
        break

      case 'get_codegen_prompt':
        result = { prompt: await host.getCodegenPrompt() }
        break

      case 'tool': {
        const toolName = asString(args.name, 'name')
        const toolArgs =
          args.args && typeof args.args === 'object' && !Array.isArray(args.args)
            ? { ...(args.args as Record<string, unknown>) }
            : {}
        if (args.page_id !== undefined && toolArgs.page_id === undefined) {
          toolArgs.page_id = args.page_id
        }
        const resolved = resolveTarget(targetArgs(toolName, toolArgs), {
          extraDocumentId: args.document_id,
          extraPath: args.path,
        })
        const rawResult = await versioned(host, resolved.documentPath, toolArgs, (callArgs, path, onMutated) =>
          host.executeCoreTool(toolName, callArgs, path, onMutated),
        )
        result = attachTarget(
          rawResult,
          buildTargetMetadata(resolved.documentPath, resolved.pageId, resolved.source),
        )
        break
      }

      default: {
        if (!command) {
          throw mcpError('INVALID_ARGUMENT', 'Missing MCP command')
        }
        const resolved = resolveTarget(targetArgs(command, args))
        const rawResult = await versioned(host, resolved.documentPath, args, (callArgs, path, onMutated) =>
          host.executeCoreTool(command, callArgs, path, onMutated),
        )
        result = attachTarget(
          rawResult,
          buildTargetMetadata(resolved.documentPath, resolved.pageId, resolved.source),
        )
        break
      }
    }
    return { ok: true, result }
  }
}
