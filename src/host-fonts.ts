// The fonts installed on this computer, read from the operating system's font folders (spec 49). The plugin's
// main.js lists and parses the files (Node), the editor bundle installs the result as the SDK's host font catalog,
// and the stdio bridge does both itself. No SDK imports here, so main.js can use this file without pulling in the
// editor. Pure parsing over bytes, so the node test runner can exercise it.

/** One face a family has, named as its own font names it. */
export interface HostFace {
  family: string
  style: string
  weight: number
  italic: boolean
  /** The font file the face is drawn from; a face of a collection (.ttc) ends in `#` and its index. */
  path: string
}

/** What the listing found: the faces, and why there are none when the system fonts cannot be listed. */
export interface HostFontCatalog {
  faces: HostFace[]
  /** Set when system fonts could not be listed at all, so callers can say why instead of showing Inter alone. */
  note?: string
}

const WINDOWS_PLATFORM = 3
const MAC_PLATFORM = 1
const ENGLISH_US = 0x0409
const FAMILY_NAME = 1
const SUBFAMILY_NAME = 2
const TYPOGRAPHIC_FAMILY_NAME = 16
const TYPOGRAPHIC_SUBFAMILY_NAME = 17

/** Weight and slant words a family name can carry when a font names no typographic family. */
const STYLE_SUFFIXES: Array<{ word: string; weight: number; italic?: boolean }> = [
  { word: 'thin', weight: 100 },
  { word: 'extralight', weight: 200 },
  { word: 'ultralight', weight: 200 },
  { word: 'semilight', weight: 350 },
  { word: 'light', weight: 300 },
  { word: 'book', weight: 400 },
  { word: 'regular', weight: 400 },
  { word: 'medium', weight: 500 },
  { word: 'semibold', weight: 600 },
  { word: 'demibold', weight: 600 },
  { word: 'bold', weight: 700 },
  { word: 'extrabold', weight: 800 },
  { word: 'ultrabold', weight: 800 },
  { word: 'black', weight: 900 },
  { word: 'heavy', weight: 900 },
  { word: 'italic', weight: 400, italic: true },
  { word: 'oblique', weight: 400, italic: true },
]

function decode(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding).decode(bytes)
  } catch {
    return null
  }
}

/** A table's offset and length in the file, or null when the file has no such table. */
export function sfntTable(view: DataView, tag: string): { offset: number; length: number } | null {
  if (view.byteLength < 12) return null
  // A collection (ttcf) holds several fonts; its first font's table directory starts after the header.
  const collection = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)) === 'ttcf'
  const directory = collection ? (view.byteLength >= 16 ? view.getUint32(12) : 0) : 0
  if (directory + 12 > view.byteLength) return null
  const count = view.getUint16(directory + 4)
  for (let i = 0; i < count; i++) {
    const record = directory + 12 + i * 16
    if (record + 16 > view.byteLength) return null
    let found = ''
    for (let c = 0; c < 4; c++) found += String.fromCharCode(view.getUint8(record + c))
    if (found !== tag) continue
    const offset = view.getUint32(record + 8)
    const length = view.getUint32(record + 12)
    return offset + length <= view.byteLength ? { offset, length } : null
  }
  return null
}

/** One of a font's name records by name ID, Windows English first, then any Windows name, then Mac Roman. */
function nameRecord(view: DataView, name: { offset: number; length: number }, id: number): string | null {
  const end = name.offset + name.length
  if (name.length < 6) return null
  const count = view.getUint16(name.offset + 2)
  const strings = name.offset + view.getUint16(name.offset + 4)
  if (name.offset + 6 + count * 12 > end) return null
  let fallback: string | null = null
  for (let i = 0; i < count; i++) {
    const record = name.offset + 6 + i * 12
    if (view.getUint16(record + 6) !== id) continue
    const platform = view.getUint16(record)
    const language = view.getUint16(record + 4)
    const length = view.getUint16(record + 8)
    const start = strings + view.getUint16(record + 10)
    if (start + length > end) continue
    const bytes = new Uint8Array(view.buffer, view.byteOffset + start, length)
    if (platform === WINDOWS_PLATFORM) {
      const value = decode(bytes, 'utf-16be')
      if (value === null) continue
      if (language === ENGLISH_US) return value
      fallback ??= value
    } else if (platform === MAC_PLATFORM && view.getUint16(record + 2) === 0 && fallback === null) {
      fallback = decode(bytes, 'macintosh')
    }
  }
  return fallback
}

/** Splits "Space Grotesk Bold" into its family and its style when a font names no typographic family. */
export function splitFamilyStyle(family: string): { family: string; style: string } | null {
  const words = family.trim().split(/\s+/)
  if (words.length < 2) return null
  const last = words.at(-1)?.toLowerCase() ?? ''
  const suffix = STYLE_SUFFIXES.find((entry) => entry.word === last.replace(/[^a-z]/g, ''))
  if (!suffix) return null
  return { family: words.slice(0, -1).join(' '), style: words.at(-1) ?? '' }
}

/**
 * A font's bytes as the parser sees them: the whole file, or only its table directory and the tables asked for.
 * The scan reads just `name`, `fvar`, `OS/2` and `head` (a few KB), never the 20 MB of outlines, so listing every
 * installed font costs milliseconds (spec 49).
 */
export interface FontBytes {
  /** The file, or a window of it: `offset` is where this window starts in the file. */
  view: DataView
  /** The `name`, `fvar`, `OS/2` and `head` tables this window holds, by tag; a table missing from it is not read. */
  tables?: Map<string, { offset: number; length: number }>
}

/** Wraps a whole file for the parsers. */
export function wholeFont(bytes: Uint8Array): FontBytes {
  return { view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) }
}

/** The table a font holds, from the given window or from its own directory. */
function tableOf(font: FontBytes, tag: string): { offset: number; length: number } | null {
  if (font.tables) return font.tables.get(tag) ?? null
  return sfntTable(font.view, tag)
}

/** The family and style a font file names itself with, as Figma names them. */
export function fontNames(font: FontBytes): { family: string; style: string } | null {
  const name = tableOf(font, 'name')
  if (!name) return null
  const view = font.view
  const family =
    nameRecord(view, name, TYPOGRAPHIC_FAMILY_NAME) ?? nameRecord(view, name, FAMILY_NAME)
  if (!family) return null
  const style =
    nameRecord(view, name, TYPOGRAPHIC_SUBFAMILY_NAME) ?? nameRecord(view, name, SUBFAMILY_NAME) ?? 'Regular'
  const trimmed = family.trim()
  if (!trimmed) return null
  const cleanStyle = style.trim() || 'Regular'
  // Legacy names bake the style into the family ("Arial Bold" / "Regular"); split it back apart.
  if (/^(regular|normal)$/i.test(cleanStyle)) {
    const split = splitFamilyStyle(trimmed)
    if (split) return split
  }
  return { family: trimmed, style: cleanStyle }
}

/** The weights a font's `fvar` table names, when it is a variable font: one entry per named instance. */
export function fontInstances(font: FontBytes): Array<{ style: string; weight: number }> | null {
  const view = font.view
  const fvar = tableOf(font, 'fvar')
  if (!fvar) return null
  if (fvar.length < 16) return []
  const axesOffset = fvar.offset + view.getUint16(fvar.offset + 4)
  const axisCount = view.getUint16(fvar.offset + 8)
  const axisSize = view.getUint16(fvar.offset + 10)
  const instanceCount = view.getUint16(fvar.offset + 12)
  const instanceSize = view.getUint16(fvar.offset + 14)
  if (axisSize < 20 || instanceSize < 4 + axisCount * 4) return []
  if (axesOffset + axisCount * axisSize + instanceCount * instanceSize > fvar.offset + fvar.length) return []
  const name = tableOf(font, 'name')
  if (!name) return []
  const weightAxis = Array.from({ length: axisCount }, (_, index) => {
    const axis = axesOffset + index * axisSize
    let tag = ''
    for (let c = 0; c < 4; c++) tag += String.fromCharCode(view.getUint8(axis + c))
    return tag
  }).indexOf('wght')
  const instancesOffset = axesOffset + axisCount * axisSize
  const found: Array<{ style: string; weight: number }> = []
  for (let index = 0; index < instanceCount; index++) {
    const instance = instancesOffset + index * instanceSize
    const style = nameRecord(view, name, view.getUint16(instance))
    if (!style?.trim()) continue
    const weight =
      weightAxis >= 0
        ? view.getInt32(instance + 4 + weightAxis * 4) / 65536
        : 400
    found.push({ style: style.trim(), weight: Math.round(weight) })
  }
  return found
}

/** The weight a font declares in `OS/2`, and whether it is italic there or in `head`. */
export function fontMetrics(font: FontBytes): { weight: number | null; italic: boolean | null } {
  const view = font.view
  const os2 = tableOf(font, 'OS/2')
  const head = tableOf(font, 'head')
  const weight = os2 && os2.length >= 6 ? view.getUint16(os2.offset + 4) : null
  let italic: boolean | null = null
  if (os2 && os2.length >= 64) italic = (view.getUint16(os2.offset + 62) & 0b1000000001) !== 0
  else if (head && head.length >= 46) italic = (view.getUint16(head.offset + 44) & 0b10) !== 0
  return { weight: weight && weight >= 1 && weight <= 1000 ? weight : null, italic }
}

/**
 * The faces one font file adds: a variable font's named instances, else its one style. Files that name no family
 * are skipped.
 */
export function facesInFile(font: FontBytes, path: string): HostFace[] {
  const names = fontNames(font)
  if (!names) return []
  const metrics = fontMetrics(font)
  const instances = fontInstances(font)
  if (instances && instances.length > 0) {
    return instances.map((instance) => ({
      family: names.family,
      style: instance.style,
      weight: instance.weight,
      italic: metrics.italic ?? /italic|oblique/i.test(instance.style),
      path,
    }))
  }
  const style = names.style
  const weight = metrics.weight ?? weightOfStyleName(style)
  return [
    {
      family: names.family,
      style,
      weight,
      italic: metrics.italic ?? /italic|oblique/i.test(style),
      path,
    },
  ]
}

/** The tables a font's listing needs: its names, its instances, and its weight and slant. Outlines are not read. */
const LISTING_TABLES = ['name', 'fvar', 'OS/2', 'head'] as const

/**
 * Reads a font's metadata from disk without loading its outlines: the table directory, then only the `name`,
 * `fvar`, `OS/2` and `head` tables, a few KB of a file that can be 20 MB. Returns null for a file that cannot be
 * read or is a compressed web font, and for a face with no outlines the renderer can draw. `directoryOffset` is
 * where the face's table directory starts: 0, or one of `collectionOffsets`. `read` fills `target` at `offset` and
 * returns the bytes read.
 */
export async function readFontHeader(
  read: (target: Uint8Array, offset: number) => Promise<number>,
  size: number,
  directoryOffset = 0,
): Promise<FontBytes | null> {
  if (directoryOffset + 12 > size) return null
  const header = new Uint8Array(12)
  if ((await read(header, directoryOffset)) < 12) return null
  const version = String.fromCharCode(header[0], header[1], header[2], header[3])
  // Compressed web fonts hold no single font this listing can name, and a collection is read face by face.
  if (version === 'wOFF' || version === 'wOF2' || version === 'ttcf') return null
  const count = new DataView(header.buffer).getUint16(4)
  if (count === 0 || count > 1000) return null
  const directory = new Uint8Array(count * 16)
  if ((await read(directory, directoryOffset + 12)) < directory.length) return null
  const directoryView = new DataView(directory.buffer)
  const wanted = new Map<string, { offset: number; length: number }>()
  const tags = new Set<string>()
  for (let i = 0; i < count; i++) {
    const record = i * 16
    let tag = ''
    for (let c = 0; c < 4; c++) tag += String.fromCharCode(directory[record + c])
    tags.add(tag)
    if (!(LISTING_TABLES as readonly string[]).includes(tag)) continue
    const offset = directoryView.getUint32(record + 8)
    const length = directoryView.getUint32(record + 12)
    if (offset + length <= size) wanted.set(tag, { offset, length })
  }
  if (!wanted.has('name')) return null
  // Apple's `hvgl` outlines (PingFang on recent macOS) draw as nothing in CanvasKit, so such a face is not offered.
  if (tags.has('hvgl') && !['glyf', 'CFF ', 'CFF2'].some((tag) => tags.has(tag))) return null

  // Each table read on its own: a font's `name` and `fvar` can sit far apart, so one window across both would read
  // the whole middle of the file. The tables themselves are a few KB.
  let start = Infinity
  let end = 0
  for (const table of wanted.values()) {
    start = Math.min(start, table.offset)
    end = Math.max(end, table.offset + table.length)
  }
  const window = new Uint8Array(end - start)
  const tables = new Map<string, { offset: number; length: number }>()
  for (const [tag, table] of wanted) {
    const target = window.subarray(table.offset - start, table.offset - start + table.length)
    if ((await read(target, table.offset)) < table.length) continue
    tables.set(tag, { offset: table.offset - start, length: table.length })
  }
  return { view: new DataView(window.buffer), tables }
}

/** Where each face's table directory starts in a collection (.ttc), or null for a file that is not one. */
export async function collectionOffsets(
  read: (target: Uint8Array, offset: number) => Promise<number>,
  size: number,
): Promise<number[] | null> {
  if (size < 16) return null
  const header = new Uint8Array(12)
  if ((await read(header, 0)) < 12 || String.fromCharCode(...header.subarray(0, 4)) !== 'ttcf') return null
  const count = new DataView(header.buffer).getUint32(8)
  if (count === 0 || count > 1000) return null
  const table = new Uint8Array(count * 4)
  if ((await read(table, 12)) < table.length) return null
  const view = new DataView(table.buffer)
  return Array.from({ length: count }, (_, i) => view.getUint32(i * 4))
}

/**
 * One face of a collection as a font file of its own, reading only that face's tables. The renderer draws only the
 * first face of a collection it is given. Null when the file has no such face or it cannot be read whole.
 */
export async function extractFace(
  read: (target: Uint8Array, offset: number) => Promise<number>,
  size: number,
  index: number,
): Promise<ArrayBuffer | null> {
  const start = (await collectionOffsets(read, size))?.[index]
  if (start === undefined || start + 12 > size) return null
  const header = new Uint8Array(12)
  if ((await read(header, start)) < 12) return null
  const count = new DataView(header.buffer).getUint16(4)
  const directory = new Uint8Array(count * 16)
  if (count === 0 || count > 1000 || (await read(directory, start + 12)) < directory.length) return null
  const records = new DataView(directory.buffer)
  const tables = Array.from({ length: count }, (_, i) => ({
    offset: records.getUint32(i * 16 + 8),
    length: records.getUint32(i * 16 + 12),
  }))
  if (tables.some((table) => table.offset + table.length > size)) return null

  // Tables start on 4-byte boundaries, as the format requires.
  const aligned = (length: number) => (length + 3) & ~3
  const out = new Uint8Array(tables.reduce((total, table) => total + aligned(table.length), 12 + count * 16))
  const view = new DataView(out.buffer)
  out.set(header, 0)
  out.set(directory, 12)
  let at = 12 + count * 16
  for (const [i, table] of tables.entries()) {
    if ((await read(out.subarray(at, at + table.length), table.offset)) < table.length) return null
    view.setUint32(12 + i * 16 + 8, at)
    at += aligned(table.length)
  }
  return out.buffer
}

/** The weight a style name stands for, for a file that declares none: "Bold" is 700, anything else 400. */
export function weightOfStyleName(style: string): number {
  const name = style.toLowerCase().replace(/italic|oblique/gu, '').replace(/[^a-z0-9]+/gu, '')
  const numeric = style.match(/(?:^|[^0-9])([1-9]00)(?:[^0-9]|$)/u)?.[1]
  if (numeric) return Number(numeric)
  for (const entry of STYLE_SUFFIXES) if (entry.word === name) return entry.weight
  return 400
}

/** Groups faces into families, each family's faces once per style, sorted by family. */
export function groupFamilies(faces: HostFace[]): Array<{ family: string; faces: HostFace[] }> {
  const byFamily = new Map<string, HostFace[]>()
  const seen = new Set<string>()
  for (const face of faces) {
    // A family whose name starts with a dot is internal to the system (`.SF Georgian`, `.Keyboard`), not a family
    // a person picks, so it is left out of the listing (spec 49).
    if (face.family.startsWith('.')) continue
    const key = `${face.family}|${face.style.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    const list = byFamily.get(face.family) ?? []
    list.push(face)
    byFamily.set(face.family, list)
  }
  return [...byFamily]
    .map(([family, list]) => ({ family, faces: list.sort((a, b) => a.weight - b.weight) }))
    .sort((a, b) => a.family.localeCompare(b.family))
}

// ---- The catalog this build installed, read by the Design panel, the MCP tool and the renderer.

let installed: HostFontCatalog = { faces: [], note: undefined }

/** Called whenever the catalog changes, so a view showing the list (the picker) can read it again. */
const listeners = new Set<() => void>()

/** Calls `listener` when the installed catalog changes; returns the function that stops it. */
export function onHostFontsChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The message for a computer whose fonts could not be listed, in the tool result and the picker. */
export const NO_SYSTEM_FONTS_NOTE =
  'System fonts could not be listed on this computer, so only the bundled Inter family is offered. ' +
  'Installed fonts are read from the system font folders; none were readable.'

/** Installs the catalog the font picker, the MCP tool and the renderer read from now on. */
export function installHostFonts(catalog: HostFontCatalog): void {
  installed = { faces: catalog.faces, note: catalog.faces.length === 0 ? (catalog.note ?? NO_SYSTEM_FONTS_NOTE) : undefined }
  for (const listener of listeners) listener()
}

/** The installed catalog: every system face, and why there are none when the list is empty. */
export function hostFontCatalog(): HostFontCatalog {
  return installed
}

/** The families the system fonts offer, with their faces, sorted. */
export function hostFontFamilies(): Array<{ family: string; faces: HostFace[] }> {
  return groupFamilies(installed.faces)
}

/** The font file a family's face is drawn from, by style name first, then by weight and slant. */
export function hostFontPath(family: string, style: string, weight?: number, italic?: boolean): string | null {
  const faces = installed.faces.filter((face) => face.family === family)
  if (faces.length === 0) return null
  const spelling = (value: string) => value.toLowerCase().replace(/\s+/gu, '')
  const byName = faces.find((face) => spelling(face.style) === spelling(style))
  if (byName) return byName.path
  if (weight === undefined) return null
  const sameSlant = faces.filter((face) => face.italic === (italic ?? false))
  const candidates = sameSlant.length > 0 ? sameSlant : faces
  let nearest = candidates[0]
  for (const face of candidates) {
    if (Math.abs(face.weight - weight) < Math.abs(nearest.weight - weight)) nearest = face
  }
  return nearest?.path ?? null
}
