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

  // Spec 68: emptying through set_text takes the bounds of '', the same ones update_node gives.
  const size = async (id) => {
    const { width, height } = await json('get_node', { id })
    return { width, height }
  }
  const empty = await size(ids.label)
  await json('set_text_properties', { id: ids.label, auto_resize: 'WIDTH_AND_HEIGHT' })
  await json('set_text', { id: ids.label, text: 'B' })
  assert.ok((await size(ids.label)).width > 0)
  const reply = await json('set_text', { id: ids.label, text: '' })
  assert.deepEqual(await size(ids.label), empty)
  assert.deepEqual({ width: reply.width, height: reply.height }, empty)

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

test('AC-64-06: prototype_audit is DOC_NOT_OPEN with a hint when closed; live and disk share one shape', async (t) => {
  const { vault, bin } = await fixture()
  fs.copyFileSync(path.join(vault, 'a.fig'), path.join(vault, 'closed.fig'))
  const port = await freePort()
  const offline = startBin(bin, port, ['--vault', vault])
  t.after(() => offline.stop())
  await offline.initialize()
  const audit = async (client, document_id) => {
    const reply = await client.tool('prototype_audit', { document_id })
    return { isError: reply.isError, body: JSON.parse(reply.text) }
  }

  // 06b: plugin stopped. A missing file names both ways in.
  const disk = await audit(offline, 'a.fig')
  assert.equal(disk.body.source, 'disk')
  assert.equal(disk.body.savedAt, fs.statSync(path.join(vault, 'a.fig')).mtime.toISOString())
  const missing = await audit(offline, 'missing.fig')
  assert.deepEqual([missing.isError, missing.body.code, missing.body.document_id], [true, 'DOC_NOT_OPEN', 'missing.fig'])
  assert.match(missing.body.hint, /open_document.*saved design file/)
  fs.writeFileSync(path.join(vault, 'corrupt.fig'), 'nope')
  const corrupt = await audit(offline, 'corrupt.fig')
  assert.deepEqual(
    [corrupt.body.code, corrupt.body.document_id, corrupt.body.reason],
    ['DOC_NOT_OPEN', 'corrupt.fig', 'PARSE_FAILED'],
  )
  assert.ok(corrupt.body.hint)

  const server = await startLiveServer({ vault, activePath: 'a.fig', openTab: true, name: 'beta9-audit' })
  t.after(() => server.stop())
  const bridged = startBin(bin, server.port, ['--vault', vault])
  t.after(() => bridged.stop())
  await bridged.initialize()
  for (const client of [server, bridged]) {
    // 06a: closed document, plugin running.
    const closed = await audit(client, 'closed.fig')
    assert.deepEqual([closed.isError, closed.body.code, closed.body.document_id], [true, 'DOC_NOT_OPEN', 'closed.fig'])
    assert.equal(closed.body.hint, 'Open the document in Obsidian, or call open_document first.')
    // 06c: open document. savedAt belongs to the disk source only.
    const live = await audit(client, 'a.fig')
    assert.equal(live.body.source, 'live')
    const { savedAt: _savedAt, ...shape } = disk.body
    assert.deepEqual(live.body, { ...shape, source: 'live' })
    // Spec 64 AC-09c over both routes to the plugin.
    for (const scale of [0, 3.01]) {
      const shot = await client.tool('prototype_present_screenshot', { document_id: 'a.fig', scale })
      assert.equal(JSON.parse(shot.text).code, 'SCALE_OUT_OF_RANGE', shot.text)
    }
  }
})

test('a misspelled ON_SCROLL trigger field is refused, not dropped, on every route', async (t) => {
  const { vault, bin } = pluginVault()
  const graph = createDocumentGraph()
  const page = graph.getPages()[0].id
  graph.createNode('FRAME', page, { name: 'Start', width: 390, height: 844 })
  graph.createNode('FRAME', page, { name: 'Next', x: 500, width: 390, height: 844 })
  fs.writeFileSync(path.join(vault, 'a.fig'), await exportFigFile(graph, { documentName: 'a' }))

  const check = async (tool) => {
    const json = async (name, args) => JSON.parse((await tool(name, { ...d, ...args })).text)
    const ids = Object.fromEntries((await json('find_nodes', {})).matches.map((m) => [m.name, m.id]))
    const add = (trigger) => tool('prototype_add_interaction', {
      ...d,
      sourceNodeId: ids.Start,
      trigger,
      action: { type: 'NAVIGATE', destinationId: ids.Next },
    })
    const refused = await add({ type: 'ON_SCROLL', threshold: 100 })
    assert.equal(refused.isError, true, refused.text)
    assert.match(refused.text, /unknown trigger field \\?"threshold\\?".*scrollThresholdPx/)
    const added = await add({ type: 'ON_SCROLL', scrollThresholdPx: 100 })
    assert.notEqual(added.isError, true, added.text)
    assert.match(added.text, /"scrollThresholdPx":\s*100/)
  }

  const server = await startLiveServer({ vault, activePath: 'a.fig', openTab: true, name: 'beta9-trigger' })
  t.after(() => server.stop())
  await check(server.tool)
  if (!fs.existsSync(path.join(repo, 'bin', 'openpencil-mcp.mjs'))) return t.skip('run npm run build:stdio first')
  // Prototype tools need Obsidian, so stdio reaches them through the running server.
  const stdio = startBin(bin, server.port, ['--vault', vault])
  t.after(() => stdio.stop())
  await stdio.initialize()
  await check(stdio.tool)
})
