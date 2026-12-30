// The RPC router for the stdio bin (Spec 34 / Spec 57).
// Document commands go to the running plugin when its endpoint answers, so the open tabs are the ones that change.
// When the probe fails within 60 s of a successful live reply, the plugin is treated as busy (EDITOR_BUSY) and calls
// NEVER fall back to disk — preventing silent disk writes under an open tab (F5) and false save_document success (F6).

import type { Route } from './route-types'
import { RECENT_LIVE_WINDOW_MS } from './route.ts'
import type { RecentFile } from './vault-files'
import { isRetryableReadError, isRetryableWriteError, mcpError, parseMcpErrorCode } from '../mcp/errors.ts'
import { buildSaveProof, type ParsedCounts } from '../mcp/save-proof.ts'
import { attachTarget, buildTargetMetadata, resolveTarget, targetArgs, type TargetSource } from '../mcp/target.ts'
import { filterRecentDocuments } from '../mcp/page-target.ts'
import { checkBaseVersion, DocumentVersions, isFailedOutput, withVersion } from '../mcp/versions.ts'
import { createHash } from 'node:crypto'

// The core reads .pen but cannot write it, so a new .pen is refused (spec 35). Same text as the plugin's createDocument.
const PEN_CREATE_REFUSAL = 'OpenPencil cannot create .pen files yet. Create a .fig file instead.'

/** Bounded backoff delays for retryable calls (Spec 57 R2.5). */
export const DEFAULT_RETRY_DELAYS_MS = [200, 500, 1000, 2000]

/** Cap read retries on TIMEOUT so a 40s call cannot stall for ~3.5 minutes. */
export const MAX_TIMEOUT_READ_RETRIES = 1

export interface VaultOps {
  /** Optional scope prefix (e.g. vault root path) for cross-call document lock keying. */
  lockScope?: string
  listDesignFiles: () => string[]
  listRecentFiles: () => RecentFile[]
  createDocumentFile: (name: string, bytes: Uint8Array) => string
  readDocumentFile: (name: unknown) => { file: string; data: Uint8Array }
  writeDocumentFile: (file: string, data: Uint8Array) => void
}

export interface RouterDeps {
  blankDocument: () => Promise<Uint8Array>
  liveReachable: (port: number) => Promise<boolean>
  routeTool: (tool: string, live: boolean, recentlyLive?: boolean) => Route
  callLive: (port: number, tool: string, args: unknown) => Promise<unknown>
  vault: VaultOps
  /** Runs one core tool on the bytes of a document. Returns the tool's output and any bytes it changed. */
  executeTool: (data: Uint8Array, ext: 'fig' | 'pen', tool: string, args: Record<string, unknown>, documentPath?: string) => Promise<{ output: unknown; updatedBytes?: Uint8Array }>
  /** Optional parser for save_document proof counts (nodeCount/pageCount). */
  parseCounts?: (data: Uint8Array, ext: 'fig' | 'pen') => Promise<ParsedCounts>
  /** Optional predicate identifying mutating tools so writes are never retried on TIMEOUT. */
  isToolMutating?: (tool: string) => boolean
  /** Optional monotonic/wall clock override for tests. */
  now?: () => number
  /** Optional liveness state tracker (shared across calls in the stdio process). */
  liveness?: LiveStateTracker
  /** Optional retry backoff schedule override for tests. */
  retryDelaysMs?: readonly number[]
  /** Optional sleep override for tests. */
  sleep?: (ms: number) => Promise<void>
}

/** prototype_audit answers a document it cannot read from disk as not open, naming both ways in (Spec 64 §6). */
function readForTool(deps: RouterDeps, tool: string, document: unknown): { file: string; data: Uint8Array } {
  try {
    return deps.vault.readDocumentFile(document)
  } catch (err) {
    if (tool !== 'prototype_audit' || !(err instanceof Error) || !err.message.startsWith('Design file not found')) throw err
    throw mcpError('DOC_NOT_OPEN', err.message, {
      document_id: typeof document === 'string' ? document : null,
      hint: 'Open the document in Obsidian, or call open_document first. With Obsidian closed, name a saved design file in the vault.',
    })
  }
}

export interface LiveStateTracker {
  lastLiveAt: number | null
  recordLive: (nowMs?: number) => void
  isRecentlyLive: (nowMs?: number, windowMs?: number) => boolean
}

export function createLiveStateTracker(now: () => number = () => Date.now()): LiveStateTracker {
  const tracker: LiveStateTracker = {
    lastLiveAt: null,
    recordLive(nowMs = now()) {
      tracker.lastLiveAt = nowMs
    },
    isRecentlyLive(nowMs = now(), windowMs = RECENT_LIVE_WINDOW_MS) {
      if (tracker.lastLiveAt === null) return false
      return nowMs - tracker.lastLiveAt <= windowMs
    },
  }
  return tracker
}

/** Document commands: live when Obsidian answers, else on disk (or EDITOR_BUSY when recently live). */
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

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Module-level per-document promise chains keyed by normalized path (survives fresh routerDeps/vault per RPC). */
const diskLocks = new Map<string, Promise<void>>()

function normalizeLockKey(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/\/+/g, '/')
}

function documentLockKey(vault: VaultOps, document: unknown): string {
  const doc = typeof document === 'string' && document.trim() ? normalizeLockKey(document) : '__default__'
  return vault.lockScope ? `${normalizeLockKey(vault.lockScope)}\0${doc}` : doc
}

async function withDocumentLock<T>(vault: VaultOps, document: unknown, fn: () => Promise<T>): Promise<T> {
  const key = documentLockKey(vault, document)
  const prev = diskLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => gate)
  diskLocks.set(key, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (diskLocks.get(key) === tail) diskLocks.delete(key)
  }
}

/** Splits an RPC body into the tool, its arguments and the resolved target (R4). */
function unwrap(body: Record<string, unknown>): {
  command: string
  tool: string
  args: Record<string, unknown>
  document: string | undefined
  pageId: string | undefined
  source: TargetSource
} {
  const command = typeof body.command === 'string' ? body.command : ''
  const outer = (body.args ?? {}) as Record<string, unknown>
  if (command === 'tool') {
    const rawArgs = (outer.args ?? {}) as Record<string, unknown>
    const args = outer.page_id !== undefined && rawArgs.page_id === undefined
      ? { ...rawArgs, page_id: outer.page_id }
      : rawArgs
    const resolved = resolveTarget(targetArgs(String(outer.name ?? ''), args), { extraDocumentId: outer.document_id, extraPath: outer.path })
    return {
      command,
      tool: String(outer.name ?? ''),
      args,
      document: resolved.documentPath,
      pageId: resolved.pageId,
      source: resolved.source,
    }
  }
  const resolved = resolveTarget(targetArgs(command, outer))
  return { command, tool: command, args: outer, document: resolved.documentPath, pageId: resolved.pageId, source: resolved.source }
}

/**
 * The app's result from a plugin's MCP reply. The plugin answers with `content` text holding the JSON of its result;
 * an `isError` reply becomes a thrown error with the plugin's message.
 */
export function appResult(mcp: unknown): unknown {
  const reply = (mcp ?? {}) as { isError?: boolean; content?: Array<{ text?: string }> }
  const text = reply.content?.[0]?.text ?? ''
  if (reply.isError) throw pluginError(text)
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * The plain output of a core tool, from the plugin's MCP reply (spec 38).
 */
export function coreOutput(mcp: unknown): unknown {
  const reply = (mcp ?? {}) as { isError?: boolean; content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }> }
  const blocks = Array.isArray(reply.content) ? reply.content : []
  if (blocks.length === 0) throw new Error('The plugin returned no result for this tool')
  if (reply.isError) throw pluginError(blocks[0].text)
  // registerTools sends one image block per result; forward companion metadata JSON block if present (spec 62 / spec 69).
  const image = blocks.find((b) => b.type === 'image' && typeof b.data === 'string')
  if (image) {
    const base: Record<string, unknown> = {
      mimeType: image.mimeType,
      base64: image.data,
      byteLength: Buffer.byteLength(image.data as string, 'base64'),
    }
    const textBlock = blocks.find((b) => b.type === 'text' && typeof b.text === 'string')
    if (textBlock?.text) {
      try {
        const parsed = JSON.parse(textBlock.text) as Record<string, unknown>
        if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.warnings)) base.warnings = parsed.warnings
          if (typeof parsed.scaled === 'boolean') base.scaled = parsed.scaled
          if (typeof parsed.actualScale === 'number') base.actualScale = parsed.actualScale
          if (parsed.originalSize && typeof parsed.originalSize === 'object') base.originalSize = parsed.originalSize
          if (parsed.outputSize && typeof parsed.outputSize === 'object') base.outputSize = parsed.outputSize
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
 * The core's failure convention: a tool that cannot do its job returns `{ error }` (or `{ error, code, ...details }`)
 * as its result (for example export_image on an empty document), with no `isError` flag. That is a failure, so it
 * throws like an `isError` reply, preserving `code` and the original payload on the thrown error.
 */
export function failedOutput(output: unknown): unknown {
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const record = output as Record<string, unknown>
    const keys = Object.keys(record)
    const error = record.error
    const code = record.code
    const isSingleError = keys.length === 1 && keys[0] === 'error'
    const isCodedError = typeof code === 'string' && code.length > 0
    if ((isSingleError || isCodedError) && typeof error === 'string' && error) {
      const err = new Error(error) as Error & { code?: string; payload?: Record<string, unknown> }
      if (isCodedError) err.code = code
      err.payload = record
      throw err
    }
  }
  return output
}

/**
 * A plugin error reply as a thrown error. A JSON reply is kept whole as `payload`, so `code` and the details beside
 * the message reach the client (see error-payload.ts).
 */
function pluginError(text: string | undefined): Error & { code?: string; payload?: Record<string, unknown> } {
  let payload: Record<string, unknown> | undefined
  try {
    const parsed = JSON.parse(text ?? '') as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>
  } catch {
    // Not JSON: the text is the message.
  }
  const message = [payload?.error, payload?.message, text].find((m): m is string => typeof m === 'string' && m !== '')
  const err = new Error(message ?? 'Plugin error') as Error & { code?: string; payload?: Record<string, unknown> }
  if (payload) err.payload = payload
  if (typeof payload?.code === 'string') err.code = payload.code
  return err
}

/** Executes a live call with bounded retry/backoff (reads retry on EDITOR_NOT_MOUNTED/EDITOR_BUSY/TIMEOUT; TIMEOUT capped at 1 retry; writes never retry on TIMEOUT). */
async function callLiveWithRetry(
  deps: RouterDeps,
  port: number,
  tool: string,
  args: unknown,
  isWrite: boolean,
  tracker: LiveStateTracker,
  now: () => number,
): Promise<unknown> {
  const delays = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  const sleep = deps.sleep ?? defaultSleep
  let timeoutRetries = 0
  for (let attempt = 0; ; attempt++) {
    try {
      const reply = await deps.callLive(port, tool, args)
      tracker.recordLive(now())
      return reply
    } catch (err) {
      const canRetry = isWrite ? isRetryableWriteError(err) : isRetryableReadError(err)
      if (!canRetry || attempt >= delays.length) throw err
      if (!isWrite && parseMcpErrorCode(err) === 'TIMEOUT') {
        if (timeoutRetries >= MAX_TIMEOUT_READ_RETRIES) throw err
        timeoutRetries += 1
      }
      await sleep(delays[attempt])
    }
  }
}

/** A document command, answered on disk (Obsidian is genuinely closed). */
async function documentCommand(deps: RouterDeps, command: string, args: Record<string, unknown>, document: unknown): Promise<unknown> {
  const { vault } = deps
  switch (command) {
    case 'list_documents':
      return {
        documents: vault.listDesignFiles().map((path) => ({
          path,
          name: path.split('/').pop(),
          open: false,
          active: false,
          dirty: false,
          mounted: false,
          source: 'disk',
        })),
      }
    case 'list_recent_documents': {
      const files = vault.listRecentFiles()
      return { files: filterRecentDocuments(files, args) }
    }
    case 'create_document': {
      const requested = String(args.path ?? args.name ?? args.file ?? '')
      if (requested.toLowerCase().endsWith('.pen')) throw new Error(PEN_CREATE_REFUSAL)
      const path = vault.createDocumentFile(requested, await deps.blankDocument())
      return { path, name: path.split('/').pop(), open: false, active: false, dirty: false, mounted: false, source: 'disk' }
    }
    case 'open_document': {
      vault.readDocumentFile(document ?? args.path ?? args.document_id ?? args.file)
      throw new Error(OPEN_CLOSED_MESSAGE)
    }
    case 'save_document': {
      const target = document ?? args.path ?? args.document_id ?? args.file
      const { file, data } = vault.readDocumentFile(target)
      const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
      const proof = await buildSaveProof({
        path: typeof target === 'string' && target.trim() ? target.trim() : file,
        source: 'disk',
        data,
        ext,
        parseCounts: deps.parseCounts,
        noOp: true,
        note: 'Obsidian is not running; verified existing file on disk (no new write occurred).',
      })
      return proof
    }
    case 'close_document':
      return { closed: true, path: String(document ?? args.path ?? args.document_id ?? '') }
    default:
      throw new Error(`Unknown document command: ${command}`)
  }
}

/** Versions of the documents this process edits on disk; a change to the file by anyone else advances them. */
const diskVersions = new DocumentVersions()

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/** One RPC from the tool layer. */
export async function routeRpc(deps: RouterDeps, port: number, body: Record<string, unknown>): Promise<unknown> {
  const { command, tool, args, document, pageId, source } = unwrap(body)
  const now = deps.now ?? (() => Date.now())
  const tracker = deps.liveness ?? createLiveStateTracker(now)

  let live = await deps.liveReachable(port)
  if (live) {
    tracker.recordLive(now())
  }
  const recentlyLive = !live && tracker.isRecentlyLive(now())

  // If the probe failed but we had live contact within the last 60 s (Spec 57 R9.1),
  // retry the probe with bounded backoff before refusing with EDITOR_BUSY.
  // Never fall back to disk under an open tab (fixes F5 and F6).
  if (recentlyLive) {
    const delays = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    const sleep = deps.sleep ?? defaultSleep
    for (const delay of delays) {
      await sleep(delay)
      if (await deps.liveReachable(port)) {
        live = true
        tracker.recordLive(now())
        break
      }
    }
    if (!live) {
      throw mcpError(
        'EDITOR_BUSY',
        `Obsidian plugin did not respond in time for "${tool}". Refusing disk fallback while Obsidian was recently active.`,
        { retryable: true, mayHaveApplied: false },
      )
    }
  }

  if (command !== 'tool' && DOCUMENT_FILE_COMMANDS.has(command)) {
    const isWrite = command === 'create_document' || command === 'save_document' || command === 'close_document'
    if (live) {
      const reply = await callLiveWithRetry(deps, port, command, args, isWrite, tracker, now)
      return { ok: true, result: appResult(reply) }
    }
    // On disk the reply names its target as the plugin's does: save and close act on a named document.
    const onDisk = async () => {
      const result = await documentCommand(deps, command, args, document)
      if (command !== 'save_document' && command !== 'close_document') return { ok: true, result }
      const target = buildTargetMetadata(document, pageId, 'named')
      // The SDK's close_document reads the target beside the result.
      return { ok: true, result: attachTarget(result, target), target }
    }
    return command === 'save_document' ? await withDocumentLock(deps.vault, document, onDisk) : await onDisk()
  }

  const route = deps.routeTool(tool, live, recentlyLive)
  if (route.kind === 'live') {
    const liveArgs = command === 'tool' && document !== undefined ? { ...args, document_id: document } : args
    const isWrite = deps.isToolMutating ? deps.isToolMutating(tool) : false
    const reply = await callLiveWithRetry(deps, port, tool, liveArgs, isWrite, tracker, now)
    return { ok: true, result: failedOutput(coreOutput(reply)) }
  }
  if (route.kind === 'unavailable') throw new Error(route.message)

  // A core tool on disk (Obsidian genuinely closed): run it on the document it names, and save when changed.
  // Serialize per-document read-modify-write operations by normalized path so parallel calls never lose updates.
  return await withDocumentLock(deps.vault, document, async () => {
    const { file, data } = readForTool(deps, tool, document)
    const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
    const { base_version, ...toolArgs } = args
    const key = `${deps.vault.lockScope}/${file}`
    const version = diskVersions.current(key, sha256(data))
    checkBaseVersion(base_version, version, file)
    // prototype_audit echoes its document, which reads as the plugin's does: as named, not the path on this disk.
    const result = await deps.executeTool(data, ext, tool, toolArgs, tool === 'prototype_audit' ? String(document) : file)
    let output = failedOutput(result.output)
    if (result.updatedBytes) {
      deps.vault.writeDocumentFile(file, result.updatedBytes)
      diskVersions.note(key, sha256(result.updatedBytes))
      if (!isFailedOutput(output)) output = withVersion(output, diskVersions.bump(key))
    }
    return { ok: true, result: attachTarget(output, buildTargetMetadata(document, pageId, source)) }
  })
}
