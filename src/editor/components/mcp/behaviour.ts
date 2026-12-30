// Spec 61 R6: self-describing behaviour contract, suggestion-bearing errors, and auto_bind scaffolding.
import type { ComponentPropertyDefinition, SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  BEHAVIOUR_KINDS,
  behaviourContract,
  behaviourProperties,
  guessOnOff,
  missingBindings,
  readBehaviour,
  recommendedBindings,
  type BehaviourKind,
  type BehaviourSpec,
} from '@open-pencil/scene-graph/behaviours'
import { OpenPencilAPI } from '@open-pencil/core/openpencil-api'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { componentError } from './errors.ts'

export interface BehaviourKindDescription {
  kind: BehaviourKind
  values: Array<{ id: string; type: string; required: boolean }>
  parts: Array<{ id: string; required: boolean; recommended: boolean }>
  summary: string
}

/**
 * Generates the kind contract table directly from `BEHAVIOUR_KINDS` and `behaviourContract`
 * so documentation and `get_behaviour` (no ID) output cannot drift from the contract (R6.1).
 */
export function describeBehaviourKinds(): BehaviourKindDescription[] {
  return BEHAVIOUR_KINDS.map((kind) => {
    const contract = behaviourContract(kind)
    const values = contract.values.map((v) => ({ id: v.id, type: v.type, required: v.required }))
    const parts = contract.parts.map((p) => ({
      id: p.id,
      required: p.required,
      recommended: Boolean(p.recommended),
    }))
    const valueText =
      values.length > 0
        ? values.map((v) => `${v.id} (${v.type}${v.required ? ', required' : ''})`).join(', ')
        : 'no values'
    const partText =
      parts.length > 0
        ? parts
            .map((p) => `${p.id}${p.required ? ' (required)' : p.recommended ? ' (recommended)' : ''}`)
            .join(', ')
        : 'no parts'
    return { kind, values, parts, summary: `${kind}: ${valueText}; ${partText}` }
  })
}

/** Levenshtein edit distance (small strings only). */
function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  const prev = new Array<number>(b.length + 1)
  const curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]
  }
  return prev[b.length]
}

/**
 * Ranks candidate contract IDs: case-insensitive equality, then substring, then edit distance <= 2.
 */
export function suggestContractId(input: string, candidates: readonly string[]): string | null {
  const q = input.trim().toLowerCase()
  if (!q || candidates.length === 0) return null
  const exact = candidates.find((c) => c.toLowerCase() === q)
  if (exact) return exact
  const substr = candidates.find((c) => {
    const cl = c.toLowerCase()
    return cl.includes(q) || q.includes(cl)
  })
  if (substr) return substr
  let best: { id: string; dist: number } | null = null
  for (const c of candidates) {
    const dist = editDistance(q, c.toLowerCase())
    if (dist <= 2 && (!best || dist < best.dist)) {
      best = { id: c, dist }
    }
  }
  return best?.id ?? null
}

function listedIds(items: readonly string[]): string {
  return items.length > 0 ? items.map((id) => `"${id}"`).join(', ') : 'none'
}

export interface AutoBindGuess {
  slot: string
  property: string
  reason: string
}

/**
 * Finds the unique owner node for behaviour resolution (variant -> parent COMPONENT_SET).
 */
function resolveBehaviourOwner(graph: SceneGraph, id: string): SceneNode | undefined {
  const node = graph.getNode(id)
  if (!node) return undefined
  if (node.type === 'COMPONENT' && node.parentId) {
    const parent = graph.getNode(node.parentId)
    if (parent?.type === 'COMPONENT_SET') return parent
  }
  return node
}

/**
 * Validates unknown value/part IDs against `behaviourContract` before calling core `setBehaviour`,
 * producing `BEHAVIOUR_VALUE_UNKNOWN` / `BEHAVIOUR_SLOT_UNKNOWN` with ranked suggestions (R6.2).
 */
function validateSpecIds(spec: BehaviourSpec): void {
  const contract = behaviourContract(spec.kind)
  const bindable = contract.values
    .filter((v) => v.type === 'boolean' || v.type === 'text')
    .map((v) => v.id)
  for (const valueId of Object.keys(spec.values ?? {})) {
    if (!bindable.includes(valueId)) {
      const suggestion = suggestContractId(valueId, bindable)
      const hint = suggestion ? `did you mean "${suggestion}"? ` : ''
      componentError(
        'BEHAVIOUR_VALUE_UNKNOWN',
        `A ${spec.kind} has no boolean or text value "${valueId}"; ${hint}It has ${listedIds(bindable)}.`,
      )
    }
  }
  const partIds = contract.parts.map((p) => p.id)
  for (const partId of Object.keys(spec.parts ?? {})) {
    if (!partIds.includes(partId)) {
      const suggestion = suggestContractId(partId, partIds)
      const hint = suggestion ? `did you mean "${suggestion}"? ` : ''
      componentError(
        'BEHAVIOUR_SLOT_UNKNOWN',
        `A ${spec.kind} has no part "${partId}"; ${hint}It has ${listedIds(partIds)}.`,
      )
    }
  }
}

/**
 * Attempts to auto-bind required values/parts that have exactly one matching candidate property (R6.3).
 */
function applyAutoBind(
  spec: BehaviourSpec,
  properties: readonly ComponentPropertyDefinition[],
): { spec: BehaviourSpec; guessed: AutoBindGuess[] } {
  const contract = behaviourContract(spec.kind)
  const next: BehaviourSpec = {
    ...spec,
    values: spec.values ? { ...spec.values } : {},
    parts: spec.parts ? { ...spec.parts } : {},
  }
  const guessed: AutoBindGuess[] = []

  for (const val of contract.values) {
    if (!val.required || (val.type !== 'boolean' && val.type !== 'text')) continue
    if (next.values && next.values[val.id] !== undefined) continue
    const allowedTypes: ComponentPropertyDefinition['type'][] =
      val.type === 'text' ? ['TEXT'] : ['BOOLEAN', 'VARIANT']
    const typed = properties.filter((p) => allowedTypes.includes(p.type))
    const exact = typed.filter((p) => p.name.trim().toLowerCase() === val.id.toLowerCase())
    if (exact.length === 1) {
      const prop = exact[0]
      if (prop.type === 'VARIANT') {
        const { on, off } = guessOnOff(prop.variantOptions ?? [])
        next.values![val.id] = { property: prop.name, on, off }
      } else {
        next.values![val.id] = prop.name
      }
      guessed.push({ slot: val.id, property: prop.name, reason: 'exact name match' })
    } else if (exact.length === 0 && typed.length === 1) {
      const prop = typed[0]
      if (prop.type === 'VARIANT') {
        const { on, off } = guessOnOff(prop.variantOptions ?? [])
        next.values![val.id] = { property: prop.name, on, off }
        guessed.push({ slot: val.id, property: prop.name, reason: 'single candidate property (guessOnOff)' })
      } else {
        next.values![val.id] = prop.name
        guessed.push({ slot: val.id, property: prop.name, reason: 'single candidate property' })
      }
    }
  }

  for (const part of contract.parts) {
    if (!part.required) continue
    if (next.parts && next.parts[part.id] !== undefined) continue
    const slots = properties.filter((p) => p.type === 'SLOT')
    const exact = slots.filter((p) => p.name.trim().toLowerCase() === part.id.toLowerCase())
    if (exact.length === 1) {
      next.parts![part.id] = exact[0].name
      guessed.push({ slot: part.id, property: exact[0].name, reason: 'exact slot name match' })
    } else if (exact.length === 0 && slots.length === 1) {
      next.parts![part.id] = slots[0].name
      guessed.push({ slot: part.id, property: slots[0].name, reason: 'single candidate slot' })
    }
  }

  if (next.values && Object.keys(next.values).length === 0) delete next.values
  if (next.parts && Object.keys(next.parts).length === 0) delete next.parts
  return { spec: next, guessed }
}

/**
 * Formats missing & recommended bindings from the stored behaviour contract.
 */
function buildMissingReport(graph: SceneGraph, owner: SceneNode): {
  missing: Array<{ id: string; kind: 'value' | 'part'; required: boolean }>
  recommended: string[]
} {
  const stored = readBehaviour(owner)
  if (!stored) {
    return { missing: [], recommended: [] }
  }
  const contract = behaviourContract(stored.kind)
  const valueIds = new Set(contract.values.map((v) => v.id))
  const missingIds = missingBindings(graph, owner, stored)
  const recommended = recommendedBindings(graph, owner, stored)
  return {
    missing: missingIds.map((id) => ({
      id,
      kind: valueIds.has(id) ? ('value' as const) : ('part' as const),
      required: true,
    })),
    recommended,
  }
}

export function executeSetBehaviour(
  graph: SceneGraph,
  figma: FigmaAPI,
  args: { id: string; behaviour: BehaviourSpec | null; auto_bind?: boolean },
): Record<string, unknown> {
  const owner = resolveBehaviourOwner(graph, args.id)
  if (!owner) {
    componentError('NODE_NOT_FOUND', `Node "${args.id}" not found`)
  }
  const openpencil = new OpenPencilAPI(figma)
  if (args.behaviour === null) {
    openpencil.getBehaviour(args.id)?.remove()
    return { ok: true, missing: [], recommended: [], guessed: [] }
  }
  validateSpecIds(args.behaviour)
  let spec = args.behaviour
  let guessed: AutoBindGuess[] = []
  if (args.auto_bind) {
    const properties = behaviourProperties(graph, owner)
    const bound = applyAutoBind(spec, properties)
    spec = bound.spec
    guessed = bound.guessed
  }
  try {
    const handle = openpencil.setBehaviour(args.id, spec)
    const json = handle.toJSON() as Record<string, unknown>
    const report = buildMissingReport(graph, owner)
    return {
      ...json,
      missing: report.missing,
      recommended: report.recommended,
      guessed,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('has no boolean or text value')) {
      componentError('BEHAVIOUR_VALUE_UNKNOWN', message)
    }
    if (message.includes('has no part')) {
      componentError('BEHAVIOUR_SLOT_UNKNOWN', message)
    }
    throw err
  }
}
