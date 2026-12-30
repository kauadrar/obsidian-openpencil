// MCP tool definitions and Valibot schemas for all Spec 55 prototype_* tools.
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import {
  ACTION_OPTIONS,
  ANIMATION_OPTIONS,
  DEVICE_PRESETS,
  DIRECTION_OPTIONS,
  EASING_OPTIONS,
  OVERLAY_POSITION_OPTIONS,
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
  path: v.optional(v.string()),
  page_id: v.optional(v.string()),
}

const triggerPicklist = v.picklist(TRIGGER_OPTIONS.map((o) => o.value) as [string, ...string[]])
const actionPicklist = v.picklist(ACTION_OPTIONS.map((o) => o.value) as [string, ...string[]])
const animationPicklist = v.picklist(ANIMATION_OPTIONS.map((o) => o.value) as [string, ...string[]])
const directionPicklist = v.picklist(DIRECTION_OPTIONS.map((o) => o.value) as [string, ...string[]])
const easingPicklist = v.picklist(EASING_OPTIONS.map((o) => o.value) as [string, ...string[]])
const overlayPositionPicklist = v.picklist([...OVERLAY_POSITION_OPTIONS] as [string, ...string[]])

const triggerSchema = v.object({
  type: triggerPicklist,
  delayMs: v.optional(v.number()),
  key: v.optional(v.string()),
})

const overlaySchema = v.object({
  position: v.optional(overlayPositionPicklist),
  offsetX: v.optional(v.number()),
  offsetY: v.optional(v.number()),
  closeOnOutside: v.optional(v.boolean()),
  dimColor: v.optional(v.string()),
  dimOpacity: v.optional(v.number()),
})

const actionSchema = v.object({
  type: actionPicklist,
  destinationId: v.optional(v.nullable(v.string())),
  destinationPageId: v.optional(v.string()),
  url: v.optional(v.string()),
  overlay: v.optional(overlaySchema),
  collectionId: v.optional(v.string()),
  modeId: v.optional(v.string()),
})

const animationSchema = v.object({
  type: v.optional(animationPicklist),
  direction: v.optional(directionPicklist),
  durationMs: v.optional(v.number()),
  easing: v.optional(easingPicklist),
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
    action: v.optional(
      v.object({
        type: v.optional(actionPicklist),
        destinationId: v.optional(v.nullable(v.string())),
        destinationPageId: v.optional(v.string()),
        url: v.optional(v.string()),
        overlay: v.optional(overlaySchema),
        collectionId: v.optional(v.string()),
        modeId: v.optional(v.string()),
      }),
    ),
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
      'Add a prototype interaction (wire) to any node on the page (including instance children). Cross-page destinations are allowed globally (optional destinationPageId validated with PAGE_MISMATCH; never pass "pageId:nodeId"). OPEN_OVERLAY / SWAP_OVERLAY default overlay.position to "CENTER" when omitted. Enum inputs are accepted case-insensitively and normalized to uppercase. Direction is stored only for PUSH, SLIDE_IN, SLIDE_OUT, MOVE_IN, MOVE_OUT; direction on other types is ignored and reported in ignoredFields. delayMs is only allowed on AFTER_DELAY (BAD_TRIGGER otherwise). SET_VARIABLE_MODE validates collectionId/modeId against document variables. Trigger compatibility: ON_CLICK/AFTER_DELAY work on web & mobile; MOUSE_ENTER/LEAVE/DOWN/UP are web-only; KEY is keyboard-only; WHILE_HOVERING/WHILE_PRESSING/ON_DRAG are stored only (not yet run in Present). One undo step.',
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
      'One-shot copy of interactions from sourceNodeId to target nodes in targetScope ({ componentId } | { pageId } | { nodeIds }). matchBy: "name" matches descendants by relative name path (ambiguous matches are skipped with AMBIGUOUS_TARGET); "nodeId" targets the scoped nodes directly. mode: "replace" (default) or "append". Supports dryRun. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      sourceNodeId: v.string(),
      targetScope: v.strictObject({
        componentId: v.optional(v.string()),
        pageId: v.optional(v.string()),
        nodeIds: v.optional(v.array(v.string())),
      }),
      matchBy: v.optional(v.picklist(['name', 'nodeId'])),
      mode: v.optional(v.picklist(['replace', 'append'])),
      dryRun: v.optional(v.boolean()),
    }),
  },
  {
    name: 'prototype_update_interaction',
    description:
      'Partially update an existing interaction by interactionId. Changing action.type clears fields that do not apply to the new type and reports them in clearedFields. Non-directional animations ignore direction and report it in ignoredFields. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      interactionId: v.string(),
      trigger: v.optional(triggerSchema),
      action: v.optional(
        v.object({
          type: v.optional(actionPicklist),
          destinationId: v.optional(v.nullable(v.string())),
          destinationPageId: v.optional(v.string()),
          url: v.optional(v.string()),
          overlay: v.optional(overlaySchema),
          collectionId: v.optional(v.string()),
          modeId: v.optional(v.string()),
        }),
      ),
      animation: v.optional(animationSchema),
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
      'Capture the open Present player viewport (backdrop, frame, optional overlay dim/card; excludes controls, toast, hotspot flash, link dialog) as an MCP PNG image content block. Read-only.',
    schema: v.strictObject({
      ...commonDocArgs,
      scale: v.optional(v.number()),
      includeOverlays: v.optional(v.boolean()),
    }),
  },
]

export type PrototypeToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export function registerPrototypeMcpTools(
  mcpServer: McpServer,
  callDocTool: (command: string, args: Record<string, unknown>) => Promise<{ content: PrototypeToolContent[]; isError?: boolean }>,
): void {
  for (const tool of PROTOTYPE_MCP_TOOLS) {
    mcpServer.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: toolStandardJSONSchema(tool.schema),
      },
      (args) => callDocTool(tool.name, args as Record<string, unknown>),
    )
  }
}
