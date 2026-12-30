// Document versions for optimistic concurrency (spec 70): a mutation reports the version it produced, and a caller that
// sends `base_version` is refused when the document moved on. Pure module: no Vue, Obsidian, or Node imports.
import { mcpError } from './errors.ts'

export class DocumentVersions {
  private readonly entries = new Map<string, { version: number; stamp?: string }>()
  private readonly queues = new Map<string, Promise<unknown>>()
  // One counter for every document, seeded by the clock, so a number from another session or document never matches.
  private last = Date.now()

  /** The version now. A `stamp` of the file that differs from the recorded one means it changed, so it advances. */
  current(key: string, stamp?: string): number {
    const entry = this.entries.get(key)
    if (!entry) {
      const version = ++this.last
      this.entries.set(key, { version, stamp })
      return version
    }
    if (stamp && entry.stamp && stamp !== entry.stamp) entry.version = ++this.last
    if (stamp) entry.stamp = stamp
    return entry.version
  }

  /** Records the file as we just wrote it, so our own write does not advance the version again. */
  note(key: string, stamp: string): void {
    const entry = this.entries.get(key)
    if (entry) entry.stamp = stamp
    else this.entries.set(key, { version: ++this.last, stamp })
  }

  bump(key: string): number {
    this.current(key)
    const entry = this.entries.get(key)!
    entry.version = ++this.last
    return entry.version
  }

  /** Runs `work` after every earlier call on this document, so the version check and the write stay together. */
  lock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(key) ?? Promise.resolve()).then(work, work)
    this.queues.set(key, run.catch(() => undefined))
    return run
  }
}

export function checkBaseVersion(baseVersion: unknown, version: number, documentId: string): void {
  if (baseVersion === undefined || baseVersion === version) return
  throw mcpError(
    'CONFLICT',
    `base_version ${String(baseVersion)} is stale for "${documentId}"; document_version is now ${version}. Nothing was applied. Read the document again, then retry with that version.`,
    { document_id: documentId },
  )
}

/** A tool output that reports failure and applied nothing. */
export function isFailedOutput(output: unknown): boolean {
  if (!output || typeof output !== 'object') return false
  const record = output as { ok?: unknown; error?: unknown; applied?: unknown }
  if (typeof record.applied === 'number' && record.applied > 0) return false
  return record.ok === false || typeof record.error === 'string'
}

/** An object result with the mutation's transaction id and document version. Anything else is returned as is. */
export function withVersion(output: unknown, documentVersion: number, transactionId?: string): unknown {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return output
  return { transaction_id: transactionId ?? crypto.randomUUID(), document_version: documentVersion, ...output }
}
