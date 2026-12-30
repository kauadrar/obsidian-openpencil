// Spec 62 Item 4: XPath selector diagnostics, truncation reporting, and error codes for `query_nodes`.

export const XPATH_LAYER_TYPES = [
  'FRAME',
  'RECTANGLE',
  'ROUNDED_RECTANGLE',
  'ELLIPSE',
  'TEXT',
  'LINE',
  'STAR',
  'POLYGON',
  'VECTOR',
  'BOOLEAN_OPERATION',
  'GROUP',
  'SECTION',
  'COMPONENT',
  'COMPONENT_SET',
  'INSTANCE',
  'SLOT',
  'CONNECTOR',
  'SHAPE_WITH_TEXT',
  'STICKY',
  'SLIDE',
  'SLIDE_ROW',
  'SLIDE_GRID',
] as const

export const XPATH_QUERYABLE_ATTRS = [
  'id',
  'name',
  'width',
  'height',
  'x',
  'y',
  'visible',
  'opacity',
  'cornerRadius',
  'fontSize',
  'fontFamily',
  'fontWeight',
  'textDirection',
  'layoutMode',
  'layoutDirection',
  'itemSpacing',
  'paddingTop',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'strokeWeight',
  'rotation',
  'skew',
  'locked',
  'blendMode',
  'text',
  'lineHeight',
  'letterSpacing',
] as const

const LAYER_TYPE_SET = new Set<string>(XPATH_LAYER_TYPES)
const ATTR_SET = new Set<string>(XPATH_QUERYABLE_ATTRS)
const XPATH_AXES = new Set([
  'ancestor',
  'ancestor-or-self',
  'attribute',
  'child',
  'descendant',
  'descendant-or-self',
  'following',
  'following-sibling',
  'namespace',
  'parent',
  'preceding',
  'preceding-sibling',
  'self',
])
const XPATH_FUNCTIONS = new Set([
  'not',
  'contains',
  'starts-with',
  'ends-with',
  'string-length',
  'normalize-space',
  'translate',
  'concat',
  'substring',
  'text',
  'name',
  'position',
  'last',
  'count',
  'true',
  'false',
  'boolean',
  'number',
  'string',
  'and',
  'or',
  'div',
  'mod',
  'node',
])

export interface QueryWarning {
  code:
    | 'XPATH_ELEMENT_CASE'
    | 'XPATH_ATTRIBUTE_NEEDS_AT'
    | 'XPATH_UNKNOWN_ATTRIBUTE'
    | 'XPATH_UNKNOWN_ELEMENT'
  message: string
  hint: string
}

/**
 * Strips quoted string literals so diagnostics never flag text inside `'...'` or `"..."`.
 */
function stripStringLiterals(selector: string): string {
  return selector.replace(/'[^']*'|"[^"]*"/g, "''")
}

/**
 * Builds a suggested corrected selector for common lowercase / missing-`@` mistakes.
 */
function suggestCorrectedSelector(selector: string): string {
  let suggested = selector.trim()
  // Prefix bare element name with // if it looks like a CSS selector
  const bareMatch = /^([a-zA-Z][a-zA-Z0-9_-]*)(\[|$)/.exec(suggested)
  if (bareMatch && LAYER_TYPE_SET.has(bareMatch[1].toUpperCase())) {
    suggested = `//${bareMatch[1].toUpperCase()}${suggested.slice(bareMatch[1].length)}`
  }
  // Fix lowercase element steps after / or //
  suggested = suggested.replace(/(\/+)([a-z][a-zA-Z0-9_]*)\b/g, (full, slashes: string, name: string) => {
    const upper = name.toUpperCase()
    return LAYER_TYPE_SET.has(upper) ? `${slashes}${upper}` : full
  })
  // Fix bare queryable attributes inside [...] predicates
  suggested = suggested.replace(/\[([^\]]+)\]/g, (_full, body: string) => {
    const fixed = body.replace(/(?<![@a-zA-Z0-9_-])([a-zA-Z][a-zA-Z0-9_]*)\b/g, (tok: string) => {
      if (ATTR_SET.has(tok) && !XPATH_FUNCTIONS.has(tok)) return `@${tok}`
      return tok
    })
    const spaced = fixed.replace(/(@[a-zA-Z0-9_]+)\s*([<>!=]+)\s*/g, '$1 $2 ')
    return `[${spaced}]`
  })
  return suggested
}

/**
 * Diagnoses common XPath selector mistakes against the known layer types and queryable attributes.
 * Pure string analysis: zero graph scan overhead.
 */
export function diagnoseXPathSelector(selector: string): QueryWarning[] {
  const warnings: QueryWarning[] = []
  const cleaned = stripStringLiterals(selector)
  const seen = new Set<string>()
  const add = (w: QueryWarning) => {
    const key = `${w.code}:${w.message}`
    if (seen.has(key)) return
    seen.add(key)
    warnings.push(w)
  }

  const corrected = suggestCorrectedSelector(selector)

  // 1. Check element names (leading bare token or after / or //).
  const elementMatches = cleaned.matchAll(/(?:^|\/+)([a-zA-Z][a-zA-Z0-9_-]*)(?!\s*\(|::)/g)
  for (const match of elementMatches) {
    const token = match[1]
    if (token === '*' || XPATH_AXES.has(token) || XPATH_FUNCTIONS.has(token)) continue
    if (LAYER_TYPE_SET.has(token)) continue
    const upper = token.toUpperCase()
    if (LAYER_TYPE_SET.has(upper)) {
      add({
        code: 'XPATH_ELEMENT_CASE',
        message: `Element '${token}' does not match any node type (XPath element names are uppercase).`,
        hint: `Element names are uppercase: use ${upper} (e.g. ${corrected}).`,
      })
    } else if (token.length > 1) {
      add({
        code: 'XPATH_UNKNOWN_ELEMENT',
        message: `'${token}' is not a node type.`,
        hint: `'${token}' is not a node type. Node types: ${XPATH_LAYER_TYPES.slice(0, 8).join(', ')}, ...`,
      })
    }
  }

  // 2. Check predicates [...] for bare queryable attributes missing @.
  const predicates = cleaned.matchAll(/\[([^\]]+)\]/g)
  for (const pred of predicates) {
    const body = pred[1]
    const bareTokens = body.matchAll(/(?<![@a-zA-Z0-9_$-])([a-zA-Z][a-zA-Z0-9_]*)\b(?!\s*\(|::)/g)
    for (const tokMatch of bareTokens) {
      const tok = tokMatch[1]
      if (XPATH_FUNCTIONS.has(tok) || XPATH_AXES.has(tok)) continue
      if (ATTR_SET.has(tok)) {
        add({
          code: 'XPATH_ATTRIBUTE_NEEDS_AT',
          message: `Bare '${tok}' inside [...] checks a child element, not an attribute.`,
          hint: `Attributes need @: write [@${tok} ...] (e.g. ${corrected}).`,
        })
      }
    }
  }

  // 3. Check @attr names against QUERYABLE_ATTRS.
  const attrMatches = cleaned.matchAll(/@([a-zA-Z][a-zA-Z0-9_]*)/g)
  for (const match of attrMatches) {
    const attr = match[1]
    if (!ATTR_SET.has(attr)) {
      add({
        code: 'XPATH_UNKNOWN_ATTRIBUTE',
        message: `Unknown attribute '@${attr}'.`,
        hint: `Unknown attribute '${attr}'. Queryable: ${XPATH_QUERYABLE_ATTRS.slice(0, 12).join(', ')}, ...`,
      })
    }
  }

  return warnings
}

export interface EnhancedQueryNodesResult {
  count: number
  nodes: Array<{ id: string; name: string; type: string; text?: string }>
  limit: number
  truncated?: true
  warnings?: QueryWarning[]
}

/**
 * Wraps a `query_nodes` result with `limit`, `truncated: true` when capped, and selector diagnostic
 * `warnings` when non-empty.
 */
export function enhanceQueryResult(
  selector: string,
  result: { count: number; nodes: Array<{ id: string; name: string; type: string; text?: string }> },
  limit = 1000,
): EnhancedQueryNodesResult {
  const out: EnhancedQueryNodesResult = {
    count: result.count,
    nodes: result.nodes,
    limit,
  }
  if (result.count >= limit) out.truncated = true
  const warnings = diagnoseXPathSelector(selector)
  if (warnings.length > 0 && (result.count === 0 || warnings.some((w) => w.code === 'XPATH_UNKNOWN_ATTRIBUTE'))) {
    out.warnings = warnings
  }
  return out
}

export function enhanceQueryError(
  result: { error: string },
  selector?: string,
): { error: string; code: 'XPATH_SYNTAX_ERROR'; hint: string; warnings?: QueryWarning[] } {
  const trimmed = (selector ?? '').trim()
  const warnings = trimmed ? diagnoseXPathSelector(trimmed) : []
  let hint =
    'Check XPath syntax: use //TYPE[@attr="value"] with uppercase layer types (e.g. FRAME, TEXT), @ before attributes, and balanced brackets/quotes.'
  if (warnings.length > 0) {
    hint = `${warnings[0].hint} ${hint}`
  } else if (/XPST0003/i.test(result.error)) {
    hint = `XPath syntax error (XPST0003). ${hint}`
  }
  return {
    ...result,
    code: 'XPATH_SYNTAX_ERROR',
    hint,
    ...(warnings.length > 0 ? { warnings } : {}),
  }
}
