import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { TransactionManager } from '../src/mcp/transaction.ts'
import {
  clearReplacedIds,
  findReplacedIdInArgs,
  recordReplacedIds,
} from '../src/editor/components/mcp/errors.ts'
import { executeHeadlessTool } from '../src/stdio/headless.ts'
import { enhanceQueryError, wrapSpec62ToolRegistration } from '../src/stdio/spec62/index.ts'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

test('Spec 57: TransactionManager active lookup tracks steps even when caller omits transaction_id on core tools', () => {
  const tm = new TransactionManager()
  const started = tm.begin('design/a.fig', 'rb-test')
  const active = tm.getActiveForDocument('design/a.fig')
  assert.ok(active)
  assert.equal(active.id, started.transaction_id)
  tm.recordStep(active.id)
  const rolled = tm.rollback(started.transaction_id)
  assert.equal(rolled.rolled_back, true)
  assert.equal(rolled.steps, 1)
  assert.equal(tm.getActiveForDocument('design/a.fig'), null)
})

test('Spec 61: findReplacedIdInArgs and executeHeadlessTool emit NODE_ID_REPLACED on core get_node/set_text', async () => {
  const graph = createDocumentGraph()
  const figBytes = await exportFigFile(graph, { documentName: 'test' })
  const docKey = 'design/replaced-test.fig'
  recordReplacedIds(docKey, { 'old:1': 'new:2' })
  try {
    assert.deepEqual(findReplacedIdInArgs(docKey, { id: 'old:1' }), { oldId: 'old:1', newId: 'new:2' })
    assert.deepEqual(findReplacedIdInArgs(docKey, { node_id: 'old:1' }), { oldId: 'old:1', newId: 'new:2' })
    assert.deepEqual(findReplacedIdInArgs(docKey, { ids: ['missing:0', 'old:1'] }), { oldId: 'old:1', newId: 'new:2' })
    assert.equal(findReplacedIdInArgs(docKey, { id: 'other:9' }), null)

    const getRes = await executeHeadlessTool(figBytes, 'fig', 'get_node', { id: 'old:1' }, { documentPath: docKey })
    assert.equal(getRes.output.code, 'NODE_ID_REPLACED')
    assert.equal(getRes.output.newId, 'new:2')

    const textRes = await executeHeadlessTool(figBytes, 'fig', 'set_text', { id: 'old:1', text: 'hello' }, { documentPath: docKey })
    assert.equal(textRes.output.code, 'NODE_ID_REPLACED')
    assert.equal(textRes.output.newId, 'new:2')
    assert.equal(textRes.updatedBytes, undefined)
  } finally {
    clearReplacedIds(docKey)
  }
})

test('Spec 62: executeHeadlessTool routes spec62_* commands directly', async () => {
  const graph = createDocumentGraph()
  const page = graph.getPages()[0]
  const frame = graph.createNode('FRAME', page.id, { name: 'Top bar', width: 320, height: 64 })
  const figBytes = await exportFigFile(graph, { documentName: 'spec62' })

  const findRes = await executeHeadlessTool(figBytes, 'fig', 'spec62_find_nodes', { name: '*Top*', name_match: 'glob' })
  assert.equal(findRes.output.total, 1)
  const list = findRes.output.nodes ?? findRes.output.matches
  assert.equal(list[0].name, 'Top bar')
  const matchedId = list[0].id
  assert.ok(matchedId && frame.id)

  const getRes = await executeHeadlessTool(figBytes, 'fig', 'spec62_get_node', { id: matchedId, compact: true, fields: ['id', 'name'] })
  assert.equal(getRes.output.id, matchedId)
  assert.equal(getRes.output.name, 'Top bar')
  assert.equal(getRes.output.type, undefined)
  assert.equal(getRes.output.width, undefined)
})

test('Spec 62: wrapSpec62ToolRegistration exposes Spec 62 params and routes extended calls', async () => {
  const registered = new Map()
  const rpcCalls = []
  const fakeServer = {
    registerTool(name, config, cb) {
      registered.set(name, { config, cb })
    },
  }
  const wrapped = wrapSpec62ToolRegistration(fakeServer, async (body) => {
    rpcCalls.push(body)
    return { ok: true, result: { routed: body.command } }
  })

  wrapped.registerTool('find_nodes', { description: 'Find' }, async () => ({ content: [{ type: 'text', text: 'core-find' }] }))
  wrapped.registerTool('get_node', { description: 'Get' }, async () => ({ content: [{ type: 'text', text: 'core-get' }] }))

  const findSchema = registered.get('find_nodes').config.inputSchema
  assert.ok(findSchema)
  const getSchema = registered.get('get_node').config.inputSchema
  assert.ok(getSchema)

  const extFind = await registered.get('find_nodes').cb({ name: '*bar*', name_match: 'glob', offset: 0 }, {})
  assert.equal(rpcCalls.length, 1)
  assert.equal(rpcCalls[0].command, 'spec62_find_nodes')
  assert.match(extFind.content[0].text, /spec62_find_nodes/)

  const extGet = await registered.get('get_node').cb({ id: '1:1', compact: true, fields: ['id'] }, {})
  assert.equal(rpcCalls.length, 2)
  assert.equal(rpcCalls[1].command, 'spec62_get_node')
  assert.match(extGet.content[0].text, /spec62_get_node/)
})

test('Spec 62: enhanceQueryError attaches diagnostic hint for XPST0003 syntax errors', () => {
  const enhanced = enhanceQueryError({ error: 'XPST0003: Unexpected token' }, '//frame[name="Home"]')
  assert.equal(enhanced.code, 'XPATH_SYNTAX_ERROR')
  assert.equal(typeof enhanced.hint, 'string')
  assert.ok(enhanced.hint.length > 0)
  assert.ok(Array.isArray(enhanced.warnings))
  assert.ok(enhanced.warnings.length >= 1)
})

test('Spec 69: stdio export_image forwards scale/maxEdge/scale_policy live and returns PATH_WRITE_UNAVAILABLE without export_write capability', async () => {
  const { vault, bin } = pluginVault()
  const port = await freePort()
  const seen = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const msg = JSON.parse(body || '{}')
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'fake-session' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } }))
      }
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202)
        return res.end()
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      if (msg.method === 'tools/call') {
        seen.push({ name: msg.params.name, args: msg.params.arguments })
        return res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'image', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', mimeType: 'image/png' }] },
        }))
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
    })
  })
  await new Promise((resolve) => srv.listen(port, '127.0.0.1', resolve))
  const s = startBin(bin, port)
  try {
    await s.initialize()
    const listed = (await s.call('tools/list', {})).result.tools
    const findTool = listed.find((t) => t.name === 'find_nodes')
    assert.ok(findTool.inputSchema.properties.offset, 'find_nodes schema must expose offset')
    assert.ok(findTool.inputSchema.properties.name_match, 'find_nodes schema must expose name_match')
    const getTool = listed.find((t) => t.name === 'get_node')
    assert.ok(getTool.inputSchema.properties.compact, 'get_node schema must expose compact')
    assert.ok(getTool.inputSchema.properties.fields, 'get_node schema must expose fields')

    const saveTool = listed.find((t) => t.name === 'save_document')
    assert.ok(saveTool.inputSchema.properties.path, 'save_document schema must expose path')
    assert.ok(saveTool.inputSchema.properties.document_id, 'save_document schema must expose document_id')

    const res = await s.tool('export_image', { ids: ['1:1'], scale: 2, maxEdge: 400, scale_policy: 'fit' })
    assert.equal(res.isError, false, res.text)
    const call = seen.find((c) => c.name === 'export_image')
    assert.ok(call, 'export_image must reach live plugin')
    assert.equal(call.args.scale_policy, 'fit', 'Spec 69 forwards scale_policy to live plugin')
    assert.equal(call.args.maxEdge, 400, 'Spec 69 forwards maxEdge to live plugin')
    assert.equal(call.args.scale, 2)

    const unavail = await s.tool('export_image', { ids: ['1:1'], path: 'exports/a.png' })
    assert.equal(unavail.isError, true)
    assert.equal(JSON.parse(unavail.text).code, 'PATH_WRITE_UNAVAILABLE')
    assert.match(JSON.parse(unavail.text).message, /0\.6\.2-beta\.9/)

    const saveRes = await s.tool('save_document', { path: 'Design/qa-r2-scratch.fig' })
    assert.equal(saveRes.isError, false, saveRes.text)
    const saveCall = seen.find((c) => c.name === 'save_document')
    assert.ok(saveCall, 'save_document with { path } must reach live plugin')
    assert.equal(saveCall.args.path, 'Design/qa-r2-scratch.fig')
  } finally {
    s.stop()
    srv.close()
    fs.rmSync(vault, { recursive: true, force: true })
  }
})
