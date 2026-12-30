// The disk executor for the stdio bridge (spec 34): runs one core tool on a .fig or .pen buffer and returns any
// updated bytes. The same logic as the plugin's executeHeadlessTool, but it imports only the core, so the stdio
// bundle carries no editor UI. Node-only.
import { ALL_TOOLS, type ToolDef } from '@open-pencil/core/tools'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { penFormat } from '@open-pencil/core/io'
import { installHostFonts } from '../host-font-install.ts'
import { installFontTool } from '../font-tool.ts'
import { installSpec62ToolPatches, isSpec62McpCommand, isSpec62MutatingCommand, executeSpec62Command } from './spec62/index.ts'
import { loadSystemFonts, readFontFile } from '../host-font-scan.ts'
import { installHostFonts as publishHostFonts } from '../host-fonts.ts'
import { wireExportImage } from './export-image.ts'

export { wireExportImage }

/** The installed fonts, read once per process: the stdio bridge runs many calls in one session. */
let hostFonts: Promise<void> | null = null

/**
 * Reads this computer's installed fonts before a tool runs (spec 49). This path is why the fonts went missing on
 * Windows: the stdio bridge runs in Node, which has no `window.queryLocalFonts`, so the SDK listed Inter alone.
 * Reading the system font folders works in both Node and the Obsidian renderer, and the listing is cached.
 */
function prepareHostFonts(): Promise<void> {
  hostFonts ??= (async () => {
    const catalog = await loadSystemFonts()
    publishHostFonts({ faces: catalog.faces, note: catalog.note })
    installHostFonts(readFontFile)
    installFontTool()
    installSpec62ToolPatches()
  })()
  return hostFonts
}

const TOOLS_BY_NAME = new Map<string, ToolDef>(ALL_TOOLS.map((tool) => [tool.name, tool]))

export async function executeHeadlessTool(
  data: Uint8Array,
  extension: 'fig' | 'pen',
  command: string,
  args: Record<string, unknown>,
): Promise<{ output: unknown; updatedBytes?: Uint8Array }> {
  const isSpec62 = isSpec62McpCommand(command)
  const tool = isSpec62 ? undefined : TOOLS_BY_NAME.get(command)
  if (!isSpec62 && !tool) throw new Error(`Unknown MCP tool: ${command}`)
  await prepareHostFonts()
  let graph
  if (extension === 'fig') {
    graph = await parseFigFile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  } else {
    if (!penFormat.readDocument) throw new Error('OpenPencil cannot read .pen files.')
    graph = (await penFormat.readDocument({ data })).graph
  }
  const figma = new FigmaAPI(graph)
  wireExportImage(figma, graph)
  const currentPage = graph.getPages()[0]
  const beforeCount = currentPage ? currentPage.childIds.length : 0
  let output: unknown
  let mutates = false
  if (isSpec62) {
    output = await executeSpec62Command(figma, command, args)
    mutates = isSpec62MutatingCommand(command)
  } else {
    await tool!.loadFonts(figma, args)
    output = await tool!.execute(figma, args)
    mutates = tool!.mutates
  }
  if (!mutates) return { output }
  const afterCount = currentPage ? currentPage.childIds.length : 0
  if (beforeCount > 0 && afterCount === 0 && !command.includes('delete')) {
    throw new Error(`Refusing to overwrite non-empty page with empty page from ${command}`)
  }
  if (extension === 'fig') return { output, updatedBytes: await exportFigFile(graph, { documentName: 'design' }) }
  if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
  const written = await penFormat.writeDocument(graph, { documentName: 'design' })
  const updatedBytes = typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
  return { output, updatedBytes }
}
