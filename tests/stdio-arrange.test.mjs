// `arrange` through the built stdio bin with Obsidian closed, which bundles the SDK apart from the editor.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

test('the stdio bin arranges unconnected layers the way the direction says', { skip }, async () => {
  const { vault, bin } = pluginVault()
  const s = startBin(bin, await freePort())
  try {
    await s.initialize()
    const list = await s.call('tools/list', {})
    const arrange = list.result.tools.find((t) => t.name === 'arrange')
    assert.match(arrange.inputSchema.properties.gap.description, /ranks of a flow get half as much again/)

    for (const [direction, axis, cross] of [['TB', 'y', 'x'], ['LR', 'x', 'y']]) {
      const graph = createDocumentGraph()
      const page = graph.getPages()[0]
      for (const i of [0, 1, 2, 3]) {
        graph.createNode('RECTANGLE', page.id, { name: `A${i}`, x: i * 10, y: i * 10, width: 100, height: 80 })
      }
      const file = path.join(vault, `${direction}.fig`)
      fs.writeFileSync(file, Buffer.from(await exportFigFile(graph)))

      const reply = await s.tool('arrange', { document_id: `${direction}.fig`, mode: 'flow', direction })
      assert.equal(reply.isError, false, reply.text)
      const bytes = fs.readFileSync(file)
      const saved = await parseFigFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
      const boxes = saved.getChildren(saved.getPages()[0].id).sort((a, b) => a.name.localeCompare(b.name))
      assert.ok(boxes.every((box, i) => i === 0 || (box[axis] > boxes[i - 1][axis] && box[cross] === boxes[0][cross])),
        `${direction}: ${JSON.stringify(boxes.map(({ x, y }) => [x, y]))}`)
    }
  } finally {
    s.stop()
  }
})
