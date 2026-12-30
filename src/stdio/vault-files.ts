// Document files for the stdio bin (spec 34), on disk under the vault root. The bin works on .fig and .pen files
// anywhere in the vault: no Design folder. Nothing here needs Obsidian running. Node-only.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { resolveVaultWriteTarget, writeExportFile } from './export-paths.ts'

const DESIGN_EXTENSIONS = new Set(['.fig', '.pen'])

/** The vault root: an explicit override, else the vault three folders above the plugin folder. */
export function resolveVaultRoot(override: string | undefined, pluginDir: string): string {
  return resolve(override ?? join(dirname(dirname(dirname(pluginDir)))))
}

/** A path inside the vault, resolved from `name` (relative to the vault root, or absolute inside it). Throws outside it. */
export function vaultFile(vaultRoot: string, name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Missing document path')
  const root = resolve(vaultRoot)
  const full = resolve(root, name.trim())
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error(`Document is outside the vault: ${name}`)
  }
  return full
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
  const file = resolveVaultWriteTarget(vaultRoot, withExt)
  if (existsSync(file)) throw new Error(`File already exists: ${withExt}`)
  writeExportFile(file, bytes)
  // The SDK passes the path already resolved through links, so the vault is compared the same way.
  return relative(realpathSync(vaultRoot), file).split(sep).join('/')
}

/** Reads a document file that exists. Throws a clear error when it does not. */
export function readDocumentFile(vaultRoot: string, name: unknown): { file: string; data: Uint8Array } {
  const file = vaultFile(vaultRoot, name)
  if (!existsSync(file)) throw new Error(`Design file not found: ${name}`)
  return { file, data: new Uint8Array(readFileSync(file)) }
}

/** Replaces an existing document file's bytes, atomically. Refuses `.obsidian/`, `.git/`, links and outside the vault. */
export function writeDocumentFile(vaultRoot: string, file: string, data: Uint8Array): void {
  writeExportFile(resolveVaultWriteTarget(vaultRoot, file), data)
}
