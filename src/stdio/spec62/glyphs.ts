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
