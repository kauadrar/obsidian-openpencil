// Spec 64 §3/§7: Present must draw session variables, modes and variants without touching the document.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createDocumentGraph } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { readNodeInteractions, writeNodeInteractions } from '../src/editor/prototype/persist.ts'
import { createPresentSessionState, setSessionVariableMode } from '../src/editor/prototype/present/runtime.ts'
import { presentVariableValues, projectSessionGraph } from '../src/editor/prototype/present/session-graph.ts'

const rgb = (v) => ({ r: v, g: v, b: v, a: 1 })
const paint = (v) => ({ type: 'SOLID', color: rgb(v), opacity: 1, visible: true })

function fixture() {
  const graph = createDocumentGraph()
  const page = graph.getPages()[0]
  const theme = graph.createCollection('Theme')
  const light = theme.defaultModeId
  const dark = 'dark'
  theme.modes.push({ modeId: dark, name: 'Dark' })
  const surfaceColor = graph.createVariable('surface', 'COLOR', theme.id, rgb(0.2))
  surfaceColor.valuesByMode[dark] = rgb(1)
  const isOpen = graph.createVariable('isOpen', 'BOOLEAN', theme.id, false)
  isOpen.valuesByMode[dark] = false
  const start = graph.createNode('FRAME', page.id, { name: 'Start', width: 390, height: 844, fills: [paint(0.2)] })
  graph.bindVariable(start.id, 'fills/0/color', surfaceColor.id)
  const badge = graph.createNode('RECTANGLE', start.id, { name: 'Badge', width: 20, height: 20, visible: false })
  graph.bindVariable(badge.id, 'visible', isOpen.id)
  const variant = (name, shade) => {
    const component = graph.createNode('COMPONENT', page.id, { name, x: 500, width: 100, height: 40 })
    graph.createNode('RECTANGLE', component.id, { name: 'Body', width: 100, height: 40, fills: [paint(shade)] })
    return component
  }
  const off = variant('Off', 0)
  const on = variant('On', 0.5)
  const swap = graph.createInstance(off.id, start.id, { name: 'Swap' })
  writeNodeInteractions(graph, swap.id, [
    { id: 'i1', trigger: { type: 'ON_CLICK' }, action: { type: 'CHANGE_TO', componentId: on.id }, animation: { type: 'INSTANT', durationMs: 0, easing: 'LINEAR' } },
  ])
  return { graph, theme, light, dark, surfaceColor, isOpen, start, badge, on, off, swap }
}

const fill = (graph, id) => graph.getNode(id).fills[0].color.r

test('an untouched session draws the document itself', () => {
  const { graph, start } = fixture()
  assert.equal(projectSessionGraph(graph, [start.id], createPresentSessionState(graph)), graph)
})

test('SET_VARIABLE_MODE repaints bound fills in the scoped frame only', () => {
  const { graph, theme, dark, start } = fixture()
  const session = createPresentSessionState(graph)
  setSessionVariableMode(session, theme.id, dark, start.id)
  const view = projectSessionGraph(graph, [start.id], session)
  assert.equal(fill(view, start.id), 1)
  assert.equal(fill(graph, start.id), 0.2)
  assert.deepEqual(graph.getNode(start.id).variableModes, {})
})

test('SET_VARIABLE shows the layer bound to it', () => {
  const { graph, isOpen, start, badge } = fixture()
  const session = createPresentSessionState(graph)
  session.variables[isOpen.id] = true
  session.assignedVariables.add(isOpen.id)
  const view = projectSessionGraph(graph, [start.id], session)
  assert.equal(view.getNode(badge.id).visible, true)
  assert.equal(graph.getNode(badge.id).visible, false)
  assert.equal(graph.variables.get(isOpen.id).valuesByMode[graph.variableCollections.get(isOpen.collectionId).defaultModeId], false)
})

test('CHANGE_TO draws the other variant and keeps the instance interactions', () => {
  const { graph, start, on, off, swap } = fixture()
  const session = createPresentSessionState(graph)
  session.instanceOverrides.set(swap.id, on.id)
  const view = projectSessionGraph(graph, [start.id], session)
  assert.equal(view.getNode(swap.id).componentId, on.id)
  assert.equal(fill(view, view.getNode(swap.id).childIds[0]), 0.5)
  assert.equal(readNodeInteractions(view, swap.id).length, 1)
  assert.equal(graph.getNode(swap.id).componentId, off.id)
  assert.equal(fill(graph, graph.getNode(swap.id).childIds[0]), 0)
})

// The component cannot mount in Node, so hold it to drawing from the session copy.
test('Present draws frames, hotspots and screenshots from the session graph', () => {
  const view = fs.readFileSync(new URL('../src/editor/prototype/present/PresentView.vue', import.meta.url), 'utf8')
  assert.match(view, /projectSessionGraph\(props\.editor\.graph, \[frameId\], session\)/)
  assert.match(view, /exportFrameBytes\(frame\.id, appliedScale, graph\)/)
  assert.match(view, /const graph = viewGraph\.value\n  const frame = graph\.getNode\(frameId\)/)
  // A state change redraws the frames on screen.
  assert.match(view, /watch\(sessionRev, \(\) => \{[\s\S]*?for \(const frameId of shown\) void ensureFrameImage\(frameId, true\)/)
})

test('presentVariables drops a deleted variable, also in a session opened before the delete', () => {
  const { graph, start, surfaceColor, isOpen, theme } = fixture()
  const session = createPresentSessionState(graph)
  assert.ok(surfaceColor.id in presentVariableValues(graph, start.id, session))
  // What delete_variable runs: the SDK keeps the variable for the layer still bound to it.
  new FigmaAPI(graph).variables.getVariableById(surfaceColor.id).remove()
  assert.ok(graph.variables.has(surfaceColor.id))
  assert.deepEqual(Object.keys(presentVariableValues(graph, start.id, session)), [isOpen.id])
  graph.deleteCollection(theme.id)
  assert.deepEqual(presentVariableValues(graph, start.id, createPresentSessionState(graph)), {})
})
