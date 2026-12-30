// Command dispatcher for Spec 55 prototype_* MCP tools.
// No Vue imports so unit and integration tests run directly in Node.
import type { Editor } from '@open-pencil/core'
import {
  DEFAULT_ANIMATION,
  DEVICE_PRESETS,
  FRAME_DEST_TYPES,
  makeId,
  nextFlowName,
  type PrototypeAction,
  type PrototypeInteraction,
} from '../interactions.ts'
import {
  collectPageInteractions,
  readNodeInteractions,
  readPagePrototypeData,
  resolvePresentationSettings,
  writeNodeInteractions,
  writePagePrototypeData,
} from '../persist.ts'
import { formatResolvedPresentation } from '../present/defaults.ts'
import {
  getPresentController,
  getPresentOpener,
  getPresentSnapshot,
  waitForPresentController,
} from '../present/controller.ts'
import {
  MAX_INTERACTIONS_PER_STATE,
  protoError,
  requireNodeOnPage,
  requireTopLevelFrame,
  resolvePageId,
  TAP_TRIGGERS,
  validateAction,
  validateAnimation,
  validateFlowName,
  validateFlowPresentationPatch,
  validatePresentationPatch,
  validateTrigger,
} from './validate.ts'
import { enqueueEditorOp, runProtoWrite } from './write.ts'

export const PROTOTYPE_WRITE_COMMANDS = new Set<string>([
  'prototype_add_flow',
  'prototype_rename_flow',
  'prototype_remove_flow',
  'prototype_add_interaction',
  'prototype_update_interaction',
  'prototype_remove_interaction',
  'prototype_clear_node_interactions',
  'prototype_set_presentation_settings',
  'prototype_set_flow_presentation',
])

export const PROTOTYPE_READ_COMMANDS = new Set<string>([
  'prototype_get_state',
  'prototype_list_frames',
  'prototype_list_device_presets',
  'prototype_get_presentation_settings',
])

export const PROTOTYPE_PRESENT_COMMANDS = new Set<string>([
  'prototype_present_open',
  'prototype_present_close',
  'prototype_present_back',
  'prototype_present_forward',
  'prototype_present_restart',
  'prototype_present_switch_flow',
  'prototype_present_set_controls',
  'prototype_present_get_state',
  'prototype_present_tap',
  'prototype_present_screenshot',
])

export function isPrototypeMcpCommand(command: string): boolean {
  return (
    PROTOTYPE_READ_COMMANDS.has(command) ||
    PROTOTYPE_WRITE_COMMANDS.has(command) ||
    PROTOTYPE_PRESENT_COMMANDS.has(command)
  )
}

export interface PrototypeMcpContext {
  readOnly?: boolean
  mobile?: boolean
  documentPath?: string
}

function findInteractionOnPage(
  editor: Editor,
  pageId: string,
  interactionId: unknown,
): { nodeId: string; interactions: PrototypeInteraction[]; index: number } {
  if (typeof interactionId !== 'string' || !interactionId) {
    protoError('INTERACTION_NOT_FOUND', `no interaction with id "${String(interactionId ?? '')}" on this page`)
  }
  for (const entry of collectPageInteractions(editor.graph, pageId)) {
    const index = entry.interactions.findIndex((ix) => ix.id === interactionId)
    if (index !== -1) {
      return { nodeId: entry.nodeId, interactions: entry.interactions, index }
    }
  }
  protoError('INTERACTION_NOT_FOUND', `no interaction with id "${interactionId}" on this page`)
}

function buildPageState(editor: Editor, pageId: string) {
  const page = editor.graph.getNode(pageId)
  if (!page) {
    protoError('NODE_NOT_FOUND', `no page with id "${pageId}"`)
  }
  const pageData = readPagePrototypeData(editor.graph, pageId)
  const collected = collectPageInteractions(editor.graph, pageId)
  const interactions: Array<{
    id: string
    sourceNodeId: string
    sourceNodeName: string
    trigger: PrototypeInteraction['trigger']
    action: PrototypeAction & { destinationName?: string | null }
    animation: PrototypeInteraction['animation']
  }> = []

  for (const { nodeId, interactions: list } of collected) {
    const sourceNode = editor.graph.getNode(nodeId)
    const sourceNodeName = sourceNode?.name ?? ''
    for (const ix of list) {
      if (interactions.length >= MAX_INTERACTIONS_PER_STATE) {
        protoError(
          'TOO_LARGE',
          `page "${pageId}" exceeds ${MAX_INTERACTIONS_PER_STATE} interactions; query individual pages with page_id`,
        )
      }
      const action: PrototypeAction & { destinationName?: string | null } = { ...ix.action }
      if (ix.action.destinationId !== undefined && ix.action.destinationId !== null) {
        const dest = editor.graph.getNode(ix.action.destinationId)
        action.destinationName = dest ? dest.name : null
      }
      interactions.push({
        id: ix.id,
        sourceNodeId: nodeId,
        sourceNodeName,
        trigger: { ...ix.trigger },
        action,
        animation: { ...ix.animation },
      })
    }
  }

  return {
    page: { id: page.id, name: page.name },
    presentation: formatResolvedPresentation(resolvePresentationSettings(editor.graph, pageId)),
    flows: pageData.flows.map((f) => ({
      id: f.id,
      name: f.name,
      startNodeId: f.startNodeId,
      startNodeName: editor.graph.getNode(f.startNodeId)?.name ?? null,
    })),
    interactions,
    present: getPresentSnapshot(editor),
  }
}

function listTopLevelFrames(editor: Editor, pageId: string) {
  const pageData = readPagePrototypeData(editor.graph, pageId)
  const flowStarts = new Set(pageData.flows.map((f) => f.startNodeId))
  return editor.graph
    .getChildren(pageId)
    .filter((n) => FRAME_DEST_TYPES.has(n.type))
    .map((n) => ({
      id: n.id,
      name: n.name,
      isFlowStart: flowStarts.has(n.id),
      validDestination: true as const,
    }))
}

function clearedActionFields(prev: PrototypeAction, next: PrototypeAction): string[] {
  const cleared: string[] = []
  if (prev.destinationId !== undefined && prev.destinationId !== null && next.destinationId === undefined) {
    cleared.push('destinationId')
  }
  if (prev.url !== undefined && next.url === undefined) {
    cleared.push('url')
  }
  if (prev.overlay !== undefined && next.overlay === undefined) {
    cleared.push('overlay')
  }
  return cleared
}

function assertWritable(ctx: PrototypeMcpContext): void {
  if (ctx.mobile) {
    protoError('READ_ONLY', 'prototype writes are disabled on mobile')
  }
  if (ctx.readOnly) {
    protoError('READ_ONLY', 'document is read-only')
  }
}

function withDocPath<T>(result: T, documentPath?: string): T {
  if (documentPath && result && typeof result === 'object' && !Array.isArray(result)) {
    return { ...(result as Record<string, unknown>), path: documentPath } as T
  }
  return result
}

async function dispatchPrototypeCommand(
  editor: Editor,
  command: string,
  args: Record<string, unknown>,
  ctx: PrototypeMcpContext,
): Promise<{ output: unknown; mutates: boolean }> {
  const isWrite = PROTOTYPE_WRITE_COMMANDS.has(command)
  if (isWrite) {
    assertWritable(ctx)
  }

  // Handle wildcard page_id for prototype_get_state
  if (command === 'prototype_get_state' && args.page_id === '*') {
    const pages = editor.graph.getPages()
    const total: Array<ReturnType<typeof buildPageState>> = []
    let count = 0
    for (const p of pages) {
      const state = buildPageState(editor, p.id)
      count += state.interactions.length
      if (count > MAX_INTERACTIONS_PER_STATE) {
        protoError(
          'TOO_LARGE',
          `document exceeds ${MAX_INTERACTIONS_PER_STATE} interactions; query individual pages with page_id`,
        )
      }
      total.push(state)
    }
    return {
      output: withDocPath({ pages: total, present: getPresentSnapshot(editor) }, ctx.documentPath),
      mutates: false,
    }
  }

  const pageId = resolvePageId(editor.graph, editor.state.currentPageId, args.page_id)

  switch (command) {
    case 'prototype_get_state':
      return { output: withDocPath(buildPageState(editor, pageId), ctx.documentPath), mutates: false }

    case 'prototype_list_frames':
      return {
        output: withDocPath({ pageId, frames: listTopLevelFrames(editor, pageId) }, ctx.documentPath),
        mutates: false,
      }

    case 'prototype_list_device_presets':
      return {
        output: withDocPath(
          {
            presets: DEVICE_PRESETS.map((p) => ({
              name: p.name,
              width: typeof p.width === 'number' ? p.width : null,
              height: typeof p.height === 'number' ? p.height : null,
            })),
            custom: { name: 'Custom', requires: ['width', 'height'] },
          },
          ctx.documentPath,
        ),
        mutates: false,
      }

    case 'prototype_get_presentation_settings': {
      return {
        output: withDocPath(
          { pageId, ...formatResolvedPresentation(resolvePresentationSettings(editor.graph, pageId)) },
          ctx.documentPath,
        ),
        mutates: false,
      }
    }

    case 'prototype_add_flow': {
      const startNode = requireTopLevelFrame(editor.graph, pageId, args.startNodeId, 'startNodeId')
      const pageData = readPagePrototypeData(editor.graph, pageId)
      if (pageData.flows.some((f) => f.startNodeId === startNode.id)) {
        protoError('FLOW_EXISTS', `a flow already starts at node "${startNode.id}"`)
      }
      const name = args.name === undefined ? nextFlowName(pageData.flows) : validateFlowName(args.name)
      const flow = { id: makeId('flow'), name, startNodeId: startNode.id }
      runProtoWrite(editor, { label: 'MCP: Add prototype flow', checkPageId: pageId }, () => {
        writePagePrototypeData(editor.graph, pageId, {
          ...pageData,
          flows: [...pageData.flows, flow],
        })
      })
      return {
        output: withDocPath({ ...flow, startNodeName: startNode.name, pageId }, ctx.documentPath),
        mutates: true,
      }
    }

    case 'prototype_rename_flow': {
      const flowId = args.flowId
      const pageData = readPagePrototypeData(editor.graph, pageId)
      const idx = pageData.flows.findIndex((f) => f.id === flowId)
      if (idx === -1) {
        protoError('FLOW_NOT_FOUND', `no flow with id "${String(flowId ?? '')}" on this page`)
      }
      const name = validateFlowName(args.name)
      const prev = pageData.flows[idx]
      if (prev.name === name) {
        return { output: withDocPath({ ...prev, changed: false, pageId }, ctx.documentPath), mutates: false }
      }
      const updated = { ...prev, name }
      runProtoWrite(editor, { label: 'MCP: Rename prototype flow', checkPageId: pageId }, () => {
        const nextFlows = pageData.flows.map((f, i) => (i === idx ? updated : f))
        writePagePrototypeData(editor.graph, pageId, { ...pageData, flows: nextFlows })
      })
      return { output: withDocPath({ ...updated, changed: true, pageId }, ctx.documentPath), mutates: true }
    }

    case 'prototype_remove_flow': {
      const flowId = args.flowId
      const pageData = readPagePrototypeData(editor.graph, pageId)
      const idx = pageData.flows.findIndex((f) => f.id === flowId)
      if (idx === -1) {
        protoError('FLOW_NOT_FOUND', `no flow with id "${String(flowId ?? '')}" on this page`)
      }
      const prev = pageData.flows[idx]
      runProtoWrite(editor, { label: 'MCP: Remove prototype flow', checkPageId: pageId }, () => {
        writePagePrototypeData(editor.graph, pageId, {
          ...pageData,
          flows: pageData.flows.filter((f) => f.id !== flowId),
        })
      })
      return { output: withDocPath({ removed: true, flowId, startNodeId: prev.startNodeId, pageId }, ctx.documentPath), mutates: true }
    }

    case 'prototype_add_interaction': {
      const source = requireNodeOnPage(editor.graph, pageId, args.sourceNodeId, 'sourceNodeId')
      const trigger = validateTrigger(args.trigger)
      const action = validateAction(editor.graph, pageId, args.action)
      const animation = validateAnimation(args.animation, DEFAULT_ANIMATION)
      const interaction: PrototypeInteraction = {
        id: makeId('ix'),
        trigger,
        action,
        animation,
      }
      runProtoWrite(editor, { label: 'MCP: Add prototype interaction', nodeIds: [source.id] }, () => {
        const existing = readNodeInteractions(editor.graph, source.id)
        writeNodeInteractions(editor.graph, source.id, [...existing, interaction])
      })
      return {
        output: withDocPath(
          {
            id: interaction.id,
            sourceNodeId: source.id,
            trigger: interaction.trigger,
            action: interaction.action,
            animation: interaction.animation,
            pageId,
          },
          ctx.documentPath,
        ),
        mutates: true,
      }
    }

    case 'prototype_update_interaction': {
      const { nodeId, interactions, index } = findInteractionOnPage(editor, pageId, args.interactionId)
      const current = interactions[index]
      if (args.trigger === undefined && args.action === undefined && args.animation === undefined) {
        protoError('BAD_ACTION', 'nothing to update: provide at least one of trigger, action, or animation')
      }
      const nextTrigger = args.trigger === undefined ? current.trigger : validateTrigger(args.trigger)
      const nextAction =
        args.action === undefined
          ? current.action
          : (() => {
              if (!args.action || typeof args.action !== 'object' || Array.isArray(args.action)) {
                protoError('BAD_ACTION', 'action must be an object')
              }
              const patch = args.action as Record<string, unknown>
              const typeChanged = patch.type !== undefined && patch.type !== current.action.type
              const merged = typeChanged ? patch : { ...current.action, ...patch }
              return validateAction(editor.graph, pageId, merged)
            })()
      const nextAnimation =
        args.animation === undefined
          ? current.animation
          : validateAnimation(args.animation, current.animation)

      const clearedFields = clearedActionFields(current.action, nextAction)
      const updated: PrototypeInteraction = {
        id: current.id,
        trigger: nextTrigger,
        action: nextAction,
        animation: nextAnimation,
      }
      const changed = JSON.stringify(updated) !== JSON.stringify(current)
      if (!changed) {
        return {
          output: withDocPath({ ...current, sourceNodeId: nodeId, changed: false, clearedFields: [], pageId }, ctx.documentPath),
          mutates: false,
        }
      }
      runProtoWrite(editor, { label: 'MCP: Update prototype interaction', nodeIds: [nodeId] }, () => {
        const nextList = interactions.map((ix, i) => (i === index ? updated : ix))
        writeNodeInteractions(editor.graph, nodeId, nextList)
      })
      return {
        output: withDocPath(
          { ...updated, sourceNodeId: nodeId, changed: true, clearedFields, pageId },
          ctx.documentPath,
        ),
        mutates: true,
      }
    }

    case 'prototype_remove_interaction': {
      const { nodeId, interactions } = findInteractionOnPage(editor, pageId, args.interactionId)
      const id = args.interactionId as string
      runProtoWrite(editor, { label: 'MCP: Remove prototype interaction', nodeIds: [nodeId] }, () => {
        writeNodeInteractions(
          editor.graph,
          nodeId,
          interactions.filter((ix) => ix.id !== id),
        )
      })
      return { output: withDocPath({ removed: true, interactionId: id, sourceNodeId: nodeId, pageId }, ctx.documentPath), mutates: true }
    }

    case 'prototype_clear_node_interactions': {
      const node = requireNodeOnPage(editor.graph, pageId, args.nodeId, 'nodeId')
      const existing = readNodeInteractions(editor.graph, node.id)
      if (existing.length === 0) {
        return {
          output: withDocPath({ nodeId: node.id, removedCount: 0, pageId }, ctx.documentPath),
          mutates: false,
        }
      }
      runProtoWrite(editor, { label: 'MCP: Clear node interactions', nodeIds: [node.id] }, () => {
        writeNodeInteractions(editor.graph, node.id, [])
      })
      return {
        output: withDocPath({ nodeId: node.id, removedCount: existing.length, pageId }, ctx.documentPath),
        mutates: true,
      }
    }

    case 'prototype_set_presentation_settings': {
      const pageData = readPagePrototypeData(editor.graph, pageId)
      const { next, changed } = validatePresentationPatch(pageData.settings, {
        device: args.device,
        width: args.width,
        height: args.height,
        backgroundColor: args.backgroundColor,
      })
      if (!changed) {
        return {
          output: withDocPath(
            { pageId, changed: false, ...formatResolvedPresentation(resolvePresentationSettings(editor.graph, pageId)) },
            ctx.documentPath,
          ),
          mutates: false,
        }
      }
      runProtoWrite(editor, { label: 'MCP: Update presentation settings', checkPageId: pageId }, () => {
        writePagePrototypeData(editor.graph, pageId, { ...pageData, settings: next })
      })
      return {
        output: withDocPath(
          { pageId, changed: true, ...formatResolvedPresentation(resolvePresentationSettings(editor.graph, pageId)) },
          ctx.documentPath,
        ),
        mutates: true,
      }
    }

    case 'prototype_set_flow_presentation': {
      const flowId = args.flowId
      const pageData = readPagePrototypeData(editor.graph, pageId)
      const idx = pageData.flows.findIndex((f) => f.id === flowId)
      if (idx === -1) {
        protoError('FLOW_NOT_FOUND', `no flow with id "${String(flowId ?? '')}" on this page`)
      }
      const prev = pageData.flows[idx]
      const { next, changed } = validateFlowPresentationPatch(prev, {
        device: args.device,
        width: args.width,
        height: args.height,
        backgroundColor: args.backgroundColor,
      })
      if (!changed) {
        return {
          output: withDocPath(
            {
              pageId,
              flowId: prev.id,
              changed: false,
              ...formatResolvedPresentation(resolvePresentationSettings(editor.graph, pageId, prev.id)),
            },
            ctx.documentPath,
          ),
          mutates: false,
        }
      }
      runProtoWrite(editor, { label: 'MCP: Update flow presentation settings', checkPageId: pageId }, () => {
        const nextFlows = pageData.flows.map((f, i) => (i === idx ? next : f))
        writePagePrototypeData(editor.graph, pageId, { ...pageData, flows: nextFlows })
      })
      return {
        output: withDocPath(
          {
            pageId,
            flowId: prev.id,
            changed: true,
            ...formatResolvedPresentation(resolvePresentationSettings(editor.graph, pageId, prev.id)),
          },
          ctx.documentPath,
        ),
        mutates: true,
      }
    }

    case 'prototype_present_open': {
      const pageData = readPagePrototypeData(editor.graph, pageId)
      const topFrames = editor.graph.getChildren(pageId).filter((n) => FRAME_DEST_TYPES.has(n.type))
      const requestedFlowId = typeof args.flowId === 'string' && args.flowId ? args.flowId : undefined
      if (requestedFlowId) {
        const flow = pageData.flows.find((f) => f.id === requestedFlowId)
        if (!flow) {
          protoError('FLOW_NOT_FOUND', `no flow with id "${requestedFlowId}" on this page`)
        }
      } else if (pageData.flows.length === 0 && topFrames.length === 0) {
        protoError('NO_FLOW', `page "${pageId}" has no top-level frame to present`)
      }

      let ctrl = getPresentController(editor)
      if (!ctrl) {
        const opener = getPresentOpener(editor)
        if (!opener) {
          protoError('PRESENT_NOT_OPEN', 'Present player is not mounted for this document')
        }
        opener()
        ctrl = await waitForPresentController(editor)
        if (!ctrl) {
          protoError('PRESENT_NOT_OPEN', 'Present player did not start in time')
        }
      }
      const res = ctrl.open(requestedFlowId)
      return { output: withDocPath(res, ctx.documentPath), mutates: false }
    }

    case 'prototype_present_close': {
      const ctrl = getPresentController(editor)
      if (!ctrl) {
        return { output: withDocPath({ running: false }, ctx.documentPath), mutates: false }
      }
      ctrl.close()
      return { output: withDocPath({ running: false }, ctx.documentPath), mutates: false }
    }

    case 'prototype_present_back': {
      const ctrl = getPresentController(editor)
      if (!ctrl) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      return { output: withDocPath(ctrl.back(), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_forward': {
      const ctrl = getPresentController(editor)
      if (!ctrl) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      return { output: withDocPath(ctrl.forward(), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_restart': {
      const ctrl = getPresentController(editor)
      if (!ctrl) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      return { output: withDocPath(ctrl.restart(), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_switch_flow': {
      const ctrl = getPresentController(editor)
      if (!ctrl) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      if (typeof args.flowId !== 'string' || !args.flowId) {
        protoError('FLOW_NOT_FOUND', 'flowId is required')
      }
      const pageData = readPagePrototypeData(editor.graph, pageId)
      if (!pageData.flows.some((f) => f.id === args.flowId)) {
        protoError('FLOW_NOT_FOUND', `no flow with id "${args.flowId}" on this page`)
      }
      return { output: withDocPath(ctrl.switchFlow(args.flowId), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_set_controls': {
      const ctrl = getPresentController(editor)
      if (!ctrl) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      if (typeof args.visible !== 'boolean') {
        protoError('BAD_ACTION', 'visible must be a boolean')
      }
      return { output: withDocPath(ctrl.setControlsVisible(args.visible), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_get_state': {
      return { output: withDocPath(getPresentSnapshot(editor), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_tap': {
      const ctrl = getPresentController(editor)
      if (!ctrl || !ctrl.tap) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      if (typeof args.nodeId !== 'string' || !args.nodeId) {
        protoError('NOT_IN_VIEW', 'nodeId is required')
      }
      const trigger = args.trigger === undefined ? 'ON_CLICK' : args.trigger
      if (typeof trigger !== 'string' || !TAP_TRIGGERS.has(trigger)) {
        protoError('BAD_TRIGGER', `trigger "${String(trigger)}" is not tappable`)
      }
      return { output: withDocPath(ctrl.tap(args.nodeId, trigger), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_screenshot': {
      const ctrl = getPresentController(editor)
      if (!ctrl || !ctrl.screenshot) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      const rawScale = args.scale === undefined ? 1 : args.scale
      if (typeof rawScale !== 'number' || !Number.isInteger(rawScale) || rawScale < 1 || rawScale > 3) {
        protoError('CAPTURE_FAILED', 'scale must be an integer between 1 and 3')
      }
      const includeOverlays = args.includeOverlays === undefined ? true : Boolean(args.includeOverlays)
      const shot = await ctrl.screenshot({ scale: rawScale, includeOverlays })
      return { output: shot, mutates: false }
    }

    default:
      throw new Error(`Unknown prototype MCP tool: ${command}`)
  }
}

export function executePrototypeMcpCommand(
  editor: Editor,
  command: string,
  args: Record<string, unknown>,
  ctx: PrototypeMcpContext = {},
): Promise<{ output: unknown; mutates: boolean }> {
  return enqueueEditorOp(editor, () => dispatchPrototypeCommand(editor, command, args, ctx))
}
