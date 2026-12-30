// Standardized target resolution for all document MCP tools (Spec 57 R4).
// Pure module: no Vue, Obsidian, or Node imports.
import { mcpError } from './errors.ts'
import { toVaultPath } from './vault-path.ts'

export type TargetSource = 'named' | 'active_tab'

export interface ResolvedTarget {
  /** Normalized vault-relative (or caller-relative) path, if specified. */
  documentPath?: string
  /** Optional page ID requested by the caller. */
  pageId?: string
  /** Whether the caller explicitly named a document or relied on the active tab. */
  source: TargetSource
}

export interface TargetMetadata {
  document_id: string | null
  page_id: string | null
  source: TargetSource
}

function optionalTrimmed(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Normalizes slashes, collapses duplicate slashes, removes leading `./`, and strips optional vault root. */
export function normalizeTargetPath(raw: string, vaultRoot?: string): string {
  const withVault = vaultRoot ? toVaultPath(vaultRoot, raw) : raw.replace(/\\/g, '/')
  return withVault
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .trim()
}

/** Tools whose `path` names the file to write, never the document (Spec 69). */
const OUTPUT_PATH_TOOLS = new Set(['export_image', 'export_pdf', 'export_svg', 'get_jsx'])

/** The arguments of `tool` that may name its target document. */
export function targetArgs<T extends Record<string, unknown>>(tool: string, args: T): T {
  return OUTPUT_PATH_TOOLS.has(tool) ? { ...args, path: undefined } : args
}

/**
 * Resolves `document_id`, `path`, and `page_id` from one or more argument bags.
 * If both `document_id` and `path` are provided and refer to different files after normalization,
 * throws `TARGET_MISMATCH` before any work runs (Spec 57 R4.2).
 */
export function resolveTarget(
  args: { document_id?: unknown; path?: unknown; file?: unknown; page_id?: unknown },
  opts?: { vaultRoot?: string; extraDocumentId?: unknown; extraPath?: unknown },
): ResolvedTarget {
  const docIdRaw = optionalTrimmed(args.document_id) ?? optionalTrimmed(opts?.extraDocumentId)
  const pathRaw = optionalTrimmed(args.path) ?? optionalTrimmed(opts?.extraPath)
  const fileRaw = optionalTrimmed(args.file)
  const pageId = optionalTrimmed(args.page_id)

  const docIdNorm = docIdRaw ? normalizeTargetPath(docIdRaw, opts?.vaultRoot) : undefined
  const pathNorm = pathRaw ? normalizeTargetPath(pathRaw, opts?.vaultRoot) : undefined

  if (docIdNorm && pathNorm && docIdNorm !== pathNorm) {
    throw mcpError(
      'TARGET_MISMATCH',
      `document_id ("${docIdNorm}") and path ("${pathNorm}") refer to different files`,
    )
  }

  const documentPath = docIdNorm ?? pathNorm ?? (fileRaw ? normalizeTargetPath(fileRaw, opts?.vaultRoot) : undefined)
  return {
    documentPath,
    pageId,
    source: documentPath ? 'named' : 'active_tab',
  }
}

export function buildTargetMetadata(
  documentId: string | null | undefined,
  pageId: string | null | undefined,
  source: TargetSource,
): TargetMetadata {
  return {
    document_id: documentId ?? null,
    page_id: pageId ?? null,
    source,
  }
}

/** A tool's object result with the target it ran on, unless it already names one. Anything else is returned as is. */
export function attachTarget(result: unknown, target: TargetMetadata): unknown {
  if (result && typeof result === 'object' && !Array.isArray(result) && !('target' in result)) {
    return { ...(result as Record<string, unknown>), target }
  }
  return result
}
