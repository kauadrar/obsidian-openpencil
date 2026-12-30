// Pure export path boundary, root validation, image header sizing, and batch filename utilities (Spec 63).
// Designed to be testable on both 'darwin'/'linux' and 'win32' platforms without mutating global state.
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path, { join } from 'node:path'
import type { BatchIo } from '../export/batch.ts'
import { ExportError } from '../export/error.ts'
import { isForbiddenTopSegment } from '../export/spec69.ts'

export { ExportError }

export type ExportFormat = 'PNG' | 'JPG' | 'WEBP' | 'PDF' | 'SVG'

export const FORMAT_EXTENSIONS: Readonly<Record<ExportFormat, readonly string[]>> = {
  PNG: ['.png'],
  JPG: ['.jpg', '.jpeg'],
  WEBP: ['.webp'],
  PDF: ['.pdf'],
  SVG: ['.svg'],
}

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const INVALID_NAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g
const MAX_FRAME_NAME_CODE_POINTS = 120

function pathApi(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
  return platform === 'win32' ? path.win32 : path.posix
}

function normalizeForCompare(value: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return path.win32.normalize(value.replace(/\//g, '\\')).toLowerCase()
  }
  return path.posix.normalize(value)
}

export function isReservedWindowsName(segment: string): boolean {
  const trimmed = segment.trim().replace(/[. ]+$/, '')
  return RESERVED_WINDOWS_NAMES.test(trimmed)
}

export function isInsideRoot(candidate: string, root: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = pathApi(platform)
  const sep = p.sep
  const normCandidate = normalizeForCompare(candidate, platform)
  const normRoot = normalizeForCompare(root, platform).replace(platform === 'win32' ? /\\+$/ : /\/+$/, '')
  if (!normRoot) return false
  if (normCandidate === normRoot) return true
  const prefix = normRoot.endsWith(sep) ? normRoot : normRoot + sep
  return normCandidate.startsWith(prefix)
}

export function isFilesystemRoot(dir: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = pathApi(platform)
  const norm = normalizeForCompare(dir, platform)
  const root = normalizeForCompare(p.parse(norm).root, platform)
  return norm === root || norm === '/' || norm === '\\'
}

export function isUncPath(raw: string): boolean {
  return /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]*/.test(raw)
}

export interface ValidateRootDeps {
  platform?: NodeJS.Platform
  homeDir?: string
  realpath?: (p: string) => string
  stat?: (p: string) => { isDirectory(): boolean }
}

/**
 * Validates one extra export root at startup (Spec 63 R1).
 * Refuses missing paths, non-directories, filesystem/drive roots, and the exact home directory.
 */
export function validateExportRoot(
  raw: string,
  deps: ValidateRootDeps = {},
): { ok: true; root: string } | { ok: false; code: 'EXPORT_ROOT_INVALID'; reason: string } {
  const trimmed = raw.trim()
  const platform = deps.platform ?? process.platform
  const p = pathApi(platform)
  const home = deps.homeDir ?? homedir()
  const realpathFn = deps.realpath ?? ((v: string) => realpathSync(v))
  const statFn = deps.stat ?? ((v: string) => statSync(v))

  if (!trimmed) {
    return { ok: false, code: 'EXPORT_ROOT_INVALID', reason: 'Export root is empty' }
  }
  if (!p.isAbsolute(trimmed)) {
    return { ok: false, code: 'EXPORT_ROOT_INVALID', reason: `Export root must be absolute: "${trimmed}"` }
  }
  let real: string
  try {
    real = realpathFn(trimmed)
  } catch {
    return { ok: false, code: 'EXPORT_ROOT_INVALID', reason: `Export root does not exist or cannot be resolved: "${trimmed}"` }
  }
  let isDir = false
  try {
    isDir = statFn(real).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    return { ok: false, code: 'EXPORT_ROOT_INVALID', reason: `Export root is not a directory: "${trimmed}"` }
  }
  if (isFilesystemRoot(real, platform)) {
    return { ok: false, code: 'EXPORT_ROOT_INVALID', reason: `Export root cannot be a filesystem root: "${trimmed}"` }
  }
  if (normalizeForCompare(real, platform) === normalizeForCompare(home, platform)) {
    return { ok: false, code: 'EXPORT_ROOT_INVALID', reason: `Export root cannot be the user home directory: "${trimmed}"` }
  }
  return { ok: true, root: real }
}

export function defaultTempExportsDir(tmpBase: string = tmpdir()): string {
  return join(tmpBase, 'openpencil-exports')
}

export interface ResolveRootsOptions {
  configuredRoots?: readonly string[]
  envRoot?: string
  tmpDir?: string
  platform?: NodeJS.Platform
  homeDir?: string
  log?: (line: string) => void
}

/**
 * Builds the canonical allowed write root array: [vaultRoot, ...validConfiguredRoots, ...validEnvRoots, tmpExports].
 * Invalid extra roots are logged clearly with EXPORT_ROOT_INVALID and refused.
 */
export function resolveExportRoots(vaultRoot: string, options: ResolveRootsOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  const p = pathApi(platform)
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const roots: string[] = []
  const seen = new Set<string>()

  const pushUnique = (dir: string) => {
    const key = normalizeForCompare(dir, platform)
    if (seen.has(key)) return
    seen.add(key)
    roots.push(dir)
  }

  let canonicalVault = p.resolve(vaultRoot)
  try {
    canonicalVault = realpathSync(canonicalVault)
  } catch {
    // Vault root may be resolved logically in tests before creation.
  }
  pushUnique(canonicalVault)

  const extraCandidates: string[] = [...(options.configuredRoots ?? [])]
  if (options.envRoot && options.envRoot.trim()) {
    const delimiter = platform === 'win32' ? ';' : ':'
    for (const entry of options.envRoot.split(delimiter)) {
      const trimmed = entry.trim()
      if (trimmed) extraCandidates.push(trimmed)
    }
  }

  for (const raw of extraCandidates) {
    const check = validateExportRoot(raw, { platform, homeDir: options.homeDir })
    if (!check.ok) {
      log(`openpencil-mcp: ${check.code}: ${check.reason}`)
      continue
    }
    pushUnique(check.root)
  }

  const tmpExports = defaultTempExportsDir(options.tmpDir)
  try {
    mkdirSync(tmpExports, { recursive: true })
    pushUnique(realpathSync(tmpExports))
  } catch {
    pushUnique(p.resolve(tmpExports))
  }

  return roots
}

export interface ResolveExportPathOptions {
  platform?: NodeJS.Platform
  format?: ExportFormat
  requireExtension?: boolean
  isDirectoryTarget?: boolean
  checkSymlinks?: boolean
  lstat?: (p: string) => { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }
  realpath?: (p: string) => string
}

/**
 * Resolves and validates a target export file or directory path against allowed roots (Spec 63 R1).
 * Throws ExportError with specific codes on violations.
 */
export function resolveExportPath(
  inputPath: string,
  allowedRoots: readonly string[],
  options: ResolveExportPathOptions = {},
): string {
  const platform = options.platform ?? process.platform
  const p = pathApi(platform)
  const sep = p.sep

  if (!allowedRoots.length) {
    throw new ExportError('PATH_OUTSIDE_ALLOWED_ROOTS', 'No allowed export roots are configured.')
  }
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new ExportError('PATH_OUTSIDE_ALLOWED_ROOTS', 'Export path must be a non-empty string.')
  }

  let raw = inputPath.trim()
  if (platform === 'win32') {
    raw = raw.replace(/\//g, '\\')
  }

  // Relative paths resolve against the vault root (roots[0]).
  const normalizedRoots = allowedRoots.map((r) => (platform === 'win32' ? r.replace(/\//g, '\\') : r))
  const resolvedBase = p.isAbsolute(raw) ? p.normalize(raw) : p.resolve(normalizedRoots[0], raw)

  // Check UNC path outside allowed roots.
  if (isUncPath(raw) && !normalizedRoots.some((root) => isInsideRoot(resolvedBase, root, platform))) {
    throw new ExportError('PATH_OUTSIDE_ALLOWED_ROOTS', `Path is outside the allowed roots: ${inputPath}`, {
      path: inputPath,
    })
  }

  // Check Windows reserved device names on every segment below the filesystem root.
  const parsed = p.parse(resolvedBase)
  const relFromRoot = resolvedBase.slice(parsed.root.length)
  const segments = relFromRoot.split(sep).filter(Boolean)
  for (const seg of segments) {
    if (isReservedWindowsName(seg)) {
      throw new ExportError('PATH_RESERVED_NAME', `Path contains reserved Windows device name "${seg}": ${inputPath}`, {
        path: inputPath,
        segment: seg,
      })
    }
  }

  // Extension validation / auto-append for file targets.
  let finalPath = resolvedBase
  if (!options.isDirectoryTarget && options.format) {
    const allowedExts = FORMAT_EXTENSIONS[options.format]
    const ext = p.extname(finalPath).toLowerCase()
    if (!ext) {
      finalPath = finalPath + allowedExts[0]
    } else if (!allowedExts.includes(ext)) {
      throw new ExportError(
        'PATH_EXTENSION_MISMATCH',
        `Extension "${ext}" does not match format ${options.format} (expected ${allowedExts.join(', ')}).`,
        { path: inputPath, format: options.format, expected: allowedExts },
      )
    }
  }

  // Symlink / junction check and canonical containment check on real filesystem.
  const checkSymlinks = options.checkSymlinks ?? true
  if (!checkSymlinks) {
    if (!normalizedRoots.some((root) => isInsideRoot(finalPath, root, platform))) {
      throw new ExportError('PATH_OUTSIDE_ALLOWED_ROOTS', `Path is outside the allowed roots: ${inputPath}`, {
        path: inputPath,
      })
    }
    return finalPath
  }

  const lstatFn = options.lstat ?? ((v: string) => lstatSync(v))
  const realpathFn = options.realpath ?? ((v: string) => realpathSync(v))

  // Resolve nearest existing ancestor of finalPath so OS-level symlinks (e.g. macOS /var -> /private/var)
  // match canonical roots while still checking every path component inside the root for symlinks.
  const resolveWithRealRoot = (target: string): string => {
    let cur = target
    const remainder: string[] = []
    for (let i = 0; i < 64; i++) {
      try {
        const real = realpathFn(cur)
        return remainder.length ? p.join(real, ...remainder.reverse()) : real
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e
        const parent = p.dirname(cur)
        if (parent === cur) return target
        remainder.push(p.basename(cur))
        cur = parent
      }
    }
    return target
  }

  let matchingRoot = normalizedRoots.find((root) => isInsideRoot(finalPath, root, platform))
  let checkTarget = finalPath

  if (!matchingRoot) {
    // Also check canonicalized root aliases (e.g. /var/folders/... vs /private/var/folders/...).
    const parentReal = resolveWithRealRoot(p.dirname(finalPath))
    const candidate = p.join(parentReal, p.basename(finalPath))
    matchingRoot = normalizedRoots.find((root) => isInsideRoot(candidate, root, platform))
    if (matchingRoot) {
      checkTarget = candidate
    }
  }

  if (!matchingRoot) {
    // Check if the path entered an allowed root through a symlink/junction that pointed outside.
    let probe = p.dirname(finalPath)
    const remainder: string[] = [p.basename(finalPath)]
    for (let i = 0; i < 64; i++) {
      let probeReal = probe
      try {
        probeReal = realpathFn(probe)
      } catch {
        // Keep logical probe when missing.
      }
      const rootMatch = normalizedRoots.find(
        (root) => isInsideRoot(probe, root, platform) || isInsideRoot(probeReal, root, platform),
      )
      if (rootMatch) {
        const base = isInsideRoot(probeReal, rootMatch, platform) ? probeReal : probe
        let cur = base
        for (const part of [...remainder].reverse()) {
          cur = p.join(cur, part)
          try {
            if (lstatFn(cur).isSymbolicLink()) {
              throw new ExportError('PATH_SYMLINK_REFUSED', `Refusing symlink or junction in export path: ${cur}`, {
                path: inputPath,
                symlink: cur,
              })
            }
          } catch (e) {
            if (e instanceof ExportError) throw e
            break
          }
        }
        break
      }
      const parent = p.dirname(probe)
      if (parent === probe) break
      remainder.push(p.basename(probe))
      probe = parent
    }
    throw new ExportError('PATH_OUTSIDE_ALLOWED_ROOTS', `Path is outside the allowed roots: ${inputPath}`, {
      path: inputPath,
    })
  }

  const relativeRemainder = checkTarget.slice(matchingRoot.length).replace(/^[\\/]+/, '')
  const parts = relativeRemainder ? relativeRemainder.split(/[\\/]+/).filter(Boolean) : []
  let current = matchingRoot
  for (const part of parts) {
    current = p.join(current, part)
    let st: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean } | null = null
    try {
      st = lstatFn(current)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        break
      }
      throw e
    }
    if (st.isSymbolicLink()) {
      throw new ExportError('PATH_SYMLINK_REFUSED', `Refusing symlink or junction in export path: ${current}`, {
        path: inputPath,
        symlink: current,
      })
    }
  }

  // Final containment check on realpath of nearest existing ancestor.
  const finalReal = resolveWithRealRoot(checkTarget)
  if (!normalizedRoots.some((root) => isInsideRoot(finalReal, root, platform))) {
    throw new ExportError('PATH_OUTSIDE_ALLOWED_ROOTS', `Resolved path is outside the allowed roots: ${finalReal}`, {
      path: inputPath,
    })
  }

  // Case-insensitive forbidden segment check (`.obsidian/`, `.git/`) on resolved realpath relative to matching root / vault root.
  // Roots are matched case-insensitively too: a root above the vault must not hide the vault typed in another case.
  for (const root of normalizedRoots) {
    if (!isInsideRoot(finalReal.toLowerCase(), root.toLowerCase(), platform)) continue
    const rel = p.relative(root.toLowerCase(), finalReal.toLowerCase())
    const firstSeg = rel.split(/[\\/]+/).filter(Boolean)[0]
    if (firstSeg && isForbiddenTopSegment(firstSeg)) {
      throw new ExportError(
        'PATH_OUTSIDE_EXPORT_ROOTS',
        `Refusing to write inside "${firstSeg}/": ${inputPath}`,
        { path: inputPath },
      )
    }
  }

  return finalReal
}

/**
 * The path guard for a writer outside the export tools (documents, tool outputs): `resolveExportPath`, with a refusal
 * that carries its reply payload, so stdio keeps `code` on the error.
 */
export function resolveWriteTarget(inputPath: string, allowedRoots: readonly string[]): string {
  try {
    return resolveExportPath(inputPath, allowedRoots)
  } catch (err) {
    if (err instanceof ExportError) throw Object.assign(err, { payload: err.toPayload() })
    throw err
  }
}

/** The same guard for a file inside the vault, whatever links lead to the vault itself. */
export function resolveVaultWriteTarget(vaultRoot: string, inputPath: string): string {
  return resolveWriteTarget(inputPath, [realpathSync(vaultRoot)])
}

/**
 * Sanitizes a single layer/frame name for cross-platform filenames (Spec 63 R3.3).
 * Strips invalid characters and control chars, trims trailing dots/spaces, avoids reserved Windows names,
 * caps at 120 Unicode code points, and falls back to 'frame'.
 */
export function sanitizeFrameName(raw: string): string {
  let name = String(raw ?? '')
    .replace(INVALID_NAME_CHARS, '')
    .trim()
    .replace(/[. ]+$/, '')
    .trim()

  if (!name) return 'frame'

  // Cap by Unicode code points (preserves emoji / surrogate pairs cleanly).
  const codePoints = Array.from(name)
  if (codePoints.length > MAX_FRAME_NAME_CODE_POINTS) {
    name = codePoints.slice(0, MAX_FRAME_NAME_CODE_POINTS).join('').replace(/[. ]+$/, '').trim()
  }
  if (!name) return 'frame'

  if (isReservedWindowsName(name)) {
    name = `_${name}`
  }

  return name
}

export interface FrameNameContext {
  index: number // 1-based
  total: number
  id: string
  name: string
  page: string
}

const TOKEN_RE = /\{([^}]*)\}/g

/**
 * Formats a frame filename (including extension) from a pattern (Spec 63 R3.2).
 * Supported tokens: {index}, {index:0N}, {id}, {name}, {page}.
 * Throws ExportError('BAD_NAME_PATTERN') on unknown tokens or malformed syntax.
 */
export function formatFrameFilename(pattern: string, ctx: FrameNameContext, format: ExportFormat): string {
  if (typeof pattern !== 'string' || !pattern.trim()) {
    throw new ExportError('BAD_NAME_PATTERN', 'name_pattern must be a non-empty string.')
  }

  // Detect unmatched braces.
  const stripped = pattern.replace(TOKEN_RE, '')
  if (stripped.includes('{') || stripped.includes('}')) {
    throw new ExportError('BAD_NAME_PATTERN', `Unmatched brace in name_pattern: "${pattern}"`)
  }

  const defaultPad = String(Math.max(1, ctx.total)).length
  const rendered = pattern.replace(TOKEN_RE, (_match, rawToken: string) => {
    if (rawToken === 'index') {
      return String(ctx.index).padStart(defaultPad, '0')
    }
    const indexMatch = /^index:0*(\d+)$/.exec(rawToken)
    if (indexMatch) {
      const width = Number.parseInt(indexMatch[1], 10)
      if (!Number.isInteger(width) || width < 1 || width > 12) {
        throw new ExportError('BAD_NAME_PATTERN', `Invalid index width in name_pattern token "{${rawToken}}"`)
      }
      return String(ctx.index).padStart(width, '0')
    }
    if (rawToken === 'id') {
      return sanitizeFrameName(ctx.id.replace(/:/g, '-'))
    }
    if (rawToken === 'name') {
      return sanitizeFrameName(ctx.name)
    }
    if (rawToken === 'page') {
      return sanitizeFrameName(ctx.page)
    }
    throw new ExportError('BAD_NAME_PATTERN', `Unknown token "{${rawToken}}" in name_pattern "${pattern}"`)
  })

  const base = sanitizeFrameName(rendered)
  const ext = FORMAT_EXTENSIONS[format][0]
  return `${base}${ext}`
}

/**
 * Deduplicates a list of filenames case-insensitively by appending -2, -3, ... before the extension.
 */
export function dedupeFrameFilenames(filenames: readonly string[]): string[] {
  const used = new Set<string>()
  const out: string[] = []

  for (const filename of filenames) {
    const dot = filename.lastIndexOf('.')
    const stem = dot > 0 ? filename.slice(0, dot) : filename
    const ext = dot > 0 ? filename.slice(dot) : ''
    let candidate = filename
    let counter = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = `${stem}-${counter}${ext}`
      counter++
    }
    used.add(candidate.toLowerCase())
    out.push(candidate)
  }

  return out
}

/**
 * Reads actual pixel dimensions from an encoded PNG, JPEG, or WEBP buffer.
 * Returns null when the header cannot be parsed.
 */
export function readImageHeaderSize(bytes: Uint8Array, format: ExportFormat): { width: number; height: number } | null {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (format === 'PNG' && buf.length >= 24) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
  }

  if (format === 'JPG' && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2
    while (offset + 8 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++
        continue
      }
      const marker = buf[offset + 1]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      const segLength = buf.readUInt16BE(offset + 2)
      if (segLength < 2) break
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 9 <= buf.length) {
          return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) }
        }
        break
      }
      offset += 2 + segLength
    }
  }

  if (format === 'WEBP' && buf.length >= 30) {
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = buf.subarray(12, 16).toString('ascii')
      if (chunk === 'VP8X' && buf.length >= 30) {
        const width = 1 + buf.readUIntLE(24, 3)
        const height = 1 + buf.readUIntLE(27, 3)
        return { width, height }
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        }
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21)
        const width = (bits & 0x3fff) + 1
        const height = ((bits >> 14) & 0x3fff) + 1
        return { width, height }
      }
    }
  }

  return null
}

/** Atomically writes a PNG/binary file under an already-validated path (temp file + rename, cleanup on failure). */
export function writeExportFile(targetPath: string, data: Uint8Array | string): void {
  const parentDir = path.dirname(targetPath)
  mkdirSync(parentDir, { recursive: true })
  const baseName = path.basename(targetPath)
  const tmpPath = path.join(parentDir, `.${baseName}.tmp-${randomBytes(8).toString('hex')}`)
  try {
    writeFileSync(tmpPath, data)
    renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw err
  }
}

/** The file system and naming rules the batch export tools write through, for stdio and the desktop plugin. */
export function createNodeBatchIo(allowedRoots: readonly string[]): BatchIo {
  return {
    vaultRoot: allowedRoots[0],
    resolvePath: (input, options) => resolveExportPath(input, allowedRoots, options),
    join: (dir, name) => join(dir, name),
    exists: (target) => existsSync(target),
    isDirectory: (target) => statSync(target).isDirectory(),
    mkdir: (dir) => void mkdirSync(dir, { recursive: true }),
    readFile: (file) => readFileSync(file),
    // verify_screens' report and diff images: the file itself is checked too, not only artifacts_dir.
    writeFile: (file, data) => writeExportFile(resolveExportPath(file, allowedRoots), data),
    writeExportFile,
    readImageHeaderSize,
    sanitizeFrameName,
    formatFrameFilename,
    dedupeFrameFilenames,
  }
}
