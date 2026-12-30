// Spec 70: successful mutations return a transaction id and document version; a stale base_version is refused.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { startLiveServer } from './support/live-server.mjs'
import { freePort, pluginVault, repo, startBin } from './support/stdio-vault.mjs'

const d = { document_id: 'a.fig' }
const built = fs.existsSync(path.join(repo, 'bin', 'openpencil-mcp.mjs'))

async function figBytes(width) {
  const graph = createDocumentGraph()
  const page = graph.getPages()[0].id
  graph.createNode('FRAME', page, { name: 'screen', width: 390, height: 800 })
  graph.createNode('RECTANGLE', page, { name: 'box', x: 500, width, height: 50 })
  return exportFigFile(graph, { documentName: 'a' })
}

async function fixture() {
  const { vault, bin } = pluginVault()
  fs.writeFileSync(path.join(vault, 'a.fig'), await figBytes(50))
  return { vault, bin }
}

function session(tool) {
  const run = async (name, args) => {
    const reply = await tool(name, { ...d, ...args })
    return { ...reply, body: JSON.parse(reply.text) }
  }
  const ids = async () => Object.fromEntries((await run('find_nodes', {})).body.matches.map((m) => [m.name, m.id]))
  const width = async (id) => (await run('get_node', { id })).body.width
  return { run, ids, width }
}

/** The flow every server and document state shares. Returns the box id and the latest version. */
async function checkVersions(tool, { live = true } = {}) {
  const { run, ids, width } = session(tool)
  const { box, screen } = await ids()

  const first = await run('update_node', { id: box, width: 60 })
  assert.equal(first.isError, false, first.text)
  assert.equal(typeof first.body.transaction_id, 'string')
  assert.ok(Number.isSafeInteger(first.body.document_version), first.text)

  const second = await run('update_node', { id: box, width: 70, base_version: first.body.document_version })
  assert.equal(second.isError, false, second.text)
  assert.ok(second.body.document_version > first.body.document_version)
  assert.notEqual(second.body.transaction_id, first.body.transaction_id)

  for (const [name, args] of [
    ['update_node', { id: box, width: 80 }],
    ['batch_update', { operations: JSON.stringify([{ id: box, props: { width: 80 } }]) }],
    ['delete_nodes', { ids: [box] }],
    ['create_variable', { name: 'gap', type: 'FLOAT', collection_id: 'c', value: '4' }],
    // Prototype writes need Obsidian.
    ...(live ? [['prototype_add_flow', { startNodeId: screen, name: 'Main' }]] : []),
  ]) {
    const stale = await run(name, { ...args, base_version: first.body.document_version })
    assert.equal(stale.isError, true, `${name}: ${stale.text}`)
    assert.equal(stale.body.code, 'CONFLICT', `${name}: ${stale.text}`)
    assert.match(stale.text, new RegExp(`document_version is now ${second.body.document_version}`))
  }
  assert.equal(await width(box), 70)

  // A failed mutation reports no version and does not advance it.
  const failed = await run('update_node', { id: '9:999', width: 1 })
  assert.equal(failed.body.document_version, undefined, failed.text)
  // Reads do not take or report one.
  assert.equal((await run('get_node', { id: box })).body.document_version, undefined)
  const third = await run('update_node', { id: box, width: 90, base_version: second.body.document_version })
  assert.equal(third.isError, false, third.text)
  return { box, version: third.body.document_version }
}

async function checkSchema(call) {
  const { result } = await call('tools/list', {})
  const properties = (name) => result.tools.find((tool) => tool.name === name).inputSchema.properties
  for (const name of ['update_node', 'batch_update', 'undo', 'create_variable', 'prototype_add_flow']) {
    assert.equal(properties(name).base_version?.type, 'integer', name)
  }
  for (const name of ['get_node', 'set_selection']) assert.equal(properties(name).base_version, undefined, name)
}

async function checkUndo(tool, box, version) {
  const { run, width } = session(tool)
  const stale = await run('undo', { base_version: version - 1 })
  assert.equal(stale.body.code, 'CONFLICT', stale.text)
  assert.equal(await width(box), 90)
  const undone = await run('undo', { base_version: version })
  assert.equal(undone.body.undone, true, undone.text)
  assert.ok(undone.body.document_version > version)
  assert.equal(await width(box), 70)
}

test('document versions, live server with the document open', async (t) => {
  const { vault, bin } = await fixture()
  const server = await startLiveServer({ vault, activePath: 'a.fig', openTab: true, name: 'versions-open' })
  t.after(() => server.stop())
  await checkSchema(server.call)
  const { box, version } = await checkVersions(server.tool)
  await checkUndo(server.tool, box, version)

  // The person's own edit advances the version.
  const { run, width } = session(server.tool)
  const before = await run('update_node', { id: box, width: 100 })
  server.editor.updateNodeWithUndo(box, { width: 111 })
  const stale = await run('update_node', { id: box, width: 5, base_version: before.body.document_version })
  assert.equal(stale.body.code, 'CONFLICT', stale.text)
  assert.equal(await width(box), 111)

  if (!built) return
  // Two clients on the same base: HTTP and stdio. One write lands, the other is told.
  const stdio = startBin(bin, server.port)
  t.after(() => stdio.stop())
  await stdio.initialize()
  await checkSchema(stdio.call)
  const other = session(stdio.tool)
  const base = (await run('update_node', { id: box, width: 120 })).body.document_version
  const results = await Promise.all([
    run('update_node', { id: box, width: 130, base_version: base }),
    other.run('update_node', { id: box, width: 140, base_version: base }),
  ])
  assert.deepEqual(results.map((r) => r.isError).sort(), [false, true], results.map((r) => r.text).join('\n'))
  const [winner, loser] = results[0].isError ? [results[1], results[0]] : [results[0], results[1]]
  assert.equal(loser.body.code, 'CONFLICT', loser.text)
  assert.ok(winner.body.document_version > base)
  const undone = await other.run('undo', { base_version: winner.body.document_version })
  assert.equal(undone.body.undone, true, undone.text)
  assert.equal(await width(box), 120)
})

test('document versions, live server with the document closed', async (t) => {
  const { vault } = await fixture()
  const server = await startLiveServer({ vault, activePath: 'a.fig', name: 'versions-closed' })
  t.after(() => server.stop())
  const { box, version } = await checkVersions(server.tool)
  fs.writeFileSync(path.join(vault, 'a.fig'), await figBytes(33))
  const stale = await session(server.tool).run('update_node', { id: box, width: 5, base_version: version })
  assert.equal(stale.body.code, 'CONFLICT', stale.text)
})

test('document versions, stdio on disk', async (t) => {
  if (!built) return t.skip('run npm run build:stdio first')
  const { vault, bin } = await fixture()
  const stdio = startBin(bin, await freePort())
  t.after(() => stdio.stop())
  await stdio.initialize()
  await checkSchema(stdio.call)
  const { box, version } = await checkVersions(stdio.tool, { live: false })
  fs.writeFileSync(path.join(vault, 'a.fig'), await figBytes(33))
  const { run, ids, width } = session(stdio.tool)
  const stale = await run('update_node', { id: box, width: 5, base_version: version })
  assert.equal(stale.body.code, 'CONFLICT', stale.text)
  assert.equal(await width((await ids()).box), 33)
})
