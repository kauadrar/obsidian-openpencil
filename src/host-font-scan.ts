// Lists and parses the fonts installed on this computer for the editor (spec 49). Node only, so the editor bundle
// never imports it: `main.ts` runs it and passes the result in through the mount options, which keeps main.js from
// loading the editor's code just to list fonts.
import { readFile } from 'node:fs/promises'
import { systemFontFiles } from './host-font-files.ts'
import { facesInFile, type HostFace } from './host-fonts.ts'

/** Every face the installed font files name, or a note saying why there are none. */
export async function readSystemFonts(): Promise<{ faces: HostFace[]; note?: string }> {
  let files: string[]
  try {
    files = await systemFontFiles()
  } catch (e) {
    return { faces: [], note: `The system font folders could not be read: ${message(e)}` }
  }
  if (files.length === 0) return { faces: [] }
  const faces: HostFace[] = []
  for (const path of files) {
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await readFile(path))
    } catch {
      continue // a file that vanished or cannot be read is skipped, not fatal
    }
    faces.push(...facesInFile(bytes, path))
  }
  return { faces }
}

/** Reads one font file for the renderer, by path. */
export async function readFontFile(path: string): Promise<ArrayBuffer | null> {
  try {
    const bytes = await readFile(path)
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  } catch {
    return null
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
