import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { bootstrap, COMMONJS_EXPORTS, STARTED } from '../src/editor/blob-worker.ts'

const source = readFileSync(new URL('../node_modules/elkjs/lib/elk-worker.min.js', import.meta.url), 'utf8')

/** A worker's globals as Obsidian has them: Node's `module` beside `self`, and no `exports` or `document`. */
function obsidianWorker(code) {
  const posted = []
  const scope = { module: { exports: {} }, setTimeout, console, postMessage: (message) => posted.push(message) }
  scope.self = scope
  vm.runInNewContext(code, scope)
  return { scope, posted }
}

test("ELK's worker starts and takes messages in Obsidian's worker scope", () => {
  const { scope, posted } = obsidianWorker(bootstrap() + COMMONJS_EXPORTS + source)
  assert.deepEqual(posted, [STARTED])
  assert.equal(typeof scope.self.onmessage, 'function')
})

test('without an exports object it throws what Obsidian logged', () => {
  assert.throws(() => obsidianWorker(bootstrap() + source), /exports is not defined/)
})
