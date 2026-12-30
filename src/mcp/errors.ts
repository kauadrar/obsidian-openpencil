// Stable MCP error convention (Spec 57 R1).
// Pure module (no Vue/Obsidian/Node-only imports) so both plugin, stdio bin, and node tests share it.

export type McpErrorCode =
  | 'EDITOR_NOT_MOUNTED'
  | 'EDITOR_BUSY'
  | 'OBSIDIAN_NOT_RUNNING'
  | 'TIMEOUT'
  | 'TARGET_MISMATCH'
  | 'DOCUMENT_MISMATCH'
  | 'PAGE_NOT_FOUND'
  | 'PAGE_MISMATCH'
  | 'ARGUMENT_CONFLICT'
  | 'INVALID_ARGUMENT'
  | 'SAVE_FAILED'
  | 'TRANSACTION_NOT_FOUND'
  | 'TRANSACTION_ACTIVE'
  | 'TRANSACTION_EXPIRED'
  | 'DOC_NOT_OPEN'
  | 'READ_ONLY'
  | 'CONFLICT'

export interface McpErrorOptions {
  retryable?: boolean
  mayHaveApplied?: boolean
  document_id?: string | null
  hint?: string
  reason?: string
}

export interface McpStructuredError extends Error {
  code: McpErrorCode
  retryable: boolean
  mayHaveApplied: boolean
  document_id?: string | null
  hint?: string
  reason?: string
}

const DEFAULT_RETRYABLE: Readonly<Record<McpErrorCode, boolean>> = {
  EDITOR_NOT_MOUNTED: true,
  EDITOR_BUSY: true,
  OBSIDIAN_NOT_RUNNING: false,
  TIMEOUT: false,
  TARGET_MISMATCH: false,
  DOCUMENT_MISMATCH: false,
  PAGE_NOT_FOUND: false,
  PAGE_MISMATCH: false,
  ARGUMENT_CONFLICT: false,
  INVALID_ARGUMENT: false,
  SAVE_FAILED: true,
  TRANSACTION_NOT_FOUND: false,
  TRANSACTION_ACTIVE: false,
  TRANSACTION_EXPIRED: false,
  DOC_NOT_OPEN: false,
  READ_ONLY: false,
  CONFLICT: false,
}

export function mcpError(code: McpErrorCode, message: string, opts: McpErrorOptions = {}): McpStructuredError {
  const retryable = opts.retryable ?? DEFAULT_RETRYABLE[code]
  const mayHaveApplied = opts.mayHaveApplied ?? false
  const err = new Error(`${code}: ${message}`) as McpStructuredError
  err.code = code
  err.retryable = retryable
  err.mayHaveApplied = mayHaveApplied
  if (opts.document_id !== undefined) err.document_id = opts.document_id
  if (opts.hint !== undefined) err.hint = opts.hint
  if (opts.reason !== undefined) err.reason = opts.reason
  return err
}

export function parseMcpErrorCode(err: unknown): McpErrorCode | null {
  const text = err instanceof Error ? err.message : String(err ?? '')
  const match = /^([A-Z_]+):/.exec(text.trim())
  if (!match) return null
  const code = match[1] as McpErrorCode
  return code in DEFAULT_RETRYABLE ? code : null
}

export function isRetryableReadError(err: unknown): boolean {
  if (err && typeof err === 'object' && 'retryable' in err && (err as { retryable?: unknown }).retryable === true) {
    return true
  }
  const code = parseMcpErrorCode(err)
  return code === 'EDITOR_NOT_MOUNTED' || code === 'EDITOR_BUSY' || code === 'TIMEOUT'
}

export function isRetryableWriteError(err: unknown): boolean {
  const code = parseMcpErrorCode(err)
  // A write that timed out may already have been applied on the plugin side (Spec 57 R2.5 / F8).
  return code === 'EDITOR_NOT_MOUNTED' || code === 'EDITOR_BUSY'
}
