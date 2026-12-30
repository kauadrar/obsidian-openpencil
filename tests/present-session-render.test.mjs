// Spec 64 §3/§7: what Present paints after a state change, read back from the pixels.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDocumentGraph } from '@open-pencil/core'
import { createOffscreenRenderer } from '@open-pencil/core/canvas'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { pngFormat } from '@open-pencil/core/io'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { createPresentSessionState, evaluateCondition, setSessionVariableMode } from '../src/editor/prototype/present/runtime.ts'
import { presentVariableValues, projectSessionGraph } from '../src/editor/prototype/present/session-graph.ts'

const color = (r, g, b) => ({ r, g, b, a: 1 })
const paint = (value) => ({ type: 'SOLID', color: value, opacity: 1, visible: true })
const WHITE = [255, 255, 255]
const RED = [255, 0, 0]
const BLUE = [0, 0, 255]
const BLACK = [0, 0, 0]

/** The shape of QA's fixture, saved and reopened as a .fig: the variants sit on another page. */
async function reopened() {
  const graph = createDocumentGraph()
  const page = graph.getPages()[0]
  const library = graph.addPage('Components')
  const theme = graph.createCollection('Theme')
  theme.modes.push({ modeId: 'dark', name: 'Dark' })
  const surface = graph.createVariable('surface', 'COLOR', theme.id, color(1, 1, 1))
  surface.valuesByMode.dark = color(0, 0, 0)
  const isOpen = graph.createVariable('isOpen', 'BOOLEAN', theme.id, false)
  isOpen.valuesByMode.dark = false

  const start = graph.createNode('FRAME', page.id, { name: 'Start', width: 200, height: 200, fills: [paint(color(1, 1, 1))] })
  graph.bindVariable(start.id, 'fills/0/color', surface.id)
  const badge = graph.createNode('RECTANGLE', start.id, {
    name: 'Badge', x: 10, y: 10, width: 20, height: 20, visible: false, fills: [paint(color(1, 0, 0))],
  })
  graph.bindVariable(badge.id, 'visible', isOpen.id)
  const variant = (name, fill, width) => {
    const component = graph.createNode('COMPONENT', library.id, { name, width, height: 40 })
    graph.createNode('RECTANGLE', component.id, { name: 'Body', width, height: 40, fills: [paint(fill)] })
    return component
  }
  const a = variant('Btn A', color(1, 0, 0), 60)
  const b = variant('Btn B', color(0, 0, 1), 140)
  graph.createInstance(a.id, start.id, { name: 'Swap', x: 10, y: 100 })

  const saved = await exportFigFile(graph)
  const loaded = await parseFigFile(saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength))
  const all = [...loaded.getAllNodes()]
  const named = (name) => all.find((node) => node.name === name).id
  const collection = [...loaded.variableCollections.values()].find((c) => c.name === 'Theme')
  return {
    graph: loaded,
    start: named('Start'),
    swap: named('Swap'),
    a: named('Btn A'),
    b: named('Btn B'),
    collection: collection.id,
    dark: collection.modes.find((mode) => mode.name === 'Dark').modeId,
    isOpen: [...loaded.variables.values()].find((v) => v.name === 'isOpen').id,
  }
}

test('Present paints each state change, on a renderer that has already painted the frame', async () => {
  const ck = await getCanvasKit()
  // Present hands the export the editor's renderer, which keeps what it drew by layer id.
  const renderer = await createOffscreenRenderer(ck)
  const doc = await reopened()
  const session = createPresentSessionState(doc.graph)

  async function painted() {
    const view = projectSessionGraph(doc.graph, [doc.start], session)
    const { data } = await pngFormat.exportContent(
      { graph: view, target: { scope: 'node', nodeId: doc.start } },
      { scale: 1 },
      { canvasKit: ck, renderer },
    )
    const image = ck.MakeImageFromEncoded(data)
    const at = (x, y) => Array.from(image.readPixels(x, y, {
      width: 1, height: 1, colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB,
    })).slice(0, 3)
    const seen = { surface: at(190, 190), badge: at(20, 20), button: at(30, 120), wide: at(120, 120) }
    image.delete()
    return seen
  }

  const base = { surface: WHITE, badge: WHITE, button: RED, wide: WHITE }
  assert.deepEqual(await painted(), base)

  session.variables[doc.isOpen] = true
  session.assignedVariables.add(doc.isOpen)
  assert.deepEqual(await painted(), { ...base, badge: RED })

  session.instanceOverrides.set(doc.swap, doc.b)
  assert.deepEqual(await painted(), { ...base, badge: RED, button: BLUE, wide: BLUE })

  setSessionVariableMode(session, doc.collection, doc.dark, doc.start)
  assert.deepEqual(await painted(), { surface: BLACK, badge: RED, button: BLUE, wide: BLUE })

  session.variables[doc.isOpen] = false
  session.instanceOverrides.set(doc.swap, doc.a)
  assert.deepEqual(await painted(), { surface: BLACK, badge: BLACK, button: RED, wide: BLACK })
})

test('state reports each variable as the current frame shows it in the active mode', async () => {
  const doc = await reopened()
  const surface = [...doc.graph.variables.values()].find((v) => v.name === 'surface').id
  const session = createPresentSessionState(doc.graph)
  const reported = () => presentVariableValues(doc.graph, doc.start, session)[surface]

  assert.equal(reported(), '#FFFFFF')
  const isDark = { variableId: surface, operator: 'EQ', value: '#000000' }
  const holds = () => evaluateCondition({ variables: presentVariableValues(doc.graph, doc.start, session) }, isDark)
  assert.equal(holds(), false)
  setSessionVariableMode(session, doc.collection, doc.dark, doc.start)
  assert.equal(reported(), '#000000')
  assert.equal(holds(), true, 'a condition compares the active mode')

  // A value written this session wins in every mode.
  session.variables[surface] = '#FF0000'
  session.assignedVariables.add(surface)
  assert.equal(reported(), '#FF0000')

  // A mode the document sets on the frame counts too.
  doc.graph.updateNode(doc.start, { variableModes: { [doc.collection]: doc.dark } })
  assert.equal(presentVariableValues(doc.graph, doc.start, createPresentSessionState(doc.graph))[surface], '#000000')
})
