// Pure named-transaction state machine (Spec 57 R7).
// No Vue, Obsidian, or Node imports so unit tests run directly in Node with fake clocks.
import { mcpError } from './errors.ts'

export const DEFAULT_TRANSACTION_IDLE_MS = 120_000

export interface TransactionRecord {
  id: string
  documentPath: string
  pageId: string | null
  name: string
  startedAt: string
  startedMonoMs: number
  lastActivityMonoMs: number
  steps: number
}

export interface TransactionManagerOptions {
  idleTimeoutMs?: number
  now?: () => number
  isoNow?: () => string
  makeId?: () => string
  onAutoExpire?: (record: TransactionRecord) => void
}

let fallbackCounter = 0

export class TransactionManager {
  private readonly idleTimeoutMs: number
  private readonly now: () => number
  private readonly isoNow: () => string
  private readonly makeId: () => string
  private readonly onAutoExpire?: (record: TransactionRecord) => void

  private activeByDoc = new Map<string, TransactionRecord>()
  private activeById = new Map<string, TransactionRecord>()
  private expiredIds = new Set<string>()

  constructor(opts: TransactionManagerOptions = {}) {
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_TRANSACTION_IDLE_MS
    this.now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
    this.isoNow = opts.isoNow ?? (() => new Date().toISOString())
    this.makeId = opts.makeId ?? (() => {
      if (typeof globalThis.crypto?.randomUUID === 'function') {
        return globalThis.crypto.randomUUID()
      }
      fallbackCounter += 1
      return `tx-${Date.now()}-${fallbackCounter}`
    })
    this.onAutoExpire = opts.onAutoExpire
  }

  private expireIfIdle(record: TransactionRecord, nowMs: number): boolean {
    if (nowMs - record.lastActivityMonoMs <= this.idleTimeoutMs) return false
    this.activeByDoc.delete(record.documentPath)
    this.activeById.delete(record.id)
    this.expiredIds.add(record.id)
    this.onAutoExpire?.(record)
    return true
  }

  sweepExpired(nowMs = this.now()): TransactionRecord[] {
    const expired: TransactionRecord[] = []
    for (const record of [...this.activeById.values()]) {
      if (this.expireIfIdle(record, nowMs)) {
        expired.push(record)
      }
    }
    return expired
  }

  private normalizeName(raw: unknown): string {
    if (raw === undefined) return 'MCP transaction'
    if (typeof raw !== 'string') {
      throw mcpError('INVALID_ARGUMENT', 'transaction name must be a string (1-60 characters)')
    }
    const trimmed = raw.trim()
    if (trimmed.length < 1 || trimmed.length > 60) {
      throw mcpError('INVALID_ARGUMENT', 'transaction name must be 1-60 non-empty characters')
    }
    return trimmed
  }

  begin(documentPath: string, name?: unknown, pageId?: string | null): {
    transaction_id: string
    name: string
    started_at: string
  } {
    const nowMs = this.now()
    this.sweepExpired(nowMs)
    const cleanName = this.normalizeName(name)
    const existing = this.activeByDoc.get(documentPath)
    if (existing) {
      throw mcpError(
        'TRANSACTION_ACTIVE',
        `document "${documentPath}" already has an active transaction "${existing.id}"`,
      )
    }
    const id = this.makeId()
    const startedAt = this.isoNow()
    const record: TransactionRecord = {
      id,
      documentPath,
      pageId: pageId ?? null,
      name: cleanName,
      startedAt,
      startedMonoMs: nowMs,
      lastActivityMonoMs: nowMs,
      steps: 0,
    }
    this.activeByDoc.set(documentPath, record)
    this.activeById.set(id, record)
    return {
      transaction_id: id,
      name: cleanName,
      started_at: startedAt,
    }
  }

  private requireActive(transactionId: unknown, nowMs = this.now()): TransactionRecord {
    if (typeof transactionId !== 'string' || !transactionId.trim()) {
      throw mcpError('INVALID_ARGUMENT', 'missing or invalid transaction_id')
    }
    const id = transactionId.trim()
    const record = this.activeById.get(id)
    if (record) {
      if (this.expireIfIdle(record, nowMs)) {
        throw mcpError('TRANSACTION_EXPIRED', `transaction "${id}" expired after idle timeout`)
      }
      return record
    }
    if (this.expiredIds.has(id)) {
      throw mcpError('TRANSACTION_EXPIRED', `transaction "${id}" expired after idle timeout`)
    }
    throw mcpError('TRANSACTION_NOT_FOUND', `no active transaction with id "${id}"`)
  }

  peekActive(transactionId: unknown): TransactionRecord {
    return this.requireActive(transactionId, this.now())
  }

  recordStep(transactionId: string): TransactionRecord {
    const nowMs = this.now()
    const record = this.requireActive(transactionId, nowMs)
    record.steps += 1
    record.lastActivityMonoMs = nowMs
    return record
  }

  commit(transactionId: unknown): {
    committed: true
    transaction_id: string
    steps: number
    documentPath: string
  } {
    const nowMs = this.now()
    const record = this.requireActive(transactionId, nowMs)
    this.activeByDoc.delete(record.documentPath)
    this.activeById.delete(record.id)
    return {
      committed: true,
      transaction_id: record.id,
      steps: record.steps,
      documentPath: record.documentPath,
    }
  }

  rollback(transactionId: unknown): {
    rolled_back: true
    transaction_id: string
    steps: number
    documentPath: string
  } {
    const nowMs = this.now()
    const record = this.requireActive(transactionId, nowMs)
    this.activeByDoc.delete(record.documentPath)
    this.activeById.delete(record.id)
    return {
      rolled_back: true,
      transaction_id: record.id,
      steps: record.steps,
      documentPath: record.documentPath,
    }
  }

  getActiveForDocument(documentPath: string): TransactionRecord | null {
    const nowMs = this.now()
    const record = this.activeByDoc.get(documentPath)
    if (!record) return null
    if (this.expireIfIdle(record, nowMs)) return null
    return record
  }

  hasActiveTransaction(documentPath: string): boolean {
    return this.getActiveForDocument(documentPath) !== null
  }
}
