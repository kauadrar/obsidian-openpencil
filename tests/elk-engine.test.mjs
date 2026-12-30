import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ELK from 'elkjs/lib/elk-api.js'
import { ArrangeCancelled, cancelLayouts, cancellableArrange, createElkRunner } from '../src/editor/elk-engine.ts'
import { STARTED } from '../src/editor/blob-worker.ts'

/** A worker whose layouts answer only when the test says so. */
function stubWorker(answer) {
  const worker = new EventTarget()
  worker.terminated = 0
  worker.terminate = () => worker.terminated++
  worker.addEventListener('message', () => {})
  const engine = { layout: (graph) => answer(graph, worker) }
  return { engine, worker }
}

const bundled = async () => ({ layout: async (graph) => ({ ...graph, by: 'main' }) })
const never = () => new Promise(() => {})

async function quietly(run) {
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    return { result: await run(), warnings }
  } finally {
    console.warn = warn
  }
}

test('a layout runs in the worker, and the worker is used again', async () => {
  let started = 0
  const layout = createElkRunner({
    startWorker: async () => (started++, stubWorker(async (graph) => ({ ...graph, by: 'worker' }))),
    bundled,
    answerMs: 100,
  })
  assert.deepEqual(await layout({ id: 'a' }), { id: 'a', by: 'worker' })
  assert.deepEqual(await layout({ id: 'b' }), { id: 'b', by: 'worker' })
  assert.equal(started, 1)
})

for (const [name, startWorker] of [
  ['cannot start', async () => { throw new Error('SecurityError') }],
  ['never answers', async () => stubWorker(never)],
  ['dies mid-layout', async () => stubWorker((_, worker) => {
    setTimeout(() => worker.dispatchEvent(new Event('error')), 5)
    return never()
  })],
]) {
  test(`a worker that ${name} leaves the layout to the main thread, once`, async () => {
    const layout = createElkRunner({ startWorker, bundled, answerMs: 40 })
    const { result, warnings } = await quietly(() => layout({ id: 'a' }))
    assert.deepEqual(result, { id: 'a', by: 'main' })
    assert.equal(warnings.length, 1)
  })
}

test("ELK's own error is not retried on the main thread", async () => {
  const layout = createElkRunner({
    startWorker: async () => stubWorker(async () => { throw new Error('bad graph') }),
    bundled,
    answerMs: 100,
  })
  await assert.rejects(layout({}), /bad graph/)
})

test('cancelling stops the worker and lays nothing out', async () => {
  let held
  const layout = createElkRunner({ startWorker: async () => (held = stubWorker(never)), bundled, answerMs: 1000 })
  assert.equal(cancelLayouts(), false)
  const pending = layout({})
  await sleep(5)
  assert.equal(cancelLayouts(), true)
  await assert.rejects(pending, ArrangeCancelled)
  assert.equal(held.worker.terminated, 1)
})

test('a second arrange cancels the one still running, which moves nothing and reports no error', async () => {
  const written = []
  let answers = 0
  const layout = createElkRunner({
    startWorker: async () => stubWorker(async (graph) => (answers++ === 0 ? never() : graph)),
    bundled,
    answerMs: 1000,
  })
  const editor = {
    arrangeNodes: async (ids) => {
      await layout({ ids })
      written.push(ids[0])
      return { layers: 1, groups: 0, connectors: 0 }
    },
  }
  cancellableArrange(editor)
  const first = editor.arrangeNodes(['first'])
  await sleep(5)
  const second = editor.arrangeNodes(['second'])
  assert.deepEqual(await first, { layers: 0, groups: 0, connectors: 0 })
  assert.equal((await second).layers, 1)
  assert.deepEqual(written, ['second'])
})

test("elkjs's client ignores the worker's start message and reads the layout", async () => {
  const worker = {
    postMessage(message) {
      queueMicrotask(() => {
        this.onmessage({ data: STARTED })
        this.onmessage({ data: { id: message.id, data: message.graph } })
      })
    },
    terminate() {},
  }
  const elk = new ELK({ workerFactory: () => worker })
  assert.equal((await elk.layout({ id: 'root' })).id, 'root')
})
