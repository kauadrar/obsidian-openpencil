// Spec 62 Item 3 & Spec 68 R1/R2: Unified atomic `batch_update` supporting fills (with hex
// normalization), strokes, stroke_weight, clips_content/clipsContent, effects, font (optional
// family/style/size/weight), text (with auto-resize bounds recompute), and corner_radii.
import { safeRecomputeTextBounds } from './text-bounds.ts'

export interface CornerRadiiInput {
  top_left?: number
  top_right?: number
  bottom_right?: number
  bottom_left?: number
}

export interface FontInput {
  family?: string
  style?: string
  size?: number
  weight?: number
}

export interface SolidColor {
  r: number
  g: number
  b: number
  a: number
}

export interface SolidPaint {
  type: 'SOLID'
  visible: true
  opacity: 1
  blendMode: 'NORMAL'
  color: SolidColor
}

export interface ExtendedBatchProps {
  spacing?: number
  padding?: number
  padding_horizontal?: number
  padding_vertical?: number
  align?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN'
  counter_align?: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH'
  sizing_horizontal?: 'FIXED' | 'HUG' | 'FILL'
  sizing_vertical?: 'FIXED' | 'HUG' | 'FILL'
  grow?: number
  name?: string
  visible?: boolean
  corner_radius?: number
  corner_radii?: CornerRadiiInput
  opacity?: number
  auto_resize?: 'NONE' | 'WIDTH_AND_HEIGHT' | 'HEIGHT' | 'TRUNCATE'
  direction?: 'HORIZONTAL' | 'VERTICAL'
  fills?: unknown
  strokes?: unknown[]
  stroke_weight?: number
  clips_content?: boolean
  clipsContent?: boolean
  effects?: unknown[]
  font?: FontInput
  text?: string
}

export interface ExtendedBatchOp {
  id: string
  props: ExtendedBatchProps
}

export interface ExtendedBatchOptions {
  readOnlyPlatform?: boolean
}

export interface BatchOpError {
  index: number
  node_id: string | null
  field?: string
  code: string
  error: string
}

export interface BatchErrorResponse {
  ok: false
  code: string
  error: string
  applied: 0
  index?: number
  field?: string
  errors?: BatchOpError[]
}

export interface BatchOpResult {
  id: string
  updated: string[]
  width?: number
  height?: number
}

export interface BatchSuccessResponse {
  ok: true
  updated: number
  results?: BatchOpResult[]
}

export interface BatchNodeLike {
  id: string
  type: string
  name?: string
  visible?: boolean
  opacity?: number
  itemSpacing?: number
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  primaryAxisAlignItems?: string
  counterAxisAlignItems?: string
  layoutSizingHorizontal?: string
  layoutSizingVertical?: string
  layoutGrow?: number
  layoutMode?: string
  cornerRadius?: number
  topLeftRadius?: number
  topRightRadius?: number
  bottomRightRadius?: number
  bottomLeftRadius?: number
  fills?: unknown
  strokes?: unknown
  strokeWeight?: number
  clipsContent?: boolean
  effects?: unknown
  fontName?: { family: string; style: string } | symbol
  fontSize?: number | symbol
  fontWeight?: number | symbol
  characters?: string
  textAutoResize?: string
  width?: number
  height?: number
}

export interface BatchFigmaLike {
  getNodeById: (id: string) => BatchNodeLike | null
  loadFontAsync?: (fontName: { family: string; style: string }) => Promise<void>
}

export const ALLOWED_BATCH_PROPS: ReadonlySet<string> = new Set([
  'spacing',
  'padding',
  'padding_horizontal',
  'padding_vertical',
  'align',
  'counter_align',
  'sizing_horizontal',
  'sizing_vertical',
  'grow',
  'name',
  'visible',
  'corner_radius',
  'corner_radii',
  'opacity',
  'auto_resize',
  'direction',
  'fills',
  'strokes',
  'stroke_weight',
  'clips_content',
  'clipsContent',
  'effects',
  'font',
  'text',
])

const ALLOWED_FONT_KEYS: ReadonlySet<string> = new Set(['family', 'style', 'size', 'weight'])
const CLIP_TYPES = new Set(['FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SECTION'])
const CORNER_RADII_TYPES = new Set(['FRAME', 'RECTANGLE', 'ROUNDED_RECTANGLE', 'COMPONENT', 'INSTANCE'])
const TEXT_ONLY_PROPS = new Set(['text', 'font', 'auto_resize'])
const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

function truncateError(msg: string): string {
  return msg.length > 200 ? msg.slice(0, 197) + '...' : msg
}

function batchError(errors: BatchOpError[]): BatchErrorResponse {
  const first = errors[0]
  return {
    ok: false,
    code: first.code,
    error: truncateError(first.error),
    applied: 0,
    index: first.index,
    ...(first.field ? { field: first.field } : {}),
    errors: errors.map((e) => ({ ...e, error: truncateError(e.error) })),
  }
}

/**
 * Parses a hex color string (#RGB, #RGBA, #RRGGBB, #RRGGBBAA) into a SOLID Paint object.
 * Returns null when the input is not a valid hex string.
 */
export function normalizeHexToSolidPaint(hex: string): SolidPaint | null {
  const match = HEX_COLOR_RE.exec(hex)
  if (!match) return null
  let raw = match[1]
  if (raw.length === 3 || raw.length === 4) {
    raw = raw
      .split('')
      .map((ch) => ch + ch)
      .join('')
  }
  const r = parseInt(raw.slice(0, 2), 16)
  const g = parseInt(raw.slice(2, 4), 16)
  const b = parseInt(raw.slice(4, 6), 16)
  const a = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) : 255
  return {
    type: 'SOLID',
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL',
    color: { r: r / 255, g: g / 255, b: b / 255, a: a / 255 },
  }
}

function normalizeFills(
  fills: unknown,
  index: number,
  nodeId: string,
): { ok: true; value: unknown[] } | { ok: false; error: BatchOpError } {
  if (typeof fills === 'string') {
    const paint = normalizeHexToSolidPaint(fills)
    if (!paint) {
      return {
        ok: false,
        error: {
          index,
          node_id: nodeId,
          field: 'fills',
          code: 'INVALID_ARGUMENT',
          error: `op ${index}: fills[0] "${fills}" is not a valid hex color`,
        },
      }
    }
    return { ok: true, value: [paint] }
  }
  if (!Array.isArray(fills)) {
    return {
      ok: false,
      error: {
        index,
        node_id: nodeId,
        field: 'fills',
        code: 'INVALID_ARGUMENT',
        error: `op ${index}: 'fills' must be an array or hex color string.`,
      },
    }
  }
  const out: unknown[] = []
  for (let i = 0; i < fills.length; i++) {
    const item = fills[i]
    if (typeof item === 'string') {
      const paint = normalizeHexToSolidPaint(item)
      if (!paint) {
        return {
          ok: false,
          error: {
            index,
            node_id: nodeId,
            field: 'fills',
            code: 'INVALID_ARGUMENT',
            error: `op ${index}: fills[${i}] "${item}" is not a valid hex color`,
          },
        }
      }
      out.push(paint)
    } else if (item && typeof item === 'object') {
      out.push(item)
    } else {
      return {
        ok: false,
        error: {
          index,
          node_id: nodeId,
          field: 'fills',
          code: 'INVALID_ARGUMENT',
          error: `op ${index}: fills[${i}] must be a Paint object or hex color string.`,
        },
      }
    }
  }
  return { ok: true, value: out }
}

function validateFontInput(
  font: unknown,
  index: number,
  nodeId: string,
): BatchOpError[] {
  const errs: BatchOpError[] = []
  if (!font || typeof font !== 'object' || Array.isArray(font)) {
    errs.push({
      index,
      node_id: nodeId,
      field: 'font',
      code: 'INVALID_ARGUMENT',
      error: `op ${index}: 'font' must be an object.`,
    })
    return errs
  }
  const obj = font as Record<string, unknown>
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined)
  if (keys.length === 0) {
    errs.push({
      index,
      node_id: nodeId,
      field: 'font',
      code: 'INVALID_ARGUMENT',
      error: `op ${index}: 'font' must specify at least one of family, style, size, weight.`,
    })
    return errs
  }
  for (const key of keys) {
    if (!ALLOWED_FONT_KEYS.has(key)) {
      errs.push({
        index,
        node_id: nodeId,
        field: `font.${key}`,
        code: 'INVALID_ARGUMENT',
        error: `op ${index}: unknown font key '${key}'. Allowed: family, style, size, weight.`,
      })
    }
  }
  if (obj.family !== undefined && (typeof obj.family !== 'string' || obj.family.trim().length === 0)) {
    errs.push({
      index,
      node_id: nodeId,
      field: 'font.family',
      code: 'INVALID_ARGUMENT',
      error: `op ${index}: 'font.family' must be a non-empty string.`,
    })
  }
  if (obj.style !== undefined && (typeof obj.style !== 'string' || obj.style.trim().length === 0)) {
    errs.push({
      index,
      node_id: nodeId,
      field: 'font.style',
      code: 'INVALID_ARGUMENT',
      error: `op ${index}: 'font.style' must be a non-empty string.`,
    })
  }
  if (obj.size !== undefined && (typeof obj.size !== 'number' || !Number.isFinite(obj.size) || obj.size < 1 || obj.size > 10000)) {
    errs.push({
      index,
      node_id: nodeId,
      field: 'font.size',
      code: 'INVALID_ARGUMENT',
      error: `op ${index}: 'font.size' must be a number between 1 and 10000.`,
    })
  }
  if (obj.weight !== undefined) {
    if (
      typeof obj.weight !== 'number' ||
      !Number.isInteger(obj.weight) ||
      obj.weight < 100 ||
      obj.weight > 900 ||
      obj.weight % 100 !== 0
    ) {
      errs.push({
        index,
        node_id: nodeId,
        field: 'font.weight',
        code: 'INVALID_ARGUMENT',
        error: `op ${index}: 'font.weight' must be an integer multiple of 100 between 100 and 900.`,
      })
    }
  }
  return errs
}

function validateCornerRadii(radii: CornerRadiiInput, prefix: string): string | null {
  for (const [k, v] of Object.entries(radii)) {
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      return `${prefix}: 'corner_radii.${k}' must be a non-negative number.`
    }
  }
  return null
}

function resolveFontName(
  node: BatchNodeLike,
  font: FontInput,
): { family: string; style: string } | null {
  if (font.family === undefined && font.style === undefined) return null
  const current =
    node.fontName && typeof node.fontName === 'object' ? node.fontName : undefined
  const family = font.family ?? current?.family
  if (!family) return null
  const style = font.style ?? (font.family !== undefined ? 'Regular' : (current?.style ?? 'Regular'))
  return { family, style }
}

function validateOp(
  op: ExtendedBatchOp,
  node: BatchNodeLike,
  index: number,
): { errors: BatchOpError[]; normalizedFills?: unknown[] } {
  const prefix = `operations[${index}] (id ${op.id})`
  const props = op.props
  const errors: BatchOpError[] = []
  let normalizedFills: unknown[] | undefined

  for (const key of Object.keys(props)) {
    if ((props as Record<string, unknown>)[key] === undefined) continue
    if (!ALLOWED_BATCH_PROPS.has(key)) {
      errors.push({
        index,
        node_id: op.id,
        field: key,
        code: 'UNKNOWN_PROP',
        error: `${prefix}: unknown prop '${key}'.`,
      })
    }
  }

  if (props.corner_radius !== undefined && props.corner_radii !== undefined) {
    errors.push({
      index,
      node_id: op.id,
      field: 'corner_radii',
      code: 'CONFLICTING_ARGUMENTS',
      error: `${prefix}: cannot specify both 'corner_radius' and 'corner_radii'.`,
    })
  }

  if (
    props.clips_content !== undefined &&
    props.clipsContent !== undefined &&
    props.clips_content !== props.clipsContent
  ) {
    errors.push({
      index,
      node_id: op.id,
      field: 'clipsContent',
      code: 'CONFLICTING_ARGUMENTS',
      error: `${prefix}: conflicting 'clips_content' and 'clipsContent'.`,
    })
  }

  for (const prop of TEXT_ONLY_PROPS) {
    if ((props as Record<string, unknown>)[prop] !== undefined && node.type !== 'TEXT') {
      errors.push({
        index,
        node_id: op.id,
        field: prop,
        code: 'INVALID_ARGUMENT',
        error: `${prefix}: '${prop}' applies only to TEXT nodes; node is ${node.type}.`,
      })
    }
  }

  if ((props.clips_content !== undefined || props.clipsContent !== undefined) && !CLIP_TYPES.has(node.type)) {
    errors.push({
      index,
      node_id: op.id,
      field: 'clips_content',
      code: 'INVALID_ARGUMENT',
      error: `${prefix}: 'clips_content' applies only to ${[...CLIP_TYPES].join(', ')}; node is ${node.type}.`,
    })
  }

  if (props.corner_radii !== undefined) {
    if (!CORNER_RADII_TYPES.has(node.type)) {
      errors.push({
        index,
        node_id: op.id,
        field: 'corner_radii',
        code: 'INVALID_ARGUMENT',
        error: `${prefix}: 'corner_radii' applies only to ${[...CORNER_RADII_TYPES].join(', ')}; node is ${node.type}.`,
      })
    } else {
      const err = validateCornerRadii(props.corner_radii, prefix)
      if (err) {
        errors.push({
          index,
          node_id: op.id,
          field: 'corner_radii',
          code: 'INVALID_ARGUMENT',
          error: err,
        })
      }
    }
  }

  if (props.stroke_weight !== undefined && (typeof props.stroke_weight !== 'number' || props.stroke_weight < 0)) {
    errors.push({
      index,
      node_id: op.id,
      field: 'stroke_weight',
      code: 'INVALID_ARGUMENT',
      error: `${prefix}: 'stroke_weight' must be a non-negative number.`,
    })
  }

  if (props.fills !== undefined) {
    const fillsRes = normalizeFills(props.fills, index, op.id)
    if (!fillsRes.ok) {
      errors.push(fillsRes.error)
    } else {
      normalizedFills = fillsRes.value
    }
  }

  if (props.strokes !== undefined && !Array.isArray(props.strokes)) {
    errors.push({
      index,
      node_id: op.id,
      field: 'strokes',
      code: 'INVALID_ARGUMENT',
      error: `${prefix}: 'strokes' must be an array.`,
    })
  }

  if (props.effects !== undefined && !Array.isArray(props.effects)) {
    errors.push({
      index,
      node_id: op.id,
      field: 'effects',
      code: 'INVALID_ARGUMENT',
      error: `${prefix}: 'effects' must be an array.`,
    })
  }

  if (props.font !== undefined && node.type === 'TEXT') {
    errors.push(...validateFontInput(props.font, index, op.id))
  }

  return { errors, normalizedFills }
}

function applyProps(
  node: BatchNodeLike,
  props: ExtendedBatchProps,
  normalizedFills?: unknown[],
): { updated: string[]; needsTextRecompute: boolean } {
  const updated: string[] = []
  let needsTextRecompute = false

  if (props.spacing !== undefined) {
    node.itemSpacing = props.spacing
    updated.push('spacing')
  }
  if (props.padding !== undefined) {
    node.paddingTop = props.padding
    node.paddingRight = props.padding
    node.paddingBottom = props.padding
    node.paddingLeft = props.padding
    updated.push('padding')
  }
  if (props.padding_horizontal !== undefined) {
    node.paddingLeft = props.padding_horizontal
    node.paddingRight = props.padding_horizontal
    updated.push('padding_horizontal')
  }
  if (props.padding_vertical !== undefined) {
    node.paddingTop = props.padding_vertical
    node.paddingBottom = props.padding_vertical
    updated.push('padding_vertical')
  }
  if (props.align !== undefined) {
    node.primaryAxisAlignItems = props.align
    updated.push('align')
  }
  if (props.counter_align !== undefined) {
    node.counterAxisAlignItems = props.counter_align
    updated.push('counter_align')
  }
  if (props.sizing_horizontal !== undefined) {
    node.layoutSizingHorizontal = props.sizing_horizontal
    updated.push('sizing_horizontal')
  }
  if (props.sizing_vertical !== undefined) {
    node.layoutSizingVertical = props.sizing_vertical
    updated.push('sizing_vertical')
  }
  if (props.grow !== undefined) {
    node.layoutGrow = props.grow
    updated.push('grow')
  }
  if (props.name !== undefined) {
    node.name = props.name
    updated.push('name')
  }
  if (props.visible !== undefined) {
    node.visible = props.visible
    updated.push('visible')
  }
  if (props.corner_radius !== undefined) {
    node.cornerRadius = props.corner_radius
    updated.push('corner_radius')
  }
  if (props.corner_radii !== undefined) {
    const r = props.corner_radii
    if (r.top_left !== undefined) node.topLeftRadius = r.top_left
    if (r.top_right !== undefined) node.topRightRadius = r.top_right
    if (r.bottom_right !== undefined) node.bottomRightRadius = r.bottom_right
    if (r.bottom_left !== undefined) node.bottomLeftRadius = r.bottom_left
    updated.push('corner_radii')
  }
  if (props.opacity !== undefined) {
    node.opacity = props.opacity
    updated.push('opacity')
  }
  if (props.auto_resize !== undefined) {
    node.textAutoResize = props.auto_resize
    updated.push('auto_resize')
    if (node.type === 'TEXT') needsTextRecompute = true
  }
  if (props.direction !== undefined) {
    node.layoutMode = props.direction
    updated.push('direction')
  }
  if (props.fills !== undefined) {
    node.fills = normalizedFills ?? props.fills
    updated.push('fills')
  }
  if (props.strokes !== undefined) {
    node.strokes = props.strokes
    updated.push('strokes')
  }
  if (props.stroke_weight !== undefined) {
    node.strokeWeight = props.stroke_weight
    updated.push('stroke_weight')
  }
  const clips = props.clips_content ?? props.clipsContent
  if (clips !== undefined) {
    node.clipsContent = clips
    updated.push('clips_content')
  }
  if (props.effects !== undefined) {
    node.effects = props.effects
    updated.push('effects')
  }
  if (props.font !== undefined) {
    const resolved = resolveFontName(node, props.font)
    if (resolved) node.fontName = resolved
    if (props.font.size !== undefined) node.fontSize = props.font.size
    if (props.font.weight !== undefined) node.fontWeight = props.font.weight
    updated.push('font')
    if (node.type === 'TEXT') needsTextRecompute = true
  }
  if (props.text !== undefined) {
    node.characters = props.text
    updated.push('text')
    if (node.type === 'TEXT') needsTextRecompute = true
  }

  return { updated, needsTextRecompute }
}

/**
 * Executes an extended atomic `batch_update`. All targets are resolved, validated, and have their
 * fonts loaded before any write occurs.
 */
export async function applyExtendedBatch(
  figma: BatchFigmaLike,
  rawOperations: string | readonly ExtendedBatchOp[],
  options: ExtendedBatchOptions = {},
): Promise<BatchSuccessResponse | BatchErrorResponse> {
  if (options.readOnlyPlatform) {
    return {
      ok: false,
      code: 'READ_ONLY_PLATFORM',
      error: 'Extended batch_update mutating props are not supported on read-only Mobile.',
      applied: 0,
    }
  }

  let ops: readonly ExtendedBatchOp[]
  if (typeof rawOperations === 'string') {
    try {
      const parsed = JSON.parse(rawOperations)
      if (!Array.isArray(parsed)) {
        return batchError([
          {
            index: 0,
            node_id: null,
            field: 'operations',
            code: 'INVALID_ARGUMENT',
            error: 'operations must be a JSON array.',
          },
        ])
      }
      ops = parsed as ExtendedBatchOp[]
    } catch (err) {
      return batchError([
        {
          index: 0,
          node_id: null,
          field: 'operations',
          code: 'INVALID_ARGUMENT',
          error: `Invalid operations JSON: ${err instanceof Error ? err.message : String(err)}`,
        },
      ])
    }
  } else {
    ops = rawOperations
  }

  // Phase 1: resolve all nodes & validate all props before any write (collect all errors).
  const targets: Array<{ node: BatchNodeLike; props: ExtendedBatchProps; normalizedFills?: unknown[] }> = []
  const allErrors: BatchOpError[] = []

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]
    if (!op || typeof op.id !== 'string' || !op.props || typeof op.props !== 'object' || Array.isArray(op.props)) {
      allErrors.push({
        index: i,
        node_id: op && typeof op.id === 'string' ? op.id : null,
        code: 'INVALID_ARGUMENT',
        error: `operations[${i}]: expected { id, props }.`,
      })
      continue
    }
    const node = figma.getNodeById(op.id)
    if (!node) {
      allErrors.push({
        index: i,
        node_id: op.id,
        code: 'NODE_NOT_FOUND',
        error: `Node not found: ${op.id}`,
      })
      continue
    }
    const { errors, normalizedFills } = validateOp(op, node, i)
    if (errors.length > 0) {
      allErrors.push(...errors)
      continue
    }
    targets.push({ node, props: op.props, normalizedFills })
  }

  if (allErrors.length > 0) {
    return batchError(allErrors)
  }

  // Phase 2: load required fonts (deduped by family + style) before any write.
  if (figma.loadFontAsync) {
    const fontsToLoad = new Map<string, { family: string; style: string; index: number; nodeId: string }>()
    for (let i = 0; i < targets.length; i++) {
      const { node, props } = targets[i]
      if (props.font) {
        const font = resolveFontName(node, props.font)
        if (font) {
          fontsToLoad.set(`${font.family}\0${font.style}`, { ...font, index: i, nodeId: node.id })
        }
      }
      if (
        (props.text !== undefined || props.auto_resize !== undefined || props.font !== undefined) &&
        node.fontName &&
        typeof node.fontName === 'object'
      ) {
        const font = { family: node.fontName.family, style: node.fontName.style }
        const key = `${font.family}\0${font.style}`
        if (!fontsToLoad.has(key)) {
          fontsToLoad.set(key, { ...font, index: i, nodeId: node.id })
        }
      }
    }
    for (const font of fontsToLoad.values()) {
      try {
        await figma.loadFontAsync({ family: font.family, style: font.style })
      } catch (err) {
        return batchError([
          {
            index: font.index,
            node_id: font.nodeId,
            field: 'font',
            code: 'FONT_LOAD_FAILED',
            error: `Failed to load font ${font.family} ${font.style}: ${err instanceof Error ? err.message : String(err)}`,
          },
        ])
      }
    }
  }

  // Phase 3: apply all mutations and recompute text bounds once per affected TEXT op.
  const results: BatchOpResult[] = []
  for (const { node, props, normalizedFills } of targets) {
    const { updated, needsTextRecompute } = applyProps(node, props, normalizedFills)
    if (updated.length > 0) {
      const entry: BatchOpResult = { id: node.id, updated }
      if (needsTextRecompute) {
        const bounds = safeRecomputeTextBounds(figma, node.id)
        if (bounds) {
          entry.width = bounds.width
          entry.height = bounds.height
        } else if (typeof node.width === 'number' && typeof node.height === 'number') {
          entry.width = node.width
          entry.height = node.height
        }
      }
      results.push(entry)
    }
  }

  return results.length > 0
    ? { ok: true, updated: results.length, results }
    : { ok: true, updated: 0 }
}
