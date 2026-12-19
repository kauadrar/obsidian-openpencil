// The disk executor for the stdio bridge (spec 34): runs one core tool on a .fig or .pen buffer and returns any
// updated bytes. The same logic as the plugin's executeHeadlessTool, but it imports only the core, so the stdio
// bundle carries no editor UI. Node-only.
import { ALL_TOOLS, type ToolDef } from '@open-pencil/core/tools'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { penFormat } from '@open-pencil/core/io'
import { setCanvasKitLocator } from '@open-pencil/core/canvaskit'
import { headlessRenderNodes } from '@open-pencil/core/io/formats/raster'

const TOOLS_BY_NAME = new Map<string, ToolDef>(ALL_TOOLS.map((tool) => [tool.name, tool]))

// CanvasKit's binary is shipped beside the bin (bin/canvaskit.wasm, see scripts/build-stdio.mjs), not in node_modules.
setCanvasKitLocator((file) => new URL(`./${file}`, import.meta.url).href)

/** The page a node belongs to, found by walking up its parents; null when the id is unknown. */
function pageOf(figma: FigmaAPI, id: string): string | null {
  let node = figma.getNodeById(id) as { id: string; type: string; parent?: unknown } | null
  while (node && node.type !== 'PAGE') node = (node.parent as typeof node) ?? null
  return node ? node.id : null
}

/** Raster export on the headless executor: the core's own CanvasKit renderer, so a file closed in Obsidian still exports. */
function withExportImage(figma: FigmaAPI, graph: unknown): void {
  figma.exportImage = async (ids, options) => {
    const pageId = ids.length > 0 ? pageOf(figma, ids[0]) : null
    if (!pageId) return null
    return headlessRenderNodes(graph as Parameters<typeof headlessRenderNodes>[0], pageId, ids, {
      scale: options.scale,
      format: options.format,
    })
  }
}

export async function executeHeadlessTool(
  data: Uint8Array,
  extension: 'fig' | 'pen',
  command: string,
  args: Record<string, unknown>,
): Promise<{ output: unknown; updatedBytes?: Uint8Array }> {
  const tool = TOOLS_BY_NAME.get(command)
  if (!tool) throw new Error(`Unknown MCP tool: ${command}`)
  let graph
  if (extension === 'fig') {
    graph = await parseFigFile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  } else {
    if (!penFormat.readDocument) throw new Error('OpenPencil cannot read .pen files.')
    graph = (await penFormat.readDocument({ data })).graph
  }
  const figma = new FigmaAPI(graph)
  withExportImage(figma, graph)
  const currentPage = graph.getPages()[0]
  const beforeCount = currentPage ? currentPage.childIds.length : 0
  await tool.loadFonts(figma, args)
  const output = await tool.execute(figma, args)
  if (!tool.mutates) return { output }
  const afterCount = currentPage ? currentPage.childIds.length : 0
  if (beforeCount > 0 && afterCount === 0 && !tool.name.includes('delete')) {
    throw new Error(`Refusing to overwrite non-empty page with empty page from ${tool.name}`)
  }
  if (extension === 'fig') return { output, updatedBytes: await exportFigFile(graph, { documentName: 'design' }) }
  if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
  const written = await penFormat.writeDocument(graph, { documentName: 'design' })
  const updatedBytes = typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
  return { output, updatedBytes }
}
