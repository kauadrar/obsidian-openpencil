// The SDK's host font hooks, wired to the fonts installed on this computer (spec 49). The SDK lists a host's fonts
// only through `setHostFontCatalog`, and draws them only through `setHostFontLoader`; this fills both from the
// listing in `host-fonts.ts`, so a family the picker offers also renders and exports. The editor bundle and the
// stdio bridge both call it, each with its own way of reading a font file.
import {
  CJK_FALLBACK_FAMILIES_LINUX,
  CJK_FALLBACK_FAMILIES_MACOS,
  CJK_FALLBACK_FAMILIES_WINDOWS,
  CJK_GOOGLE_FONTS,
} from '@open-pencil/core/constants'
import { fontManager, UnsupportedFontFormatError } from '@open-pencil/core/text'
import { hostFontCatalog, hostFontPath, type HostFace } from './host-fonts.ts'

/** The faces by family, in the shape `setHostFontCatalog` takes. */
function catalogFor(faces: HostFace[]): Parameters<typeof fontManager.setHostFontCatalog>[0] {
  const byFamily = new Map<string, HostFace[]>()
  for (const face of faces) {
    const list = byFamily.get(face.family) ?? []
    list.push(face)
    byFamily.set(face.family, list)
  }
  return [...byFamily].map(([family, list]) => ({
    family,
    faces: list.map((face) => ({ style: face.style, weight: face.weight, italic: face.italic })),
  }))
}

const CJK_FAMILIES = new Set<string>([
  ...CJK_FALLBACK_FAMILIES_MACOS,
  ...CJK_FALLBACK_FAMILIES_WINDOWS,
  ...CJK_FALLBACK_FAMILIES_LINUX,
])

/** What the SDK reads the platform from. It is never told otherwise, so it took every computer for Linux. */
function platformAgent(): string {
  const platform = globalThis.process?.platform
  if (platform === 'darwin') return 'Mac'
  if (platform === 'win32') return 'Windows'
  return globalThis.navigator?.userAgent ?? 'Linux'
}

let googleCjkBlocked = false

/**
 * CJK text falls back to fonts on this computer only (spec 73): the SDK would otherwise download Noto Sans CJK from
 * Google when no installed face covers a character, so those requests answer "no font".
 */
function prepareCjkFallback(): void {
  fontManager.setFallbackUserAgent(platformAgent())
  if (!googleCjkBlocked) {
    googleCjkBlocked = true
    const remote = fontManager.loadRemoteFont.bind(fontManager)
    fontManager.loadRemoteFont = (family, ...rest) =>
      (CJK_GOOGLE_FONTS as readonly string[]).includes(family) ? Promise.resolve(null) : remote(family, ...rest)
  }
  // The SDK keeps the first answer, so one given before the fonts were listed ("none") would stand for good.
  if (fontManager.getCJKFallbackFamilies().length === 0) {
    ;(fontManager as unknown as { cjkFallbackPromise: Promise<string[]> | null }).cjkFallbackPromise = null
  }
}

/**
 * Points the SDK at the system fonts this build listed: the families it offers, and the files it draws and exports
 * them from. `readFont` reads one file's bytes; a face the list does not name loads nothing.
 */
export function installHostFonts(readFont: (path: string) => Promise<ArrayBuffer | null>): void {
  prepareCjkFallback()
  const catalog = hostFontCatalog()
  fontManager.setHostFontCatalog(catalogFor(catalog.faces))
  if (catalog.faces.length === 0) {
    fontManager.setHostFontLoader(null)
    return
  }
  fontManager.setHostFontLoader(async (family, style) => {
    // The SDK asks every CJK fallback for "Regular", which Heiti (Light, Medium) and Hiragino (W0 to W9) do not
    // name: those give the face nearest to it.
    const path =
      hostFontPath(family, style) ??
      (style === 'Regular' && CJK_FAMILIES.has(family) ? hostFontPath(family, style, 400, false) : null)
    if (!path) return null
    const data = await readFont(path)
    if (!data) throw new UnsupportedFontFormatError(family, style)
    return data
  })
}
