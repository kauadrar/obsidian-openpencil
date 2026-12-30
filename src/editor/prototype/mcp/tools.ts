// MCP tool definitions and Valibot schemas for all Spec 55 prototype_* tools.
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import {
  ACTION_OPTIONS,
  ANIMATION_OPTIONS,
  CONDITION_OPERATOR_OPTIONS,
  DEVICE_PRESETS,
  DIRECTION_OPTIONS,
  EASING_OPTIONS,
  normalizeEnumInput,
  normalizeScrollBehaviorInput,
  OVERFLOW_DIRECTION_OPTIONS,
  OVERLAY_POSITION_OPTIONS,
  PROPAGATE_MATCH_BY_OPTIONS,
  SCROLL_AXIS_OPTIONS,
  SCROLL_BEHAVIOR_OPTIONS,
  TRIGGER_OPTIONS,
} from '../interactions.ts'

const DEVICE_PRESET_ENUM = [
  DEVICE_PRESETS[0].name,
  ...DEVICE_PRESETS.slice(1).map((p) => p.name),
  'Custom',
] as [string, ...string[]]
const TAP_TRIGGER_ENUM = ['ON_CLICK', 'MOUSE_DOWN', 'MOUSE_UP', 'MOUSE_ENTER', 'MOUSE_LEAVE'] as const

const commonDocArgs = {
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
}

const triggerPicklist = v.picklist(TRIGGER_OPTIONS.map((o) => o.value) as [string, ...string[]])
const actionPicklist = v.picklist(ACTION_OPTIONS.map((o) => o.value) as [string, ...string[]])
const animationPicklist = v.picklist(ANIMATION_OPTIONS.map((o) => o.value) as [string, ...string[]])
const directionPicklist = v.picklist(DIRECTION_OPTIONS.map((o) => o.value) as [string, ...string[]])
const easingPicklist = v.picklist(EASING_OPTIONS.map((o) => o.value) as [string, ...string[]])
const overlayPositionPicklist = v.picklist([...OVERLAY_POSITION_OPTIONS] as [string, ...string[]])
const scrollAxisPicklist = v.picklist([...SCROLL_AXIS_OPTIONS] as [string, ...string[]])
const operatorPicklist = v.picklist([...CONDITION_OPERATOR_OPTIONS] as [string, ...string[]])
const overflowDirectionPicklist = v.picklist([...OVERFLOW_DIRECTION_OPTIONS] as [string, ...string[]])
const scrollBehaviorPicklist = v.picklist([...SCROLL_BEHAVIOR_OPTIONS] as [string, ...string[]])
const propagateMatchByPicklist = v.picklist(['NAME', 'TYPE', 'name', 'type', 'nodeId'] as const)

// Loose, so that validateTrigger sees a misspelled field and can refuse it instead of it being stripped.
const triggerSchema = v.looseObject({
  type: triggerPicklist,
  delayMs: v.optional(v.number()),
  key: v.optional(v.string()),
  scrollAxis: v.optional(scrollAxisPicklist),
  scrollThresholdPx: v.optional(v.number()),
})

const overlaySchema = v.object({
  position: v.optional(overlayPositionPicklist),
  offsetX: v.optional(v.number()),
  offsetY: v.optional(v.number()),
  closeOnOutside: v.optional(v.boolean()),
  dimColor: v.optional(v.string()),
  dimOpacity: v.optional(v.number()),
})

const primitiveValueSchema = v.union([v.string(), v.number(), v.boolean()])

const setVariablePayloadSchema = v.object({
  variableId: v.string(),
  value: primitiveValueSchema,
})

const conditionPayloadSchema = v.object({
  variableId: v.string(),
  operator: operatorPicklist,
  value: primitiveValueSchema,
})

const leafActionSchema = v.object({
  type: actionPicklist,
  destinationId: v.optional(v.nullable(v.string())),
  destinationPageId: v.optional(v.string()),
  url: v.optional(v.string()),
  overlay: v.optional(overlaySchema),
  collectionId: v.optional(v.string()),
  modeId: v.optional(v.string()),
  scopeFrameId: v.optional(v.string()),
  variable: v.optional(setVariablePayloadSchema),
  componentId: v.optional(v.string()),
  condition: v.optional(conditionPayloadSchema),
})

const actionSchema = v.object({
  type: actionPicklist,
  destinationId: v.optional(v.nullable(v.string())),
  destinationPageId: v.optional(v.string()),
  url: v.optional(v.string()),
  overlay: v.optional(overlaySchema),
  collectionId: v.optional(v.string()),
  modeId: v.optional(v.string()),
  scopeFrameId: v.optional(v.string()),
  variable: v.optional(setVariablePayloadSchema),
  componentId: v.optional(v.string()),
  condition: v.optional(conditionPayloadSchema),
  ifActions: v.optional(v.array(v.any())),
  elseActions: v.optional(v.array(v.any())),
})

const animationSchema = v.object({
  type: v.optional(animationPicklist),
  direction: v.optional(directionPicklist),
  durationMs: v.optional(v.number()),
  easing: v.optional(easingPicklist),
})

const updateActionSchema = v.object({
  type: v.optional(actionPicklist),
  destinationId: v.optional(v.nullable(v.string())),
  destinationPageId: v.optional(v.string()),
  url: v.optional(v.string()),
  overlay: v.optional(overlaySchema),
  collectionId: v.optional(v.string()),
  modeId: v.optional(v.string()),
  scopeFrameId: v.optional(v.string()),
  variable: v.optional(setVariablePayloadSchema),
  componentId: v.optional(v.string()),
  condition: v.optional(conditionPayloadSchema),
  ifActions: v.optional(v.array(leafActionSchema)),
  elseActions: v.optional(v.array(leafActionSchema)),
})

const batchOpSchema = v.union([
  v.strictObject({
    op: v.literal('add'),
    ref: v.optional(v.string()),
    sourceNodeId: v.string(),
    trigger: triggerSchema,
    action: actionSchema,
    animation: v.optional(animationSchema),
  }),
  v.strictObject({
    op: v.literal('update'),
    interactionId: v.string(),
    trigger: v.optional(triggerSchema),
    action: v.optional(updateActionSchema),
    animation: v.optional(animationSchema),
  }),
  v.strictObject({
    op: v.literal('remove'),
    interactionId: v.string(),
  }),
])

export interface PrototypeToolDef {
  name: string
  description: string
  schema: ReturnType<typeof v.strictObject>
  /** Validates calls when it is looser than the listed `schema`, so the handler can answer with its own code. */
  accepts?: v.GenericSchema
}

export const PROTOTYPE_MCP_TOOLS: readonly PrototypeToolDef[] = [
  {
    name: 'prototype_get_state',
    description:
      'Read the full prototype state for a page (or all pages with page_id: "*"): presentation settings, flows, interactions (with broken destinations preserved as destinationName: null), and live Present player status. Read-only; never marks the document dirty.',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_list_frames',
    description:
      'List top-level frames on a page with id, name, isFlowStart, and validDestination: true. Set all_pages: true to list top-level frames across every page with pageId and pageName for cross-page destinations. Read-only.',
    schema: v.strictObject({
      ...commonDocArgs,
      all_pages: v.optional(v.boolean()),
    }),
  },
  {
    name: 'prototype_audit',
    description:
      'Audit the prototype graph (BFS per flow; use page_id: "*" for all pages, or flowId to audit one flow). Reports reachable frames, orphans, deadEnds (overlays excluded), brokenLinks (NODE_NOT_FOUND, NOT_A_FRAME, PAGE_MISMATCH, BAD_URL), duplicateTriggers, and summary counts. Read-only; allowed on mobile.',
    schema: v.strictObject({
      ...commonDocArgs,
      flowId: v.optional(v.string()),
    }),
  },
  {
    name: 'prototype_add_flow',
    description:
      'Add a prototype flow starting at a top-level frame on the page. Name defaults to "Flow N". Returns the created flow id, name, startNodeId, and startNodeName. Fails with FLOW_EXISTS for duplicate starts or NOT_TOP_LEVEL/NOT_A_FRAME for invalid nodes. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      startNodeId: v.string(),
      name: v.optional(v.string()),
    }),
  },
  {
    name: 'prototype_rename_flow',
    description:
      'Rename an existing prototype flow (trimmed, 1-60 characters). Returns the updated flow and changed flag. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      flowId: v.string(),
      name: v.string(),
    }),
  },
  {
    name: 'prototype_remove_flow',
    description:
      'Remove a prototype flow by flowId. Removes the flow entry only; interactions on nodes are kept. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      flowId: v.string(),
    }),
  },
  {
    name: 'prototype_add_interaction',
    description:
      'Add a prototype interaction (wire) to any node on the page (including instance children). Cross-page destinations are allowed globally (optional destinationPageId validated with PAGE_MISMATCH; never pass "pageId:nodeId"). OPEN_OVERLAY / SWAP_OVERLAY default overlay.position to "CENTER" when omitted. Enum inputs are accepted case-insensitively and normalized to uppercase. Direction is stored only for PUSH, SLIDE_IN, SLIDE_OUT, MOVE_IN, MOVE_OUT; direction on other types is ignored and reported in ignoredFields. delayMs is only allowed on AFTER_DELAY, key on KEY, scrollAxis and scrollThresholdPx on ON_SCROLL (BAD_TRIGGER otherwise). SET_VARIABLE_MODE validates collectionId/modeId against document variables. Trigger compatibility: ON_CLICK/AFTER_DELAY work on web & mobile; MOUSE_ENTER/LEAVE/DOWN/UP are web-only; KEY is keyboard-only; WHILE_HOVERING/WHILE_PRESSING/ON_DRAG are stored only (not yet run in Present). One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      sourceNodeId: v.string(),
      trigger: triggerSchema,
      action: actionSchema,
      animation: v.optional(animationSchema),
    }),
  },
  {
    name: 'prototype_batch_interactions',
    description:
      'Atomically apply 1..1000 add/update/remove interaction operations in one undo step. Optional add.ref lets later ops reference the new interaction via interactionId: "ref:<ref>". Set dryRun: true to validate and preview without writing. All-or-nothing: any failing op aborts with BATCH_FAILED (details.index, details.cause) and writes nothing.',
    schema: v.strictObject({
      ...commonDocArgs,
      ops: v.array(batchOpSchema),
      dryRun: v.optional(v.boolean()),
    }),
  },
  {
    name: 'prototype_propagate_interactions',
    description:
      'One-shot copy of interactions from sourceNodeId to strict descendant target nodes inside targetScope (array of node IDs, or legacy { componentId | pageId | nodeIds }). matchBy, case-insensitive: "name" (default) or "type" for a targetScope list (exact case-sensitive name match; never attaches to root containers or source node); "name" (default) or "nodeId" for an object targetScope. A supplied interaction is validated and written instead of the source interactions. Returns matched, skipped, skippedReasons. A source interaction that names a deleted variable or collection is not copied and is listed with interactionId and reason DELETED_VARIABLE or DELETED_COLLECTION; if none is left to copy, targets are unchanged. A source with no interactions (and none supplied) changes nothing: each matched target is skipped with reason NO_SOURCE_INTERACTIONS. Supports dryRun. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      sourceNodeId: v.string(),
      targetScope: v.union([
        v.array(v.string()),
        v.strictObject({
          componentId: v.optional(v.string()),
          pageId: v.optional(v.string()),
          nodeIds: v.optional(v.array(v.string())),
        }),
      ]),
      matchBy: v.optional(propagateMatchByPicklist),
      interaction: v.optional(
        v.object({
          trigger: triggerSchema,
          action: actionSchema,
          animation: v.optional(animationSchema),
        }),
      ),
      mode: v.optional(v.picklist(['replace', 'append'])),
      dryRun: v.optional(v.boolean()),
    }),
  },
  {
    name: 'prototype_update_interaction',
    description:
      'Partially update an existing interaction by interactionId. Enum inputs are accepted case-insensitively and normalized to uppercase. Changing action.type clears fields that do not apply to the new type and reports them in clearedFields. Non-directional animations ignore direction and report it in ignoredFields. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      interactionId: v.string(),
      trigger: v.optional(triggerSchema),
      action: v.optional(updateActionSchema),
      animation: v.optional(animationSchema),
      overflowDirection: v.optional(overflowDirectionPicklist),
      scrollBehavior: v.optional(scrollBehaviorPicklist),
    }),
  },
  {
    name: 'prototype_remove_interaction',
    description: 'Remove a single prototype interaction (wire) by interactionId. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      interactionId: v.string(),
    }),
  },
  {
    name: 'prototype_clear_node_interactions',
    description:
      'Remove all prototype interactions on a node in a single undo step. Returns removedCount.',
    schema: v.strictObject({
      ...commonDocArgs,
      nodeId: v.string(),
    }),
  },
  {
    name: 'prototype_list_device_presets',
    description:
      'List built-in Present device presets with name, width, and height, plus Custom device requirements. Read-only.',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_get_presentation_settings',
    description:
      'Read the resolved presentation settings (device, width, height, backgroundColor, source) for a page. Read-only.',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_set_presentation_settings',
    description:
      'Update presentation settings for a page. device must be a built-in preset name or "Custom" with positive width and height. backgroundColor must be #RRGGBB, #RRGGBBAA, or "auto" to restore inference. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      device: v.optional(v.picklist(DEVICE_PRESET_ENUM)),
      width: v.optional(v.number()),
      height: v.optional(v.number()),
      backgroundColor: v.optional(v.string()),
    }),
  },
  {
    name: 'prototype_set_flow_presentation',
    description:
      'Update per-flow presentation overrides (device, width, height, backgroundColor). Use "auto" for backgroundColor to fall back to page/inferred backdrop. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      flowId: v.string(),
      device: v.optional(v.picklist(DEVICE_PRESET_ENUM)),
      width: v.optional(v.number()),
      height: v.optional(v.number()),
      backgroundColor: v.optional(v.string()),
    }),
  },
  {
    name: 'prototype_present_open',
    description:
      'Open the fullscreen Present player on the requested flowId (or first flow, else first top-level frame). If already open, switches to the flow and restarts it. Edits appear live; open restarts the flow.',
    schema: v.strictObject({
      ...commonDocArgs,
      flowId: v.optional(v.string()),
    }),
  },
  {
    name: 'prototype_present_close',
    description: 'Close the fullscreen Present player. No-op when already closed.',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_present_back',
    description: 'Navigate back in the Present player history. Returns moved: false at the start of history.',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_present_forward',
    description: 'Navigate forward in the Present player history. Returns moved: false at the end of history.',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_present_restart',
    description: 'Restart the active flow in the Present player (same as pressing R).',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_present_switch_flow',
    description: 'Switch the Present player to another flow by flowId and restart it.',
    schema: v.strictObject({
      ...commonDocArgs,
      flowId: v.string(),
    }),
  },
  {
    name: 'prototype_present_set_controls',
    description: 'Show or hide the Present player controls bar (same as pressing backslash).',
    schema: v.strictObject({
      ...commonDocArgs,
      visible: v.boolean(),
    }),
  },
  {
    name: 'prototype_present_get_state',
    description:
      'Inspect the live Present player state (flow, current frame, overlay stack, viewport, scale, backdropColor, pendingLink, hotspots). Returns { running: false } when closed. Read-only.',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'prototype_present_tap',
    description:
      'Trigger a hotspot interaction in the open Present player using the same handler path as a real click. Allowed triggers: ON_CLICK (default), MOUSE_DOWN, MOUSE_UP, MOUSE_ENTER, MOUSE_LEAVE.',
    schema: v.strictObject({
      ...commonDocArgs,
      nodeId: v.string(),
      trigger: v.optional(v.picklist(TAP_TRIGGER_ENUM)),
    }),
  },
  {
    name: 'prototype_present_screenshot',
    description:
      'Capture the open Present player viewport (backdrop, frame, optional overlay dim/card; excludes controls, toast, hotspot flash, link dialog) as an MCP PNG image content block followed by JSON metadata ({ frameId, width, height, scale, bytes, source }). scale must be a number between 1 and 3 (decimals allowed, default 1). Read-only.',
    schema: v.strictObject({
      ...commonDocArgs,
      scale: v.optional(v.pipe(v.number(), v.minValue(1), v.maxValue(3))),
      includeOverlays: v.optional(v.boolean()),
    }),
    // Any scale reaches the handler, which answers SCALE_OUT_OF_RANGE or INVALID_INPUT (Spec 64 §9).
    accepts: v.strictObject({
      ...commonDocArgs,
      scale: v.optional(v.unknown()),
      includeOverlays: v.optional(v.boolean()),
    }),
  },
]

export type PrototypeToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/** Recursively normalizes prototype enum inputs before StandardSchema validation (Spec 64 §4). */
export function normalizePrototypeToolArgs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizePrototypeToolArgs)
  if (!value || typeof value !== 'object') return value
  const obj = value as Record<string, unknown>
  const out: Record<string, unknown> = { ...obj }
  if ('overflowDirection' in out) out.overflowDirection = normalizeEnumInput(out.overflowDirection)
  if ('scrollBehavior' in out) out.scrollBehavior = normalizeScrollBehaviorInput(out.scrollBehavior)
  if ('matchBy' in out && typeof out.matchBy === 'string') {
    const norm = normalizeEnumInput(out.matchBy)
    out.matchBy = norm === 'NODEID' ? 'nodeId' : norm
  }
  if (out.trigger && typeof out.trigger === 'object' && !Array.isArray(out.trigger)) {
    const trig = { ...(out.trigger as Record<string, unknown>) }
    if ('type' in trig) trig.type = normalizeEnumInput(trig.type)
    if ('scrollAxis' in trig) trig.scrollAxis = normalizeEnumInput(trig.scrollAxis)
    out.trigger = trig
  } else if (typeof out.trigger === 'string') {
    out.trigger = normalizeEnumInput(out.trigger)
  }
  if (out.action && typeof out.action === 'object' && !Array.isArray(out.action)) {
    out.action = normalizeActionEnumFields(out.action as Record<string, unknown>)
  }
  if (out.animation && typeof out.animation === 'object' && !Array.isArray(out.animation)) {
    const anim = { ...(out.animation as Record<string, unknown>) }
    if ('type' in anim) anim.type = normalizeEnumInput(anim.type)
    if ('direction' in anim) anim.direction = normalizeEnumInput(anim.direction)
    if ('easing' in anim) anim.easing = normalizeEnumInput(anim.easing)
    out.animation = anim
  }
  if (out.interaction && typeof out.interaction === 'object' && !Array.isArray(out.interaction)) {
    out.interaction = normalizePrototypeToolArgs(out.interaction)
  }
  if (Array.isArray(out.ops)) {
    out.ops = out.ops.map(normalizePrototypeToolArgs)
  }
  return out
}

function normalizeActionEnumFields(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...obj }
  if ('type' in out) out.type = normalizeEnumInput(out.type)
  if (out.overlay && typeof out.overlay === 'object' && !Array.isArray(out.overlay)) {
    const ov = { ...(out.overlay as Record<string, unknown>) }
    if ('position' in ov) ov.position = normalizeEnumInput(ov.position)
    out.overlay = ov
  }
  if (out.condition && typeof out.condition === 'object' && !Array.isArray(out.condition)) {
    const cond = { ...(out.condition as Record<string, unknown>) }
    if ('operator' in cond) cond.operator = normalizeEnumInput(cond.operator)
    out.condition = cond
  }
  if (Array.isArray(out.ifActions)) {
    out.ifActions = out.ifActions.map((a) =>
      a && typeof a === 'object' && !Array.isArray(a)
        ? normalizeActionEnumFields(a as Record<string, unknown>)
        : a,
    )
  }
  if (Array.isArray(out.elseActions)) {
    out.elseActions = out.elseActions.map((a) =>
      a && typeof a === 'object' && !Array.isArray(a)
        ? normalizeActionEnumFields(a as Record<string, unknown>)
        : a,
    )
  }
  return out
}

export function registerPrototypeMcpTools(
  mcpServer: McpServer,
  callDocTool: (command: string, args: Record<string, unknown>) => Promise<{ content: PrototypeToolContent[]; isError?: boolean }>,
): void {
  for (const tool of PROTOTYPE_MCP_TOOLS) {
    const base = toolStandardJSONSchema(tool.schema)
    const wrappedSchema = {
      '~standard': {
        ...base['~standard'],
        validate(input: unknown) {
          const args = normalizePrototypeToolArgs(input)
          return tool.accepts ? tool.accepts['~standard'].validate(args) : base['~standard'].validate(args)
        },
      },
    }
    mcpServer.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: wrappedSchema,
      },
      (args) => callDocTool(tool.name, args as Record<string, unknown>),
    )
  }
}
