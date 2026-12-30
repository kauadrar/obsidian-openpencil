// Core tools through the spawned stdio bin with the plugin answering (spec 38). The fake plugin replies the way the
// plugin does: each result as MCP content (JSON text, or an image block for export_image). A failed core tool replies
// with its own `{ error }` result and no isError flag (the SDK's convention). The client must see the tool's own output,
// not the reply wrapped once more, and a `{ error }` result must reach the client as isError.
// Needs `npm run build:stdio` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { LIVE_ONLY_TOOLS } from '../src/stdio/route.ts'
import { freePort, pluginVault, startBin } from './support/stdio-vault.mjs'

/** Document commands & local stdio-only tools: answered locally, not forwarded as a core tool. */
const DOCUMENT_TOOLS = new Set([
  'create_document',
  'open_document',
  'save_document',
  'close_document',
  'list_documents',
  'list_recent_documents',
  'export_frames',
  'verify_screens',
])

const built = fs.existsSync(new URL('../bin/openpencil-mcp.mjs', import.meta.url))
const skip = !built && 'run npm run build:stdio first'

// A 1x1 transparent PNG, the bytes an image block carries.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/**
 * A stand-in for the plugin's MCP endpoint. `answer(name, args)` returns the MCP result for a tools/call. Every call
 * is recorded in `seen`, so a test can tell whether a tool reached the plugin.
 */
function fakePlugin(port, answer, seen) {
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
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: answer(msg.params.name, msg.params.arguments) }))
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
    })
  })
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)))
}

/** The plugin's reply for a plain result: its JSON as text, as the SDK's `ok()` formats it. */
const textReply = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] })

/** The fake plugin's answers: a page tree for get_page_tree, an image for export_image, a value for the rest. */
const PAGE_TREE = { id: '0:0', name: 'Page 1', children: [{ id: '1:1', name: 'Frame', type: 'FRAME' }] }
function defaultAnswer(name, args) {
  if (name === 'export_image') {
    // The SDK's real failure shape: the tool's own `{ error }` result, with no isError flag.
    if (args.ids?.[0] === 'empty') return { content: [{ type: 'text', text: JSON.stringify({ error: 'No visible nodes to export' }) }] }
    return { content: [{ type: 'image', data: PNG_BASE64, mimeType: 'image/png' }] }
  }
  if (name === 'get_page_tree') return textReply(PAGE_TREE)
  if (name === 'set_text' && args.id === '9:9') return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'Text node not found: 9:9' }) }] }
  return textReply({ ok: true, tool: name })
}

/**
 * Arguments that satisfy a tool's own required fields, taken from the bin's tools list. Values are placeholders: the
 * fake plugin does not read them, but the SDK checks them before the call.
 */
function placeholderArgs(schema) {
  const args = { document_id: 'Notes/a.fig' }
  for (const key of schema.required ?? []) args[key] = placeholderFor(schema.properties[key])
  return args
}

/** One placeholder value for a property schema, taking the first option of an anyOf. */
function placeholderFor(prop) {
  if (prop.anyOf) return placeholderFor(prop.anyOf[0])
  if (prop.enum) return prop.enum[0]
  if (prop.type === 'number') return prop.minimum ?? 1
  if (prop.type === 'boolean') return false
  if (prop.type === 'array') return Array.from({ length: Math.max(1, prop.minItems ?? 1) }, () => '1:1')
  if (prop.type === 'object' || prop.properties) {
    const inner = {}
    for (const key of prop.required ?? []) inner[key] = placeholderFor(prop.properties[key])
    return inner
  }
  return '1:1'
}

/** The client's text of a reply, parsed as JSON when it is JSON. */
function clientJson(r) {
  return JSON.parse(r.text)
}

/** Whether a client reply is a result wrapped once more: JSON text holding an MCP `content` array. */
function isDoubleWrapped(r) {
  if (r.isError) return false
  try {
    const parsed = JSON.parse(r.text)
    return parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.content)
  } catch {
    return false
  }
}

async function withPlugin(answer, fn) {
  const { vault, bin } = pluginVault()
  fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'Notes', 'a.fig'), '')
  const port = await freePort()
  const seen = []
  const srv = await fakePlugin(port, answer, seen)
  const s = startBin(bin, port)
  try {
    await s.initialize()
    return await fn(s, seen)
  } finally {
    s.stop()
    srv.close()
  }
}

test('export_image with Obsidian open returns a native image block', { skip }, async () => {
  await withPlugin(defaultAnswer, async (s, seen) => {
    const r = await s.tool('export_image', { document_id: 'Notes/a.fig', ids: ['1:1'], format: 'PNG' })
    assert.equal(r.isError, false, r.text)
    const calls = seen.filter((c) => c.name === 'export_image')
    assert.equal(calls.length, 1, 'the call reached the plugin')
    const content = r.raw.result.content
    assert.equal(content[0].type, 'image', 'content[0] is an image block')
    assert.equal(content[0].mimeType, 'image/png')
    assert.equal(content[0].data, PNG_BASE64, 'the image bytes come through once')
    assert.equal(
      content.some((c) => c.type === 'text'),
      false,
      'the image is not also sent as text',
    )
  })
})

test('export_image with Obsidian open: an empty export is an error, with its message', { skip }, async () => {
  await withPlugin(defaultAnswer, async (s) => {
    const r = await s.tool('export_image', { document_id: 'Notes/a.fig', ids: ['empty'], format: 'PNG' })
    assert.equal(r.isError, true, 'isError reaches the client')
    assert.match(r.text, /No visible nodes to export/)
  })
})

test('core tools with Obsidian open return their own output, not a wrapped reply', { skip }, async () => {
  const calls = {
    create_shape: { type: 'RECTANGLE', x: 0, y: 0, width: 10, height: 10, document_id: 'Notes/a.fig' },
    get_page_tree: { document_id: 'Notes/a.fig' },
    set_text: { id: '1:1', text: 'hi', document_id: 'Notes/a.fig' },
    set_fill: { id: '1:1', color: '#ff0000', document_id: 'Notes/a.fig' },
    export_svg: { ids: ['1:1'], document_id: 'Notes/a.fig' },
  }
  await withPlugin(defaultAnswer, async (s) => {
    for (const [name, args] of Object.entries(calls)) {
      const r = await s.tool(name, args)
      assert.equal(r.isError, false, `${name}: ${r.text}`)
      assert.equal(isDoubleWrapped(r), false, `${name} is not wrapped once more`)
      assert.equal(r.raw.result.content[0].type, 'text', `${name} comes back as text`)
    }
    const tree = await s.tool('get_page_tree', { document_id: 'Notes/a.fig' })
    assert.deepEqual(clientJson(tree), PAGE_TREE, 'get_page_tree returns the plugin output as is')
  })
})

test('a plugin error on a core tool reaches the client as isError', { skip }, async () => {
  await withPlugin(defaultAnswer, async (s) => {
    const r = await s.tool('set_text', { document_id: 'Notes/a.fig', id: '9:9', text: 'hi' })
    assert.equal(r.isError, true)
    assert.match(r.text, /Text node not found: 9:9/)
  })
})

test('every forwarded core tool reaches the client without a second wrap', { skip }, async () => {
  await withPlugin(defaultAnswer, async (s, seen) => {
    const listed = (await s.call('tools/list', {})).result.tools
    const forwarded = listed.filter((t) => !DOCUMENT_TOOLS.has(t.name) && !LIVE_ONLY_TOOLS.has(t.name))
    const reached = new Set()
    const refused = []
    const wrapped = []
    for (const tool of forwarded) {
      const before = seen.length
      const r = await s.tool(tool.name, placeholderArgs(tool.inputSchema))
      if (seen.length > before) reached.add(tool.name)
      else refused.push(tool.name)
      if (seen.length === before) assert.equal(r.isError, true, `${tool.name} refused without an error flag: ${r.text}`)
      if (isDoubleWrapped(r)) wrapped.push(tool.name)
    }
    assert.deepEqual(wrapped, [], 'no forwarded tool is wrapped once more')
    // A call the SDK refuses before the plugin (its own argument checks) never reaches the plugin; it must still say so
    // with isError. Everything else must reach the plugin.
    assert.ok(reached.size >= forwarded.length - 10, `${reached.size} of ${forwarded.length} core tools reached the plugin; refused: ${refused.join(', ')}`)
  })
})

test('live and disk give the same output for the same read-only tool', { skip }, async () => {
  const { vault, bin } = pluginVault()
  fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true })
  // Disk first: a blank document, read with Obsidian closed.
  const diskPort = await freePort()
  const disk = startBin(bin, diskPort)
  let diskOut
  try {
    await disk.initialize()
    const created = await disk.tool('create_document', { path: 'Notes/a.fig' })
    assert.equal(created.isError, false, created.text)
    diskOut = await disk.tool('get_page_tree', { document_id: 'Notes/a.fig' })
  } finally {
    disk.stop()
  }
  assert.equal(diskOut.isError, false, diskOut.text)
  // Live: the plugin answers with the same value the disk path just produced, as its own reply would carry it.
  const diskValue = clientJson(diskOut)
  const port = await freePort()
  const seen = []
  const srv = await fakePlugin(port, (name) => (name === 'get_page_tree' ? textReply(diskValue) : defaultAnswer(name)), seen)
  const live = startBin(bin, port)
  try {
    await live.initialize()
    const liveOut = await live.tool('get_page_tree', { document_id: 'Notes/a.fig' })
    assert.equal(liveOut.isError, false, liveOut.text)
    assert.deepEqual(clientJson(liveOut), diskValue, 'live output has the disk output shape')
    const treeCalls = seen.filter((c) => c.name === 'get_page_tree')
    assert.equal(treeCalls.length, 1, 'the get_page_tree call reached the plugin')
    assert.equal(treeCalls[0].args.document_id, 'Notes/a.fig', 'the plugin gets the document the call names')
  } finally {
    live.stop()
    srv.close()
  }
})
