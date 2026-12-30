// Spec 69 unit & integration tests:
// - R1: Single shared deterministic glyph checker (checkGlyphs) across export_image, lint, spec62_check_glyphs, verify_screens
// - R2: Atomic vault-relative export file write, strict path validation order, symlink rejection, capability check
// - R3: export_image scale, maxEdge, scale_policy, UNKNOWN_FIELD, metadata
// - R4: export_pdf inline 512 KiB size guard before base64 emission
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDocumentGraph } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import {
  INLINE_PDF_MAX_BYTES,
  checkPdfInlineLimit,
  computeSpec69Scale,
  findUnknownExportImageField,
  pathWriteUnavailableError,
  validateOnMissingGlyph,
  validateVaultRelativePathSyntax,
} from '../src/export/spec69.ts'
import { writeVaultExportFileAtomic } from '../src/export/vault-write.ts'
import { resolveExportPath, writeExportFile } from '../src/stdio/export-paths.ts'
import {
  buildNodeMissingGlyphItems,
  checkGlyphs,
  isExemptGlyphCodePoint,
  missingGlyphsToExportWarnings,
  missingGlyphsToLintIssues,
  missingGlyphsToSpec62Response,
} from '../src/stdio/spec62/glyphs.ts'
import { executeSpec62Command } from '../src/stdio/spec62/tools.ts'
import { coreOutput } from '../src/stdio/router.ts'
import { makeTempDir, removeTempDir } from './support/temp-dir.mjs'

function makeShapedLinesForMissingChars(text, missingSet) {
  const glyphs = []
  const offsets = []
  let utf8 = 0
  const enc = new TextEncoder()
  for (const ch of text) {
    glyphs.push(missingSet.has(ch) ? 0 : 42)
    offsets.push(utf8)
    utf8 += enc.encode(ch).byteLength
  }
  return [
    {
      textRange: { last: utf8 },
      runs: [
        {
          glyphs: new Uint16Array(glyphs),
          offsets: new Uint32Array(offsets),
        },
      ],
    },
  ]
}

// --- R1: Glyph checker contracts ---

test('isExemptGlyphCodePoint matches exact Spec 69 R1 exempt set', () => {
  for (const cp of [0x0009, 0x000a, 0x000d, 0x0020, 0x00a0, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0xfe00, 0xfe0f]) {
    assert.equal(isExemptGlyphCodePoint(cp), true, `U+${cp.toString(16)} should be exempt`)
  }
  for (const cp of [0x2715, 0x2b62, 0x1d51b, 0x0041, 0x2014, 0x0416, 0x4e2d]) {
    assert.equal(isExemptGlyphCodePoint(cp), false, `U+${cp.toString(16)} should not be exempt`)
  }
})

test('buildNodeMissingGlyphItems tracks exact count and UTF-16 first_index (including surrogate pairs)', () => {
  const text = 'A ✕ ⭢ 𝔛 ✕'
  const items = buildNodeMissingGlyphItems('356070240:7', 'Inter', text, new Set(['✕', '⭢', '𝔛']))
  assert.deepEqual(items, [
    { node_id: '356070240:7', char: '✕', codepoint: 'U+2715', font: 'Inter', count: 2, first_index: 2 },
    { node_id: '356070240:7', char: '⭢', codepoint: 'U+2B62', font: 'Inter', count: 1, first_index: 4 },
    { node_id: '356070240:7', char: '𝔛', codepoint: 'U+1D51B', font: 'Inter', count: 1, first_index: 6 },
  ])
})

test('checkGlyphs skips hidden nodes and their descendants, and produces identical output across formatters', async () => {
  const graph = createDocumentGraph('test', 'light')
  const figma = new FigmaAPI(graph)
  const visibleText = figma.createText()
  visibleText.name = 'Visible'
  graph.getNode(visibleText.id).text = 'A ✕ ⭢ 𝔛'
  const hiddenFrame = figma.createFrame()
  hiddenFrame.name = 'Hidden Frame'
  hiddenFrame.visible = false
  const hiddenChild = figma.createText()
  graph.getNode(hiddenChild.id).text = '✕'
  hiddenFrame.appendChild(hiddenChild)

  const missingSet = new Set(['✕', '⭢', '𝔛'])
  const result = await checkGlyphs(graph, [visibleText.id, hiddenFrame.id], {
    shapeTextNodes: async (_g, entries) =>
      entries.map(({ node, path: p }) => ({
        id: node.id,
        name: node.name,
        path: p,
        text: node.text,
        fontFamily: node.fontFamily || 'Inter',
        fontStyle: node.fontStyle || 'Regular',
        lines: makeShapedLinesForMissingChars(node.text, missingSet),
      })),
  })

  // Only visible text node checked; hidden frame & child skipped (AC-69-07).
  assert.equal(result.checked_nodes, 1)
  assert.equal(result.missing.length, 3)
  assert.deepEqual(
    result.missing.map((m) => m.codepoint),
    ['U+2715', 'U+2B62', 'U+1D51B'],
  )

  // Formatters produce matching R1 items across all tools (AC-69-01, AC-69-03, AC-69-04, AC-69-05).
  const exportWarnings = missingGlyphsToExportWarnings(result)
  assert.equal(exportWarnings.length, 3)
  assert.deepEqual(
    exportWarnings.map((w) => ({ code: w.code, codepoint: w.codepoint, count: w.count, node_id: w.node_id })),
    result.missing.map((m) => ({ code: 'MISSING_GLYPH', codepoint: m.codepoint, count: m.count, node_id: m.node_id })),
  )

  const lintIssues = missingGlyphsToLintIssues(result)
  assert.equal(lintIssues.length, 3)
  assert.ok(lintIssues.every((i) => i.rule === 'missing-glyph' && i.severity === 'error'))

  const spec62Resp = missingGlyphsToSpec62Response(result)
  assert.equal(spec62Resp.ok, true)
  assert.equal(spec62Resp.checked_nodes, 1)
  assert.equal(spec62Resp.missing_count, 3)
  assert.deepEqual(spec62Resp.missing, result.missing)

  // Determinism check (AC-69-11).
  const result2 = await checkGlyphs(graph, [visibleText.id, hiddenFrame.id], {
    shapeTextNodes: async (_g, entries) =>
      entries.map(({ node, path: p }) => ({
        id: node.id,
        name: node.name,
        path: p,
        text: node.text,
        fontFamily: node.fontFamily || 'Inter',
        fontStyle: node.fontStyle || 'Regular',
        lines: makeShapedLinesForMissingChars(node.text, missingSet),
      })),
  })
  assert.equal(JSON.stringify(result), JSON.stringify(result2))
})

test('checkGlyphs reports MISSING_FONT and skips glyph checks for missing fonts (R1.5)', async () => {
  const graph = createDocumentGraph('test', 'light')
  const figma = new FigmaAPI(graph)
  const text = figma.createText()
  graph.getNode(text.id).text = '✕'

  const result = await checkGlyphs(graph, [text.id], {
    isFontMissing: () => true,
    shapeTextNodes: async () => {
      throw new Error('Should not shape text for a missing font')
    },
  })
  assert.equal(result.checked_nodes, 1)
  assert.equal(result.missing.length, 0)
  assert.equal(result.missing_fonts.length, 1)
  assert.equal(result.missing_fonts[0].code, 'MISSING_FONT')

  const warnings = missingGlyphsToExportWarnings(result)
  assert.equal(warnings[0].code, 'MISSING_FONT')
  const lintIssues = missingGlyphsToLintIssues(result)
  assert.equal(lintIssues[0].rule, 'missing-font')
})

test('spec62_check_glyphs validates ids/nodes exclusivity and NODE_NOT_FOUND (AC-69-08, AC-69-09)', async () => {
  const graph = createDocumentGraph('test', 'light')
  const figma = new FigmaAPI(graph)
  const t = figma.createText()
  graph.getNode(t.id).text = 'Hello'

  // Both present -> INVALID_PARAMS
  const both = await executeSpec62Command(figma, 'spec62_check_glyphs', { ids: [t.id], nodes: [{ id: t.id }] }, { graph })
  assert.equal(both.code, 'INVALID_PARAMS')

  // Neither present -> INVALID_PARAMS
  const neither = await executeSpec62Command(figma, 'spec62_check_glyphs', {}, { graph })
  assert.equal(neither.code, 'INVALID_PARAMS')

  // Empty array -> INVALID_PARAMS
  const emptyIds = await executeSpec62Command(figma, 'spec62_check_glyphs', { ids: [] }, { graph })
  assert.equal(emptyIds.code, 'INVALID_PARAMS')
  const emptyNodes = await executeSpec62Command(figma, 'spec62_check_glyphs', { nodes: [] }, { graph })
  assert.equal(emptyNodes.code, 'INVALID_PARAMS')

  // Unknown id -> NODE_NOT_FOUND, no missing array
  const unknown = await executeSpec62Command(figma, 'spec62_check_glyphs', { ids: [t.id, '999:999'] }, { graph })
  assert.equal(unknown.code, 'NODE_NOT_FOUND')
  assert.equal('missing' in unknown, false)
})

// --- R2: Vault-relative path write validation & atomic write ---

test('validateVaultRelativePathSyntax enforces traversal, format, and forbidden dir rules in order', () => {
  for (const bad of ['../outside.png', '/abs/x.png', 'a\\b.png', 'a\u0000.png', 'C:\\foo.png', '']) {
    const res = validateVaultRelativePathSyntax(bad, 'png')
    assert.equal(res.code, 'PATH_TRAVERSAL', `expected PATH_TRAVERSAL for ${JSON.stringify(bad)}`)
  }
  assert.equal(validateVaultRelativePathSyntax('exports/frame.jpg', 'png').code, 'PATH_FORMAT_MISMATCH')
  assert.equal(validateVaultRelativePathSyntax('exports/doc.png', 'pdf').code, 'PATH_FORMAT_MISMATCH')
  assert.equal(validateVaultRelativePathSyntax('.obsidian/a.png', 'png').code, 'PATH_OUTSIDE_EXPORT_ROOTS')
  assert.equal(validateVaultRelativePathSyntax('.Obsidian/x.png', 'png').code, 'PATH_OUTSIDE_EXPORT_ROOTS')
  assert.equal(validateVaultRelativePathSyntax('.OBSIDIAN/y.png', 'png').code, 'PATH_OUTSIDE_EXPORT_ROOTS')
  assert.equal(validateVaultRelativePathSyntax('.git/a.png', 'png').code, 'PATH_OUTSIDE_EXPORT_ROOTS')
  assert.equal(validateVaultRelativePathSyntax('.Git/z.png', 'png').code, 'PATH_OUTSIDE_EXPORT_ROOTS')
  assert.equal(validateVaultRelativePathSyntax('exports/frame.png', 'png').ok, true)
  assert.equal(validateVaultRelativePathSyntax('exports/frame.jpeg', 'jpg').ok, true)
})

test('writeVaultExportFileAtomic enforces exportRoots, symlinks, overwrite, and leaves no .tmp- files', () => {
  const vault = makeTempDir('spec69-vault-')
  const outside = makeTempDir('spec69-outside-')
  try {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

    // AC-69-12: Write succeeds and creates parent directories.
    const w1 = writeVaultExportFileAtomic(vault, 'exports/frame.png', pngBytes, { format: 'png' })
    assert.equal(w1.ok, true)
    assert.equal(w1.path, 'exports/frame.png')
    assert.equal(w1.bytes, pngBytes.length)
    assert.deepEqual(fs.readFileSync(path.join(vault, 'exports', 'frame.png')), pngBytes)

    // AC-69-13: Existing file without overwrite -> PATH_EXISTS.
    const w2 = writeVaultExportFileAtomic(vault, 'exports/frame.png', Buffer.from('other'), { format: 'png' })
    assert.equal(w2.code, 'PATH_EXISTS')
    assert.deepEqual(fs.readFileSync(path.join(vault, 'exports', 'frame.png')), pngBytes)

    // AC-69-14: overwrite: true succeeds with no leftover .tmp- files.
    const nextBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    const w3 = writeVaultExportFileAtomic(vault, 'exports/frame.png', nextBytes, { format: 'png', overwrite: true })
    assert.equal(w3.ok, true)
    assert.deepEqual(fs.readFileSync(path.join(vault, 'exports', 'frame.png')), nextBytes)
    assert.deepEqual(fs.readdirSync(path.join(vault, 'exports')).filter((f) => f.includes('.tmp-')), [])

    // AC-69-17: exportRoots restriction.
    const wOut = writeVaultExportFileAtomic(vault, 'notes/frame.png', pngBytes, {
      format: 'png',
      exportRoots: ['exports'],
    })
    assert.equal(wOut.code, 'PATH_OUTSIDE_EXPORT_ROOTS')

    // AC-69-18: File symlink pointing outside vault -> PATH_SYMLINK_REJECTED.
    const outsideFile = path.join(outside, 'secret.png')
    fs.writeFileSync(outsideFile, Buffer.from('keep'))
    fs.symlinkSync(outsideFile, path.join(vault, 'exports', 'link.png'))
    const wLink = writeVaultExportFileAtomic(vault, 'exports/link.png', pngBytes, {
      format: 'png',
      overwrite: true,
    })
    assert.equal(wLink.code, 'PATH_SYMLINK_REJECTED')
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'keep')

    // AC-69-19: Directory symlink inside vault -> PATH_SYMLINK_REJECTED.
    fs.mkdirSync(path.join(vault, 'real-dir'))
    fs.symlinkSync(path.join(vault, 'real-dir'), path.join(vault, 'exports', 'linkdir'))
    const wDirLink = writeVaultExportFileAtomic(vault, 'exports/linkdir/frame.png', pngBytes, { format: 'png' })
    assert.equal(wDirLink.code, 'PATH_SYMLINK_REJECTED')

    // B1 regression: case-insensitive forbidden top-level folders (.obsidian, .git) rejected on disk.
    for (const forbidden of ['.Obsidian/x.png', '.OBSIDIAN/y.png', '.Git/z.png']) {
      const res = writeVaultExportFileAtomic(vault, forbidden, pngBytes, { format: 'png' })
      assert.equal(res.code, 'PATH_OUTSIDE_EXPORT_ROOTS', `expected PATH_OUTSIDE_EXPORT_ROOTS for ${forbidden}`)
      assert.equal(fs.existsSync(path.join(vault, forbidden)), false)
    }

    // B3 regression: Spec 63 absolute-root resolveExportPath rejects case-variant forbidden segments, and writeExportFile is atomic.
    const realVault = fs.realpathSync(vault)
    for (const forbidden of ['.Obsidian/x.png', '.OBSIDIAN/y.png', '.Git/z.png']) {
      assert.throws(
        () => resolveExportPath(path.join(realVault, forbidden), [realVault], { format: 'PNG' }),
        (err) => err && err.code === 'PATH_OUTSIDE_EXPORT_ROOTS',
      )
    }
    const atomicTarget = path.join(realVault, 'exports', 'atomic-abs.png')
    writeExportFile(atomicTarget, pngBytes)
    assert.deepEqual(fs.readFileSync(atomicTarget), pngBytes)
    assert.deepEqual(fs.readdirSync(path.join(realVault, 'exports')).filter((f) => f.includes('.tmp-')), [])

    // AC-69-21: PATH_WRITE_UNAVAILABLE includes minimum plugin version.
    const unavail = pathWriteUnavailableError()
    assert.equal(unavail.code, 'PATH_WRITE_UNAVAILABLE')
    assert.match(unavail.message, /0\.6\.2-beta\.9/)
  } finally {
    removeTempDir(vault)
    removeTempDir(outside)
  }
})

// --- R3: Scale, maxEdge, scale_policy, UNKNOWN_FIELD ---

test('computeSpec69Scale matches exact worked example and edge cases (AC-69-23..28)', () => {
  // AC-69-23: 390x1600, maxEdge: 400, scale: 2, scale_policy: "fit"
  const fit = computeSpec69Scale(390, 1600, 2, 400, 'fit')
  assert.equal(fit.ok, true)
  assert.equal(fit.scaled, true)
  assert.equal(fit.actualScale, 0.25)
  assert.deepEqual(fit.originalSize, { w: 390, h: 1600 })
  assert.deepEqual(fit.outputSize, { w: 97, h: 400 })

  // AC-69-24: scale_policy: "error" -> MAX_EDGE_EXCEEDED with details
  const err = computeSpec69Scale(390, 1600, 2, 400, 'error')
  assert.equal(err.ok, false)
  assert.equal(err.code, 'MAX_EDGE_EXCEEDED')
  assert.deepEqual(err.details, { requested: { w: 780, h: 3200 }, maxEdge: 400 })

  // AC-69-25: scale: 0.5, no maxEdge
  const half = computeSpec69Scale(390, 1600, 0.5, undefined, 'fit')
  assert.equal(half.scaled, false)
  assert.equal(half.actualScale, 0.5)
  assert.deepEqual(half.outputSize, { w: 195, h: 800 })

  // AC-69-26: exact fit
  const exact = computeSpec69Scale(390, 1600, 1, 1600, 'fit')
  assert.equal(exact.scaled, false)
  assert.equal(exact.actualScale, 1)

  // AC-69-28: invalid values -> INVALID_VALUE
  assert.equal(computeSpec69Scale(100, 100, 0, undefined, 'fit').code, 'INVALID_VALUE')
  assert.equal(computeSpec69Scale(100, 100, 4.5, undefined, 'fit').code, 'INVALID_VALUE')
  assert.equal(computeSpec69Scale(100, 100, 1, 0, 'fit').code, 'INVALID_VALUE')
  assert.equal(computeSpec69Scale(100, 100, 1, 1.5, 'fit').code, 'INVALID_VALUE')
  assert.equal(computeSpec69Scale(100, 100, 1, 400, 'shrink').code, 'INVALID_VALUE')
  assert.equal(validateOnMissingGlyph('strict').code, 'INVALID_VALUE')

  // AC-69-29: max_edge -> UNKNOWN_FIELD
  assert.equal(findUnknownExportImageField({ max_edge: 400 }), 'max_edge')
  assert.equal(findUnknownExportImageField({ maxEdge: 400, scale_policy: 'fit', on_missing_glyph: 'warn' }), null)
})

// --- R4: export_pdf inline 512 KiB guard ---

test('checkPdfInlineLimit enforces exact 524288 byte boundary (AC-69-31, AC-69-33, AC-69-34)', () => {
  assert.equal(INLINE_PDF_MAX_BYTES, 524288)
  assert.equal(checkPdfInlineLimit(524288), null)
  const over = checkPdfInlineLimit(524289)
  assert.ok(over)
  assert.equal(over.ok, false)
  assert.equal(over.code, 'RESULT_TOO_LARGE')
  assert.equal(over.bytes, 524289)
  assert.equal(over.limit_bytes, 524288)
  assert.deepEqual(over.hint, { param: 'path', example: 'exports/<name>.pdf' })
  assert.equal('base64' in over, false)

  const qa = checkPdfInlineLimit(912345)
  assert.equal(qa.bytes, 912345)
  assert.equal(qa.limit_bytes, 524288)
})

// --- Live HTTP coreOutput preserves Spec 69 metadata ---

test('coreOutput preserves scaled, actualScale, originalSize, outputSize, and warnings array', () => {
  const meta = {
    scaled: true,
    actualScale: 0.25,
    originalSize: { w: 390, h: 1600 },
    outputSize: { w: 97, h: 400 },
    warnings: [],
  }
  const out = coreOutput({
    content: [
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'text', text: JSON.stringify(meta) },
    ],
  })
  assert.equal(out.scaled, true)
  assert.equal(out.actualScale, 0.25)
  assert.deepEqual(out.originalSize, { w: 390, h: 1600 })
  assert.deepEqual(out.outputSize, { w: 97, h: 400 })
  assert.deepEqual(out.warnings, [])
})
