// The empty-style rules through the built stdio bin with Obsidian closed, on the .fig on disk.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createDocumentGraph } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

test('the stdio bin neither creates an empty style nor clears layers with a stored one', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBin(bin, await freePort())
  try {
    await s.initialize()
    const graph = createDocumentGraph()
    const page = graph.getPages()[0]
    graph.createNode('RECTANGLE', page.id, { name: 'Bare', fills: [], width: 50, height: 50 })
    const red = { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }
    graph.createNode('RECTANGLE', page.id, { name: 'Target', x: 100, fills: [red], width: 50, height: 50 })
    new FigmaAPI(graph).createPaintStyle().name = 'Stored empty'
    const file = path.join(vault, 'styles.fig')
    fs.writeFileSync(file, Buffer.from(await exportFigFile(graph)))
    const bytes = fs.readFileSync(file)
    const saved = await parseFigFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    const id = (name) => [...saved.getAllNodes()].find((n) => n.name === name).id

    const call = (tool, args) => s.tool(tool, { document_id: 'styles.fig', ...args })
    const refused = await call('create_style', { type: 'PAINT', name: 'Nothing', from_node_id: id('Bare') })
    assert.match(refused.text, /no fills to capture/)

    const listed = JSON.parse((await call('list_styles', { type: 'PAINT' })).text)
    assert.deepEqual(listed.styles.map((style) => style.name), ['Stored empty'])

    const applied = await call('apply_style', { ids: [id('Target')], style_id: listed.styles[0].id, type: 'PAINT' })
    assert.equal(applied.isError, false, applied.text)
    assert.match(applied.text, /EMPTY_STYLE/)
    assert.deepEqual(fs.readFileSync(file), bytes)
  } finally {
    s.stop()
  }
})
