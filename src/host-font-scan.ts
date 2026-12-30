// Lists and parses the fonts installed on this computer for the editor (spec 49). Node only, so the editor bundle
// never imports it: `main.ts` runs it and passes the result in through the mount options, which keeps main.js from
// loading the editor's code just to list fonts.
//
// Reading every installed font whole cost 136 MB and blocked the design from opening for minutes (P1 startup
// regression). This reads only each font's metadata tables, a few KB, and keeps the result in a cache file, so a
// second session lists the fonts without touching them at all.
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { systemFontFiles } from './host-font-files.ts'
import { collectionOffsets, extractFace, facesInFile, readFontHeader, type HostFace } from './host-fonts.ts'

export interface SystemFontScan {
  faces: HostFace[]
  /** Set when the folders could not be read at all. */
  note?: string
  /** The installed font files the listing came from, with their sizes, so the cache can tell when it is stale. */
  files: Array<{ path: string; size: number }>
}

type Read = (target: Uint8Array, offset: number) => Promise<number>

/** Runs `use` with positional reads of the file at `path`. */
async function withFile<T>(path: string, use: (read: Read) => Promise<T>): Promise<T> {
  const handle = await open(path, 'r')
  try {
    return await use(async (target, offset) => (await handle.read(target, 0, target.length, offset)).bytesRead)
  } finally {
    await handle.close()
  }
}

/** The faces one font file holds, from their metadata tables: each face of a collection, else the file's own. */
async function facesOf(path: string, size: number): Promise<HostFace[]> {
  return withFile(path, async (read) => {
    const offsets = await collectionOffsets(read, size)
    const faces: HostFace[] = []
    for (const [index, offset] of (offsets ?? [0]).entries()) {
      const font = await readFontHeader(read, size, offset)
      if (font) faces.push(...facesInFile(font, offsets ? `${path}#${index}` : path))
    }
    return faces
  })
}

/** Every face the installed font files name, reading only their metadata tables. */
export async function readSystemFonts(): Promise<SystemFontScan> {
  let files: string[]
  try {
    files = await systemFontFiles()
  } catch (e) {
    return { faces: [], files: [], note: `The system font folders could not be read: ${message(e)}` }
  }
  const faces: HostFace[] = []
  const seen: Array<{ path: string; size: number }> = []
  for (const path of files) {
    let size: number
    try {
      size = (await stat(path)).size
    } catch {
      continue // a file that vanished is skipped, not fatal
    }
    try {
      const found = await facesOf(path, size)
      // Every listed file counts, faces or not: the cache is checked against all the font files on disk.
      seen.push({ path, size })
      faces.push(...found)
    } catch {
      continue // one unreadable file does not stop the listing
    }
  }
  return { faces, files: seen }
}

/** The cache's shape: the faces, and the files they came from, so a changed font folder invalidates it. */
interface FontCache {
  version: 2
  files: Array<{ path: string; size: number }>
  faces: HostFace[]
}

const CACHE_VERSION = 2

/** The cache file for this user's listing. Written beside the plugin's other data, not in the vault. */
export function fontCachePath(): string {
  return join(homedir(), '.cache', 'openpencil-obsidian', 'fonts.json')
}

/** Whether the cache still describes the files on disk: same paths, same sizes, same count. */
function matches(cache: FontCache, files: Array<{ path: string; size: number }>): boolean {
  if (cache.version !== CACHE_VERSION) return false
  if (cache.files.length !== files.length) return false
  const byPath = new Map(files.map((f) => [f.path, f.size]))
  return cache.files.every((f) => byPath.get(f.path) === f.size)
}

/**
 * The installed fonts, from the cache when the font folders have not changed, else read afresh and cached. A cache
 * that cannot be read or written is skipped: the listing still works, it just costs the metadata read.
 */
export async function loadSystemFonts(): Promise<SystemFontScan> {
  const cachePath = fontCachePath()
  const files = await listSizes()
  if (files === null) {
    // The folder listing itself failed; the cache cannot be trusted to be current, so report it.
    const scan = await readSystemFonts()
    return scan
  }
  const cached = await readCache(cachePath)
  if (cached && matches(cached, files)) return { faces: cached.faces, files: cached.files }
  const scan = await readSystemFonts()
  if (scan.faces.length > 0) await writeCache(cachePath, scan)
  return scan
}

/** Every font file's path and size, or null when the folders cannot be listed. */
async function listSizes(): Promise<Array<{ path: string; size: number }> | null> {
  let files: string[]
  try {
    files = await systemFontFiles()
  } catch {
    return null
  }
  const out: Array<{ path: string; size: number }> = []
  for (const path of files) {
    try {
      out.push({ path, size: (await stat(path)).size })
    } catch {
      // skipped
    }
  }
  return out
}

async function readCache(path: string): Promise<FontCache | null> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as FontCache
    if (!Array.isArray(parsed.faces) || !Array.isArray(parsed.files)) return null
    return parsed
  } catch {
    return null
  }
}

async function writeCache(path: string, scan: SystemFontScan): Promise<void> {
  try {
    // The module's own import, not a dynamic `import('node:fs/promises')`: inside Obsidian's renderer that literal
    // stayed in the bundle and the page tried to fetch it as a URL, which the console reported as a CORS error
    // (0.6.2-beta.3).
    await mkdir(join(path, '..'), { recursive: true })
    const cache: FontCache = { version: CACHE_VERSION, files: scan.files, faces: scan.faces }
    await writeFile(path, JSON.stringify(cache))
  } catch {
    // A read-only home still lists fonts; only the next session's speed is lost.
  }
}

/** A short key for a set of files, for logging how the listing was found. */
export function filesKey(files: Array<{ path: string; size: number }>): string {
  return createHash('sha1').update(files.map((f) => `${f.path}:${f.size}`).join('\n')).digest('hex').slice(0, 12)
}

/** Reads one font for the renderer: a file by its path, or one face of a collection by `path#index`. */
export async function readFontFile(path: string): Promise<ArrayBuffer | null> {
  try {
    const face = /^(.*\.ttc)#(\d+)$/i.exec(path)
    if (face) {
      const [, file, index] = face
      const { size } = await stat(file)
      return await withFile(file, (read) => extractFace(read, size, Number(index)))
    }
    const bytes = await readFile(path)
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  } catch {
    return null
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
