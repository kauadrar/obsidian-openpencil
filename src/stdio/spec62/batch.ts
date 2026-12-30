// Spec 62 Item 3: Extended atomic `batch_update` supporting fills, strokes, stroke_weight,
// clips_content/clipsContent, effects, font, text, and per-corner radii (`corner_radii`).

export interface CornerRadiiInput {
  top_left?: number
  top_right?: number
  bottom_right?: number
  bottom_left?: number
}

export interface FontInput {
  family: string
  style?: string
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
  fills?: unknown[]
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
  characters?: string
  textAutoResize?: string
}

export interface BatchFigmaLike {
  getNodeById: (id: string) => BatchNodeLike | null
  loadFontAsync?: (fontName: { family: string; style: string }) => Promise<void>
}

const CLIP_TYPES = new Set(['FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SECTION'])
const CORNER_RADII_TYPES = new Set(['FRAME', 'RECTANGLE', 'ROUNDED_RECTANGLE', 'COMPONENT', 'INSTANCE'])
const TEXT_ONLY_PROPS = new Set(['text', 'font', 'auto_resize'])

function validateCornerRadii(radii: CornerRadiiInput, prefix: string): string | null {
  for (const [k, v] of Object.entries(radii)) {
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      return `${prefix}: 'corner_radii.${k}' must be a non-negative number.`
    }
  }
  return null
}

function validateOp(
  op: ExtendedBatchOp,
  node: BatchNodeLike,
  index: number,
): { code: string; error: string } | null {
  const prefix = `operations[${index}] (id ${op.id})`
  const props = op.props

  if (props.corner_radius !== undefined && props.corner_radii !== undefined) {
    return {
      code: 'CONFLICTING_ARGUMENTS',
      error: `${prefix}: cannot specify both 'corner_radius' and 'corner_radii'.`,
    }
  }

  if (props.clips_content !== undefined && props.clipsContent !== undefined && props.clips_content !== props.clipsContent) {
    return {
      code: 'CONFLICTING_ARGUMENTS',
      error: `${prefix}: conflicting 'clips_content' and 'clipsContent'.`,
    }
  }

  for (const prop of TEXT_ONLY_PROPS) {
    if ((props as Record<string, unknown>)[prop] !== undefined && node.type !== 'TEXT') {
      return {
        code: 'INVALID_ARGUMENT',
        error: `${prefix}: '${prop}' applies only to TEXT nodes; node is ${node.type}.`,
      }
    }
  }

  if ((props.clips_content !== undefined || props.clipsContent !== undefined) && !CLIP_TYPES.has(node.type)) {
    return {
      code: 'INVALID_ARGUMENT',
      error: `${prefix}: 'clips_content' applies only to ${[...CLIP_TYPES].join(', ')}; node is ${node.type}.`,
    }
  }

  if (props.corner_radii !== undefined) {
    if (!CORNER_RADII_TYPES.has(node.type)) {
      return {
        code: 'INVALID_ARGUMENT',
        error: `${prefix}: 'corner_radii' applies only to ${[...CORNER_RADII_TYPES].join(', ')}; node is ${node.type}.`,
      }
    }
    const err = validateCornerRadii(props.corner_radii, prefix)
    if (err) return { code: 'INVALID_ARGUMENT', error: err }
  }

  if (props.stroke_weight !== undefined && (typeof props.stroke_weight !== 'number' || props.stroke_weight < 0)) {
    return {
      code: 'INVALID_ARGUMENT',
      error: `${prefix}: 'stroke_weight' must be a non-negative number.`,
    }
  }

  if (props.fills !== undefined && !Array.isArray(props.fills)) {
    return { code: 'INVALID_ARGUMENT', error: `${prefix}: 'fills' must be an array.` }
  }

  if (props.strokes !== undefined && !Array.isArray(props.strokes)) {
    return { code: 'INVALID_ARGUMENT', error: `${prefix}: 'strokes' must be an array.` }
  }

  if (props.effects !== undefined && !Array.isArray(props.effects)) {
    return { code: 'INVALID_ARGUMENT', error: `${prefix}: 'effects' must be an array.` }
  }

  return null
}

function applyProps(node: BatchNodeLike, props: ExtendedBatchProps): string[] {
  const updated: string[] = []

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
  }
  if (props.direction !== undefined) {
    node.layoutMode = props.direction
    updated.push('direction')
  }
  if (props.fills !== undefined) {
    node.fills = props.fills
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
    node.fontName = { family: props.font.family, style: props.font.style ?? 'Regular' }
    updated.push('font')
  }
  if (props.text !== undefined) {
    node.characters = props.text
    updated.push('text')
  }

  return updated
}

/**
 * Executes an extended atomic `batch_update`. All targets are resolved, validated, and have their
 * fonts loaded before any write occurs.
 */
export async function applyExtendedBatch(
  figma: BatchFigmaLike,
  rawOperations: string | readonly ExtendedBatchOp[],
  options: ExtendedBatchOptions = {},
): Promise<
  | { updated: number; results?: Array<{ id: string; updated: string[] }> }
  | { code: string; error: string }
> {
  if (options.readOnlyPlatform) {
    return {
      code: 'READ_ONLY_PLATFORM',
      error: 'Extended batch_update mutating props are not supported on read-only Mobile.',
    }
  }

  let ops: readonly ExtendedBatchOp[]
  if (typeof rawOperations === 'string') {
    try {
      const parsed = JSON.parse(rawOperations)
      if (!Array.isArray(parsed)) {
        return { code: 'INVALID_ARGUMENT', error: 'operations must be a JSON array.' }
      }
      ops = parsed as ExtendedBatchOp[]
    } catch (err) {
      return {
        code: 'INVALID_ARGUMENT',
        error: `Invalid operations JSON: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  } else {
    ops = rawOperations
  }

  // Phase 1: resolve all nodes & validate all props before any write.
  const targets: Array<{ node: BatchNodeLike; props: ExtendedBatchProps }> = []
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]
    if (!op || typeof op.id !== 'string' || !op.props || typeof op.props !== 'object') {
      return { code: 'INVALID_ARGUMENT', error: `operations[${i}]: expected { id, props }.` }
    }
    const node = figma.getNodeById(op.id)
    if (!node) {
      return { code: 'NODE_NOT_FOUND', error: `Node not found: ${op.id}` }
    }
    const validationErr = validateOp(op, node, i)
    if (validationErr) return validationErr
    targets.push({ node, props: op.props })
  }

  // Phase 2: load required fonts (deduped by family + style) before any write.
  if (figma.loadFontAsync) {
    const fontsToLoad = new Map<string, { family: string; style: string }>()
    for (const { node, props } of targets) {
      if (props.font) {
        const font = { family: props.font.family, style: props.font.style ?? 'Regular' }
        fontsToLoad.set(`${font.family}\0${font.style}`, font)
      }
      if ((props.text !== undefined || props.auto_resize !== undefined) && node.fontName && typeof node.fontName === 'object') {
        const font = { family: node.fontName.family, style: node.fontName.style }
        fontsToLoad.set(`${font.family}\0${font.style}`, font)
      }
    }
    for (const font of fontsToLoad.values()) {
      await figma.loadFontAsync(font)
    }
  }

  // Phase 3: apply all mutations.
  const results: Array<{ id: string; updated: string[] }> = []
  for (const { node, props } of targets) {
    const updated = applyProps(node, props)
    if (updated.length > 0) results.push({ id: node.id, updated })
  }

  return results.length > 0 ? { updated: results.length, results } : { updated: 0 }
}
