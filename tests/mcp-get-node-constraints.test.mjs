// get_node returns what set_constraints wrote, on the live HTTP server and the stdio bin.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { writeNodeScrollSettings } from '../src/editor/prototype/persist.ts'
import { startLiveServer } from './support/live-server.mjs'
import { freePort, pluginVault, repo, startBin } from './support/stdio-vault.mjs'

const skip = !fs.existsSync(path.join(repo, 'bin/openpencil-mcp.mjs')) && 'run npm run build:stdio first'
const FILE = 'Design/one.fig'

async function fixture() {
  const { vault, bin } = pluginVault()
  fs.mkdirSync(path.join(vault, 'Design'))
  const graph = createDocumentGraph()
  const frame = graph.createNode('FRAME', graph.getPages()[0].id, { name: 'Screen', width: 100, height: 200 })
  const bar = graph.createNode('RECTANGLE', frame.id, { name: 'Bar', width: 100, height: 20 })
  writeNodeScrollSettings(graph, frame.id, { overflowDirection: 'VERTICAL' })
  writeNodeScrollSettings(graph, bar.id, { scrollBehavior: 'FIXED' })
  fs.writeFileSync(path.join(vault, FILE), await exportFigFile(graph, { documentName: 'one' }))
  return { vault, bin }
}

function json(reply) {
  assert.equal(reply.isError, false, reply.text)
  return JSON.parse(reply.text)
}

/** Sets the bar's constraints through `writer`, then reads them back through every reader. */
async function roundTrip(writer, readers) {
  const d = { document_id: FILE }
  const frame = json(await writer.tool('get_page_tree', d)).children[0]
  const id = json(await writer.tool('get_node', { ...d, id: frame.id })).children[0].id
  const before = json(await writer.tool('get_node', { ...d, id })).constraints
  assert.deepEqual(before, { horizontal: 'MIN', vertical: 'MIN' })
  json(await writer.tool('set_constraints', { ...d, id, horizontal: 'STRETCH', vertical: 'MAX' }))
  const expected = { horizontal: 'STRETCH', vertical: 'MAX' }
  for (const reader of readers) {
    for (const options of [{}, { compact: true }, { fields: ['constraints'] }]) {
      const node = json(await reader.tool('get_node', { ...d, id, ...options }))
      assert.deepEqual(node.constraints, expected, JSON.stringify(options))
    }
    const fields = ['scrollBehavior', 'overflowDirection']
    for (const options of [{}, { compact: true }]) {
      const bar = json(await reader.tool('get_node', { ...d, id, ...options }))
      assert.equal(bar.scrollBehavior, 'FIXED')
      assert.equal('overflowDirection' in bar, false, 'frames only')
      const screen = json(await reader.tool('get_node', { ...d, id: frame.id, ...options }))
      assert.deepEqual([screen.scrollBehavior, screen.overflowDirection], ['SCROLLS', 'VERTICAL'])
    }
    const only = json(await reader.tool('get_node', { ...d, id: frame.id, fields }))
    assert.deepEqual([only.scrollBehavior, only.overflowDirection], ['SCROLLS', 'VERTICAL'])
  }
}

test('live HTTP and stdio get_node return the constraints of an open document', { skip }, async () => {
  const { vault, bin } = await fixture()
  const server = await startLiveServer({ vault, activePath: FILE, openTab: true, name: 'constraints' })
  const stdio = startBin(bin, server.port)
  try {
    await stdio.initialize()
    await roundTrip(server, [server, stdio])
  } finally {
    stdio.stop()
    await server.stop()
  }
})

test('stdio get_node reads constraints back from the file on disk', { skip }, async () => {
  const { bin } = await fixture()
  const stdio = startBin(bin, await freePort())
  try {
    await stdio.initialize()
    await roundTrip(stdio, [stdio])
  } finally {
    stdio.stop()
  }
})
