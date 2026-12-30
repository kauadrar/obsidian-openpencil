import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DWELL_MS,
  FADE_IN_MS,
  FADE_OUT_MS,
  MAX_VISIBLE_MARKERS,
  REDUCED_FADE_MS,
  evaluateEntry,
  nextTransitionDelayMs,
  selectVisibleEntries,
  upsertEntry,
} from '../src/editor/agent-edit/timing.ts'
import {
  clearDocumentAgentEdits,
  getDocumentAgentEdits,
  getVisibleAgentEdits,
  markNodeDeleted,
  notifyAgentEdit,
  notifyMcpEdit,
  pruneDocumentAgentEdits,
  subscribeAgentEdits,
} from '../src/editor/agent-edit/store.ts'

test('single edit fades in (180ms), dwells (1300ms), fades out (320ms), then expires', () => {
  const entry = upsertEntry(undefined, 'n1', 'p1', 1000)

  assert.equal(evaluateEntry(entry, 1000).phase, 'fade-in')
  assert.equal(evaluateEntry(entry, 1000).opacity, 0)

  const midIn = evaluateEntry(entry, 1000 + FADE_IN_MS / 2)
  assert.equal(midIn.phase, 'fade-in')
  assert.ok(midIn.opacity > 0.45 && midIn.opacity < 0.55)

  const active = evaluateEntry(entry, 1000 + FADE_IN_MS)
  assert.equal(active.phase, 'active')
  assert.equal(active.opacity, 1)

  const endDwell = evaluateEntry(entry, 1000 + DWELL_MS - 1)
  assert.equal(endDwell.phase, 'active')
  assert.equal(endDwell.remainingDwellMs, 1)

  const startOut = evaluateEntry(entry, 1000 + DWELL_MS)
  assert.equal(startOut.phase, 'fade-out')
  assert.equal(startOut.opacity, 1)

  const midOut = evaluateEntry(entry, 1000 + DWELL_MS + FADE_OUT_MS / 2)
  assert.equal(midOut.phase, 'fade-out')
  assert.ok(midOut.opacity > 0.45 && midOut.opacity < 0.55)

  const expired = evaluateEntry(entry, 1000 + DWELL_MS + FADE_OUT_MS)
  assert.equal(expired.phase, 'expired')
  assert.equal(expired.opacity, 0)
})

test('back-to-back edits extend dwell continuously without flickering', () => {
  let entry = upsertEntry(undefined, 'n1', 'p1', 0)
  for (let i = 1; i <= 10; i++) {
    entry = upsertEntry(entry, 'n1', 'p1', i * 100)
    const ev = evaluateEntry(entry, i * 100)
    assert.notEqual(ev.phase, 'fade-out')
    if (i * 100 >= FADE_IN_MS) {
      assert.equal(ev.phase, 'active')
      assert.equal(ev.opacity, 1)
    }
  }
  // 10th edit at 1000ms -> still active at 2299ms, fades at 2300ms
  assert.equal(evaluateEntry(entry, 1000 + DWELL_MS - 1).phase, 'active')
  assert.equal(evaluateEntry(entry, 1000 + DWELL_MS).phase, 'fade-out')
  assert.equal(evaluateEntry(entry, 1000 + DWELL_MS + FADE_OUT_MS).phase, 'expired')
})

test('edit during fade-out cancels fade and resumes from current opacity', () => {
  const entry = upsertEntry(undefined, 'n1', 'p1', 0)
  const fadeTime = DWELL_MS + FADE_OUT_MS / 2
  const beforeResume = evaluateEntry(entry, fadeTime)
  assert.equal(beforeResume.phase, 'fade-out')
  assert.ok(beforeResume.opacity > 0.4 && beforeResume.opacity < 0.6)

  const resumed = upsertEntry(entry, 'n1', 'p1', fadeTime)
  const atResume = evaluateEntry(resumed, fadeTime)
  assert.equal(atResume.phase, 'fade-in')
  assert.ok(Math.abs(atResume.opacity - beforeResume.opacity) < 0.01)
  assert.equal(evaluateEntry(resumed, fadeTime + DWELL_MS - 1).phase, 'active')
})

test('reduced motion shortens fade-in and fade-out to 80ms while keeping 1300ms dwell', () => {
  const entry = upsertEntry(undefined, 'n1', 'p1', 0, true)
  assert.equal(evaluateEntry(entry, REDUCED_FADE_MS - 1, true).phase, 'fade-in')
  assert.equal(evaluateEntry(entry, REDUCED_FADE_MS, true).phase, 'active')
  assert.equal(evaluateEntry(entry, DWELL_MS - 1, true).phase, 'active')
  assert.equal(evaluateEntry(entry, DWELL_MS, true).phase, 'fade-out')
  assert.equal(evaluateEntry(entry, DWELL_MS + REDUCED_FADE_MS - 1, true).phase, 'fade-out')
  assert.equal(evaluateEntry(entry, DWELL_MS + REDUCED_FADE_MS, true).phase, 'expired')
})

test('60 nodes edited in one burst caps visible markers at 50 and drops oldest fading first', () => {
  const entries = []
  for (let i = 0; i < 60; i++) {
    entries.push(upsertEntry(undefined, `n${i}`, 'p1', i < 45 ? 1000 : 200))
  }
  // At t=1550: 45 nodes are active (edited at 1000), 15 nodes are fading-out (edited at 200 -> dwell ended at 1500)
  const visible = selectVisibleEntries(entries, 'p1', 1550, false, MAX_VISIBLE_MARKERS)
  assert.equal(visible.length, MAX_VISIBLE_MARKERS)
  const activeCount = visible.filter((e) => evaluateEntry(e, 1550).phase === 'active').length
  assert.equal(activeCount, 45)
})

test('page switch hides markers for other pages and restores them within dwell', () => {
  const doc = { name: 'doc-page-switch' }
  notifyAgentEdit({ documentId: doc, pageId: 'page-1', nodeIds: ['a', 'b'], now: 1000 })
  notifyMcpEdit(doc, ['c'], 'page-2', 1000)

  assert.deepEqual(
    getVisibleAgentEdits(doc, 'page-1', 1200).map((e) => e.nodeId).sort(),
    ['a', 'b'],
  )
  assert.deepEqual(
    getVisibleAgentEdits(doc, 'page-2', 1200).map((e) => e.nodeId),
    ['c'],
  )
  // Still kept in store until dwell + fade-out expires
  assert.equal(getDocumentAgentEdits(doc).length, 3)
  assert.equal(pruneDocumentAgentEdits(doc, 1000 + DWELL_MS + FADE_OUT_MS), 0)
  clearDocumentAgentEdits(doc)
})

test('markNodeDeleted triggers immediate fade-out and store notifies subscribers', () => {
  const doc = { name: 'doc-delete' }
  let events = 0
  const unsub = subscribeAgentEdits(doc, () => {
    events += 1
  })

  notifyMcpEdit(doc, ['x1'], 'p1', 1000)
  assert.equal(events, 1)
  assert.equal(evaluateEntry(getDocumentAgentEdits(doc)[0], 1100).phase, 'fade-in')

  markNodeDeleted(doc, 'x1', 1200)
  assert.equal(events, 2)
  assert.equal(evaluateEntry(getDocumentAgentEdits(doc)[0], 1200).phase, 'fade-out')
  assert.equal(evaluateEntry(getDocumentAgentEdits(doc)[0], 1200 + FADE_OUT_MS).phase, 'expired')

  clearDocumentAgentEdits(doc)
  assert.equal(getDocumentAgentEdits(doc).length, 0)
  unsub()
})

test('nextTransitionDelayMs returns null when idle and exact delay when active', () => {
  assert.equal(nextTransitionDelayMs([], 0), null)
  const entry = upsertEntry(undefined, 'n1', 'p1', 1000)
  assert.equal(nextTransitionDelayMs([entry], 1000), FADE_IN_MS)
  assert.equal(nextTransitionDelayMs([entry], 1000 + FADE_IN_MS), DWELL_MS - FADE_IN_MS)
  assert.equal(nextTransitionDelayMs([entry], 1000 + DWELL_MS), FADE_OUT_MS)
  assert.equal(nextTransitionDelayMs([entry], 1000 + DWELL_MS + FADE_OUT_MS), null)
})
