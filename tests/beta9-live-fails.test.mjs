// QA's live fails from the specs 64–70 run, through the live server and the stdio bin.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { startLiveServer } from './support/live-server.mjs'
import { freePort, pluginVault, repo, startBin } from './support/stdio-vault.mjs'

const d = { document_id: 'a.fig' }

async function fixture() {
  const { vault, bin } = pluginVault()
  const graph = createDocumentGraph()
  const page = graph.getPages()[0].id
  graph.createNode('RECTANGLE', page, { name: 'box', width: 50, height: 50 })
  graph.createNode('GROUP', page, { name: 'group', x: 100, width: 50, height: 50 })
  graph.createNode('TEXT', page, { name: 'label', text: 'hello', textAutoResize: 'WIDTH_AND_HEIGHT', y: 100, width: 40, height: 20 })
  graph.createNode('TEXT', page, { name: 'mixed', text: 'Latin — Жизнь 中文', y: 200, width: 300, height: 20 })
  fs.writeFileSync(path.join(vault, 'a.fig'), await exportFigFile(graph, { documentName: 'a' }))
  return { vault, bin }
}

async function checkFails(tool, { live }) {
  const json = async (name, args) => JSON.parse((await tool(name, { ...d, ...args })).text)
  const ids = Object.fromEntries((await json('find_nodes', {})).matches.map((m) => [m.name, m.id]))

  // Spec 68 R1: an emptied auto-width text takes the measured width.
  await json('update_node', { id: ids.label, text: '' })
  assert.equal((await json('get_node', { id: ids.label })).width, 0)

  // Spec 68 R2: a native array gets the tool's JSON error.
  const batch = await json('batch_update', { operations: [] })
  assert.equal(batch.ok, false)
  assert.equal(batch.code, 'INVALID_ARGUMENT')

  // Spec 68 R3: id plus the requested keys; strokeWeight is a number where the node has strokes.
  const only = async (id, fields) => {
    const { target: _target, ...rest } = await json('get_node', { id, fields })
    return rest
  }
  const box = await only(ids.box, ['strokeWeight'])
  assert.deepEqual(Object.keys(box), ['id', 'strokeWeight'])
  assert.equal(typeof box.strokeWeight, 'number')
  assert.deepEqual(await only(ids.box, ['stroke_weight']), box)
  assert.deepEqual(await only(ids.group, ['strokeWeight']), { id: ids.group, strokeWeight: null })
  assert.equal((await json('batch_update', { operations: JSON.stringify([{ id: ids.box, props: { fills: [] } }]) })).ok, true)
  assert.deepEqual(await only(ids.box, ['fills']), { id: ids.box, fills: [] })

  // Spec 69 AC-06.
  const glyphs = await json('spec62_check_glyphs', { ids: [ids.mixed] })
  assert.equal(glyphs.missing_count, 0, JSON.stringify(glyphs.missing))

  // Spec 64 AC-09c. Present screenshots need Obsidian, so only the live server takes them.
  if (!live) return
  for (const scale of [0, 3.01]) {
    const shot = await tool('prototype_present_screenshot', { ...d, scale })
    assert.match(shot.text, /SCALE_OUT_OF_RANGE/, shot.text)
  }
}

test('beta.9 live fails, live server', async (t) => {
  const { vault } = await fixture()
  const server = await startLiveServer({ vault, activePath: 'a.fig', openTab: true, name: 'beta9-fails' })
  t.after(() => server.stop())
  await checkFails(server.tool, { live: true })
})

test('beta.9 live fails, stdio bin', async (t) => {
  if (!fs.existsSync(path.join(repo, 'bin', 'openpencil-mcp.mjs'))) return t.skip('run npm run build:stdio first')
  const { vault, bin } = await fixture()
  const stdio = startBin(bin, await freePort())
  t.after(() => stdio.stop())
  await stdio.initialize()
  await checkFails(stdio.tool, { live: false })
})
