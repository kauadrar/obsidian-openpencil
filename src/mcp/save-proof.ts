// Save proof verification helper (Spec 57 R5).
// Uses Web Crypto (globalThis.crypto.subtle) and fflate so it works in both Node 20+ and Obsidian desktop renderer.
import { unzipSync } from 'fflate'

export interface SaveProof {
  ok: true
  saved: true
  path: string
  document_id: string
  source: 'live' | 'disk'
  dirty: false
  bytes: number
  sha256: string
  zipValid: boolean | null
  nodeCount: number | null
  pageCount: number | null
  savedAt: string
  saved_at: string
  noOp?: boolean
  note?: string
}

export interface ParsedCounts {
  nodeCount: number
  pageCount: number
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = new ArrayBuffer(data.byteLength)
  new Uint8Array(buf).set(data)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf)
  const view = new Uint8Array(digest)
  let hex = ''
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, '0')
  }
  return hex
}

/**
 * Checks whether a buffer is a valid ZIP archive by opening it with fflate and listing its entries.
 * Returns `null` for `.pen` files since they are JSON-based, not ZIP containers (Spec 57 R5.6).
 */
export function checkZipValid(data: Uint8Array, ext: 'fig' | 'pen'): boolean | null {
  if (ext === 'pen') return null
  if (data.byteLength < 4) return false
  // Local file header PK\x03\x04 or empty archive PK\x05\x06
  if (data[0] !== 0x50 || data[1] !== 0x4b) return false
  try {
    const entries = unzipSync(data)
    return Object.keys(entries).length > 0
  } catch {
    return false
  }
}

export async function buildSaveProof(opts: {
  path: string
  source: 'live' | 'disk'
  data: Uint8Array
  ext: 'fig' | 'pen'
  parseCounts?: (data: Uint8Array, ext: 'fig' | 'pen') => Promise<ParsedCounts>
  savedAt?: string
  noOp?: boolean
  note?: string
}): Promise<SaveProof> {
  const sha256 = await sha256Hex(opts.data)
  const zipValid = checkZipValid(opts.data, opts.ext)
  let nodeCount: number | null = null
  let pageCount: number | null = null
  if (opts.parseCounts) {
    const counts = await opts.parseCounts(opts.data, opts.ext)
    nodeCount = counts.nodeCount
    pageCount = counts.pageCount
  }
  const savedAt = opts.savedAt ?? new Date().toISOString()
  return {
    ok: true,
    saved: true,
    path: opts.path,
    document_id: opts.path,
    source: opts.source,
    dirty: false,
    bytes: opts.data.byteLength,
    sha256,
    zipValid,
    nodeCount,
    pageCount,
    savedAt,
    saved_at: savedAt,
    ...(opts.noOp !== undefined ? { noOp: opts.noOp } : {}),
    ...(opts.note !== undefined ? { note: opts.note } : {}),
  }
}
