// Spec 62 Item 1: Missing-glyph warnings and lint issue helper reusing `@open-pencil/core/text`'s
// `missingGlyphOccurrences`.
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { headlessRenderer } from '@open-pencil/core/io/formats/raster'
import {
  fontManager,
  missingGlyphOccurrences,
  type ObservedShapedLine,
} from '@open-pencil/core/text'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'

export interface GlyphWarning {
  code: 'MISSING_GLYPH'
  node_id: string
  node_name: string
  path: string
  characters: string[]
  codepoints: string[]
  font_family: string
  font_style: string
  message: string
}

export interface MissingGlyphLintIssue {
  ruleId: 'missing-glyph'
  code: 'MISSING_GLYPH'
  severity: 'error'
  category: 'accessibility'
  nodeId: string
  nodeName: string
  path: string
  message: string
}

export interface ShapedTextNodeInput {
  id: string
  name: string
  path?: string
  text: string
  fontFamily: string
  fontStyle: string
  lines: readonly ObservedShapedLine[]
  sourceOffsets?: readonly number[]
  /** Optional fallback coverage check. Returns true when a fallback font covers the character. */
  isCoveredByFallback?: (character: string, utf16Start: number) => boolean
}

function formatCodepoint(character: string): string {
  const cp = character.codePointAt(0)
  if (cp === undefined) return 'U+0000'
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`
}

const NON_PRINTABLE_GLYPH_RE = /^[\s\p{M}\p{Cf}\p{Cc}]+$/u

/**
 * Inspects shaped lines for a single text node using core's `missingGlyphOccurrences`.
 * Whitespace, combining marks, ZWJ/format characters, and characters covered by fallback fonts
 * do not produce warnings.
 */
export function collectMissingGlyphWarning(input: ShapedTextNodeInput): GlyphWarning | null {
  const rawOccurrences = missingGlyphOccurrences(input.text, input.lines, input.sourceOffsets)
  if (rawOccurrences.length === 0) return null

  const filtered = input.isCoveredByFallback
    ? rawOccurrences.filter((occ) => !input.isCoveredByFallback!(occ.character, occ.utf16Start))
    : rawOccurrences
  if (filtered.length === 0) return null

  const characters: string[] = []
  const seen = new Set<string>()
  for (const { character } of filtered) {
    if (NON_PRINTABLE_GLYPH_RE.test(character) || seen.has(character)) continue
    seen.add(character)
    characters.push(character)
  }
  if (characters.length === 0) return null

  const codepoints = characters.map(formatCodepoint)
  const joined = codepoints.join(', ')
  const plural = codepoints.length > 1
  return {
    code: 'MISSING_GLYPH',
    node_id: input.id,
    node_name: input.name,
    path: input.path ?? input.name,
    characters,
    codepoints,
    font_family: input.fontFamily,
    font_style: input.fontStyle,
    message: plural
      ? `Glyphs ${joined} are not in ${input.fontFamily} ${input.fontStyle} or its fallbacks; they render blank.`
      : `Glyph ${joined} is not in ${input.fontFamily} ${input.fontStyle} or its fallbacks; it renders blank.`,
  }
}

/**
 * Checks a list of shaped text nodes, optionally restricted to an explicit `ids` scope.
 */
export function checkMissingGlyphs(
  nodes: readonly ShapedTextNodeInput[],
  ids?: readonly string[],
): GlyphWarning[] {
  const scope = ids && ids.length > 0 ? new Set(ids) : null
  const warnings: GlyphWarning[] = []
  for (const node of nodes) {
    if (scope && !scope.has(node.id)) continue
    const warning = collectMissingGlyphWarning(node)
    if (warning) warnings.push(warning)
  }
  return warnings
}

/**
 * Converts `GlyphWarning[]` into `missing-glyph` lint issues with severity `error`.
 * Export warnings and lint issues therefore always report the exact same node set.
 */
export function lintMissingGlyphIssues(warnings: readonly GlyphWarning[]): MissingGlyphLintIssue[] {
  return warnings.map((w) => ({
    ruleId: 'missing-glyph',
    code: 'MISSING_GLYPH',
    severity: 'error',
    category: 'accessibility',
    nodeId: w.node_id,
    nodeName: w.node_name,
    path: w.path,
    message: w.message,
  }))
}

/**
 * Attaches `warnings` to an `export_image` result only when non-empty, leaving clean exports
 * byte-identical.
 */
export function withExportGlyphWarnings<T extends Record<string, unknown>>(
  result: T,
  warnings: readonly GlyphWarning[],
): T & { warnings?: GlyphWarning[] } {
  if (warnings.length === 0) return result
  return { ...result, warnings: [...warnings] }
}

interface ScopedTextEntry {
  node: SceneNode
  path: string
}

function collectScopedTextNodes(graph: SceneGraph, ids: readonly string[]): ScopedTextEntry[] {
  const entries: ScopedTextEntry[] = []
  const visited = new Set<string>()
  const stack: Array<{ id: string; parentPath: string }> = []
  for (let i = ids.length - 1; i >= 0; i--) {
    stack.push({ id: ids[i], parentPath: '' })
  }
  while (stack.length > 0) {
    const { id, parentPath } = stack.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = graph.getNode(id)
    if (!node || node.visible === false) continue
    const path = parentPath ? `${parentPath} / ${node.name}` : node.name
    if (node.type === 'TEXT' && typeof node.text === 'string' && node.text.length > 0) {
      entries.push({ node, path })
    }
    const children = node.childIds ?? []
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ id: children[i], parentPath: path })
    }
  }
  return entries
}

export interface GraphGlyphIssue {
  check: 'glyph'
  severity: 'error' | 'warning' | 'info'
  nodeId: string
  nodeName: string
  path: string
  message: string
}

export interface GraphGlyphCheckResult {
  status: 'pass' | 'fail'
  issues: GraphGlyphIssue[]
}

export interface CreateGraphGlyphCheckerOptions {
  /** Optional shaper override (used by tests or custom environments without CanvasKit). */
  shapeTextNodes?: (graph: SceneGraph, entries: readonly ScopedTextEntry[]) => Promise<ShapedTextNodeInput[]>
}

/**
 * Builds a Spec 63-compatible `glyphChecker` backed by Spec 62's `checkMissingGlyphs` and
 * `lintMissingGlyphIssues` (reusing `@open-pencil/core`'s CanvasKit shaping + `missingGlyphOccurrences`).
 */
export function createGraphGlyphChecker(
  options: CreateGraphGlyphCheckerOptions = {},
): (graph: unknown, ids: readonly string[]) => Promise<GraphGlyphCheckResult> {
  return async (rawGraph, ids) => {
    const graph = rawGraph as SceneGraph
    const entries = collectScopedTextNodes(graph, ids)
    if (entries.length === 0) {
      return { status: 'pass', issues: [] }
    }

    let shapedInputs: ShapedTextNodeInput[]
    if (options.shapeTextNodes) {
      shapedInputs = await options.shapeTextNodes(graph, entries)
    } else {
      type ParagraphLike = { layout(width: number): void; getShapedLines(): unknown; delete(): void }
      type RendererLike = {
        prepareForExport: (g: SceneGraph, pageId: string, nodeIds: string[]) => Promise<void>
        buildParagraph?: (node: SceneNode, maxWidth?: number) => ParagraphLike | null
        getFontProvider?: () => unknown
      }
      let renderer: RendererLike
      try {
        renderer = (await headlessRenderer()) as unknown as RendererLike
        const page = graph.getPages()[0]
        if (page) {
          await renderer.prepareForExport(graph, page.id, [...ids])
        }
      } catch (err) {
        return {
          status: 'fail',
          issues: [
            {
              check: 'glyph',
              severity: 'error',
              nodeId: ids[0] ?? '',
              nodeName: '',
              path: '',
              message: `GLYPH_CHECK_FONT_LOAD_ERROR: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        }
      }

      const [cjkFallbacks, arabicFallbacks] = await Promise.all([
        fontManager.ensureCJKFallback().catch(() => [] as string[]),
        fontManager.ensureArabicFallback().catch(() => [] as string[]),
      ])
      const fallbackFamilies = [...cjkFallbacks, ...arabicFallbacks]
      const ck = typeof renderer.buildParagraph === 'function' ? null : await getCanvasKit()
      const provider = ck ? ((renderer.getFontProvider?.() as ReturnType<typeof fontManager.acquireProvider>) ?? fontManager.acquireProvider(ck)) : null
      const releaseProvider = Boolean(ck && provider && !renderer.getFontProvider?.())
      try {
        shapedInputs = entries.map(({ node, path }) => {
          const family = node.fontFamily || 'Inter'
          const style = node.fontStyle || 'Regular'
          const layoutWidth =
            typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0
              ? node.width
              : 10000
          if (typeof renderer.buildParagraph === 'function') {
            const para = renderer.buildParagraph(node, layoutWidth)
            if (para) {
              try {
                para.layout(layoutWidth)
                const lines = para.getShapedLines() as unknown as ObservedShapedLine[]
                return { id: node.id, name: node.name, path, text: node.text, fontFamily: family, fontStyle: style, lines }
              } finally {
                para.delete()
              }
            }
          }
          if (!ck || !provider) {
            return { id: node.id, name: node.name, path, text: node.text, fontFamily: family, fontStyle: style, lines: [] }
          }
          const fontFamilies = [family, ...fallbackFamilies.filter((f) => f && f !== family)]
          const fontSize = typeof node.fontSize === 'number' && node.fontSize > 0 ? node.fontSize : 14
          const paraStyle = new ck.ParagraphStyle({
            textStyle: {
              fontFamilies,
              fontSize,
              fontStyle: {
                weight: { value: node.fontWeight ?? 400 },
                slant: node.italic ? ck.FontSlant.Italic : ck.FontSlant.Upright,
              },
            },
          })
          const builder = ck.ParagraphBuilder.MakeFromFontProvider(paraStyle, provider)
          let paragraph: ReturnType<typeof builder.build> | null = null
          try {
            builder.addText(node.text)
            paragraph = builder.build()
            paragraph.layout(layoutWidth)
            const lines = paragraph.getShapedLines() as unknown as ObservedShapedLine[]
            return { id: node.id, name: node.name, path, text: node.text, fontFamily: family, fontStyle: style, lines }
          } finally {
            paragraph?.delete()
            builder.delete()
          }
        })
      } finally {
        if (releaseProvider && provider) fontManager.releaseProvider(provider)
      }
    }

    const warnings = checkMissingGlyphs(shapedInputs)
    const lintIssues = lintMissingGlyphIssues(warnings)
    const issues: GraphGlyphIssue[] = lintIssues.map((issue) => ({
      check: 'glyph',
      severity: issue.severity,
      nodeId: issue.nodeId,
      nodeName: issue.nodeName,
      path: issue.path,
      message: issue.message,
    }))
    return {
      status: issues.length > 0 ? 'fail' : 'pass',
      issues,
    }
  }
}

// --- Spec 69 R1: Single shared deterministic glyph checker ---

/** Exact exempt code point set from Spec 69 R1. */
export function isExemptGlyphCodePoint(cp: number): boolean {
  return (
    cp === 0x0009 ||
    cp === 0x000a ||
    cp === 0x000d ||
    cp === 0x0020 ||
    cp === 0x00a0 ||
    (cp >= 0x200b && cp <= 0x200d) ||
    cp === 0x2060 ||
    cp === 0xfeff ||
    (cp >= 0xfe00 && cp <= 0xfe0f)
  )
}

/** One missing glyph item per node and code point (Spec 69 R1). */
export interface MissingGlyphItem {
  node_id: string
  char: string
  codepoint: string
  font: string
  count: number
  first_index: number
}

/** Missing font report (Spec 69 R1.5). */
export interface MissingFontItem {
  node_id: string
  font: string
  code: 'MISSING_FONT'
  message: string
}

export interface CheckGlyphsResult {
  checked_nodes: number
  missing: MissingGlyphItem[]
  missing_fonts: MissingFontItem[]
}

export interface CheckGlyphsOptions {
  /** Optional shaper override for deterministic unit tests without CanvasKit. */
  shapeTextNodes?: (graph: SceneGraph, entries: readonly ScopedTextEntry[]) => Promise<ShapedTextNodeInput[]>
  /** Optional missing-font check override for tests. */
  isFontMissing?: (family: string, style: string, node: SceneNode) => boolean
}

function formatGlyphCodepoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`
}

/**
 * Counts occurrences and first UTF-16 offset of each code point in `missingChars` within `text`.
 * Items are sorted by `first_index`.
 */
export function buildNodeMissingGlyphItems(
  nodeId: string,
  font: string,
  text: string,
  missingChars: ReadonlySet<string>,
): MissingGlyphItem[] {
  if (!text || missingChars.size === 0) return []
  const stats = new Map<number, { char: string; count: number; first_index: number }>()
  let utf16Index = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined && missingChars.has(ch) && !isExemptGlyphCodePoint(cp)) {
      const existing = stats.get(cp)
      if (existing) {
        existing.count += 1
      } else {
        stats.set(cp, { char: ch, count: 1, first_index: utf16Index })
      }
    }
    utf16Index += ch.length
  }
  return [...stats.entries()]
    .map(([cp, info]) => ({
      node_id: nodeId,
      char: info.char,
      codepoint: formatGlyphCodepoint(cp),
      font,
      count: info.count,
      first_index: info.first_index,
    }))
    .sort((a, b) => a.first_index - b.first_index)
}

/**
 * Shared deterministic glyph checker used by ALL FOUR tools (Spec 69 R1):
 * `export_image`, `lint`, `spec62_check_glyphs`, and `verify_screens`.
 *
 * Uses the export renderer's own font fallback chain via `headlessRenderer()` + `fontManager`
 * and `@open-pencil/core/text`'s `missingGlyphOccurrences`.
 */
export async function checkGlyphs(
  graph: SceneGraph,
  ids?: readonly string[],
  options: CheckGlyphsOptions = {},
): Promise<CheckGlyphsResult> {
  const scopeIds =
    ids && ids.length > 0
      ? [...ids]
      : (graph.getPages()[0]?.childIds ?? [])
  const entries = collectScopedTextNodes(graph, scopeIds)
  if (entries.length === 0) {
    return { checked_nodes: 0, missing: [], missing_fonts: [] }
  }

  const missing: MissingGlyphItem[] = []
  const missing_fonts: MissingFontItem[] = []
  const checkableEntries: ScopedTextEntry[] = []

  if (options.shapeTextNodes) {
    for (const entry of entries) {
      const family = entry.node.fontFamily || 'Inter'
      const style = entry.node.fontStyle || 'Regular'
      if (options.isFontMissing?.(family, style, entry.node)) {
        missing_fonts.push({
          node_id: entry.node.id,
          font: family,
          code: 'MISSING_FONT',
          message: `Font "${family}" is not installed; glyphs were not checked.`,
        })
        continue
      }
      checkableEntries.push(entry)
    }

    if (checkableEntries.length > 0) {
      const shapedInputs = await options.shapeTextNodes(graph, checkableEntries)
      for (const shaped of shapedInputs) {
        const occs = missingGlyphOccurrences(shaped.text, shaped.lines, shaped.sourceOffsets)
        const filtered = shaped.isCoveredByFallback
          ? occs.filter((occ) => !shaped.isCoveredByFallback!(occ.character, occ.utf16Start))
          : occs
        const missingChars = new Set<string>()
        for (const occ of filtered) {
          const cp = occ.character.codePointAt(0)
          if (cp === undefined || isExemptGlyphCodePoint(cp)) continue
          missingChars.add(occ.character)
        }
        missing.push(...buildNodeMissingGlyphItems(shaped.id, shaped.fontFamily || 'Inter', shaped.text, missingChars))
      }
    }

    return { checked_nodes: entries.length, missing, missing_fonts }
  }

  // Real CanvasKit shaping path using the export renderer's own fallback chain.
  type ParagraphLike = { layout(width: number): void; getShapedLines(): unknown; delete(): void }
  type RendererLike = {
    prepareForExport: (g: SceneGraph, pageId: string, nodeIds: string[]) => Promise<void>
    buildParagraph?: (node: SceneNode, maxWidth?: number) => ParagraphLike | null
    getFontProvider?: () => unknown
  }

  const renderer = (await headlessRenderer()) as unknown as RendererLike
  const page = graph.getPages()[0]
  if (page) {
    await renderer.prepareForExport(graph, page.id, scopeIds)
  }

  // Check missing fonts after renderer preparation so installed/bundled fonts are loaded first.
  for (const entry of entries) {
    const family = entry.node.fontFamily || 'Inter'
    const style = entry.node.fontStyle || 'Regular'
    const fontMissing = options.isFontMissing
      ? options.isFontMissing(family, style, entry.node)
      : fontManager.isFaceMissing(family, style) && !fontManager.isLoaded(family)
    if (fontMissing) {
      missing_fonts.push({
        node_id: entry.node.id,
        font: family,
        code: 'MISSING_FONT',
        message: `Font "${family}" is not installed; glyphs were not checked.`,
      })
      continue
    }
    checkableEntries.push(entry)
  }

  if (checkableEntries.length === 0) {
    return { checked_nodes: entries.length, missing, missing_fonts }
  }

  const [cjkFallbacks, arabicFallbacks] = await Promise.all([
    fontManager.ensureCJKFallback().catch(() => [] as string[]),
    fontManager.ensureArabicFallback().catch(() => [] as string[]),
  ])
  const fallbackFamilies = [...cjkFallbacks, ...arabicFallbacks]
  const ck = typeof renderer.buildParagraph === 'function' ? null : await getCanvasKit()
  const provider = ck
    ? ((renderer.getFontProvider?.() as ReturnType<typeof fontManager.acquireProvider>) ?? fontManager.acquireProvider(ck))
    : null
  const releaseProvider = Boolean(ck && provider && !renderer.getFontProvider?.())

  try {
    for (const { node } of checkableEntries) {
      const family = node.fontFamily || 'Inter'
      const layoutWidth =
        typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0
          ? node.width
          : 10000
      let lines: readonly ObservedShapedLine[] = []

      if (typeof renderer.buildParagraph === 'function') {
        const para = renderer.buildParagraph(node, layoutWidth)
        if (para) {
          try {
            para.layout(layoutWidth)
            lines = para.getShapedLines() as unknown as ObservedShapedLine[]
          } finally {
            para.delete()
          }
        }
      } else if (ck && provider) {
        const fontFamilies = [family, ...fallbackFamilies.filter((f) => f && f !== family)]
        const fontSize = typeof node.fontSize === 'number' && node.fontSize > 0 ? node.fontSize : 14
        const paraStyle = new ck.ParagraphStyle({
          textStyle: {
            fontFamilies,
            fontSize,
            fontStyle: {
              weight: { value: node.fontWeight ?? 400 },
              slant: node.italic ? ck.FontSlant.Italic : ck.FontSlant.Upright,
            },
          },
        })
        const builder = ck.ParagraphBuilder.MakeFromFontProvider(paraStyle, provider)
        let paragraph: ReturnType<typeof builder.build> | null = null
        try {
          builder.addText(node.text)
          paragraph = builder.build()
          paragraph.layout(layoutWidth)
          lines = paragraph.getShapedLines() as unknown as ObservedShapedLine[]
        } finally {
          paragraph?.delete()
          builder.delete()
        }
      }

      const occs = missingGlyphOccurrences(node.text, lines)
      const missingChars = new Set<string>()
      for (const occ of occs) {
        const cp = occ.character.codePointAt(0)
        if (cp === undefined || isExemptGlyphCodePoint(cp)) continue
        missingChars.add(occ.character)
      }
      missing.push(...buildNodeMissingGlyphItems(node.id, family, node.text, missingChars))
    }
  } finally {
    if (releaseProvider && provider) fontManager.releaseProvider(provider)
  }

  return { checked_nodes: entries.length, missing, missing_fonts }
}

/** Formats `checkGlyphs` output as Spec 69 R1.3 `export_image` warnings. */
export function missingGlyphsToExportWarnings(
  result: CheckGlyphsResult,
): Array<
  | { code: 'MISSING_GLYPH'; node_id: string; char: string; codepoint: string; count: number }
  | { code: 'MISSING_FONT'; node_id: string; font: string; message: string }
> {
  const out: Array<
    | { code: 'MISSING_GLYPH'; node_id: string; char: string; codepoint: string; count: number }
    | { code: 'MISSING_FONT'; node_id: string; font: string; message: string }
  > = []
  for (const item of result.missing) {
    out.push({
      code: 'MISSING_GLYPH',
      node_id: item.node_id,
      char: item.char,
      codepoint: item.codepoint,
      count: item.count,
    })
  }
  for (const fontItem of result.missing_fonts) {
    out.push({
      code: 'MISSING_FONT',
      node_id: fontItem.node_id,
      font: fontItem.font,
      message: fontItem.message,
    })
  }
  return out
}

/** Formats `checkGlyphs` output as Spec 69 R1.2 `lint` issues. */
export function missingGlyphsToLintIssues(result: CheckGlyphsResult): Array<Record<string, unknown>> {
  const issues: Array<Record<string, unknown>> = []
  for (const item of result.missing) {
    issues.push({
      rule: 'missing-glyph',
      severity: 'error',
      node_id: item.node_id,
      char: item.char,
      codepoint: item.codepoint,
      message: `Font "${item.font}" has no glyph for ${item.codepoint} "${item.char}"`,
    })
  }
  for (const fontItem of result.missing_fonts) {
    issues.push({
      rule: 'missing-font',
      severity: 'error',
      node_id: fontItem.node_id,
      font: fontItem.font,
      message: fontItem.message,
    })
  }
  return issues
}

/** Formats `checkGlyphs` output as Spec 69 R1.1 `spec62_check_glyphs` response. */
export function missingGlyphsToSpec62Response(result: CheckGlyphsResult): {
  ok: true
  checked_nodes: number
  missing_count: number
  missing: MissingGlyphItem[]
} {
  return {
    ok: true,
    checked_nodes: result.checked_nodes,
    missing_count: result.missing.length,
    missing: result.missing,
  }
}
