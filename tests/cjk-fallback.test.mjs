// Spec 73: collections (.ttc) are listed and read face by face, and CJK text in Inter draws from an installed font
// without any request to a font host.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { collectionOffsets, extractFace, sfntTable } from '../src/host-fonts.ts'
import { readFontFile } from '../src/host-font-scan.ts'

/** A collection of faces, each a table directory with the given tables. */
function collection(faces) {
  const header = 12 + faces.length * 4
  const directories = faces.map((face) => 12 + Object.keys(face).length * 16)
  let at = header + directories.reduce((a, b) => a + b, 0)
  const size = at + faces.reduce((n, face) => n + Object.values(face).reduce((m, t) => m + t.length, 0), 0)
  const out = Buffer.alloc(size)
  out.write('ttcf', 0)
  out.writeUInt32BE(0x00010000, 4)
  out.writeUInt32BE(faces.length, 8)
  let directory = header
  faces.forEach((face, i) => {
    out.writeUInt32BE(directory, 12 + i * 4)
    out.writeUInt32BE(0x00010000, directory)
    out.writeUInt16BE(Object.keys(face).length, directory + 4)
    Object.entries(face).forEach(([tag, text], t) => {
      const record = directory + 12 + t * 16
      out.write(tag, record)
      out.writeUInt32BE(at, record + 8)
      out.writeUInt32BE(text.length, record + 12)
      out.write(text, at)
      at += text.length
    })
    directory += directories[i]
  })
  return out
}

const reader = (bytes) => async (target, offset) => {
  const part = bytes.subarray(offset, offset + target.length)
  target.set(part)
  return part.length
}

const tableText = (font, tag) => {
  const table = sfntTable(new DataView(font), tag)
  return table && Buffer.from(font, table.offset, table.length).toString()
}

test('one face of a collection is extracted as a font of its own', async () => {
  const bytes = collection([{ name: 'first', glyf: 'abc' }, { name: 'second', glyf: 'defgh' }])
  assert.equal((await collectionOffsets(reader(bytes), bytes.length)).length, 2)
  const face = await extractFace(reader(bytes), bytes.length, 1)
  assert.equal(tableText(face, 'name'), 'second')
  assert.equal(tableText(face, 'glyf'), 'defgh')
  assert.equal(await extractFace(reader(bytes), bytes.length, 2), null)
  assert.equal(await collectionOffsets(reader(Buffer.alloc(32)), 32), null)
})

test('the renderer reads a collection face by path and index', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'op-ttc-'))
  try {
    const path = join(dir, 'two faces.ttc')
    await writeFile(path, collection([{ name: 'first' }, { name: 'second' }]))
    assert.equal(tableText(await readFontFile(`${path}#1`), 'name'), 'second')
    assert.equal(await readFontFile(`${path}#9`), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// The real chain, on a Mac: its CJK fonts are all collections.
test('Chinese, Japanese and Korean in Inter are covered by macOS .ttc fonts, offline', {
  skip: !existsSync('/System/Library/Fonts/AppleSDGothicNeo.ttc'),
}, async (t) => {
  const requested = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url))
    throw new Error('offline')
  })
  const { prepareHostFonts } = await import('../src/stdio/headless.ts')
  const { checkGlyphs } = await import('../src/stdio/spec62/glyphs.ts')
  const { SceneGraph } = await import('@open-pencil/scene-graph')
  const { fontManager } = await import('@open-pencil/core/text')
  await prepareHostFonts()

  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const node = graph.createNode('TEXT', page.id, {
    text: 'Hello 中文 日本語 にほん 한국어 Привет —', fontFamily: 'Inter', fontWeight: 400, width: 400, height: 40,
  })
  const result = await checkGlyphs(graph, [node.id])
  assert.deepEqual(result.missing, [])
  assert.deepEqual(result.missing_fonts, [])
  assert.equal(graph.getNode(node.id).fontFamily, 'Inter')
  assert.ok(fontManager.getCJKFallbackFamilies().length > 0)
  assert.deepEqual(requested.filter((url) => /fonts|gstatic|fontsource|bunny/i.test(url)), [])
})
