// The disk executor for the stdio bridge (spec 34): runs one core tool on a .fig or .pen buffer and returns any
// updated bytes. The same logic as the plugin's executeHeadlessTool, but it imports only the core, so the stdio
// bundle carries no editor UI. Node-only.
import { ALL_TOOLS, type ToolDef } from '@open-pencil/core/tools'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { penFormat } from '@open-pencil/core/io'

const TOOLS_BY_NAME = new Map<string, ToolDef>(ALL_TOOLS.map((tool) => [tool.name, tool]))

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
