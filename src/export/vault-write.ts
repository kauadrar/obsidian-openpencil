// Node-only atomic vault-relative export file writer implementing Spec 69 R2.
// Used by both the live Obsidian plugin desktop host and the stdio MCP server.
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  isForbiddenTopSegment,
  spec69Error,
  validateVaultRelativePathSyntax,
  type Spec69ErrorPayload,
  type Spec69ExportFormat,
} from './spec69.ts'

export interface VaultWriteOptions {
  /** Checked against the path's extension; omit for an output without one of these formats. */
  format?: Spec69ExportFormat
  overwrite?: boolean
  /** Vault-relative export root directories. Default [""] (vault root). Empty array also means vault root. */
  exportRoots?: readonly string[]
}

export interface VaultWritePreflightOk {
  ok: true
  relPath: string
  targetPath: string
  parentDir: string
  rootReal: string
}

function isInside(candidate: string, root: string): boolean {
  const normCandidate = path.resolve(candidate)
  const normRoot = path.resolve(root)
  if (normCandidate === normRoot) return true
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep
  return normCandidate.startsWith(prefix)
}

function resolveNearestReal(target: string): string {
  let cur = path.resolve(target)
  const remainder: string[] = []
  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync(cur)
      return remainder.length > 0 ? path.join(real, ...remainder.reverse()) : real
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
      const parent = path.dirname(cur)
      if (parent === cur) return target
      remainder.push(path.basename(cur))
      cur = parent
    }
  }
  return target
}

/**
 * Checks whether any path component from `rootDir` down to `targetPath` is a symbolic link.
 * Returns the offending symlink path if found, else null.
 */
function findSymlinkComponent(rootDir: string, targetPath: string): string | null {
  const rel = path.relative(rootDir, targetPath)
  if (!rel || rel.startsWith('..')) return null
  const parts = rel.split(path.sep).filter(Boolean)
  let cur = rootDir
  for (const part of parts) {
    cur = path.join(cur, part)
    let st
    try {
      st = lstatSync(cur)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') return null
      throw err
    }
    if (st.isSymbolicLink()) return cur
  }
  return null
}

/**
 * Normalizes configured vault-relative exportRoots.
 * Empty/missing list defaults to `[""]` (vault root). Absolute roots are ignored here (handled by Spec 63).
 */
function normalizedRelativeRoots(exportRoots?: readonly string[]): string[] {
  if (!exportRoots || exportRoots.length === 0) return ['']
  const rels: string[] = []
  for (const raw of exportRoots) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim().replace(/^\/+|\/+$/g, '')
    if (trimmed === '') {
      rels.push('')
      continue
    }
    // Skip absolute paths in vault-relative check (they are extra Spec 63 roots, not vault-relative).
    if (path.isAbsolute(raw.trim())) continue
    if (trimmed.includes('..') || trimmed.includes('\0')) continue
    rels.push(trimmed)
  }
  return rels.length > 0 ? rels : ['']
}

/**
 * Spec 69 R2 validation, in strict order (first failure wins):
 * 1. Syntax (string, 1-512 chars, no NUL, no `\`, not absolute, no `..`) -> PATH_TRAVERSAL
 * 2. Extension matches format -> PATH_FORMAT_MISMATCH
 * 3. Realpath of parent inside realpath of vault root AND inside an allowed exportRoot (and not .obsidian/.git) -> PATH_OUTSIDE_EXPORT_ROOTS
 * 4. No component from export root down to target file is a symlink -> PATH_SYMLINK_REJECTED
 * 5. Target exists and overwrite !== true -> PATH_EXISTS
 */
export function preflightVaultExportPath(
  vaultRoot: string,
  rawPath: unknown,
  options: VaultWriteOptions,
): VaultWritePreflightOk | Spec69ErrorPayload {
  // Steps 1, 2, and forbidden `.obsidian/` / `.git/` check.
  const syntax = validateVaultRelativePathSyntax(rawPath, options.format)
  if (!('segments' in syntax)) return syntax

  let vaultReal: string
  try {
    vaultReal = realpathSync(path.resolve(vaultRoot))
  } catch {
    vaultReal = path.resolve(vaultRoot)
  }

  const logicalTarget = path.join(vaultReal, ...syntax.segments)
  const logicalParent = path.dirname(logicalTarget)

  // Check if any component inside the vault is a symlink BEFORE resolving realpath of parent
  // so that symlinks pointing outside the vault are accurately caught as PATH_SYMLINK_REJECTED
  // when inside an allowed export root, or PATH_OUTSIDE_EXPORT_ROOTS when outside exportRoots.
  const relRoots = normalizedRelativeRoots(options.exportRoots)
  const allowedLogicalRoots = relRoots.map((r) => (r === '' ? vaultReal : path.join(vaultReal, r)))

  // Step 3 (logical prefix check against exportRoots first, then realpath check for non-symlink escapes).
  const matchingLogicalRoot = allowedLogicalRoots.find((root) => isInside(logicalParent, root))
  if (!matchingLogicalRoot) {
    return spec69Error(
      'PATH_OUTSIDE_EXPORT_ROOTS',
      `Export path "${syntax.path}" is outside the configured exportRoots.`,
    )
  }

  // Step 4: Check symlink components from the matching export root down to the file.
  const symlink = findSymlinkComponent(matchingLogicalRoot, logicalTarget)
  if (symlink) {
    return spec69Error(
      'PATH_SYMLINK_REJECTED',
      `Refusing symbolic link in export path: ${syntax.path}`,
      { symlink },
    )
  }

  // Step 3 (realpath containment check of parent directory).
  const parentReal = resolveNearestReal(logicalParent)
  let rootReal = matchingLogicalRoot
  try {
    if (existsSync(matchingLogicalRoot)) {
      rootReal = realpathSync(matchingLogicalRoot)
    }
  } catch {
    rootReal = matchingLogicalRoot
  }
  if (!isInside(parentReal, vaultReal) || !isInside(parentReal, rootReal)) {
    return spec69Error(
      'PATH_OUTSIDE_EXPORT_ROOTS',
      `Resolved parent directory for "${syntax.path}" is outside the allowed vault/exportRoots.`,
    )
  }

  const targetPath = path.join(parentReal, path.basename(logicalTarget))

  // Defense-in-depth: also verify resolved realpath segments do not enter `.obsidian/` or `.git/` (case-insensitive).
  const resolvedRel = path.relative(vaultReal, targetPath)
  const firstResolvedSeg = resolvedRel.split(path.sep).filter(Boolean)[0]
  if (firstResolvedSeg && isForbiddenTopSegment(firstResolvedSeg)) {
    return spec69Error(
      'PATH_OUTSIDE_EXPORT_ROOTS',
      `Refusing to write inside "${firstResolvedSeg}/": ${syntax.path}`,
    )
  }

  // Step 5: Existing target check.
  if (existsSync(targetPath) && options.overwrite !== true) {
    return spec69Error(
      'PATH_EXISTS',
      `File already exists at "${syntax.path}". Pass overwrite: true to replace it.`,
      { path: syntax.path },
    )
  }

  return {
    ok: true,
    relPath: syntax.path,
    targetPath,
    parentDir: parentReal,
    rootReal,
  }
}

/**
 * Validates and atomically writes `bytes` to a vault-relative export path (Spec 69 R2).
 * Creates missing parent directories only after validation passes.
 * Writes to `.<name>.tmp-<random>` in the same directory and renames atomically.
 * Cleans up the temp file on any failure.
 */
export function writeVaultExportFileAtomic(
  vaultRoot: string,
  rawPath: unknown,
  bytes: Uint8Array,
  options: VaultWriteOptions,
): { ok: true; path: string; bytes: number } | Spec69ErrorPayload {
  const preflight = preflightVaultExportPath(vaultRoot, rawPath, options)
  if (!('targetPath' in preflight)) return preflight

  let tmpPath: string | null = null
  try {
    mkdirSync(preflight.parentDir, { recursive: true })
    // Re-check symlink safety right before writing in case the tree changed.
    const symlink = findSymlinkComponent(preflight.rootReal, preflight.targetPath)
    if (symlink) {
      return spec69Error(
        'PATH_SYMLINK_REJECTED',
        `Refusing symbolic link in export path: ${preflight.relPath}`,
        { symlink },
      )
    }

    const baseName = path.basename(preflight.targetPath)
    const token = randomBytes(8).toString('hex')
    tmpPath = path.join(preflight.parentDir, `.${baseName}.tmp-${token}`)

    writeFileSync(tmpPath, bytes)
    renameSync(tmpPath, preflight.targetPath)
    tmpPath = null

    return {
      ok: true,
      path: preflight.relPath,
      bytes: bytes.byteLength,
    }
  } catch (err) {
    if (tmpPath) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // Best-effort cleanup of temp file.
      }
    }
    const message = err instanceof Error ? err.message : String(err)
    return spec69Error('WRITE_FAILED', `Failed to write export file "${preflight.relPath}": ${message}`, {
      path: preflight.relPath,
    })
  }
}
