import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { documentPath, liveReachable } from '../src/stdio/bridge.ts'
import { makeTempDir, removeTempDir } from './support/temp-dir.mjs'

test('a document path must stay inside the allowed folder', () => {
  const root = makeTempDir('bridge-')
  try {
    writeFileSync(join(root, 'a.fig'), 'x')
    assert.match(documentPath(root, 'a.fig'), /a\.fig$/)
    assert.throws(() => documentPath(root, '../outside.fig'), /outside the allowed folder/)
    assert.throws(() => documentPath(root, 'missing.fig'), /not found/)
    assert.throws(() => documentPath(root, ''), /Missing document path/)
  } finally {
    removeTempDir(root)
  }
})

test('liveReachable is false when nothing listens on the port', async () => {
  assert.equal(await liveReachable(39993, 300), false)
})
