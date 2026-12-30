import test from 'node:test'
import assert from 'node:assert/strict'
import { LIVE_ONLY_TOOLS, routeTool } from '../src/stdio/route.ts'
import { PROTOTYPE_MCP_TOOLS } from '../src/editor/prototype/mcp/tools.ts'
import { TOKENS_MCP_TOOLS } from '../src/editor/tokens/mcp/tools.ts'

test('when the plugin answers, every call goes live', () => {
  assert.deepEqual(routeTool('get_node', true), { kind: 'live' })
  assert.deepEqual(routeTool('set_selection', true), { kind: 'live' })
})

test('with Obsidian closed, a document tool runs on the file on disk', () => {
  assert.deepEqual(routeTool('get_node', false), { kind: 'disk' })
  assert.deepEqual(routeTool('set_fill', false), { kind: 'disk' })
})

test('with Obsidian closed, a live-only tool says so instead of guessing', () => {
  const r = routeTool('set_selection', false)
  assert.equal(r.kind, 'unavailable')
  assert.match(r.message, /needs Obsidian to be running/)
})

test('the live-only list covers selection, viewport, switching, undo and eval', () => {
  for (const t of ['set_selection', 'set_viewport', 'zoom_to_fit', 'switch_page', 'eval', 'undo']) {
    assert.equal(LIVE_ONLY_TOOLS.has(t), true, t)
  }
  assert.equal(LIVE_ONLY_TOOLS.has('get_node'), false)
})

test('document commands are not live-only: they work on the vault files with Obsidian closed', () => {
  for (const t of ['create_document', 'open_document', 'save_document', 'close_document', 'list_documents']) {
    assert.equal(LIVE_ONLY_TOOLS.has(t), false, t)
  }
})

test('Spec 55/58/59 prototype_* tools are live-only except prototype_audit (Spec 64 §6 offline fallback)', () => {
  assert.equal(PROTOTYPE_MCP_TOOLS.length, 26)
  for (const tool of PROTOTYPE_MCP_TOOLS) {
    assert.deepEqual(routeTool(tool.name, true), { kind: 'live' }, tool.name)
    if (tool.name === 'prototype_audit') {
      assert.equal(LIVE_ONLY_TOOLS.has(tool.name), false, tool.name)
      assert.deepEqual(routeTool(tool.name, false), { kind: 'disk' }, tool.name)
    } else {
      assert.equal(LIVE_ONLY_TOOLS.has(tool.name), true, tool.name)
      assert.equal(routeTool(tool.name, false).kind, 'unavailable', tool.name)
    }
  }
})

test('only tokenize_selection among Spec 60 tools is live-only', () => {
  assert.equal(LIVE_ONLY_TOOLS.has('tokenize_selection'), true)
  assert.equal(routeTool('tokenize_selection', false).kind, 'unavailable')
  for (const tool of TOKENS_MCP_TOOLS) {
    if (tool.name === 'tokenize_selection') continue
    assert.equal(LIVE_ONLY_TOOLS.has(tool.name), false, tool.name)
    assert.deepEqual(routeTool(tool.name, false), { kind: 'disk' }, tool.name)
  }
})
