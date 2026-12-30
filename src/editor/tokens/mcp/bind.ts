// P0-B: batch_bind_variables, bind_variables_by_value, and tokenize_selection.
// All-or-nothing validation before any write; single-pass value-to-variable index for O(N) scanning.
import type { FigmaAPI } from '@open-pencil/core/figma-api'
import { OpenPencilAPI } from '@open-pencil/core/openpencil-api'
import {
  isHiddenFromPublishing,
  type Effect,
  type SceneGraph,
  type SceneNode,
  type Variable,
  type VariableType,
} from '@open-pencil/scene-graph'
import { colorToHex8 } from '@open-pencil/scene-graph/color'
import type { Color } from '@open-pencil/scene-graph/primitives'
import {
  isNodeLocked,
  isTokenError,
  resolveCollection,
  tokenError,
  type TokenErrorCode,
} from './errors.ts'

export const MAX_BATCH_BIND_OPERATIONS = 10_000
const MAX_REJECTIONS_LISTED = 200
const MAX_SAMPLE_NODE_IDS = 50
const MAX_REASON_LEN = 200

const SHADOWS = new Set<Effect['type']>(['DROP_SHADOW', 'INNER_SHADOW'])

export type BatchBindErrorCode =
  | 'NODE_NOT_FOUND'
  | 'UNKNOWN_FIELD'
  | 'VARIABLE_NOT_FOUND'
  | 'TYPE_MISMATCH'
  | 'SCOPE_NOT_ALLOWED'
  | 'INVALID_VALUE'

export interface BatchBindErrorEntry {
  index: number
  node_id: string | null
  field: string
  code: BatchBindErrorCode
  reason: string
}

export const TEXT_STYLE_SUBFIELDS: Readonly<Record<string, readonly VariableType[]>> = {
  fontFamily: ['STRING'],
  fontStyle: ['STRING'],
  fontSize: ['FLOAT'],
  fontWeight: ['FLOAT'],
  lineHeight: ['FLOAT'],
  letterSpacing: ['FLOAT'],
  paragraphSpacing: ['FLOAT'],
  textCase: ['STRING'],
  textDecoration: ['STRING'],
}

const ALLOWED_SCOPES_BY_FIELD: Readonly<Record<string, readonly string[]>> = {
  opacity: ['OPACITY'],
  width: ['WIDTH_HEIGHT'],
  height: ['WIDTH_HEIGHT'],
  minWidth: ['WIDTH_HEIGHT'],
  maxWidth: ['WIDTH_HEIGHT'],
  minHeight: ['WIDTH_HEIGHT'],
  maxHeight: ['WIDTH_HEIGHT'],
  cornerRadius: ['CORNER_RADIUS'],
  topLeftRadius: ['CORNER_RADIUS'],
  topRightRadius: ['CORNER_RADIUS'],
  bottomLeftRadius: ['CORNER_RADIUS'],
  bottomRightRadius: ['CORNER_RADIUS'],
  itemSpacing: ['GAP'],
  counterAxisSpacing: ['GAP'],
  paddingLeft: ['GAP'],
  paddingRight: ['GAP'],
  paddingTop: ['GAP'],
  paddingBottom: ['GAP'],
  gridRowGap: ['GAP'],
  gridColumnGap: ['GAP'],
  strokeWeight: ['STROKE_FLOAT'],
  borderTopWeight: ['STROKE_FLOAT'],
  borderBottomWeight: ['STROKE_FLOAT'],
  borderLeftWeight: ['STROKE_FLOAT'],
  borderRightWeight: ['STROKE_FLOAT'],
  fontFamily: ['FONT_FAMILY'],
  fontStyle: ['FONT_STYLE'],
  fontWeight: ['FONT_WEIGHT'],
  fontSize: ['FONT_SIZE'],
  lineHeight: ['LINE_HEIGHT'],
  letterSpacing: ['LETTER_SPACING'],
  paragraphSpacing: ['PARAGRAPH_SPACING'],
  text: ['TEXT_CONTENT'],
}

function allowedScopesForField(field: string): readonly string[] | null {
  if (/^fills\/\d+\/color$/.test(field)) return ['ALL_FILLS', 'FRAME_FILL', 'SHAPE_FILL', 'TEXT_FILL', 'FILL_COLOR']
  if (/^strokes\/\d+\/color$/.test(field)) return ['STROKE_COLOR']
  if (/^effects\/\d+\/color$/.test(field)) return ['EFFECT_COLOR']
  if (EFFECT_FLOAT_FIELD_RE.test(field)) return ['EFFECT_FLOAT']
  return ALLOWED_SCOPES_BY_FIELD[field] ?? null
}

function isScopeAllowed(variable: Variable, field: string): boolean {
  const scopes = variable.scopes
  if (!Array.isArray(scopes) || scopes.length === 0) return true
  if (scopes.includes('ALL_SCOPES')) return true
  const needed = allowedScopesForField(field)
  if (!needed) return true
  return needed.some((scope) => scopes.includes(scope as never))
}

function clampReason(raw: string): string {
  const singleLine = raw.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= MAX_REASON_LEN) return singleLine
  return `${singleLine.slice(0, MAX_REASON_LEN - 1)}…`
}

function resolveVariableByIdOrName(graph: SceneGraph, ref: string): Variable | undefined {
  const byId = graph.variables.get(ref)
  if (byId && !byId.deleted) return byId
  for (const v of graph.getLiveVariables()) {
    if (v.name === ref) return v
  }
  return undefined
}

function applySingleBinding(
  graph: SceneGraph,
  figma: FigmaAPI,
  api: OpenPencilAPI,
  nodeId: string,
  field: string,
  variableId: string,
  isTextStyleSubfield: boolean,
): void {
  const node = graph.getNode(nodeId)
  if (!node) return
  if (isTextStyleSubfield && node.sharedStyleType !== 'TEXT' && !FLOAT_FIELDS.has(field) && field !== 'fontFamily') {
    graph.willChangeNode(node)
    node.boundVariables = { ...node.boundVariables, [field]: variableId }
    graph.emitter.emit('node:updated', nodeId, { boundVariables: { ...node.boundVariables } })
    return
  }
  const apiVar = figma.variables.getVariableById(variableId)
  if (!apiVar) {
    throw new Error(`Variable "${variableId}" disappeared during binding`)
  }
  api.bindVariable(nodeId, field, apiVar)
}

export const DEFAULT_FLOAT_BIND_FIELDS = [
  'itemSpacing',
  'counterAxisSpacing',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'paddingBottom',
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomLeftRadius',
  'bottomRightRadius',
  'strokeWeight',
] as const

const COLOR_FIELD_RE = /^(fills|strokes|effects)\/\d+\/color$/
const EFFECT_FLOAT_FIELD_RE = /^effects\/\d+\/(radius|spread|offsetX|offsetY)$/
const FLOAT_FIELDS = new Set<string>([
  'opacity',
  'width',
  'height',
  'x',
  'y',
  'rotation',
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomLeftRadius',
  'bottomRightRadius',
  'fontSize',
  'letterSpacing',
  'lineHeight',
  'itemSpacing',
  'counterAxisSpacing',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'paddingBottom',
  'strokeWeight',
  'borderTopWeight',
  'borderBottomWeight',
  'borderLeftWeight',
  'borderRightWeight',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
  'gridRowGap',
  'gridColumnGap',
])

/** The paths `allowedVariableTypesForField` accepts, as the tool descriptions list them. N is the paint or effect index. */
export const BIND_FIELD_PATHS =
  'COLOR: fills/N/color, strokes/N/color, effects/N/color. ' +
  `FLOAT: ${[...FLOAT_FIELDS].join(', ')}, effects/N/radius, effects/N/spread, effects/N/offsetX, effects/N/offsetY. ` +
  'STRING: fontFamily. STRING or FLOAT: text. BOOLEAN or STRING: visible.'

function unknownFieldReason(field: string): string {
  return clampReason(`Unsupported bind field "${field}". For a solid fill use "fills/0/color"; the tool description lists every field.`)
}

export function allowedVariableTypesForField(field: string): VariableType[] | null {
  if (COLOR_FIELD_RE.test(field)) return ['COLOR']
  if (FLOAT_FIELDS.has(field) || EFFECT_FLOAT_FIELD_RE.test(field)) return ['FLOAT']
  if (field === 'fontFamily') return ['STRING']
  if (field === 'text') return ['STRING', 'FLOAT']
  if (field === 'visible') return ['BOOLEAN', 'STRING']
  return null
}

interface FieldStats {
  bind: number
  unbind: number
  unchanged: number
  rejected: number
}

interface RejectionEntry {
  index: number
  node_id: string
  field: string
  code: TokenErrorCode
  message: string
}

interface PlannedOp {
  nodeId: string
  field: string
  variableId: string | null
  kind: 'bind' | 'unbind'
  isTextStyleSubfield?: boolean
}

function getFieldStats(byField: Record<string, FieldStats>, field: string): FieldStats {
  let stats = byField[field]
  if (!stats) {
    stats = { bind: 0, unbind: 0, unchanged: 0, rejected: 0 }
    byField[field] = stats
  }
  return stats
}

function colorKey(color: Color): string {
  return colorToHex8(color).toLowerCase()
}

function isFormulaValue(raw: unknown): boolean {
  return raw !== null && typeof raw === 'object' && 'expression' in raw
}

function isAliasValue(raw: unknown): raw is { aliasId: string } {
  return raw !== null && typeof raw === 'object' && 'aliasId' in raw
}

/** Check whether a variable's default-mode value depends on a formula (directly or via alias chain). */
function variableIsFormula(graph: SceneGraph, variable: Variable, visited = new Set<string>()): boolean {
  if (visited.has(variable.id)) return false
  visited.add(variable.id)
  const col = graph.variableCollections.get(variable.collectionId)
  if (!col) return false
  const raw = variable.valuesByMode[col.defaultModeId]
  if (isFormulaValue(raw)) return true
  if (isAliasValue(raw)) {
    const target = graph.variables.get(raw.aliasId)
    if (!target || target.deleted) return false
    return variableIsFormula(graph, target, visited)
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateTextStyleExpansion(
  graph: SceneGraph,
  index: number,
  nodeId: string,
  rawValue: unknown,
  plannedOut: PlannedOp[],
  errorsOut: BatchBindErrorEntry[],
): boolean {
  if (typeof rawValue === 'string') {
    errorsOut.push({
      index,
      node_id: nodeId,
      field: 'textStyle',
      code: 'UNKNOWN_FIELD',
      reason: 'textStyle requires an object of text subfields',
    })
    return false
  }
  if (!isPlainObject(rawValue)) {
    errorsOut.push({
      index,
      node_id: nodeId,
      field: 'textStyle',
      code: 'INVALID_VALUE',
      reason: 'textStyle requires an object of text subfields',
    })
    return false
  }
  const keys = Object.keys(rawValue).sort()
  if (keys.length === 0) {
    errorsOut.push({
      index,
      node_id: nodeId,
      field: 'textStyle',
      code: 'INVALID_VALUE',
      reason: 'textStyle object must contain at least one subfield',
    })
    return false
  }

  const localOps: PlannedOp[] = []
  let ok = true
  for (const key of keys) {
    const fieldName = `textStyle.${key}`
    const allowedTypes = TEXT_STYLE_SUBFIELDS[key]
    if (!allowedTypes) {
      ok = false
      errorsOut.push({
        index,
        node_id: nodeId,
        field: fieldName,
        code: 'UNKNOWN_FIELD',
        reason: clampReason(`Unknown textStyle subfield "${key}"`),
      })
      continue
    }
    const subVal = rawValue[key]
    if (typeof subVal !== 'string' || subVal.trim().length === 0) {
      ok = false
      errorsOut.push({
        index,
        node_id: nodeId,
        field: fieldName,
        code: 'INVALID_VALUE',
        reason: clampReason(`textStyle.${key} must be a variable id string`),
      })
      continue
    }
    const variable = resolveVariableByIdOrName(graph, subVal)
    if (!variable) {
      ok = false
      errorsOut.push({
        index,
        node_id: nodeId,
        field: fieldName,
        code: 'VARIABLE_NOT_FOUND',
        reason: clampReason(`No variable with id "${subVal}" in the document`),
      })
      continue
    }
    if (!allowedTypes.includes(variable.type as VariableType)) {
      ok = false
      errorsOut.push({
        index,
        node_id: nodeId,
        field: fieldName,
        code: 'TYPE_MISMATCH',
        reason: clampReason(`Variable "${variable.name}" has type ${variable.type}, expected ${allowedTypes.join(' or ')} for "${fieldName}"`),
      })
      continue
    }
    if (!isScopeAllowed(variable, key)) {
      ok = false
      errorsOut.push({
        index,
        node_id: nodeId,
        field: fieldName,
        code: 'SCOPE_NOT_ALLOWED',
        reason: clampReason(`Variable "${variable.name}" scopes do not allow "${fieldName}"`),
      })
      continue
    }
    localOps.push({
      nodeId,
      field: key,
      variableId: variable.id,
      kind: 'bind',
      isTextStyleSubfield: true,
    })
  }

  if (ok) {
    plannedOut.push(...localOps)
  }
  return ok
}

export function execBindVariable(
  graph: SceneGraph,
  figma: FigmaAPI,
  args: Record<string, unknown>,
) {
  const nodeId = typeof args.node_id === 'string' ? args.node_id : ''
  const field = typeof args.field === 'string' ? args.field : ''

  const node = graph.getNode(nodeId)
  if (!node) {
    const reason = clampReason(`Node "${nodeId}" not found`)
    return {
      ok: false,
      code: 'NODE_NOT_FOUND' as const,
      error: reason,
      message: reason,
      errors: [{ index: 0, node_id: nodeId || null, field, code: 'NODE_NOT_FOUND' as const, reason }],
    }
  }

  if (field === 'textStyle') {
    const rawValue = args.value !== undefined ? args.value : args.variable_id
    const planned: PlannedOp[] = []
    const errors: BatchBindErrorEntry[] = []
    const ok = validateTextStyleExpansion(graph, 0, nodeId, rawValue, planned, errors)
    if (!ok) {
      errors.sort((a, b) => a.index - b.index || a.field.localeCompare(b.field))
      const primary = errors[0]
      return {
        ok: false,
        code: primary.code,
        error: primary.reason,
        message: primary.reason,
        applied: 0,
        errors,
      }
    }
    const api = new OpenPencilAPI(figma)
    const bound: Record<string, string> = {}
    for (const op of planned) {
      if (!op.variableId) continue
      applySingleBinding(graph, figma, api, op.nodeId, op.field, op.variableId, true)
      bound[op.field] = op.variableId
    }
    return { node_id: nodeId, field: 'textStyle', bound }
  }

  const variableId = args.variable_id === null ? null : typeof args.variable_id === 'string' ? args.variable_id : undefined
  if (variableId === null) {
    if (!node.boundVariables[field]) {
      return { error: `No binding found for field "${field}" on node "${nodeId}"` }
    }
    new OpenPencilAPI(figma).unbindVariable(nodeId, field)
    return { unbound: true, node_id: nodeId, field }
  }
  if (!variableId) {
    const reason = 'variable_id must be a string or null'
    return { ok: false, code: 'INVALID_VALUE' as const, error: reason, message: reason }
  }

  const allowedTypes = allowedVariableTypesForField(field)
  if (!allowedTypes) {
    const reason = unknownFieldReason(field)
    return { ok: false, code: 'UNKNOWN_FIELD' as const, error: reason, message: reason }
  }
  const variable = resolveVariableByIdOrName(graph, variableId)
  if (!variable) {
    const reason = clampReason(`No variable with id "${variableId}" in the document`)
    return { ok: false, code: 'VARIABLE_NOT_FOUND' as const, error: reason, message: reason }
  }
  if (!allowedTypes.includes(variable.type as VariableType)) {
    const reason = clampReason(`Variable "${variable.name}" has type ${variable.type}, expected ${allowedTypes.join(' or ')} for "${field}"`)
    return { ok: false, code: 'TYPE_MISMATCH' as const, error: reason, message: reason }
  }
  if (!isScopeAllowed(variable, field)) {
    const reason = clampReason(`Variable "${variable.name}" scopes do not allow "${field}"`)
    return { ok: false, code: 'SCOPE_NOT_ALLOWED' as const, error: reason, message: reason }
  }

  const api = new OpenPencilAPI(figma)
  applySingleBinding(graph, figma, api, nodeId, field, variable.id, false)
  return { node_id: nodeId, field, variable_id: variable.id }
}

export function execBatchBindVariables(
  graph: SceneGraph,
  figma: FigmaAPI,
  args: Record<string, unknown>,
) {
  const ops = args.operations
  if (!Array.isArray(ops)) {
    return {
      ok: false,
      code: 'INVALID_VALUE' as const,
      message: 'operations must be an array',
      applied: 0,
      errors: [
        {
          index: 0,
          node_id: null,
          field: 'operations',
          code: 'INVALID_VALUE' as const,
          reason: 'operations must be an array',
        },
      ],
    }
  }
  if (ops.length === 0) {
    return {
      ok: false,
      code: 'INVALID_VALUE' as const,
      message: 'operations must contain at least one entry',
      applied: 0,
      errors: [
        {
          index: 0,
          node_id: null,
          field: 'operations',
          code: 'INVALID_VALUE' as const,
          reason: 'operations must contain at least one entry',
        },
      ],
    }
  }
  if (ops.length > MAX_BATCH_BIND_OPERATIONS) {
    return {
      ok: false,
      error: `Too many operations (${ops.length}); maximum is ${MAX_BATCH_BIND_OPERATIONS} per call`,
      code: 'LIMIT_EXCEEDED' as const,
      max_operations: MAX_BATCH_BIND_OPERATIONS,
      next_index: MAX_BATCH_BIND_OPERATIONS,
      applied: false,
    }
  }

  const dryRun = args.dry_run === true
  const byField: Record<string, FieldStats> = {}
  const errors: BatchBindErrorEntry[] = []
  const failingIndices = new Set<number>()
  let wouldBind = 0
  let wouldUnbind = 0
  let unchanged = 0
  const planned: PlannedOp[] = []
  const sampleIds: string[] = []
  const sampleSet = new Set<string>()

  const pushError = (
    index: number,
    nodeId: string | null,
    field: string,
    code: BatchBindErrorCode,
    reason: string,
  ) => {
    failingIndices.add(index)
    getFieldStats(byField, field).rejected++
    errors.push({ index, node_id: nodeId, field, code, reason: clampReason(reason) })
  }

  // Pass 1: validate every single operation before writing anything.
  for (let i = 0; i < ops.length; i++) {
    const entry = ops[i] as { node_id?: unknown; field?: unknown; variable_id?: unknown; value?: unknown } | null
    const hasNodeId = typeof entry?.node_id === 'string' && entry.node_id.length > 0
    const nodeId: string | null = hasNodeId ? (entry!.node_id as string) : null
    const field = typeof entry?.field === 'string' ? entry.field : ''

    if (!nodeId) {
      pushError(i, null, field, 'INVALID_VALUE', 'Operation is missing a valid node_id')
      continue
    }
    if (!field) {
      pushError(i, nodeId, field, 'UNKNOWN_FIELD', 'Operation is missing a valid field name')
      continue
    }

    const node = graph.getNode(nodeId)
    if (!node) {
      pushError(i, nodeId, field, 'NODE_NOT_FOUND', `Node "${nodeId}" not found`)
      continue
    }
    if (isNodeLocked(node)) {
      pushError(i, nodeId, field, 'INVALID_VALUE', `Node "${nodeId}" is locked`)
      continue
    }

    // R4: Composite textStyle binding
    if (field === 'textStyle') {
      const rawValue = entry?.value !== undefined ? entry.value : entry?.variable_id
      const expanded: PlannedOp[] = []
      const subErrors: BatchBindErrorEntry[] = []
      const ok = validateTextStyleExpansion(graph, i, nodeId, rawValue, expanded, subErrors)
      if (!ok) {
        failingIndices.add(i)
        for (const err of subErrors) {
          getFieldStats(byField, err.field).rejected++
          errors.push({
            index: err.index,
            node_id: err.node_id,
            field: err.field,
            code: err.code,
            reason: clampReason(err.reason),
          })
        }
        continue
      }
      for (const op of expanded) {
        const currentBinding = node.boundVariables[op.field]
        if (currentBinding === op.variableId) {
          unchanged++
          getFieldStats(byField, `textStyle.${op.field}`).unchanged++
        } else {
          wouldBind++
          getFieldStats(byField, `textStyle.${op.field}`).bind++
          planned.push(op)
          if (!sampleSet.has(nodeId) && sampleIds.length < MAX_SAMPLE_NODE_IDS) {
            sampleSet.add(nodeId)
            sampleIds.push(nodeId)
          }
        }
      }
      continue
    }

    const rawRef = entry?.variable_id !== undefined ? entry.variable_id : entry?.value
    const variableId = rawRef === null ? null : typeof rawRef === 'string' ? rawRef : undefined

    if (variableId === undefined) {
      pushError(i, nodeId, field, 'INVALID_VALUE', 'Each operation requires variable_id (string or null)')
      continue
    }

    const allowedTypes = allowedVariableTypesForField(field)
    if (!allowedTypes) {
      pushError(i, nodeId, field, 'UNKNOWN_FIELD', unknownFieldReason(field))
      continue
    }

    const currentBinding = node.boundVariables[field]
    if (variableId === null) {
      if (!currentBinding) {
        unchanged++
        getFieldStats(byField, field).unchanged++
      } else {
        wouldUnbind++
        getFieldStats(byField, field).unbind++
        planned.push({ nodeId, field, variableId: null, kind: 'unbind' })
        if (!sampleSet.has(nodeId) && sampleIds.length < MAX_SAMPLE_NODE_IDS) {
          sampleSet.add(nodeId)
          sampleIds.push(nodeId)
        }
      }
      continue
    }

    const variable = resolveVariableByIdOrName(graph, variableId)
    if (!variable) {
      pushError(i, nodeId, field, 'VARIABLE_NOT_FOUND', `No variable with id "${variableId}" in the document`)
      continue
    }
    if (!allowedTypes.includes(variable.type as VariableType)) {
      pushError(
        i,
        nodeId,
        field,
        'TYPE_MISMATCH',
        `Variable "${variable.name}" has type ${variable.type}, expected ${allowedTypes.join(' or ')} for "${field}"`,
      )
      continue
    }
    if (!isScopeAllowed(variable, field)) {
      pushError(
        i,
        nodeId,
        field,
        'SCOPE_NOT_ALLOWED',
        `Variable "${variable.name}" scopes do not allow "${field}"`,
      )
      continue
    }

    if (currentBinding === variable.id) {
      unchanged++
      getFieldStats(byField, field).unchanged++
      continue
    }

    wouldBind++
    getFieldStats(byField, field).bind++
    planned.push({ nodeId, field, variableId: variable.id, kind: 'bind' })
    if (!sampleSet.has(nodeId) && sampleIds.length < MAX_SAMPLE_NODE_IDS) {
      sampleSet.add(nodeId)
      sampleIds.push(nodeId)
    }
  }

  // All-or-nothing: reject the entire batch if any operation failed validation.
  if (errors.length > 0) {
    errors.sort((a, b) => a.index - b.index || a.field.localeCompare(b.field))
    const failingOpCount = failingIndices.size
    return {
      ok: false,
      code: 'BATCH_VALIDATION_FAILED' as const,
      message: `Batch rejected: ${failingOpCount} of ${ops.length} operations failed validation; nothing was written`,
      applied: 0,
      errors,
    }
  }

  if (dryRun) {
    return {
      total: ops.length,
      would_bind: wouldBind,
      would_unbind: wouldUnbind,
      unchanged,
      rejected: 0,
      by_field: byField,
      rejections: [],
      sample_node_ids: sampleIds,
      applied: false,
    }
  }

  // Pass 2: apply all validated operations.
  const api = new OpenPencilAPI(figma)
  for (const op of planned) {
    if (op.kind === 'unbind') {
      api.unbindVariable(op.nodeId, op.field)
    } else if (op.variableId) {
      applySingleBinding(graph, figma, api, op.nodeId, op.field, op.variableId, Boolean(op.isTextStyleSubfield))
    }
  }

  return {
    total: ops.length,
    would_bind: wouldBind,
    would_unbind: wouldUnbind,
    unchanged,
    rejected: 0,
    by_field: byField,
    rejections: [],
    sample_node_ids: sampleIds,
    applied: true,
  }
}

function collectScopedNodes(
  graph: SceneGraph,
  pageId: string,
  scopeIds: string[] | undefined,
): { nodes: SceneNode[]; missingIds: string[] } {
  const roots: SceneNode[] = []
  const missingIds: string[] = []
  if (scopeIds && scopeIds.length > 0) {
    for (const id of scopeIds) {
      const node = graph.getNode(id)
      if (!node) missingIds.push(id)
      else roots.push(node)
    }
  } else {
    const page = graph.getNode(pageId)
    if (page) {
      for (const childId of page.childIds) {
        const child = graph.getNode(childId)
        if (child) roots.push(child)
      }
    }
  }

  const visited = new Set<string>()
  const nodes: SceneNode[] = []
  const stack = [...roots].reverse()
  while (stack.length > 0) {
    const node = stack.pop()!
    if (visited.has(node.id)) continue
    visited.add(node.id)
    nodes.push(node)
    for (let i = node.childIds.length - 1; i >= 0; i--) {
      const child = graph.getNode(node.childIds[i])
      if (child) stack.push(child)
    }
  }
  return { nodes, missingIds }
}

export function execBindVariablesByValue(
  graph: SceneGraph,
  figma: FigmaAPI,
  pageId: string,
  args: Record<string, unknown>,
  overrideScopeIds?: string[],
) {
  const scope = args.scope as { ids?: string[] } | undefined
  const scopeIds = overrideScopeIds ?? (Array.isArray(scope?.ids) ? scope.ids.map(String) : undefined)

  // Restrict to one collection if specified.
  let collectionId: string | undefined
  if (args.collection !== undefined && args.collection !== null) {
    const col = resolveCollection(graph, String(args.collection))
    if (isTokenError(col)) return col
    collectionId = col.id
  }

  const rawTypes = Array.isArray(args.types) ? args.types.map(String) : ['COLOR', 'FLOAT']
  const includeColor = rawTypes.includes('COLOR')
  const includeFloat = rawTypes.includes('FLOAT')
  const fieldFilter = Array.isArray(args.fields) ? new Set(args.fields.map(String)) : null
  // Deliberately defaults to true for safety (Spec 60).
  const dryRun = args.dry_run !== false

  const { nodes, missingIds } = collectScopedNodes(graph, pageId, scopeIds)
  if (scopeIds && scopeIds.length > 0 && missingIds.length === scopeIds.length) {
    return tokenError('NOT_FOUND', `None of the requested scope.ids were found: ${missingIds.join(', ')}`)
  }

  // Build value -> candidate variable IDs index ONCE (linear scan).
  const colorIndex = new Map<string, string[]>()
  const floatIndex = new Map<number, string[]>()
  for (const variable of graph.getLiveVariables()) {
    if (collectionId && variable.collectionId !== collectionId) continue
    if (!collectionId && isHiddenFromPublishing(variable)) continue
    if (variableIsFormula(graph, variable)) continue

    const col = graph.variableCollections.get(variable.collectionId)
    if (!col) continue
    const resolved = graph.resolveVariable(variable.id, col.defaultModeId)
    if (resolved === undefined || resolved === null) continue

    if (includeColor && variable.type === 'COLOR' && typeof resolved === 'object' && 'r' in resolved) {
      const key = colorKey(resolved as Color)
      const list = colorIndex.get(key)
      if (list) list.push(variable.id)
      else colorIndex.set(key, [variable.id])
    } else if (includeFloat && variable.type === 'FLOAT' && typeof resolved === 'number' && Number.isFinite(resolved)) {
      const list = floatIndex.get(resolved)
      if (list) list.push(variable.id)
      else floatIndex.set(resolved, [variable.id])
    }
  }

  const byField: Record<string, FieldStats> = {}
  const rejections: RejectionEntry[] = []
  let totalRejected = 0
  for (let i = 0; i < missingIds.length; i++) {
    totalRejected++
    if (rejections.length < MAX_REJECTIONS_LISTED) {
      rejections.push({
        index: i,
        node_id: missingIds[i],
        field: '',
        code: 'NOT_FOUND',
        message: `Scope node "${missingIds[i]}" not found`,
      })
    }
  }

  const ambiguous: { node_id: string; field: string; value: string | number; candidate_variable_ids: string[] }[] = []
  const matchedCounts = new Map<string, { value: string | number; variable_id: string; count: number }>()
  const planned: PlannedOp[] = []
  const sampleIds: string[] = []
  const sampleSet = new Set<string>()
  let unchanged = 0
  let totalChecked = 0

  const recordMatch = (nodeId: string, field: string, value: string | number, candidates: string[] | undefined) => {
    if (!candidates || candidates.length === 0) return
    if (candidates.length > 1) {
      ambiguous.push({ node_id: nodeId, field, value, candidate_variable_ids: candidates })
      return
    }
    const variableId = candidates[0]
    getFieldStats(byField, field).bind++
    planned.push({ nodeId, field, variableId, kind: 'bind' })
    const key = `${variableId}:${String(value)}`
    const prev = matchedCounts.get(key)
    if (prev) prev.count++
    else matchedCounts.set(key, { value, variable_id: variableId, count: 1 })
    if (!sampleSet.has(nodeId) && sampleIds.length < MAX_SAMPLE_NODE_IDS) {
      sampleSet.add(nodeId)
      sampleIds.push(nodeId)
    }
  }

  const allowedFloatFields = fieldFilter
    ? [...fieldFilter].filter((f) => FLOAT_FIELDS.has(f) || EFFECT_FLOAT_FIELD_RE.test(f))
    : [...DEFAULT_FLOAT_BIND_FIELDS]

  for (const node of nodes) {
    if (isNodeLocked(node)) continue

    if (includeColor) {
      node.fills.forEach((fill, i) => {
        if (fill.type !== 'SOLID' || !fill.visible) return
        const field = `fills/${i}/color`
        if (fieldFilter && !fieldFilter.has(field)) return
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          return
        }
        const key = colorKey(fill.color)
        recordMatch(node.id, field, key, colorIndex.get(key))
      })

      node.strokes.forEach((stroke, i) => {
        if (!stroke.visible) return
        const field = `strokes/${i}/color`
        if (fieldFilter && !fieldFilter.has(field)) return
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          return
        }
        const key = colorKey(stroke.color)
        recordMatch(node.id, field, key, colorIndex.get(key))
      })

      node.effects.forEach((effect, i) => {
        if (!effect.visible || !SHADOWS.has(effect.type)) return
        const field = `effects/${i}/color`
        if (fieldFilter && !fieldFilter.has(field)) return
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          return
        }
        const key = colorKey(effect.color)
        recordMatch(node.id, field, key, colorIndex.get(key))
      })
    }

    if (includeFloat) {
      for (const field of allowedFloatFields) {
        if (
          (field === 'itemSpacing' ||
            field === 'counterAxisSpacing' ||
            field === 'paddingLeft' ||
            field === 'paddingRight' ||
            field === 'paddingTop' ||
            field === 'paddingBottom') &&
          node.layoutMode === 'NONE'
        ) {
          continue
        }
        const val = (node as unknown as Record<string, unknown>)[field]
        if (typeof val !== 'number' || !Number.isFinite(val)) continue
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          continue
        }
        recordMatch(node.id, field, val, floatIndex.get(val))
      }
    }
  }

  if (planned.length > MAX_BATCH_BIND_OPERATIONS) {
    return {
      error: `Matched ${planned.length} operations; maximum is ${MAX_BATCH_BIND_OPERATIONS} per call`,
      code: 'LIMIT_EXCEEDED' as const,
      max_operations: MAX_BATCH_BIND_OPERATIONS,
      next_index: MAX_BATCH_BIND_OPERATIONS,
      applied: false,
    }
  }

  if (!dryRun) {
    const api = new OpenPencilAPI(figma)
    for (const op of planned) {
      if (!op.variableId) continue
      const apiVar = figma.variables.getVariableById(op.variableId)
      if (!apiVar) continue
      api.bindVariable(op.nodeId, op.field, apiVar)
    }
  }

  return {
    total: totalChecked,
    would_bind: planned.length,
    would_unbind: 0,
    unchanged,
    rejected: totalRejected,
    by_field: byField,
    rejections,
    ambiguous,
    matched_values: [...matchedCounts.values()],
    sample_node_ids: sampleIds,
    applied: !dryRun,
  }
}
