import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { buildSaveProof, checkZipValid, sha256Hex } from '../src/mcp/save-proof.ts'

test('sha256Hex returns lowercase 64-char hex digest matching known value', async () => {
  const hash = await sha256Hex(new TextEncoder().encode('hello'))
  assert.equal(hash, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
})

test('checkZipValid validates .fig zip containers and returns null for .pen', () => {
  const validZip = zipSync({ 'canvas.fig': strToU8('dummy') })
  assert.equal(checkZipValid(validZip, 'fig'), true)
  assert.equal(checkZipValid(new Uint8Array([1, 2, 3, 4]), 'fig'), false)
  assert.equal(checkZipValid(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff]), 'fig'), false)
  assert.equal(checkZipValid(strToU8('{"version":"1"}'), 'pen'), null)
})

test('buildSaveProof populates bytes, sha256, zipValid, nodeCount, pageCount, and savedAt', async () => {
  const data = zipSync({ 'meta.json': strToU8('{}') })
  const proof = await buildSaveProof({
    path: 'Designs/Home.fig',
    source: 'disk',
    data,
    ext: 'fig',
    savedAt: '2026-12-30T12:00:00.000Z',
    parseCounts: async () => ({ nodeCount: 42, pageCount: 3 }),
  })
  assert.equal(proof.ok, true)
  assert.equal(proof.saved, true)
  assert.equal(proof.path, 'Designs/Home.fig')
  assert.equal(proof.document_id, 'Designs/Home.fig')
  assert.equal(proof.source, 'disk')
  assert.equal(proof.dirty, false)
  assert.equal(proof.bytes, data.byteLength)
  assert.equal(proof.sha256, await sha256Hex(data))
  assert.equal(proof.zipValid, true)
  assert.equal(proof.nodeCount, 42)
  assert.equal(proof.pageCount, 3)
  assert.equal(proof.savedAt, '2026-12-30T12:00:00.000Z')
  assert.equal(proof.saved_at, '2026-12-30T12:00:00.000Z')
})

test('buildSaveProof returns zipValid null for .pen files', async () => {
  const data = strToU8('{"pages":[]}')
  const proof = await buildSaveProof({
    path: 'Notes/wireframe.pen',
    source: 'live',
    data,
    ext: 'pen',
  })
  assert.equal(proof.zipValid, null)
  assert.equal(proof.source, 'live')
  assert.equal(proof.bytes, data.byteLength)
  assert.match(proof.savedAt, /^\d{4}-\d{2}-\d{2}T/)
})
