import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { applyCorePatch, corePath, FIG_WORKER_PATCHES } from '../scripts/core-patches.mjs'

// The SDK's reader as the editor build ships it.
registerHooks({
  load(url, context, next) {
    const result = next(url, context)
    const patches = FIG_WORKER_PATCHES.filter((patch) => url.endsWith(corePath(patch)))
    if (patches.length === 0) return result
    return { ...result, source: patches.reduce((code, patch) => applyCorePatch(patch, code), String(result.source)) }
  },
})
const read = await import('../node_modules/@open-pencil/core/dist/io/formats/fig/read.js')
const { exportFigFile } = await import('@open-pencil/core/io/formats/fig')
const { SceneGraph } = await import('@open-pencil/scene-graph')

// The SDK's parse worker, run in this thread: messages are cloned and transferred as a real worker's are.
globalThis.self = { close() {} }
await import('../node_modules/@open-pencil/core/dist/kiwi/fig/session/worker.js')
const inThread = () => ({
  postMessage(message, transfer) {
    const data = structuredClone(message, { transfer })
    void globalThis.self.onmessage({ data })
  },
  addEventListener() {},
  terminate() {},
})

async function fixture() {
  const graph = new SceneGraph()
  const first = graph.getPages()[0]
  const second = graph.addPage('Second')
  const frame = graph.createNode('FRAME', first.id, { name: 'card', width: 200, height: 100 })
  graph.createNode('TEXT', frame.id, { name: 'title', text: 'Hello', width: 80, height: 20 })
  const component = graph.createNode('COMPONENT', second.id, { name: 'button', width: 40, height: 20 })
  graph.createInstance(component.id, first.id, { x: 300 })
  return new Uint8Array(await exportFigFile(graph, { documentName: 'design' }))
}

const layers = (graph) =>
  graph.getPages().map((page) => ({
    name: page.name,
    nodes: [...graph.flattenTree(page.id)].map(({ node }) => [node.type, node.name, node.x, node.y, node.width, node.height, node.text ?? null]),
  }))

test('the worker reads the same layers, and a save from them writes the same file, as the main thread', async () => {
  const bytes = process.env.FIG_FIXTURE ? new Uint8Array(readFileSync(process.env.FIG_FIXTURE)) : await fixture()
  const inWorker = await read.parseFigFileViaWorker(bytes.slice().buffer, { populate: 'all' }, inThread)
  const onMain = await read.parseFigFile(bytes, { populate: 'all' })
  assert.deepEqual(layers(inWorker), layers(onMain))

  const save = async (graph) => new Uint8Array(await exportFigFile(graph, { documentName: 'design' }))
  const resave = async (graph) => layers(await read.parseFigFile(await save(graph), { populate: 'all' }))
  assert.equal((await save(inWorker)).byteLength, (await save(onMain)).byteLength)
  for (const graph of [inWorker, onMain]) {
    const text = [...graph.getAllNodes()].find((node) => node.name === 'title' || node.type === 'TEXT')
    if (text) graph.updateNode(text.id, { name: 'edited' })
  }
  assert.deepEqual(await resave(inWorker), await resave(onMain))
  assert.equal((await save(inWorker)).byteLength, (await save(onMain)).byteLength)
})
