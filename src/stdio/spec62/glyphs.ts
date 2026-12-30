// Spec 62 Item 1: Missing-glyph warnings and lint issue helper reusing `@open-pencil/core/text`'s
// `missingGlyphOccurrences`.
import {
  missingGlyphOccurrences,
  type ObservedShapedLine,
} from '@open-pencil/core/text'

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
