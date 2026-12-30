// Spec 73 with no CJK font installed: the warning stays, the Latin part is fine, and nothing is downloaded. Its own
// file, so no other test has loaded a CJK face into this process.
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('Chinese with no installed CJK font is still reported missing, and no font host is asked', async (t) => {
  const requested = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url))
    throw new Error('offline')
  })
  const { prepareHostFonts } = await import('../src/stdio/headless.ts')
  const { checkGlyphs } = await import('../src/stdio/spec62/glyphs.ts')
  const { installHostFonts: publish } = await import('../src/host-fonts.ts')
  const { installHostFonts } = await import('../src/host-font-install.ts')
  const { readFontFile, loadSystemFonts } = await import('../src/host-font-scan.ts')
  const constants = await import('@open-pencil/core/constants')
  const { SceneGraph } = await import('@open-pencil/scene-graph')
  await prepareHostFonts()
  // This computer's fonts without the CJK ones: every family the SDK falls back to for CJK, on any platform.
  const cjk = new Set([
    ...constants.CJK_FALLBACK_FAMILIES_MACOS,
    ...constants.CJK_FALLBACK_FAMILIES_WINDOWS,
    ...constants.CJK_FALLBACK_FAMILIES_LINUX,
  ])
  const scan = await loadSystemFonts()
  publish({ faces: scan.faces.filter((face) => !cjk.has(face.family)) })
  installHostFonts(readFontFile)

  const graph = new SceneGraph()
  const node = graph.createNode('TEXT', graph.getPages()[0].id, {
    text: 'Hello 中文', fontFamily: 'Inter', fontWeight: 400, width: 200, height: 40,
  })
  const result = await checkGlyphs(graph, [node.id])
  assert.deepEqual(result.missing.map((item) => item.char), ['中', '文'])
  assert.deepEqual(requested.filter((url) => /fonts|gstatic|fontsource|bunny/i.test(url)), [])
})
