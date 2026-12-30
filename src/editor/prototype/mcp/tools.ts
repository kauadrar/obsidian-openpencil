// MCP tool definitions and Valibot schemas for all Spec 55 prototype_* tools.
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import { DEVICE_PRESETS } from '../interactions.ts'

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

const triggerSchema = v.object({
  type: v.string(),
  delayMs: v.optional(v.number()),
  key: v.optional(v.string()),
})

const overlaySchema = v.object({
  position: v.optional(v.string()),
  offsetX: v.optional(v.number()),
  offsetY: v.optional(v.number()),
  closeOnOutside: v.optional(v.boolean()),
  dimColor: v.optional(v.string()),
  dimOpacity: v.optional(v.number()),
})

const actionSchema = v.object({
  type: v.string(),
  destinationId: v.optional(v.nullable(v.string())),
  url: v.optional(v.string()),
  overlay: v.optional(overlaySchema),
})

const animationSchema = v.object({
  type: v.optional(v.string()),
  direction: v.optional(v.string()),
  durationMs: v.optional(v.number()),
  easing: v.optional(v.string()),
})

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
      'List top-level frames on a page with id, name, isFlowStart, and validDestination: true. Use this to pick valid flow start frames and navigation/overlay destinations. Read-only.',
    schema: v.strictObject({ ...commonDocArgs }),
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
      'Add a prototype interaction (wire) to any node on the page (including instance children). Validates trigger, action, destination, URL (http/https <= 2048 chars), and animation (duration 0-3000 ms, never clamped). Defaults animation to Instant. Returns the new interaction id. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      sourceNodeId: v.string(),
      trigger: triggerSchema,
      action: actionSchema,
      animation: v.optional(animationSchema),
    }),
  },
  {
    name: 'prototype_update_interaction',
    description:
      'Partially update an existing interaction by interactionId. Changing action.type clears fields that do not apply to the new type and reports them in clearedFields. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      interactionId: v.string(),
      trigger: v.optional(triggerSchema),
      action: v.optional(v.object({
        type: v.optional(v.string()),
        destinationId: v.optional(v.nullable(v.string())),
        url: v.optional(v.string()),
        overlay: v.optional(overlaySchema),
      })),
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
