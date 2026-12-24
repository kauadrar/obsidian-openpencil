// The SDK's host font hooks, wired to the fonts installed on this computer (spec 49). The SDK lists a host's fonts
// only through `setHostFontCatalog`, and draws them only through `setHostFontLoader`; this fills both from the
// listing in `host-fonts.ts`, so a family the picker offers also renders and exports. The editor bundle and the
// stdio bridge both call it, each with its own way of reading a font file.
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

/**
 * Points the SDK at the system fonts this build listed: the families it offers, and the files it draws and exports
 * them from. `readFont` reads one file's bytes; a face the list does not name loads nothing.
 */
export function installHostFonts(readFont: (path: string) => Promise<ArrayBuffer | null>): void {
  const catalog = hostFontCatalog()
  fontManager.setHostFontCatalog(catalogFor(catalog.faces))
  if (catalog.faces.length === 0) {
    fontManager.setHostFontLoader(null)
    return
  }
  fontManager.setHostFontLoader(async (family, style) => {
    const path = hostFontPath(family, style)
    if (!path) return null
    const data = await readFont(path)
    if (!data) throw new UnsupportedFontFormatError(family, style)
    return data
  })
}
