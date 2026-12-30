import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import {
  readPagePrototypeData,
  resolvePresentationSettings,
  writePagePrototypeData,
} from '../src/editor/prototype/persist.ts'
import {
  DARK_BACKDROP,
  FIT_FRAME_PRESET,
  LIGHT_BACKDROP,
  matchDevicePreset,
  relativeLuminance,
} from '../src/editor/prototype/present/defaults.ts'
import { findInvalidatedFrameIds } from '../src/editor/prototype/present/reload.ts'
import { validatePresentationPatch } from '../src/editor/prototype/mcp/validate.ts'

function solidFill(r, g, b, opacity = 1, visible = true) {
  return { type: 'SOLID', color: { r, g, b, a: 1 }, opacity, visible }
}

test('relativeLuminance follows Rec. 709 sRGB linearisation', () => {
  assert.equal(relativeLuminance(0, 0, 0), 0)
  assert.ok(Math.abs(relativeLuminance(1, 1, 1) - 1) < 1e-6)
  // #100E0C -> dark
  const darkLum = relativeLuminance(0x10 / 255, 0x0e / 255, 0x0c / 255)
  assert.ok(darkLum < 0.05)
})

test('matchDevicePreset matches within ±2px without rotation', () => {
  assert.deepEqual(matchDevicePreset(1440, 900), { name: 'Desktop 1440', width: 1440, height: 900 })
  assert.deepEqual(matchDevicePreset(1442, 898), { name: 'Desktop 1440', width: 1440, height: 900 })
  assert.equal(matchDevicePreset(1440, 1000), null)
  // Rotated iPhone 14 does not match in P1
  assert.equal(matchDevicePreset(844, 390), null)
})

test('A1: dark 1440×900 frame infers Desktop 1440 and frame fill #100E0C (Spec 64 §8)', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  g.createNode('FRAME', page.id, {
    name: 'Web',
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    fills: [solidFill(0x10 / 255, 0x0e / 255, 0x0c / 255)],
  })
  const resolved = resolvePresentationSettings(g, page.id)
  assert.deepEqual(resolved, {
    device: { name: 'Desktop 1440', width: 1440, height: 900 },
    backdropColor: '#100E0C',
    source: { device: 'inferred', backdrop: 'inferred' },
  })
})

test('A2: white 390×844 frame infers iPhone 14 and frame fill #FFFFFF (Spec 64 §8)', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  g.createNode('FRAME', page.id, {
    name: 'App',
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    fills: [solidFill(1, 1, 1)],
  })
  const resolved = resolvePresentationSettings(g, page.id)
  assert.deepEqual(resolved, {
    device: { name: 'iPhone 14', width: 390, height: 844 },
    backdropColor: '#FFFFFF',
    source: { device: 'inferred', backdrop: 'inferred' },
  })
})

test('A3: resolving settings never mutates the graph or exported .fig bytes', async () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  g.createNode('FRAME', page.id, { name: 'A', x: 0, y: 0, width: 1440, height: 900, fills: [solidFill(0, 0, 0)] })
  const before = await exportFigFile(g, { documentName: 'unchanged' })
  resolvePresentationSettings(g, page.id)
  const after = await exportFigFile(g, { documentName: 'unchanged' })
  assert.deepEqual(after, before)
})

test('A4 & A5: explicit #FFFFFF is honoured, "auto" restores inference and clears stored key', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  g.createNode('FRAME', page.id, { name: 'Dark', x: 0, y: 0, width: 1440, height: 900, fills: [solidFill(0.05, 0.05, 0.05)] })

  const p1 = validatePresentationPatch({}, { backgroundColor: '#ffffff' })
  assert.equal(p1.changed, true)
  writePagePrototypeData(g, page.id, { flows: [], settings: p1.next })
  const r1 = resolvePresentationSettings(g, page.id)
  assert.equal(r1.backdropColor, '#FFFFFF')
  assert.deepEqual(r1.source, { device: 'inferred', backdrop: 'stored' })

  const p2 = validatePresentationPatch(p1.next, { backgroundColor: 'auto' })
  assert.equal(p2.changed, true)
  assert.equal(p2.next.backgroundColor, undefined)
  writePagePrototypeData(g, page.id, { flows: [], settings: p2.next })
  const stored = readPagePrototypeData(g, page.id)
  assert.deepEqual(stored.settings, {})
  const r2 = resolvePresentationSettings(g, page.id)
  assert.equal(r2.backdropColor, '#0D0D0D')
  assert.deepEqual(r2.source, { device: 'inferred', backdrop: 'inferred' })

  // Edge 10: "auto" when already unset is a no-op
  const p3 = validatePresentationPatch({}, { backgroundColor: 'auto' })
  assert.equal(p3.changed, false)
})

test('A6: legacy stored entry with both keys stays explicit', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  g.createNode('FRAME', page.id, { name: 'App', x: 0, y: 0, width: 390, height: 844, fills: [solidFill(0, 0, 0)] })
  writePagePrototypeData(g, page.id, {
    flows: [],
    settings: { devicePreset: 'Desktop 1440', backgroundColor: '#FFFFFF' },
  })
  const r = resolvePresentationSettings(g, page.id)
  assert.deepEqual(r, {
    device: { name: 'Desktop 1440', width: 1440, height: 900 },
    backdropColor: '#FFFFFF',
    source: { device: 'stored', backdrop: 'stored' },
  })
})

test('edge cases: empty page, gradient-only fills, hidden frames, Custom without dims, tie-breaking', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]

  // Empty page -> None (fit frame), theme fallback #1E1E1E (Spec 64 §8)
  assert.deepEqual(resolvePresentationSettings(g, page.id), {
    device: { name: FIT_FRAME_PRESET, width: null, height: null },
    backdropColor: DARK_BACKDROP,
    source: { device: 'inferred', backdrop: 'theme' },
  })

  // Gradient-only frame -> unknown luminance -> theme fallback
  const fGrad = g.createNode('FRAME', page.id, {
    name: 'Grad',
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    fills: [{ type: 'GRADIENT_LINEAR', color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }],
  })
  assert.equal(resolvePresentationSettings(g, page.id).source.backdrop, 'theme')

  // Hidden frame ignored
  g.createNode('FRAME', page.id, {
    name: 'Hidden',
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    visible: false,
    fills: [solidFill(0, 0, 0)],
  })
  assert.equal(resolvePresentationSettings(g, page.id).device.name, 'iPhone 14')
  g.deleteNode(fGrad.id)

  // Custom without width/height -> falls back to None (fit frame)
  writePagePrototypeData(g, page.id, { flows: [], settings: { devicePreset: 'Custom' } })
  assert.equal(resolvePresentationSettings(g, page.id).device.name, FIT_FRAME_PRESET)
})

test('per-flow resolution precedence: flow -> page stored -> inferred', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  const f1 = g.createNode('FRAME', page.id, { name: 'Web', x: 0, y: 0, width: 1440, height: 900, fills: [solidFill(0, 0, 0)] })
  const f2 = g.createNode('FRAME', page.id, { name: 'Mobile', x: 1500, y: 0, width: 390, height: 844, fills: [solidFill(0, 0, 0)] })
  writePagePrototypeData(g, page.id, {
    flows: [
      { id: 'fl-1', name: 'Web', startNodeId: f1.id },
      { id: 'fl-2', name: 'Mobile', startNodeId: f2.id, device: 'iPhone 14', backgroundColor: '#123456' },
    ],
    settings: { devicePreset: 'iPad Pro 11' },
  })

  // Flow 1 inherits page stored device + inferred backdrop
  const r1 = resolvePresentationSettings(g, page.id, 'fl-1')
  assert.equal(r1.device.name, 'iPad Pro 11')
  assert.equal(r1.source.device, 'stored')
  assert.equal(r1.backdropColor, '#000000')
  assert.equal(r1.source.backdrop, 'inferred')

  // Flow 2 uses its own overrides
  const r2 = resolvePresentationSettings(g, page.id, 'fl-2')
  assert.equal(r2.device.name, 'iPhone 14')
  assert.equal(r2.backdropColor, '#123456')
  assert.deepEqual(r2.source, { device: 'stored', backdrop: 'stored' })
})

test('findInvalidatedFrameIds invalidates owning frame when a direct or nested child is deleted', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  const f1 = g.createNode('FRAME', page.id, { name: 'Home', x: 0, y: 0, width: 390, height: 844 })
  const f2 = g.createNode('FRAME', page.id, { name: 'Other', x: 500, y: 0, width: 390, height: 844 })
  const nested = g.createNode('FRAME', f1.id, { name: 'Card', x: 10, y: 10, width: 100, height: 100 })
  const btn = g.createNode('RECTANGLE', nested.id, { name: 'Btn', x: 0, y: 0, width: 80, height: 40 })

  const cached = [f1.id, f2.id]
  const seen = new Set()
  const unsub = g.emitter.on('node:deleted', (id, parentId) => {
    seen.add(id)
    if (parentId) seen.add(parentId)
  })

  // Delete deeply nested child: id is gone from graph, parentId is still in f1's subtree
  g.deleteNode(btn.id)
  assert.deepEqual(findInvalidatedFrameIds(g, cached, seen), [f1.id])

  // Without parentId, deleted child alone cannot be resolved
  assert.deepEqual(findInvalidatedFrameIds(g, cached, [btn.id]), [])

  // Delete direct child of f1
  seen.clear()
  g.deleteNode(nested.id)
  assert.deepEqual(findInvalidatedFrameIds(g, cached, seen), [f1.id])

  // Unrelated node reparent/delete does not invalidate f1
  const otherChild = g.createNode('RECTANGLE', f2.id, { name: 'Dot', x: 0, y: 0, width: 10, height: 10 })
  seen.clear()
  g.deleteNode(otherChild.id)
  assert.deepEqual(findInvalidatedFrameIds(g, cached, seen), [f2.id])

  unsub()
})

test('a frame taller than a preset of its width infers that device, so Present can scroll it', () => {
  for (const [width, height, device] of [
    [390, 1400, { name: 'iPhone 14', width: 390, height: 844 }],
    [1440, 3000, { name: 'Desktop 1440', width: 1440, height: 900 }],
  ]) {
    const g = createDocumentGraph()
    const page = g.getPages()[0]
    g.createNode('FRAME', page.id, { name: 'Long', width, height })
    assert.deepEqual(resolvePresentationSettings(g, page.id).device, device)
  }
  // A width no preset has stays fitted to the frame.
  const g = createDocumentGraph()
  const page = g.getPages()[0]
  g.createNode('FRAME', page.id, { name: 'Odd', width: 500, height: 1400 })
  assert.equal(resolvePresentationSettings(g, page.id).device.name, FIT_FRAME_PRESET)
})
