import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { SceneGraph } from '@open-pencil/scene-graph'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { parseFigFileInWorker } from '../node_modules/@open-pencil/core/dist/io/formats/fig/read.js'
import { ANSWERED, STARTED, bootstrap, guardWorker, workerBlobUrl } from '../src/editor/blob-worker.ts'

/** A worker that only does what the test tells it to. */
class StubWorker extends EventTarget {
  terminated = 0
  onerror = null
  constructor() {
    super()
    this.addEventListener('error', (event) => this.onerror?.(event))
  }
  postMessage() {}
  terminate() {
    this.terminated++
  }
  say(data) {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}

const deadlines = { startMs: 30, answerMs: 60 }

function watch(worker) {
  const errors = []
  worker.onerror = (event) => errors.push(event.message)
  return errors
}

test('a worker that does not start in time is stopped and reported', async () => {
  const worker = new StubWorker()
  guardWorker(worker, deadlines)
  const errors = watch(worker)
  await sleep(50)
  assert.deepEqual(errors, ['The worker did not start in time'])
  assert.equal(worker.terminated, 1)
})

test('a worker that starts and does not answer is stopped and reported', async () => {
  const worker = new StubWorker()
  guardWorker(worker, deadlines)
  const errors = watch(worker)
  worker.say(STARTED)
  await sleep(100)
  assert.deepEqual(errors, ['The worker did not answer in time'])
  assert.equal(worker.terminated, 1)
})

test('a worker that answers, or is terminated, is left alone', async () => {
  const answered = new StubWorker()
  const closed = new StubWorker()
  guardWorker(answered, deadlines)
  guardWorker(closed, deadlines)
  const errors = [watch(answered), watch(closed)]
  answered.say(STARTED)
  answered.say(ANSWERED)
  closed.terminate()
  await sleep(100)
  assert.deepEqual(errors, [[], []])
  assert.equal(closed.terminated, 1)
  assert.equal(answered.terminated, 0)
})

test('a blob worker imports the files beside its source from blobs, after its prefix', async () => {
  const files = { 'app://x/assets/worker.js': 'const a = () => import(`./dist-A1.js`)', 'app://x/assets/dist-A1.js': 'export default 1' }
  const url = await workerBlobUrl('app://x/assets/worker.js', bootstrap('graph'), async (file) => files[file])
  const source = await (await fetch(url)).text()
  assert.ok(source.startsWith(bootstrap('graph')))
  const dependency = source.match(/import\("(blob:[^"]+)"\)/)?.[1]
  assert.ok(dependency, source)
  assert.equal(await (await fetch(dependency)).text(), 'export default 1')
})

async function figBytes() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  graph.createNode('RECTANGLE', page.id, { name: 'box', width: 10, height: 10 })
  return new Uint8Array(await exportFigFile(graph, { documentName: 'design' }))
}

async function parse(createWorker, bytes) {
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    const graph = await parseFigFileInWorker(bytes.slice().buffer, { populate: 'all' }, async () => bytes.slice().buffer, createWorker)
    return { names: graph.getChildren(graph.getPages()[0].id).map((node) => node.name), warnings }
  } finally {
    console.warn = warn
  }
}

test('the file opens on the main thread, with one warning, when the worker cannot start or does not answer', async () => {
  const bytes = await figBytes()
  const refused = await parse(() => {
    throw new Error('SecurityError')
  }, bytes)
  const silent = new StubWorker()
  const unanswered = await parse(() => {
    guardWorker(silent, deadlines)
    queueMicrotask(() => silent.say(STARTED))
    return silent
  }, bytes)
  for (const result of [refused, unanswered]) {
    assert.deepEqual(result.names, ['box'])
    assert.equal(result.warnings.length, 1)
  }
  assert.ok(silent.terminated >= 1)
})

test('an error about the file is shown, not read again on the main thread', async () => {
  const worker = new StubWorker()
  let port
  worker.postMessage = (request) => {
    port = request.port
    port.postMessage({ type: 'graph', error: 'Corrupt file' })
  }
  let readAgain = 0
  await assert.rejects(
    parseFigFileInWorker(
      (await figBytes()).buffer,
      {},
      async () => {
        readAgain++
        return new ArrayBuffer(0)
      },
      () => worker,
    ),
    /Corrupt file/,
  )
  assert.equal(readAgain, 0)
  port.close()
})

test('closing the view stops the worker', async () => {
  const worker = new StubWorker()
  const closing = new AbortController()
  const opening = parseFigFileInWorker((await figBytes()).buffer, { signal: closing.signal }, async () => new ArrayBuffer(0), () => worker)
  setTimeout(() => closing.abort(), 10)
  await assert.rejects(opening, { name: 'AbortError' })
  assert.equal(worker.terminated, 1)
})
