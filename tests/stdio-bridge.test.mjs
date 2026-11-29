import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { documentPath, liveReachable } from '../src/stdio/bridge.ts'

test('a document path must stay inside the allowed folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'bridge-'))
  writeFileSync(join(root, 'a.fig'), 'x')
  assert.match(documentPath(root, 'a.fig'), /a\.fig$/)
  assert.throws(() => documentPath(root, '../outside.fig'), /outside the allowed folder/)
  assert.throws(() => documentPath(root, 'missing.fig'), /not found/)
  assert.throws(() => documentPath(root, ''), /Missing document path/)
})

test('liveReachable is false when nothing listens on the port', async () => {
  assert.equal(await liveReachable(39993, 300), false)
})
