// Command dispatcher for Spec 55 prototype_* MCP tools.
// No Vue imports so unit and integration tests run directly in Node.
import type { Editor } from '@open-pencil/core'
import {
  DEFAULT_ANIMATION,
  DEVICE_PRESETS,
  FRAME_DEST_TYPES,
  isSafeLinkUrl,
  makeId,
  nextFlowName,
  normalizeEnumInput,
  requiresDestination,
  requiresFrameDestination,
  requiresNodeInFrame,
  type PrototypeAction,
  type PrototypeInteraction,
} from '../interactions.ts'
import {
  collectPageInteractions,
  readNodeInteractions,
  readOverflowDirection,
  readPagePrototypeData,
  readScrollBehavior,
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
  findPageIdForNode,
  isNodeInPage,
  isRootFrame,
  MAX_BATCH_OPS,
  MAX_INTERACTIONS_PER_STATE,
  ProtoMcpError,
  protoError,
  requireNodeOnPage,
  requireTopLevelFrame,
  resolvePageId,
  TAP_TRIGGERS,
  deletedReferenceReason,
  referencedTokenIds,
  validateAction,
  validateAnimationWithIgnored,
  validateFlowName,
  validateFlowPresentationPatch,
  validatePresentationPatch,
  validatePropagateMatchBy,
  validateScopeMatchBy,
  validateScreenshotScale,
  validateTrigger,
} from './validate.ts'
import { enqueueEditorOp, runProtoWrite } from './write.ts'

export const PROTOTYPE_WRITE_COMMANDS = new Set<string>([
  'prototype_add_flow',
  'prototype_rename_flow',
  'prototype_remove_flow',
  'prototype_add_interaction',
  'prototype_batch_interactions',
  'prototype_propagate_interactions',
  'prototype_update_interaction',
  'prototype_remove_interaction',
  'prototype_clear_node_interactions',
  'prototype_set_presentation_settings',
  'prototype_set_flow_presentation',
])

export const PROTOTYPE_READ_COMMANDS = new Set<string>([
  'prototype_get_state',
  'prototype_list_frames',
  'prototype_audit',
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
  source?: 'live' | 'disk'
  savedAt?: string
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
    action: PrototypeAction & { destinationName?: string | null; destinationPageName?: string | null }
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
      const action: PrototypeAction & { destinationName?: string | null; destinationPageName?: string | null } = { ...ix.action }
      if (ix.action.destinationId !== undefined && ix.action.destinationId !== null) {
        const dest = editor.graph.getNode(ix.action.destinationId)
        action.destinationName = dest ? dest.name : null
        const targetPageId = ix.action.destinationPageId ?? (dest ? findPageIdForNode(editor.graph, dest.id) : null)
        if (targetPageId) {
          const targetPage = editor.graph.getNode(targetPageId)
          if (ix.action.destinationPageId !== undefined) {
            action.destinationPageId = ix.action.destinationPageId
          }
          action.destinationPageName = targetPage ? targetPage.name : null
        }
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

function listTopLevelFrames(editor: Editor, pageId: string, includePageMeta = false) {
  const page = editor.graph.getNode(pageId)
  const pageName = page?.name ?? ''
  const pageData = readPagePrototypeData(editor.graph, pageId)
  const flowStarts = new Set(pageData.flows.map((f) => f.startNodeId))
  return editor.graph
    .getChildren(pageId)
    .filter((n) => FRAME_DEST_TYPES.has(n.type))
    .map((n) => ({
      id: n.id,
      name: n.name,
      ...(includePageMeta ? { pageId, pageName } : {}),
      isFlowStart: flowStarts.has(n.id),
      validDestination: true as const,
      overflowDirection: readOverflowDirection(editor.graph, n.id),
      scrollBehavior: readScrollBehavior(editor.graph, n.id),
    }))
}

function clearedActionFields(prev: PrototypeAction, next: PrototypeAction): string[] {
  const cleared: string[] = []
  if (prev.destinationId !== undefined && prev.destinationId !== null && next.destinationId === undefined) {
    cleared.push('destinationId')
  }
  if (prev.destinationPageId !== undefined && next.destinationPageId === undefined) {
    cleared.push('destinationPageId')
  }
  if (prev.url !== undefined && next.url === undefined) {
    cleared.push('url')
  }
  if (prev.overlay !== undefined && next.overlay === undefined) {
    cleared.push('overlay')
  }
  if (prev.collectionId !== undefined && next.collectionId === undefined) {
    cleared.push('collectionId')
  }
  if (prev.modeId !== undefined && next.modeId === undefined) {
    cleared.push('modeId')
  }
  return cleared
}

function findEnclosingTopLevelFrame(
  editor: Editor,
  nodeId: string,
  topFrameIds: Set<string>,
): string | null {
  let current = editor.graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 10_000) {
    if (topFrameIds.has(current.id)) return current.id
    if (!current.parentId) return null
    current = editor.graph.getNode(current.parentId)
    guard++
  }
  return null
}

function runPrototypeAudit(
  editor: Editor,
  pageIds: string[],
  isWildcard: boolean,
  requestedFlowId?: string,
  source: 'live' | 'disk' = 'live',
  savedAt?: string,
) {
  const frames = new Map<string, { frameId: string; name: string; pageId: string }>()
  const topFrameIds = new Set<string>()
  const allFlows: Array<{ flowId: string; name: string; startNodeId: string; pageId: string }> = []
  const collected: Array<{ nodeId: string; pageId: string; interactions: PrototypeInteraction[] }> = []
  let totalInteractions = 0

  for (const pid of pageIds) {
    for (const child of editor.graph.getChildren(pid)) {
      if (FRAME_DEST_TYPES.has(child.type)) {
        topFrameIds.add(child.id)
        frames.set(child.id, { frameId: child.id, name: child.name, pageId: pid })
      }
    }
    const pageData = readPagePrototypeData(editor.graph, pid)
    for (const f of pageData.flows) {
      allFlows.push({ flowId: f.id, name: f.name, startNodeId: f.startNodeId, pageId: pid })
    }
    for (const entry of collectPageInteractions(editor.graph, pid)) {
      totalInteractions += entry.interactions.length
      if (totalInteractions > MAX_INTERACTIONS_PER_STATE) {
        protoError(
          'TOO_LARGE',
          `document exceeds ${MAX_INTERACTIONS_PER_STATE} interactions; query individual pages with page_id`,
        )
      }
      collected.push({ nodeId: entry.nodeId, pageId: pid, interactions: entry.interactions })
    }
  }

  let flowsToAudit = allFlows
  if (requestedFlowId) {
    flowsToAudit = allFlows.filter((f) => f.flowId === requestedFlowId)
    if (flowsToAudit.length === 0) {
      protoError('FLOW_NOT_FOUND', `no flow with id "${requestedFlowId}"`)
    }
  }

  const edges = new Map<string, Set<string>>()
  const hasBack = new Set<string>()
  const overlayTargets = new Set<string>()
  const brokenLinks: Array<{ interactionId: string; sourceNodeId: string; reason: string }> = []
  const duplicateTriggers: Array<{ sourceNodeId: string; trigger: string; interactionIds: string[] }> = []

  const addEdge = (fromFrameId: string, toFrameId: string) => {
    let set = edges.get(fromFrameId)
    if (!set) {
      set = new Set()
      edges.set(fromFrameId, set)
    }
    set.add(toFrameId)
  }

  // Ensure all destination frames reachable via cross-page links are indexed
  for (const { nodeId, interactions } of collected) {
    const triggerBuckets = new Map<string, { label: string; ids: string[] }>()
    const sourceFrameId = findEnclosingTopLevelFrame(editor, nodeId, topFrameIds)

    for (const ix of interactions) {
      const trigKey =
        ix.trigger.type === 'KEY' && ix.trigger.key
          ? `KEY:${ix.trigger.key.toLowerCase()}`
          : ix.trigger.type
      const trigLabel =
        ix.trigger.type === 'KEY' && ix.trigger.key ? `KEY(${ix.trigger.key})` : ix.trigger.type
      let bucket = triggerBuckets.get(trigKey)
      if (!bucket) {
        bucket = { label: trigLabel, ids: [] }
        triggerBuckets.set(trigKey, bucket)
      }
      bucket.ids.push(ix.id)

      const act = ix.action
      if (act.type === 'BACK') {
        if (sourceFrameId) hasBack.add(sourceFrameId)
        continue
      }
      if (act.type === 'CLOSE_OVERLAY' || act.type === 'SET_VARIABLE' || act.type === 'SET_VARIABLE_MODE' || act.type === 'CHANGE_TO' || act.type === 'CONDITIONAL') {
        continue
      }
      if (requiresNodeInFrame(act.type)) {
        // Spec 64 §1: SCROLL_TO edges are excluded from frame reachability, dead-end detection, and frame list.
        continue
      }
      if (act.type === 'OPEN_LINK') {
        if (!isSafeLinkUrl(act.url)) {
          brokenLinks.push({ interactionId: ix.id, sourceNodeId: nodeId, reason: 'BAD_URL' })
        }
        continue
      }
      if (requiresDestination(act.type)) {
        const destId = act.destinationId
        if (!destId) {
          brokenLinks.push({ interactionId: ix.id, sourceNodeId: nodeId, reason: 'NODE_NOT_FOUND' })
          continue
        }
        const dest = editor.graph.getNode(destId)
        if (!dest) {
          brokenLinks.push({ interactionId: ix.id, sourceNodeId: nodeId, reason: 'NODE_NOT_FOUND' })
          continue
        }
        if (requiresFrameDestination(act.type) && !FRAME_DEST_TYPES.has(dest.type)) {
          brokenLinks.push({ interactionId: ix.id, sourceNodeId: nodeId, reason: 'NOT_A_FRAME' })
          continue
        }
        if (act.destinationPageId && !isNodeInPage(editor.graph, act.destinationPageId, dest.id)) {
          brokenLinks.push({ interactionId: ix.id, sourceNodeId: nodeId, reason: 'PAGE_MISMATCH' })
        }
        if (FRAME_DEST_TYPES.has(dest.type) && !frames.has(dest.id)) {
          const destPageId = findPageIdForNode(editor.graph, dest.id) ?? ''
          frames.set(dest.id, { frameId: dest.id, name: dest.name, pageId: destPageId })
        }
        if (act.type === 'OPEN_OVERLAY' || act.type === 'SWAP_OVERLAY') {
          overlayTargets.add(dest.id)
        }
        if (sourceFrameId && frames.has(dest.id)) {
          addEdge(sourceFrameId, dest.id)
        }
      }
    }

    for (const bucket of triggerBuckets.values()) {
      if (bucket.ids.length > 1) {
        duplicateTriggers.push({
          sourceNodeId: nodeId,
          trigger: bucket.label,
          interactionIds: bucket.ids,
        })
      }
    }
  }

  const allReachable = new Set<string>()
  const flowResults: Array<{
    flowId: string
    name: string
    startNodeId: string
    reachableFrameIds: string[]
    maxDepth: number
  }> = []

  for (const flow of flowsToAudit) {
    const visited = new Map<string, number>()
    if (editor.graph.getNode(flow.startNodeId)) {
      const queue: Array<{ id: string; depth: number }> = [{ id: flow.startNodeId, depth: 0 }]
      visited.set(flow.startNodeId, 0)
      let head = 0
      while (head < queue.length) {
        const cur = queue[head++]
        allReachable.add(cur.id)
        const nexts = edges.get(cur.id)
        if (!nexts) continue
        for (const nxt of nexts) {
          if (!visited.has(nxt)) {
            visited.set(nxt, cur.depth + 1)
            queue.push({ id: nxt, depth: cur.depth + 1 })
          }
        }
      }
    }
    let maxDepth = 0
    for (const d of visited.values()) {
      if (d > maxDepth) maxDepth = d
    }
    flowResults.push({
      flowId: flow.flowId,
      name: flow.name,
      startNodeId: flow.startNodeId,
      reachableFrameIds: [...visited.keys()],
      maxDepth,
    })
  }

  const orphans: Array<{ frameId: string; name: string; pageId: string }> = []
  const deadEnds: Array<{ frameId: string; name: string; pageId: string }> = []

  for (const frame of frames.values()) {
    if (topFrameIds.has(frame.frameId) && !allReachable.has(frame.frameId)) {
      orphans.push(frame)
    }
    if (
      allReachable.has(frame.frameId) &&
      !overlayTargets.has(frame.frameId) &&
      !hasBack.has(frame.frameId) &&
      !(edges.get(frame.frameId)?.size)
    ) {
      deadEnds.push(frame)
    }
  }

  return {
    source,
    ...(savedAt !== undefined ? { savedAt } : {}),
    ...(isWildcard ? { pages: pageIds } : { pageId: pageIds[0] }),
    flows: flowResults,
    orphans,
    deadEnds,
    brokenLinks,
    duplicateTriggers,
    summary: {
      frames: frames.size,
      reachable: allReachable.size,
      orphans: orphans.length,
      deadEnds: deadEnds.length,
      brokenLinks: brokenLinks.length,
      duplicateTriggers: duplicateTriggers.length,
    },
  }
}

function getRelativeNamePath(editor: Editor, rootId: string, nodeId: string): string | null {
  if (rootId === nodeId) return ''
  const parts: string[] = []
  let current = editor.graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 1000) {
    if (current.id === rootId) return parts.reverse().join('/')
    parts.push(current.name.trim())
    if (!current.parentId) return null
    current = editor.graph.getNode(current.parentId)
    guard++
  }
  return null
}

function findEnclosingComponentId(editor: Editor, nodeId: string): string | null {
  let current = editor.graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 1000) {
    if (current.type === 'COMPONENT' || current.type === 'INSTANCE') return current.id
    if (!current.parentId) return null
    current = editor.graph.getNode(current.parentId)
    guard++
  }
  return null
}

function findDescendantsByNamePath(editor: Editor, rootId: string, path: string): string[] {
  if (path === '') return [rootId]
  const segments = path.split('/')
  let currentIds = [rootId]
  for (const seg of segments) {
    const nextIds: string[] = []
    for (const cid of currentIds) {
      for (const child of editor.graph.getChildren(cid)) {
        if (child.name.trim() === seg) {
          nextIds.push(child.id)
        }
      }
    }
    currentIds = nextIds
    if (currentIds.length === 0) break
  }
  return currentIds
}

function cloneInteractionWithNewId(ix: PrototypeInteraction): PrototypeInteraction {
  return {
    id: makeId('ix'),
    trigger: { ...ix.trigger },
    action: { ...ix.action, ...(ix.action.overlay ? { overlay: { ...ix.action.overlay } } : {}) },
    animation: { ...ix.animation },
  }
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

  // Handle wildcard page_id for prototype_get_state and prototype_audit
  if (command === 'prototype_audit' && args.page_id === '*') {
    const pageIds = editor.graph.getPages().map((p) => p.id)
    const flowId = typeof args.flowId === 'string' && args.flowId ? args.flowId : undefined
    return {
      output: withDocPath(
        runPrototypeAudit(editor, pageIds, true, flowId, ctx.source ?? 'live', ctx.savedAt),
        ctx.documentPath,
      ),
      mutates: false,
    }
  }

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

    case 'prototype_list_frames': {
      if (args.all_pages === true) {
        const frames = editor.graph.getPages().flatMap((p) => listTopLevelFrames(editor, p.id, true))
        return {
          output: withDocPath({ frames }, ctx.documentPath),
          mutates: false,
        }
      }
      return {
        output: withDocPath({ pageId, frames: listTopLevelFrames(editor, pageId) }, ctx.documentPath),
        mutates: false,
      }
    }

    case 'prototype_audit': {
      const flowId = typeof args.flowId === 'string' && args.flowId ? args.flowId : undefined
      return {
        output: withDocPath(
          runPrototypeAudit(editor, [pageId], false, flowId, ctx.source ?? 'live', ctx.savedAt),
          ctx.documentPath,
        ),
        mutates: false,
      }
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
      const action = validateAction(editor.graph, pageId, args.action, source.id)
      const { animation, ignoredFields } = validateAnimationWithIgnored(args.animation, DEFAULT_ANIMATION)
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
            ...(ignoredFields.length > 0 ? { ignoredFields } : {}),
            pageId,
          },
          ctx.documentPath,
        ),
        mutates: true,
      }
    }

    case 'prototype_batch_interactions': {
      const ops = args.ops
      if (!Array.isArray(ops) || ops.length === 0) {
        protoError('BATCH_EMPTY', 'ops must be a non-empty array')
      }
      if (ops.length > MAX_BATCH_OPS) {
        protoError('BATCH_TOO_LARGE', `batch size ${ops.length} exceeds maximum ${MAX_BATCH_OPS}`)
      }
      const dryRun = args.dryRun === true

      // Working copy of node interaction lists & index of existing interactions on page
      const workingLists = new Map<string, PrototypeInteraction[]>()
      const idToNode = new Map<string, string>()
      let pageTotalCount = 0
      for (const entry of collectPageInteractions(editor.graph, pageId)) {
        const copy = entry.interactions.map((ix) => ({ ...ix }))
        workingLists.set(entry.nodeId, copy)
        pageTotalCount += copy.length
        for (const ix of copy) {
          idToNode.set(ix.id, entry.nodeId)
        }
      }

      const getNodeList = (nodeId: string): PrototypeInteraction[] => {
        let list = workingLists.get(nodeId)
        if (!list) {
          list = readNodeInteractions(editor.graph, nodeId).map((ix) => ({ ...ix }))
          workingLists.set(nodeId, list)
          for (const ix of list) {
            if (!idToNode.has(ix.id)) idToNode.set(ix.id, nodeId)
          }
        }
        return list
      }

      const refs = new Map<string, string>()
      const touched = new Set<string>()
      const results: Array<{
        index: number
        op: string
        id: string
        sourceNodeId?: string
        changed?: boolean
        clearedFields?: string[]
        ignoredFields?: string[]
      }> = []
      let addedCount = 0
      let updatedCount = 0
      let removedCount = 0
      let unchangedCount = 0

      for (let i = 0; i < ops.length; i++) {
        const rawOp = ops[i]
        try {
          if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
            protoError('BAD_BATCH_OP', 'op must be an object')
          }
          const opObj = rawOp as Record<string, unknown>
          const opKind = opObj.op
          if (opKind === 'add') {
            if (typeof opObj.sourceNodeId !== 'string' || !opObj.sourceNodeId) {
              protoError('BAD_BATCH_OP', 'add op requires sourceNodeId')
            }
            const source = requireNodeOnPage(editor.graph, pageId, opObj.sourceNodeId, 'sourceNodeId')
            if (opObj.ref !== undefined) {
              if (typeof opObj.ref !== 'string' || !opObj.ref) {
                protoError('BAD_BATCH_OP', 'add op ref must be a non-empty string')
              }
              if (refs.has(opObj.ref)) {
                protoError('BAD_BATCH_OP', `duplicate batch ref "${opObj.ref}"`)
              }
            }
            const trigger = validateTrigger(opObj.trigger)
            const action = validateAction(editor.graph, pageId, opObj.action, source.id)
            const { animation, ignoredFields } = validateAnimationWithIgnored(opObj.animation, DEFAULT_ANIMATION)
            if (pageTotalCount + 1 > MAX_INTERACTIONS_PER_STATE) {
              protoError('TOO_LARGE', `batch would exceed ${MAX_INTERACTIONS_PER_STATE} interactions on page "${pageId}"`)
            }
            const ix: PrototypeInteraction = { id: makeId('ix'), trigger, action, animation }
            const list = getNodeList(source.id)
            list.push(ix)
            idToNode.set(ix.id, source.id)
            touched.add(source.id)
            pageTotalCount++
            addedCount++
            if (typeof opObj.ref === 'string') refs.set(opObj.ref, ix.id)
            results.push({
              index: i,
              op: 'add',
              id: ix.id,
              sourceNodeId: source.id,
              ...(ignoredFields.length > 0 ? { ignoredFields } : {}),
            })
          } else if (opKind === 'update') {
            if (typeof opObj.interactionId !== 'string' || !opObj.interactionId) {
              protoError('BAD_BATCH_OP', 'update op requires interactionId')
            }
            const rawId = opObj.interactionId
            const targetId = rawId.startsWith('ref:') ? refs.get(rawId.slice(4)) : rawId
            if (!targetId) {
              protoError('BAD_BATCH_OP', `unknown batch ref "${rawId}"`)
            }
            const nodeId = idToNode.get(targetId)
            if (!nodeId) {
              protoError('INTERACTION_NOT_FOUND', `no interaction with id "${targetId}" on this page`)
            }
            const list = getNodeList(nodeId)
            const idx = list.findIndex((x) => x.id === targetId)
            if (idx === -1) {
              protoError('INTERACTION_NOT_FOUND', `no interaction with id "${targetId}" on this page`)
            }
            if (opObj.trigger === undefined && opObj.action === undefined && opObj.animation === undefined) {
              protoError('BAD_ACTION', 'nothing to update: provide at least one of trigger, action, or animation')
            }
            const current = list[idx]
            const nextTrigger = opObj.trigger === undefined ? current.trigger : validateTrigger(opObj.trigger)
            const nextAction =
              opObj.action === undefined
                ? current.action
                : (() => {
                    if (!opObj.action || typeof opObj.action !== 'object' || Array.isArray(opObj.action)) {
                      protoError('BAD_ACTION', 'action must be an object')
                    }
                    const patch = opObj.action as Record<string, unknown>
                    const patchType = typeof patch.type === 'string' ? String(normalizeEnumInput(patch.type)) : undefined
                    const typeChanged = patchType !== undefined && patchType !== current.action.type
                    const merged = typeChanged ? patch : { ...current.action, ...patch }
                    return validateAction(editor.graph, pageId, merged, nodeId, 0, referencedTokenIds(current.action))
                  })()
            let nextAnimation = current.animation
            let ignoredFields: string[] = []
            if (opObj.animation !== undefined) {
              const animRes = validateAnimationWithIgnored(opObj.animation, current.animation)
              nextAnimation = animRes.animation
              ignoredFields = animRes.ignoredFields
            }
            const clearedFields = clearedActionFields(current.action, nextAction)
            const updated: PrototypeInteraction = {
              id: current.id,
              trigger: nextTrigger,
              action: nextAction,
              animation: nextAnimation,
            }
            const changed = JSON.stringify(updated) !== JSON.stringify(current)
            if (changed) {
              list[idx] = updated
              touched.add(nodeId)
              updatedCount++
            } else {
              unchangedCount++
            }
            results.push({
              index: i,
              op: 'update',
              id: current.id,
              sourceNodeId: nodeId,
              changed,
              clearedFields,
              ...(ignoredFields.length > 0 ? { ignoredFields } : {}),
            })
          } else if (opKind === 'remove') {
            if (typeof opObj.interactionId !== 'string' || !opObj.interactionId) {
              protoError('BAD_BATCH_OP', 'remove op requires interactionId')
            }
            const rawId = opObj.interactionId
            const targetId = rawId.startsWith('ref:') ? refs.get(rawId.slice(4)) : rawId
            if (!targetId) {
              protoError('BAD_BATCH_OP', `unknown batch ref "${rawId}"`)
            }
            const nodeId = idToNode.get(targetId)
            if (!nodeId) {
              protoError('INTERACTION_NOT_FOUND', `no interaction with id "${targetId}" on this page`)
            }
            const list = getNodeList(nodeId)
            const idx = list.findIndex((x) => x.id === targetId)
            if (idx === -1) {
              protoError('INTERACTION_NOT_FOUND', `no interaction with id "${targetId}" on this page`)
            }
            list.splice(idx, 1)
            idToNode.delete(targetId)
            touched.add(nodeId)
            pageTotalCount--
            removedCount++
            results.push({
              index: i,
              op: 'remove',
              id: targetId,
              sourceNodeId: nodeId,
            })
          } else {
            protoError('BAD_BATCH_OP', `unknown batch op "${String(opKind)}"`)
          }
        } catch (err) {
          if (err instanceof ProtoMcpError) {
            const detail = err.message.startsWith(`${err.code}: `)
              ? err.message.slice(err.code.length + 2)
              : err.message
            protoError('BATCH_FAILED', `op[${i}]: ${err.code}: ${detail}`, {
              index: i,
              cause: err.code,
            })
          }
          throw err
        }
      }

      const applied = dryRun ? 0 : touched.size > 0 ? addedCount + updatedCount + removedCount : 0
      if (!dryRun && touched.size > 0) {
        runProtoWrite(
          editor,
          { label: 'MCP: Batch prototype interactions', nodeIds: [...touched], checkPageId: pageId },
          () => {
            for (const nodeId of touched) {
              writeNodeInteractions(editor.graph, nodeId, workingLists.get(nodeId) ?? [])
            }
          },
        )
      }

      return {
        output: withDocPath(
          {
            pageId,
            applied,
            dryRun,
            results,
            removedCount,
            addedCount,
            updatedCount,
            unchangedCount,
          },
          ctx.documentPath,
        ),
        mutates: !dryRun && touched.size > 0,
      }
    }

    case 'prototype_propagate_interactions': {
      const sourceId = args.sourceNodeId
      if (typeof sourceId !== 'string' || !sourceId) {
        protoError('NODE_NOT_FOUND', `no sourceNodeId with id "${String(sourceId ?? '')}"`)
      }
      const sourceNode = editor.graph.getNode(sourceId)
      if (!sourceNode) {
        protoError('NODE_NOT_FOUND', `no sourceNodeId with id "${sourceId}"`)
      }
      const sourceInteractions = readNodeInteractions(editor.graph, sourceNode.id)
      const mode = normalizeEnumInput(args.mode) === 'APPEND' ? 'append' : 'replace'
      const dryRun = args.dryRun === true

      // A supplied interaction is written instead of the source's own, whichever form targetScope takes.
      const optionalIx =
        args.interaction && typeof args.interaction === 'object' && !Array.isArray(args.interaction)
          ? (args.interaction as { trigger: unknown; action: unknown; animation?: unknown })
          : null

      // A link to a deleted variable or collection is not copied to another layer; it stays on the source.
      const copyable: PrototypeInteraction[] = []
      const notCopied: Array<{ nodeId: string; interactionId: string; reason: string }> = []
      for (const ix of optionalIx ? [] : sourceInteractions) {
        const reason = deletedReferenceReason(editor.graph, ix.action)
        if (reason) notCopied.push({ nodeId: sourceNode.id, interactionId: ix.id, reason })
        else copyable.push(ix)
      }
      // With every source link skipped there is nothing to put in place of a target's own, so none is written.
      const nothingToCopy = copyable.length === 0 && notCopied.length > 0
      // A source with no links never clears a target's: each matched target is reported as skipped instead.
      const sourceHasNone = !optionalIx && sourceInteractions.length === 0

      /** The interactions to write on one target; a supplied one is validated against that target. */
      const clonesFor = (targetNodeId: string): PrototypeInteraction[] => {
        if (!optionalIx) return copyable.map(cloneInteractionWithNewId)
        const trigger = validateTrigger(optionalIx.trigger)
        const targetPageId = findPageIdForNode(editor.graph, targetNodeId) ?? pageId
        const action = validateAction(editor.graph, targetPageId, optionalIx.action, targetNodeId)
        const { animation } = validateAnimationWithIgnored(optionalIx.animation, DEFAULT_ANIMATION)
        return [{ id: makeId('ix'), trigger, action, animation }]
      }

      // Spec 64 §2: targetScope as string[] (strict descendants matching matchBy: "name" | "type").
      if (args.targetScope === undefined || args.targetScope === null) {
        protoError('INVALID_INPUT', 'targetScope is required')
      }
      if (Array.isArray(args.targetScope)) {
        if (args.targetScope.length === 0) {
          protoError('INVALID_INPUT', 'targetScope is required')
        }
        const matchBy = args.matchBy === undefined ? 'NAME' : validatePropagateMatchBy(args.matchBy)
        const skippedReasons: Array<{ nodeId: string; reason: string }> = []
        const seen = new Set<string>()
        const matchedIds: string[] = []
        const writes: Array<{ nodeId: string; next: PrototypeInteraction[] }> = []

        for (const scopeId of args.targetScope) {
          if (typeof scopeId !== 'string' || !editor.graph.getNode(scopeId)) {
            if (typeof scopeId === 'string') {
              skippedReasons.push({ nodeId: scopeId, reason: 'NOT_IN_SCOPE' })
            }
            continue
          }
          // Scope root itself is NEVER a candidate; walk strict descendants only.
          const stack = [...editor.graph.getChildren(scopeId)]
          while (stack.length > 0) {
            const candidate = stack.pop()!
            for (const child of editor.graph.getChildren(candidate.id)) {
              stack.push(child)
            }
            if (seen.has(candidate.id)) continue
            seen.add(candidate.id)
            if (candidate.id === sourceNode.id) {
              skippedReasons.push({ nodeId: candidate.id, reason: 'SOURCE' })
              continue
            }
            if (isRootFrame(editor.graph, candidate.id)) {
              skippedReasons.push({ nodeId: candidate.id, reason: 'ROOT_CONTAINER' })
              continue
            }
            const matches =
              matchBy === 'NAME'
                ? candidate.name === sourceNode.name
                : candidate.type === sourceNode.type
            if (!matches) {
              skippedReasons.push({ nodeId: candidate.id, reason: 'NAME_MISMATCH' })
              continue
            }
            matchedIds.push(candidate.id)
          }
        }

        let created = 0
        let replaced = 0
        for (const targetNodeId of matchedIds) {
          if (nothingToCopy) break
          if (sourceHasNone) {
            skippedReasons.push({ nodeId: targetNodeId, reason: 'NO_SOURCE_INTERACTIONS' })
            continue
          }
          const existing = readNodeInteractions(editor.graph, targetNodeId)
          const clones = clonesFor(targetNodeId)
          const next = mode === 'append' ? [...existing, ...clones] : clones
          writes.push({ nodeId: targetNodeId, next })
          created += clones.length
          if (mode === 'replace') replaced += existing.length
        }

        if (!dryRun && writes.length > 0) {
          runProtoWrite(
            editor,
            { label: 'MCP: Propagate prototype interactions', nodeIds: writes.map((w) => w.nodeId) },
            () => {
              for (const w of writes) {
                writeNodeInteractions(editor.graph, w.nodeId, w.next)
              }
            },
          )
        }

        const allSkipped = [...skippedReasons, ...notCopied]
        return {
          output: withDocPath(
            {
              matched: matchedIds.length,
              candidateIds: matchedIds,
              propagatedTo: nothingToCopy || sourceHasNone ? 0 : matchedIds.length,
              skipped: allSkipped.length,
              skippedReasons: allSkipped,
              created,
              replaced,
              dryRun,
            },
            ctx.documentPath,
          ),
          mutates: !dryRun && writes.length > 0,
        }
      }

      // Legacy object targetScope ({ componentId } | { pageId } | { nodeIds })
      const scope = (typeof args.targetScope === 'object'
        ? args.targetScope
        : {}) as { componentId?: string; pageId?: string; nodeIds?: string[] }
      const matchBy = args.matchBy === undefined ? 'name' : validateScopeMatchBy(args.matchBy)

      const targetRoots: string[] = []
      if (Array.isArray(scope.nodeIds)) {
        for (const nid of scope.nodeIds) {
          if (nid !== sourceNode.id && editor.graph.getNode(nid)) targetRoots.push(nid)
        }
      } else if (typeof scope.componentId === 'string' && scope.componentId) {
        for (const p of editor.graph.getPages()) {
          const stack = [...editor.graph.getChildren(p.id)]
          while (stack.length > 0) {
            const node = stack.pop()!
            if (
              node.type === 'INSTANCE' &&
              (node as unknown as { componentId?: string }).componentId === scope.componentId &&
              node.id !== sourceNode.id
            ) {
              targetRoots.push(node.id)
            }
            for (const child of editor.graph.getChildren(node.id)) {
              stack.push(child)
            }
          }
        }
      } else if (typeof scope.pageId === 'string' && scope.pageId) {
        const targetPage = editor.graph.getPages().find((p) => p.id === scope.pageId)
        if (!targetPage) {
          protoError('NODE_NOT_FOUND', `no page with id "${scope.pageId}"`)
        }
        for (const child of editor.graph.getChildren(targetPage.id)) {
          if (child.id !== sourceNode.id) targetRoots.push(child.id)
        }
      } else {
        protoError('INVALID_INPUT', 'targetScope is required')
      }

      const sourceComponentId = findEnclosingComponentId(editor, sourceNode.id)
      const relPath =
        matchBy === 'name' && sourceComponentId
          ? (getRelativeNamePath(editor, sourceComponentId, sourceNode.id) ?? '')
          : ''

      const skipped: Array<{ instanceId: string; reason: string }> = []
      const writes: Array<{ nodeId: string; next: PrototypeInteraction[] }> = []
      let propagatedTo = 0
      let created = 0
      let replaced = 0

      for (const rootId of targetRoots) {
        if (nothingToCopy) break
        if (matchBy === 'nodeId') {
          if (isRootFrame(editor.graph, rootId)) {
            skipped.push({ instanceId: rootId, reason: 'ROOT_CONTAINER' })
            continue
          }
          if (sourceHasNone) {
            skipped.push({ instanceId: rootId, reason: 'NO_SOURCE_INTERACTIONS' })
            continue
          }
          const existing = readNodeInteractions(editor.graph, rootId)
          const clones = clonesFor(rootId)
          const next = mode === 'append' ? [...existing, ...clones] : clones
          writes.push({ nodeId: rootId, next })
          propagatedTo++
          created += clones.length
          if (mode === 'replace') replaced += existing.length
          continue
        }
        const matches = findDescendantsByNamePath(editor, rootId, relPath)
        if (matches.length === 0) {
          skipped.push({ instanceId: rootId, reason: 'NODE_NOT_FOUND' })
          continue
        }
        if (matches.length > 1) {
          skipped.push({ instanceId: rootId, reason: 'AMBIGUOUS_TARGET' })
          continue
        }
        const targetNodeId = matches[0]
        if (sourceHasNone) {
          skipped.push({ instanceId: targetNodeId, reason: 'NO_SOURCE_INTERACTIONS' })
          continue
        }
        const existing = readNodeInteractions(editor.graph, targetNodeId)
        const clones = clonesFor(targetNodeId)
        const next = mode === 'append' ? [...existing, ...clones] : clones
        writes.push({ nodeId: targetNodeId, next })
        propagatedTo++
        created += clones.length
        if (mode === 'replace') replaced += existing.length
      }

      if (!dryRun && writes.length > 0) {
        runProtoWrite(
          editor,
          { label: 'MCP: Propagate prototype interactions', nodeIds: writes.map((w) => w.nodeId) },
          () => {
            for (const w of writes) {
              writeNodeInteractions(editor.graph, w.nodeId, w.next)
            }
          },
        )
      }

      return {
        output: withDocPath(
          {
            matched: propagatedTo,
            propagatedTo,
            skipped: [...skipped, ...notCopied.map(({ nodeId, ...rest }) => ({ instanceId: nodeId, ...rest }))],
            skippedReasons: [...skipped.map((s) => ({ nodeId: s.instanceId, reason: s.reason })), ...notCopied],
            created,
            replaced,
            dryRun,
          },
          ctx.documentPath,
        ),
        mutates: !dryRun && writes.length > 0,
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
              const patchType = typeof patch.type === 'string' ? patch.type.trim().toUpperCase() : undefined
              const typeChanged = patchType !== undefined && patchType !== current.action.type
              const merged = typeChanged ? patch : { ...current.action, ...patch }
              return validateAction(editor.graph, pageId, merged, undefined, 0, referencedTokenIds(current.action))
            })()
      let nextAnimation = current.animation
      let ignoredFields: string[] = []
      if (args.animation !== undefined) {
        const animRes = validateAnimationWithIgnored(args.animation, current.animation)
        nextAnimation = animRes.animation
        ignoredFields = animRes.ignoredFields
      }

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
          output: withDocPath(
            {
              ...current,
              sourceNodeId: nodeId,
              changed: false,
              clearedFields: [],
              ...(ignoredFields.length > 0 ? { ignoredFields } : {}),
              pageId,
            },
            ctx.documentPath,
          ),
          mutates: false,
        }
      }
      runProtoWrite(editor, { label: 'MCP: Update prototype interaction', nodeIds: [nodeId] }, () => {
        const nextList = interactions.map((ix, i) => (i === index ? updated : ix))
        writeNodeInteractions(editor.graph, nodeId, nextList)
      })
      return {
        output: withDocPath(
          {
            ...updated,
            sourceNodeId: nodeId,
            changed: true,
            clearedFields,
            ...(ignoredFields.length > 0 ? { ignoredFields } : {}),
            pageId,
          },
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
      const trigger = args.trigger === undefined ? 'ON_CLICK' : normalizeEnumInput(args.trigger)
      if (typeof trigger !== 'string' || !TAP_TRIGGERS.has(trigger)) {
        protoError('BAD_TRIGGER', `trigger "${String(args.trigger)}" is not tappable`)
      }
      return { output: withDocPath(ctrl.tap(args.nodeId, trigger), ctx.documentPath), mutates: false }
    }

    case 'prototype_present_screenshot': {
      const scale = validateScreenshotScale(args.scale)
      const ctrl = getPresentController(editor)
      if (!ctrl || !ctrl.screenshot) protoError('PRESENT_NOT_OPEN', 'Present player is not open')
      const includeOverlays = args.includeOverlays === undefined ? true : Boolean(args.includeOverlays)
      const shot = await ctrl.screenshot({ scale, includeOverlays })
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
