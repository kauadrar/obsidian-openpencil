// The font listing the MCP tools and the picker share (spec 49). The SDK's `list_available_fonts` said it listed
// "installed, bundled, and online families", which was never true for this plugin: the plugin has no font catalogue
// (spec 48), and its picker offers installed and bundled families only. It also listed families without the styles
// a text node needs. This patches the tool once per build: an honest description, the installed faces by name and
// style, and a note when system fonts cannot be read, so a result is never Inter alone without saying why.
import { ALL_TOOLS } from '@open-pencil/core/tools'
import { fontManager, WEB_FONT_PROVIDER_IDS } from '@open-pencil/core/text'
import { hostFontCatalog, hostFontFamilies } from './host-fonts.ts'

export const FONT_TOOL_DESCRIPTION =
  'List font families this plugin can render: the fonts installed on this computer, each with its installed ' +
  'styles, and the bundled Inter family. Use it to find what fonts a text node can use; get_font_status reports ' +
  'the faces a page already uses. When the installed fonts cannot be read, the result carries a note saying so.'

interface FontToolOutput {
  count: number
  fonts: string[]
}

interface InstalledFace {
  fontName: { family: string; style: string }
}

/** The faces the plugin bundles itself, from the SDK's own list; the installed listing never includes them. */
function bundledFaces(family: string, query?: string): InstalledFace[] {
  if (query && !family.toLowerCase().includes(query)) return []
  return (fontManager.familyFacesSync(family) ?? []).map((face) => ({ fontName: { family, style: face.style } }))
}

/**
 * The faces a family offers: the bundled ones for a family the plugin ships (Inter), else the installed ones. A
 * bundled family reports its real styles even though no file on this computer supplies them (spec 49).
 */
export function installedFaces(filter?: string): InstalledFace[] {
  const query = filter?.trim().toLowerCase()
  const installed = hostFontFamilies()
    .filter(({ family }) => !query || family.toLowerCase().includes(query))
    .flatMap(({ family, faces }) => faces.map((face) => ({ fontName: { family, style: face.style } })))
  const bundled = BUNDLED_FAMILIES.filter((family) => !installed.some((f) => f.fontName.family === family))
    .flatMap((family) => bundledFaces(family, query))
  return [...bundled, ...installed]
}

/** The families the plugin ships, which it lists whatever the computer has installed. */
const BUNDLED_FAMILIES = ['Inter']

/**
 * The families only an online provider supplies, which this plugin never offers. An installed family a provider
 * also serves stays listed: the SDK records the installed source for it.
 */
async function onlineOnlyFamilies(): Promise<Set<string>> {
  const providers = new Set<string>(WEB_FONT_PROVIDER_IDS)
  const options = await fontManager.listFamilyOptions()
  return new Set(options.filter((option) => providers.has(option.source)).map((option) => option.family))
}

const PATCHED = Symbol.for('openpencil.fontToolPatched')

/**
 * Makes the font tool tell the truth and list installed styles. Idempotent: the editor bundle, the live MCP server
 * and the stdio bridge all call it.
 */
export function installFontTool(): void {
  const tool = ALL_TOOLS.find((entry) => entry.name === 'list_available_fonts')
  if (!tool || (tool as unknown as Record<symbol, unknown>)[PATCHED]) return
  const execute = tool.execute.bind(tool)
  tool.description = FONT_TOOL_DESCRIPTION
  tool.execute = async (figma, args) => {
    const output = (await execute(figma, args)) as FontToolOutput
    const catalog = hostFontCatalog()
    const filter = typeof args.family === 'string' ? args.family : undefined
    // The plugin lists what it can render: installed families and the bundled one, never an online catalogue it
    // does not offer (spec 48), and never an internal `.`-prefixed system family a person cannot pick. Online
    // families are dropped from the result, not disabled, so a document that uses one still renders as before.
    const online = await onlineOnlyFamilies()
    const fonts = output.fonts.filter((family) => !online.has(family) && !family.startsWith('.'))
    return {
      count: fonts.length,
      fonts,
      faces: installedFaces(filter),
      ...(catalog.note ? { note: catalog.note } : {}),
    }
  }
  ;(tool as unknown as Record<symbol, unknown>)[PATCHED] = true
}
