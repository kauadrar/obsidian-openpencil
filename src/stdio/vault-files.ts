// Document files for the stdio bin (spec 34), on disk under the vault root. The bin works on .fig and .pen files
// anywhere in the vault: no Design folder. Nothing here needs Obsidian running. Node-only.
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { ExportError } from '../export/error.ts'
import { isForbiddenTopSegment } from '../export/spec69.ts'
import { isInsideRoot, writeExportFile } from './export-paths.ts'

const DESIGN_EXTENSIONS = new Set(['.fig', '.pen'])

/** The vault root: an explicit override, else the vault three folders above the plugin folder. */
export function resolveVaultRoot(override: string | undefined, pluginDir: string): string {
  return resolve(override ?? join(dirname(dirname(dirname(pluginDir)))))
}

/**
 * A path inside the vault, resolved from `name` (relative to the vault root, or absolute inside it). The root may be
 * spelled through a link (`/tmp` for `/private/tmp`), so both spellings are accepted. Throws outside it.
 */
export function vaultFile(vaultRoot: string, name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Missing document path')
  const root = resolve(vaultRoot)
  const full = resolve(root, name.trim())
  if (full === root || full.startsWith(root + sep)) return full
  // Another spelling of the root: find the ancestor that is the vault, and keep the links below it unresolved.
  const real = realpathSync(root)
  for (let dir = dirname(full); dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(dir) && realpathSync(dir) === real) return join(root, relative(dir, full))
  }
  const err = new ExportError('PATH_OUTSIDE_ALLOWED_ROOTS', `Document is outside the vault: ${name}`, { path: name })
  throw Object.assign(err, { payload: err.toPayload() })
}

/** `file` with every link followed, also one that points at a file or folder that is not there yet. */
function realTarget(file: string, depth = 0): string {
  if (depth > 32) throw new Error(`Too many symbolic links: ${file}`)
  try {
    return realpathSync(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const parent = dirname(file)
  if (parent === file) return file
  const inRealParent = join(realTarget(parent, depth + 1), basename(file))
  let link: string
  try {
    link = readlinkSync(inRealParent)
  } catch {
    return inRealParent
  }
  return realTarget(resolve(dirname(inRealParent), link), depth + 1)
}

/**
 * Where a design document write lands. Links are followed, so linked folders keep working; only `.obsidian/` and
 * `.git/` are refused, whether named in the path or reached through a link. Exports are stricter (export-paths.ts).
 */
export function documentWriteTarget(vaultRoot: string, file: string): string {
  const root = realpathSync(vaultRoot)
  const full = resolve(vaultRoot, file)
  const target = realTarget(full)
  const named = [relative(resolve(vaultRoot), full), relative(root, target)]
  // `.obsidian` may itself be a link, so its real folder counts too.
  const linkedInto = ['.obsidian', '.git'].some((dir) => existsSync(join(root, dir)) && isInsideRoot(target, realpathSync(join(root, dir))))
  if (linkedInto || named.some((path) => path.split(sep).some(isForbiddenTopSegment))) {
    const err = new ExportError('PATH_OUTSIDE_EXPORT_ROOTS', `Refusing to write inside ".obsidian/" or ".git/": ${file}`, { path: file })
    throw Object.assign(err, { payload: err.toPayload() })
  }
  return target
}

/**
 * The path for a new document whose folder is a link inside the vault leading outside it, or null for any other path.
 * The SDK's root check refuses those, so the caller sends them on itself; `documentWriteTarget` still guards the write.
 */
export function linkedOutsideVault(vaultRoot: string, name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim() || name.split(/[\\/]/).includes('..')) return null
  let file: string
  try {
    file = vaultFile(vaultRoot, name)
  } catch {
    return null
  }
  // The nearest folder that is there; a link that leads nowhere does not count.
  let dir = dirname(file)
  while (!existsSync(dir)) dir = dirname(dir)
  const root = realpathSync(vaultRoot)
  return isInsideRoot(realpathSync(dir), root) ? null : join(root, relative(resolve(vaultRoot), file))
}

/** The design files under the vault, as paths relative to it, skipping Obsidian's own folder. */
export function listDesignFiles(vaultRoot: string): string[] {
  const root = resolve(vaultRoot)
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === '.obsidian' || name.startsWith('.')) continue
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (DESIGN_EXTENSIONS.has(name.slice(name.lastIndexOf('.')).toLowerCase())) out.push(relative(root, full).split(sep).join('/'))
    }
  }
  walk(root)
  return out.sort()
}

/** One design file on disk, as list_recent_documents declares it. */
export interface RecentFile {
  path: string
  name: string
  updated_at: string
}

/**
 * The newest design files on disk, by modified time, newest first, at most 20. With Obsidian closed there is no
 * open order, so this is the file's own modified time (the reply says so).
 */
export function listRecentDesignFiles(vaultRoot: string): RecentFile[] {
  const root = resolve(vaultRoot)
  return listDesignFiles(root)
    .map((path) => {
      const stat = statSync(join(root, path))
      return { path, name: basename(path), updated_at: stat.mtime.toISOString(), mtimeMs: stat.mtimeMs }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 20)
    .map(({ path, name, updated_at }) => ({ path, name, updated_at }))
}

/** Creates an empty document file if it is not there. Returns its vault-relative path. Throws if it already exists. */
export function createDocumentFile(vaultRoot: string, name: string, bytes: Uint8Array): string {
  const withExt = /\.(fig|pen)$/i.test(name) ? name : `${name}.fig`
  const file = vaultFile(vaultRoot, withExt)
  const target = documentWriteTarget(vaultRoot, file)
  if (existsSync(file)) throw new Error(`File already exists: ${withExt}`)
  writeExportFile(target, bytes)
  return relative(resolve(vaultRoot), file).split(sep).join('/')
}

/** Reads a document file that exists. Throws a clear error when it does not. */
export function readDocumentFile(vaultRoot: string, name: unknown): { file: string; data: Uint8Array } {
  const file = vaultFile(vaultRoot, name)
  if (!existsSync(file)) throw new Error(`Design file not found: ${name}`)
  return { file, data: new Uint8Array(readFileSync(file)) }
}

/** Replaces an existing document's bytes atomically. A link stays a link: the file it points to is replaced. */
export function writeDocumentFile(vaultRoot: string, file: string, data: Uint8Array): void {
  writeExportFile(documentWriteTarget(vaultRoot, file), data)
}
