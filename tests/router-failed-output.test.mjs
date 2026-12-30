import test from 'node:test'
import assert from 'node:assert/strict'
import { failedOutput } from '../src/stdio/router.ts'

test('failedOutput throws on single-key { error } reply', () => {
  assert.throws(() => failedOutput({ error: 'No visible nodes to export' }), /No visible nodes to export/)
})

test('failedOutput throws on coded { error, code, ...details } reply and preserves code and payload', () => {
  const payload = { error: 'Path refused', code: 'PATH_OUTSIDE_ALLOWED_ROOTS', path: '/etc/passwd' }
  assert.throws(
    () => failedOutput(payload),
    (err) => {
      assert.equal(err.message, 'Path refused')
      assert.equal(err.code, 'PATH_OUTSIDE_ALLOWED_ROOTS')
      assert.deepEqual(err.payload, payload)
      return true
    },
  )
})

test('failedOutput passes through success payloads untouched', () => {
  assert.deepEqual(failedOutput({ svg: '<svg/>' }), { svg: '<svg/>' })
  assert.deepEqual(failedOutput({ written: '/tmp/a.png', byteLength: 42 }), { written: '/tmp/a.png', byteLength: 42 })
  assert.deepEqual(failedOutput({ error: '', code: 'EMPTY' }), { error: '', code: 'EMPTY' })
  assert.deepEqual(failedOutput({ message: 'hi' }), { message: 'hi' })
  assert.equal(failedOutput(null), null)
  assert.deepEqual(failedOutput([1, 2]), [1, 2])
})
