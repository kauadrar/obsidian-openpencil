// export_image through the same wiring the editor's live executor uses (executeEditorTool in src/editor/index.ts):
// FigmaAPI over the open document's graph, wireExportImage, then core's export_image tool. Spec 35 (QA found the live
// path still returned "not available in this environment" on d16d426). Obsidian itself is QA's live check.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import { wireExportImage } from '../src/stdio/export-image.ts'

const exportImage = ALL_TOOLS.find((t) => t.name === 'export_image')

function openDocument() {
  const graph = createDocumentGraph('design', 'light')
  const figma = new FigmaAPI(graph)
  const rect = figma.createRectangle()
  rect.resize(120, 80)
  rect.x = 10
  rect.y = 10
  return { graph, figma, rect }
}

test('export_image on an open document returns a PNG of the node size, as the live editor does', async () => {
  const { graph, rect } = openDocument()
  const figma = new FigmaAPI(graph)
  wireExportImage(figma, graph)
  await exportImage.loadFonts(figma, { ids: [rect.id] })
  const out = await exportImage.execute(figma, { ids: [rect.id], format: 'PNG', scale: 1, maxEdge: 1280 })
  assert.equal(out.error, undefined, out.error)
  assert.equal(out.mimeType, 'image/png')
  const bytes = Buffer.from(out.base64, 'base64')
  assert.equal(bytes.subarray(0, 4).toString('hex'), '89504e47')
  assert.equal(out.width, 120)
  assert.equal(out.height, 80)
})

test('without wireExportImage the guard still reports the gap, so a missing wire cannot pass silently', async () => {
  const { graph, rect } = openDocument()
  const figma = new FigmaAPI(graph)
  const out = await exportImage.execute(figma, { ids: [rect.id], format: 'PNG', scale: 1, maxEdge: 1280 })
  assert.equal(out.error, 'Image export is not available in this environment')
})
