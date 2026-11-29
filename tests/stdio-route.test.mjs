import test from 'node:test'
import assert from 'node:assert/strict'
import { LIVE_ONLY_TOOLS, routeTool } from '../src/stdio/route.ts'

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
