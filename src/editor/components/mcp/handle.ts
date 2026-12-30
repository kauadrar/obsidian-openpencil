// Plugin-side handlers for Spec 61 (Components, variants, and cross-file libraries).
// Pure TypeScript with no Vue/Obsidian imports so unit tests and headless stdio run it directly.
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { parseVariantName } from '@open-pencil/scene-graph/variant-name'
import { FigmaAPI, type FigmaComponentNode } from '@open-pencil/core/figma-api'
import {
  LibraryRevisionConflictError,
  planOutdatedLibraryInstances,
  publishLibraryInDocument,
  readSourceLibraryPublication,
  updateLibraryDefinitions,
} from '@open-pencil/core/library'
import {
  ensureDocumentComponentCatalog,
  listDocumentLibraries,
  loadPublishedLibraryFromPath,
  readEnabledLibraries,
  writeEnabledLibraries,
  type EnabledLibraryRecord,
  type LibraryFileReader,
} from './catalog.ts'
import {
  assertNoReplacedIds,
  assertPlanTokenMatches,
  componentError,
  computePlanToken,
  fnv1aHex,
  recordReplacedIds,
  type ReplacedIdDocKey,
} from './errors.ts'
import { describeBehaviourKinds, executeSetBehaviour } from './behaviour.ts'
import { COMPONENT_MCP_TOOL_NAMES } from './tools.ts'

export interface ComponentMcpContext {
  readLibraryFile?: LibraryFileReader
  documentName?: string
  /** Vault-relative document path used for deterministic libraryId derivation. */
  documentPath?: string
  /** Key for per-document session stale-ID tracking. Defaults to `graph`. */
  docKey?: ReplacedIdDocKey
  /** Optional hook indicating whether Spec 58 wire remapping is available for create mode. */
  remapWires?: (remaps: Array<{ from: string; to: string }>) => Array<{ from: string; to: string; kind: string }>
}

const INTERCEPTED_CORE_TOOLS: ReadonlySet<string> = new Set([
  'convert_to_components',
  'list_components',
  'combine_as_variants',
  'set_behaviour',
  'get_behaviour',
  'list_libraries',
  'insert_library_component',
  'create_instance',
  'set_listing_role',
  'create_slot',
])

export function isComponentMcpCommand(command: string): boolean {
  return COMPONENT_MCP_TOOL_NAMES.has(command) || INTERCEPTED_CORE_TOOLS.has(command)
}

/**
 * Finds the owning page (`CANVAS`) node by walking `parentId` up from `nodeId` (R3 rule 2).
 */
function findOwningPage(graph: SceneGraph, nodeId: string): SceneNode | null {
  let current = graph.getNode(nodeId)
  const visited = new Set<string>()
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    if (current.type === 'CANVAS') return current
    current = current.parentId ? graph.getNode(current.parentId) : undefined
  }
  return null
}

/**
 * Resolves a page node from `page_id` or case-insensitive exact `page` name (R3).
 */
function resolveTargetPage(
  graph: SceneGraph,
  args: Record<string, unknown>,
): SceneNode | null {
  const pageId = typeof args.page_id === 'string' && args.page_id.trim() ? args.page_id.trim() : undefined
  if (pageId) {
    const node = graph.getNode(pageId)
    if (!node || node.type !== 'CANVAS') {
      componentError('PAGE_NOT_FOUND', `Page "${pageId}" not found in target document`)
    }
    return node
  }
  const pageName = typeof args.page === 'string' && args.page.trim() ? args.page.trim() : undefined
  if (pageName) {
    const lower = pageName.toLowerCase()
    const match = graph.getPages().find((p) => p.name.trim().toLowerCase() === lower)
    if (!match) {
      componentError('PAGE_NOT_FOUND', `Page named "${pageName}" not found in target document`)
    }
    return match
  }
  return null
}

function getAllDescendants(graph: SceneGraph, rootId: string): SceneNode[] {
  const out: SceneNode[] = []
  const stack = [...(graph.getNode(rootId)?.childIds ?? [])]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const node = graph.getNode(id)
    if (!node) continue
    out.push(node)
    for (const childId of node.childIds) stack.push(childId)
  }
  return out
}

function getAxisAlignedBounds(node: SceneNode): { x: number; y: number; width: number; height: number } {
  const rad = ((node.rotation ?? 0) * Math.PI) / 180
  if (Math.abs(rad) < 1e-6) {
    return { x: node.x, y: node.y, width: node.width, height: node.height }
  }
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  const w = node.width * cos + node.height * sin
  const h = node.width * sin + node.height * cos
  const cx = node.x + node.width / 2
  const cy = node.y + node.height / 2
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h }
}

function variantAxesOfSet(graph: SceneGraph, setNode: SceneNode): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const def of setNode.componentPropertyDefinitions ?? []) {
    if (def.type !== 'VARIANT') continue
    const values = new Set<string>(def.variantOptions ?? [])
    for (const childId of setNode.childIds) {
      const child = graph.getNode(childId)
      const val = child?.componentPropertyValues?.[def.name]
      if (typeof val === 'string' && val.trim()) values.add(val)
    }
    out[def.name] = [...values]
  }
  return out
}

function variantValuesOfNode(graph: SceneGraph, node: SceneNode): Record<string, string> | null {
  const variant =
    node.type === 'INSTANCE' && node.componentId ? graph.getNode(node.componentId) : node
  if (!variant || variant.type !== 'COMPONENT' || !variant.parentId) return null
  const setNode = graph.getNode(variant.parentId)
  if (!setNode || setNode.type !== 'COMPONENT_SET') return null
  const parsed = parseVariantName(variant.name)
  const out: Record<string, string> = {}
  for (const def of setNode.componentPropertyDefinitions ?? []) {
    if (def.type !== 'VARIANT') continue
    const value = variant.componentPropertyValues?.[def.name] ?? parsed[def.name] ?? ''
    out[def.name] = String(value)
  }
  return out
}

function formatVariantName(values: Record<string, string>, axisOrder: readonly string[]): string {
  return axisOrder.map((axis) => `${axis}=${values[axis]}`).join(', ')
}

function normalizeDocumentPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').trim()
}

function resolveDeterministicLibraryId(ctx: ComponentMcpContext): string {
  const normalizedPath = ctx.documentPath ? normalizeDocumentPath(ctx.documentPath) : ''
  const identity = normalizedPath || (ctx.documentName?.trim() || '') || 'Design Library'
  return `lib-${fnv1aHex(identity)}`
}

// --- Wrapped existing tools ---

function handleConvertToComponents(
  graph: SceneGraph,
  figma: FigmaAPI,
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { output: unknown; mutates: boolean } {
  const ids = Array.isArray(args.ids) ? args.ids.map(String) : []
  if (ids.length === 0) {
    componentError('INVALID_ARGUMENT', 'ids must be a non-empty array of node IDs')
  }
  const strict = args.strict === true
  assertNoReplacedIds(docKey, ids)

  const missing: string[] = []
  for (const id of ids) {
    if (!graph.getNode(id)) missing.push(id)
  }
  if (strict && missing.length > 0) {
    componentError('NODE_NOT_FOUND', `Missing node IDs: ${missing.join(', ')}`)
  }

  const converted: Array<{ id: string; name: string; originalId: string; replaced: boolean }> = []
  const replacedIds: Record<string, string> = {}
  const skipped: Array<{ id: string; code: 'NODE_NOT_FOUND' }> = []

  for (const id of ids) {
    const node = figma.getNodeById(id)
    if (!node) {
      skipped.push({ id, code: 'NODE_NOT_FOUND' })
      continue
    }
    const comp = figma.createComponentFromNode(node)
    const originalStillExists = Boolean(graph.getNode(id))
    const replaced = !originalStillExists
    if (replaced) {
      replacedIds[id] = comp.id
    }
    converted.push({ id: comp.id, name: comp.name, originalId: id, replaced })
  }

  if (Object.keys(replacedIds).length > 0) {
    recordReplacedIds(docKey, replacedIds)
  }

  return {
    output: { converted, replacedIds, skipped },
    mutates: converted.length > 0,
  }
}

async function handleListComponents(
  graph: SceneGraph,
  ctx: ComponentMcpContext,
  args: Record<string, unknown>,
): Promise<{ output: unknown; mutates: boolean }> {
  const limit =
    typeof args.limit === 'number' && Number.isInteger(args.limit) && args.limit >= 0
      ? args.limit
      : 50
  const source =
    args.source === 'document' || args.source === 'libraries' ? args.source : 'all'
  const nameFilter = typeof args.name === 'string' && args.name.trim() ? args.name.trim().toLowerCase() : undefined
  const libraryIdFilter = typeof args.library_id === 'string' && args.library_id.trim() ? args.library_id.trim() : undefined
  const targetPage = resolveTargetPage(graph, args)
  const hasPageScope = targetPage !== null

  const documentComponents: Array<{
    id: string
    name: string
    type: string
    page: string
    page_id: string
    source: 'document'
    componentPropertyDefinitions?: SceneNode['componentPropertyDefinitions']
  }> = []

  let libraryComponents: Array<{
    libraryId: string
    libraryName: string
    revisionId: string
    assetKey: string
    name: string
    type: string
    description: string
    source: 'library'
    enabled: boolean
    priority: number
  }> = []

  if (!hasPageScope && source !== 'document' && ctx.readLibraryFile) {
    const records = readEnabledLibraries(graph).filter((r) => {
      if (!r.enabled) return false
      if (libraryIdFilter && r.libraryId !== libraryIdFilter) return false
      return true
    })
    for (const rec of records) {
      try {
        const loaded = await loadPublishedLibraryFromPath(rec.libraryPath, ctx.readLibraryFile, rec.pinnedRevisionId)
        for (const asset of loaded.revision.manifest.assets) {
          if (asset.type !== 'COMPONENT' && asset.type !== 'COMPONENT_SET') continue
          if (nameFilter && !asset.name.toLowerCase().includes(nameFilter)) continue
          libraryComponents.push({
            libraryId: loaded.revision.manifest.libraryId,
            libraryName: loaded.revision.manifest.name,
            revisionId: loaded.revision.manifest.revisionId,
            assetKey: asset.key,
            name: asset.name,
            type: asset.type,
            description: asset.description,
            source: 'library',
            enabled: rec.enabled,
            priority: rec.priority,
          })
        }
      } catch {
        // Missing or unreadable library is skipped here; list_libraries reports its status.
      }
    }
  }

  // libraryFilled shortcut only applies when NO page scope is given (R3 rule 5).
  const libraryFilled =
    !hasPageScope && libraryComponents.filter((c) => c.priority > -1).length >= limit

  if (source !== 'libraries' && !libraryFilled) {
    const pagesToScan = targetPage ? [targetPage] : graph.getPages()
    for (const page of pagesToScan) {
      if (documentComponents.length >= limit) break
      const descendants = getAllDescendants(graph, page.id)
      for (const node of descendants) {
        if (documentComponents.length >= limit) break
        if (node.type !== 'COMPONENT' && node.type !== 'COMPONENT_SET') continue
        if (nameFilter && !node.name.toLowerCase().includes(nameFilter)) continue
        const owningPage = findOwningPage(graph, node.id)
        if (!owningPage) continue
        if (targetPage && owningPage.id !== targetPage.id) continue
        const defs = node.componentPropertyDefinitions
        documentComponents.push({
          id: node.id,
          name: node.name,
          type: node.type,
          page: owningPage.name,
          page_id: owningPage.id,
          source: 'document',
          ...(defs && defs.length > 0 ? { componentPropertyDefinitions: defs } : {}),
        })
      }
    }
  }

  const components = [...libraryComponents, ...documentComponents]
    .sort((left, right) => {
      const lp = 'priority' in left ? left.priority : -1
      const rp = 'priority' in right ? right.priority : -1
      return rp - lp || left.name.localeCompare(right.name, 'en')
    })
    .slice(0, limit)

  return { output: { count: components.length, components }, mutates: false }
}

function handleCombineAsVariants(
  graph: SceneGraph,
  figma: FigmaAPI,
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { output: unknown; mutates: boolean } {
  const ids = Array.isArray(args.ids) ? args.ids.map(String) : []
  if (ids.length === 0) {
    componentError('INVALID_ARGUMENT', 'ids must be a non-empty array of component node IDs')
  }
  assertNoReplacedIds(docKey, ids)

  const missing = ids.filter((id) => !graph.getNode(id))
  if (missing.length > 0) {
    componentError('NODE_NOT_FOUND', missing.join(', '))
  }

  const customName = args.name !== undefined ? String(args.name).trim() : undefined
  if (args.name !== undefined && !customName) {
    componentError('INVALID_ARGUMENT', 'name must not be empty or whitespace')
  }

  if (ids.length < 2) {
    componentError('INVALID_ARGUMENT', 'Need at least 2 components to combine as variants')
  }

  const rawNodes = ids.map((id) => graph.getNode(id)!)
  const wrongTypes = rawNodes.filter((n) => n.type !== 'COMPONENT')
  if (wrongTypes.length > 0) {
    componentError(
      'WRONG_NODE_TYPE',
      `combine_as_variants requires COMPONENT nodes; got ${wrongTypes.map((n) => `${n.id} (${n.type})`).join(', ')}`,
    )
  }

  const parentId = rawNodes[0].parentId ?? figma.currentPage.id
  const mismatchedParents = rawNodes.filter((n) => (n.parentId ?? figma.currentPage.id) !== parentId)
  if (mismatchedParents.length > 0) {
    const parentIds = [...new Set(rawNodes.map((n) => n.parentId ?? figma.currentPage.id))]
    componentError(
      'WRONG_NODE_TYPE',
      `combine_as_variants requires components to share a parent; found parents ${parentIds.join(', ')}`,
    )
  }

  const proxyNodes = ids.map((id) => figma.getNodeById(id) as FigmaComponentNode)
  const parentProxy = figma.getNodeById(parentId) ?? figma.currentPage
  const componentSet = figma.combineAsVariants(proxyNodes, parentProxy as never)
  if (customName) {
    componentSet.name = customName
  }
  const setNode = graph.getNode(componentSet.id)
  return {
    output: {
      id: componentSet.id,
      name: setNode?.name ?? componentSet.name,
      type: componentSet.type,
      variantAxes: setNode ? variantAxesOfSet(graph, setNode) : {},
    },
    mutates: true,
  }
}

// --- New Spec 61 tools ---

function previewAssetKey(node: SceneNode, taken: Set<string>): string {
  const existing = node.componentKey ?? node.sourceLibraryKey ?? node.publishId ?? node.source?.id
  if (existing) {
    taken.add(existing)
    return existing
  }
  const base =
    node.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._:/-]+/g, '-')
      .replace(/^[^a-z0-9]+|-+$/g, '')
      .slice(0, 240) || 'component'
  let key = base
  let suffix = 2
  while (taken.has(key)) {
    key = `${base}-${suffix}`
    suffix++
  }
  taken.add(key)
  return key
}

async function handlePublishLibrary(
  graph: SceneGraph,
  args: Record<string, unknown>,
  ctx: ComponentMcpContext,
): Promise<{ output: unknown; mutates: boolean }> {
  const dryRun = args.dry_run !== false
  const kept = readSourceLibraryPublication(graph)
  const libraryId =
    typeof args.library_id === 'string' && args.library_id.trim()
      ? args.library_id.trim()
      : kept?.libraryId ?? resolveDeterministicLibraryId(ctx)
  const name =
    typeof args.name === 'string' && args.name.trim()
      ? args.name.trim()
      : kept?.name ?? ctx.documentName ?? 'Design Library'
  const description = typeof args.description === 'string' ? args.description : undefined
  const rawAssetIds = Array.isArray(args.asset_ids) ? args.asset_ids.map(String) : undefined

  if (rawAssetIds) {
    const missing = rawAssetIds.filter((id) => !graph.getNode(id))
    if (missing.length > 0) {
      componentError('LIBRARY_ASSET_MISSING', `Asset nodes not found: ${missing.join(', ')}`)
    }
  }

  const previousRevisionId = kept?.libraryId === libraryId ? kept.revisionId : null
  const assetIdFilter = rawAssetIds ? new Set(rawAssetIds) : null
  const seenIds = new Set<string>()
  const eligibleNodes = [...graph.getAllNodes()]
    .filter((n) => {
      if (seenIds.has(n.id)) return false
      if (assetIdFilter && !assetIdFilter.has(n.id)) return false
      const eligible =
        n.type === 'COMPONENT_SET' ||
        (n.type === 'COMPONENT' &&
          (n.parentId ? graph.getNode(n.parentId)?.type : undefined) !== 'COMPONENT_SET')
      if (!eligible) return false
      seenIds.add(n.id)
      return true
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const takenKeys = new Set<string>()
  for (const n of graph.getAllNodes()) {
    const existing = n.componentKey ?? n.sourceLibraryKey ?? n.publishId ?? n.source?.id
    if (existing) takenKeys.add(existing)
  }
  const previewAssets = eligibleNodes.map((n) => ({
    id: n.id,
    key: previewAssetKey(n, takenKeys),
    name: n.name,
    type: n.type,
  }))
  const resolvedAssetIds = previewAssets.map((a) => a.id)

  const token = computePlanToken(graph, 'publish', { libraryId, name, previousRevisionId, resolvedAssetIds })

  if (dryRun) {
    return {
      output: {
        libraryId,
        name,
        previousRevisionId,
        assetCount: previewAssets.length,
        assets: previewAssets.map(({ key, name: n, type }) => ({ key, name: n, type })),
        applied: false,
        planToken: token,
      },
      mutates: false,
    }
  }

  if (args.plan_token !== undefined) {
    assertPlanTokenMatches(token, typeof args.plan_token === 'string' ? args.plan_token : undefined, 'publish_library')
  }

  if (resolvedAssetIds.length === 0) {
    componentError('LIBRARY_NO_ASSETS', 'No eligible component or component set assets to publish')
  }

  const root = graph.getNode(graph.rootId)
  const prevRootPluginData = root?.pluginData ? [...root.pluginData] : undefined

  try {
    const revision = await publishLibraryInDocument(graph, {
      libraryId,
      name,
      ...(description !== undefined ? { description } : {}),
      assetIds: resolvedAssetIds,
    })
    if (revision.manifest.assets.length !== resolvedAssetIds.length) {
      if (root && prevRootPluginData !== undefined) {
        graph.updateNode(root.id, { pluginData: prevRootPluginData } as Partial<SceneNode>)
      }
      componentError(
        'PLAN_STALE',
        `Published asset count (${revision.manifest.assets.length}) does not match planned count (${resolvedAssetIds.length})`,
      )
    }
    const orderIndex = new Map(resolvedAssetIds.map((id, i) => [id, i]))
    const orderedAssets = [...revision.manifest.assets].sort(
      (a, b) => (orderIndex.get(a.sourceId) ?? 0) - (orderIndex.get(b.sourceId) ?? 0),
    )
    return {
      output: {
        libraryId: revision.manifest.libraryId,
        revisionId: revision.manifest.revisionId,
        previousRevisionId: revision.manifest.previousRevisionId,
        assetCount: orderedAssets.length,
        assets: orderedAssets.map((a) => ({ key: a.key, name: a.name, type: a.type })),
        applied: true,
      },
      mutates: true,
    }
  } catch (err) {
    if (err instanceof LibraryRevisionConflictError) {
      componentError('LIBRARY_REVISION_CONFLICT', err.message)
    }
    throw err
  }
}

async function handleEnableLibrary(
  graph: SceneGraph,
  args: Record<string, unknown>,
  ctx: ComponentMcpContext,
): Promise<{ output: unknown; mutates: boolean }> {
  const libraryPath = typeof args.library_path === 'string' ? args.library_path.trim() : ''
  if (!libraryPath) {
    componentError('INVALID_ARGUMENT', 'library_path is required')
  }
  const enabled = args.enabled !== false
  const priority =
    typeof args.priority === 'number' && Number.isInteger(args.priority) ? args.priority : 0
  const pinnedRevisionId =
    typeof args.revision_id === 'string' && args.revision_id.trim() ? args.revision_id.trim() : null

  const records = readEnabledLibraries(graph)

  // Disabling an already-recorded library does not require reading the file if it was removed.
  if (!enabled) {
    const existing = records.find((r) => r.libraryPath === libraryPath)
    if (!existing) {
      componentError('LIBRARY_NOT_FOUND', `Library "${libraryPath}" is not registered in this document`)
    }
    const next = records.map((r) =>
      r.libraryPath === libraryPath ? { ...r, enabled: false, priority } : r,
    )
    writeEnabledLibraries(graph, next)
    ensureDocumentComponentCatalog(graph, ctx.readLibraryFile)
    return {
      output: {
        libraryId: existing.libraryId,
        libraryName: existing.libraryId,
        revisionId: existing.pinnedRevisionId,
        pinned: existing.pinnedRevisionId !== null,
        enabled: false,
        priority,
      },
      mutates: true,
    }
  }

  if (!ctx.readLibraryFile) {
    componentError('LIBRARY_NOT_FOUND', 'No vault file reader is configured to read library files')
  }

  const loaded = await loadPublishedLibraryFromPath(libraryPath, ctx.readLibraryFile, pinnedRevisionId)
  const { manifest } = loaded.revision

  // Priority tie detection for overlapping asset keys (E5).
  const myKeys = new Set(manifest.assets.map((a) => a.key))
  for (const other of records) {
    if (!other.enabled || other.libraryId === manifest.libraryId) continue
    if (other.priority !== priority) continue
    try {
      const otherLoaded = await loadPublishedLibraryFromPath(
        other.libraryPath,
        ctx.readLibraryFile,
        other.pinnedRevisionId,
      )
      const overlap = otherLoaded.revision.manifest.assets.find((a) => myKeys.has(a.key))
      if (overlap) {
        componentError(
          'INVALID_ARGUMENT',
          `Priority tie (${priority}) between "${manifest.name}" and "${otherLoaded.revision.manifest.name}" for asset "${overlap.key}"`,
        )
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('INVALID_ARGUMENT:')) throw err
    }
  }

  const nextRecord: EnabledLibraryRecord = {
    libraryId: manifest.libraryId,
    libraryPath,
    pinnedRevisionId,
    enabled: true,
    priority,
  }
  const filtered = records.filter((r) => r.libraryId !== manifest.libraryId && r.libraryPath !== libraryPath)
  writeEnabledLibraries(graph, [...filtered, nextRecord])
  ensureDocumentComponentCatalog(graph, ctx.readLibraryFile)

  return {
    output: {
      libraryId: manifest.libraryId,
      libraryName: manifest.name,
      revisionId: manifest.revisionId,
      pinned: pinnedRevisionId !== null,
      enabled: true,
      priority,
      source: loaded.source,
      ...(loaded.unsavedChanges
        ? { warning: 'library has unsaved changes; the published revision is used' }
        : {}),
    },
    mutates: true,
  }
}

async function handleSyncLibrary(
  graph: SceneGraph,
  args: Record<string, unknown>,
  ctx: ComponentMcpContext,
): Promise<{ output: unknown; mutates: boolean }> {
  const dryRun = args.dry_run !== false
  const libraryIdFilter =
    typeof args.library_id === 'string' && args.library_id.trim() ? args.library_id.trim() : undefined
  const explicitRevisionId =
    typeof args.revision_id === 'string' && args.revision_id.trim() ? args.revision_id.trim() : undefined

  const records = readEnabledLibraries(graph).filter((r) => {
    if (!r.enabled) return false
    if (libraryIdFilter && r.libraryId !== libraryIdFilter) return false
    return true
  })

  if (libraryIdFilter && records.length === 0) {
    componentError('LIBRARY_NOT_ENABLED', `Library "${libraryIdFilter}" is not enabled in this document`)
  }
  if (!ctx.readLibraryFile) {
    componentError('LIBRARY_NOT_FOUND', 'No vault file reader is configured to sync libraries')
  }

  const results: Array<{
    libraryId: string
    fromRevisionId: string | null
    toRevisionId: string
    instancesUpdated: number
    changedComponents: Array<{ key: string; name: string; changes: string[] }>
    overridesOrphaned: Array<{ instanceId: string; property: string }>
    detached: string[]
    skippedPinned: boolean
  }> = []

  const planPayload: Array<{ libraryId: string; toRevisionId: string; count: number }> = []
  const prepared: Array<{
    record: EnabledLibraryRecord
    loaded: Awaited<ReturnType<typeof loadPublishedLibraryFromPath>>
    planned: ReturnType<typeof planOutdatedLibraryInstances>
    overridesOrphaned: Array<{ instanceId: string; property: string }>
    detached: string[]
    skippedPinned: boolean
    fromRevisionId: string | null
  }> = []

  for (const record of records) {
    // Pinned library is never moved forward without an explicit revision_id (AC-3.11).
    const isPinned = record.pinnedRevisionId !== null
    const targetRev = explicitRevisionId ?? record.pinnedRevisionId
    const loaded = await loadPublishedLibraryFromPath(record.libraryPath, ctx.readLibraryFile, targetRev)
    const { manifest } = loaded.revision

    const currentDefs = [...graph.getAllNodes()]
      .filter((n) => n.librarySource?.identity.libraryId === record.libraryId)
    const fromRevisionId = currentDefs[0]?.librarySource?.identity.revisionId ?? null

    if (isPinned && !explicitRevisionId) {
      prepared.push({
        record,
        loaded,
        planned: [],
        overridesOrphaned: [],
        detached: [],
        skippedPinned: true,
        fromRevisionId,
      })
      planPayload.push({ libraryId: record.libraryId, toRevisionId: manifest.revisionId, count: 0 })
      continue
    }

    const planned = planOutdatedLibraryInstances(graph, loaded.revision)

    // Detect orphaned overrides & detached layers referencing this library's definitions.
    const overridesOrphaned: Array<{ instanceId: string; property: string }> = []
    const detached: string[] = []
    const assetPropNames = new Map<string, Set<string>>()
    for (const asset of manifest.assets) {
      const sourceNode = loaded.revision.graph.getNode(asset.sourceId)
      if (!sourceNode) continue
      const names = new Set((sourceNode.componentPropertyDefinitions ?? []).map((p) => p.name))
      assetPropNames.set(asset.key, names)
    }

    for (const update of planned) {
      const inst = graph.getNode(update.instanceId)
      if (!inst) continue
      const prevComp = graph.getNode(update.previousComponentId)
      const parent = prevComp?.parentId ? graph.getNode(prevComp.parentId) : undefined
      const key = parent?.librarySource?.identity.assetKey ?? prevComp?.librarySource?.identity.assetKey
      if (key && assetPropNames.has(key)) {
        const validProps = assetPropNames.get(key)!
        for (const propName of Object.keys(inst.componentPropertyValues ?? {})) {
          if (!validProps.has(propName)) {
            overridesOrphaned.push({ instanceId: inst.id, property: propName })
          }
        }
      }
    }

    for (const node of graph.getAllNodes()) {
      if (node.type !== 'INSTANCE' && node.librarySource?.identity.libraryId === record.libraryId && !node.librarySource.readOnly) {
        detached.push(node.id)
      }
    }

    prepared.push({
      record,
      loaded,
      planned,
      overridesOrphaned,
      detached,
      skippedPinned: false,
      fromRevisionId,
    })
    planPayload.push({ libraryId: record.libraryId, toRevisionId: manifest.revisionId, count: planned.length })
  }

  const token = computePlanToken(graph, 'sync', planPayload)
  if (!dryRun && args.plan_token !== undefined) {
    assertPlanTokenMatches(token, typeof args.plan_token === 'string' ? args.plan_token : undefined, 'sync_library')
  }

  let didMutate = false
  for (const item of prepared) {
    const { record, loaded, planned, overridesOrphaned, detached, skippedPinned, fromRevisionId } = item
    let updatedCount = planned.length

    if (!dryRun && !skippedPinned) {
      updateLibraryDefinitions(graph, loaded.revision)
      if (explicitRevisionId && record.pinnedRevisionId !== null) {
        const allRecords = readEnabledLibraries(graph).map((r) =>
          r.libraryId === record.libraryId ? { ...r, pinnedRevisionId: explicitRevisionId } : r,
        )
        writeEnabledLibraries(graph, allRecords)
      }
      if (planned.length > 0 || fromRevisionId !== loaded.revision.manifest.revisionId) {
        didMutate = true
      }
    }

    results.push({
      libraryId: record.libraryId,
      fromRevisionId,
      toRevisionId: loaded.revision.manifest.revisionId,
      instancesUpdated: updatedCount,
      changedComponents: loaded.revision.manifest.assets.map((a) => ({
        key: a.key,
        name: a.name,
        changes: ['revision-update'],
      })),
      overridesOrphaned,
      detached,
      skippedPinned,
    })
  }

  if (results.length === 1) {
    return {
      output: { ...results[0], applied: !dryRun, ...(dryRun ? { planToken: token } : {}) },
      mutates: didMutate,
    }
  }
  return {
    output: { libraries: results, applied: !dryRun, ...(dryRun ? { planToken: token } : {}) },
    mutates: didMutate,
  }
}

function handleReplaceMatchingWithInstance(
  graph: SceneGraph,
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { output: unknown; mutates: boolean } {
  const mode = args.mode === 'create' ? 'create' : 'swap'
  const dryRun = args.dry_run !== false
  const limit = args.limit === undefined ? 500 : Number(args.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    componentError('INVALID_ARGUMENT', `limit must be an integer between 1 and 500 (got ${String(args.limit)})`)
  }

  if (mode === 'create') {
    componentError(
      'INVALID_ARGUMENT',
      'create mode changes node IDs and requires prototype wire remapping (Spec 58), which is not available yet; use mode: "swap" for existing INSTANCE nodes',
    )
  }

  const componentId = typeof args.component_id === 'string' ? args.component_id.trim() : ''
  if (!componentId) {
    componentError('INVALID_ARGUMENT', 'component_id is required')
  }
  assertNoReplacedIds(docKey, [componentId])

  const targetComp = graph.getNode(componentId)
  if (!targetComp) {
    componentError('NODE_NOT_FOUND', `Component "${componentId}" not found`)
  }
  if (targetComp.type !== 'COMPONENT') {
    componentError('WRONG_NODE_TYPE', `component_id "${componentId}" must be a COMPONENT; got ${targetComp.type}`)
  }

  const matchIds = Array.isArray(args.match_ids) ? args.match_ids.map(String) : undefined
  if (matchIds) assertNoReplacedIds(docKey, matchIds)
  const matchName = typeof args.match_name === 'string' && args.match_name.trim() ? args.match_name.trim() : undefined
  const matchComponentId =
    typeof args.match_component_id === 'string' && args.match_component_id.trim()
      ? args.match_component_id.trim()
      : undefined
  const targetPage = resolveTargetPage(graph, args)

  const pool = targetPage ? getAllDescendants(graph, targetPage.id) : [...graph.getAllNodes()]
  let candidates: SceneNode[]
  if (matchIds) {
    const missing = matchIds.filter((id) => !graph.getNode(id))
    if (missing.length > 0) {
      componentError('PARTIAL_BLOCKED', `Matched node IDs not found: ${missing.join(', ')}`)
    }
    candidates = matchIds.map((id) => graph.getNode(id)!)
  } else {
    candidates = pool.filter((n) => {
      if (matchName && n.name !== matchName) return false
      if (matchComponentId && n.componentId !== matchComponentId) return false
      if (!matchName && !matchComponentId) return false
      return true
    })
  }

  const totalMatched = candidates.length
  const truncated = totalMatched > limit
  if (truncated) {
    candidates = candidates.slice(0, limit)
  }

  // Atomic precheck: every item must be an editable INSTANCE (R5 rules 1 & 5).
  const blockers: Array<{ id: string; reason: string }> = []
  for (const node of candidates) {
    if (node.type !== 'INSTANCE') {
      blockers.push({ id: node.id, reason: `expected INSTANCE, got ${node.type}` })
    } else if (node.locked) {
      blockers.push({ id: node.id, reason: 'node is locked' })
    }
  }
  if (blockers.length > 0) {
    componentError(
      'PARTIAL_BLOCKED',
      `Blocked ${blockers.length} item(s): ${blockers.map((b) => `${b.id} (${b.reason})`).join(', ')}`,
    )
  }

  const plan = candidates.map((n) => ({
    id: n.id,
    name: n.name,
    fromComponentId: n.componentId ?? null,
    toComponentId: componentId,
  }))
  const token = computePlanToken(graph, 'replace-swap', { componentId, ids: plan.map((p) => p.id) })

  if (dryRun) {
    return {
      output: {
        mode: 'swap',
        matchedCount: plan.length,
        totalMatched,
        truncated,
        limit,
        replacedCount: 0,
        items: plan,
        wireRemaps: [],
        applied: false,
        planToken: token,
      },
      mutates: false,
    }
  }

  if (args.plan_token !== undefined) {
    assertPlanTokenMatches(
      token,
      typeof args.plan_token === 'string' ? args.plan_token : undefined,
      'replace_matching_with_instance',
    )
  }

  for (const node of candidates) {
    graph.swapInstanceComponent(node.id, componentId)
  }

  return {
    output: {
      mode: 'swap',
      matchedCount: plan.length,
      totalMatched,
      truncated,
      limit,
      replacedCount: candidates.length,
      items: plan,
      wireRemaps: [],
      applied: true,
    },
    mutates: candidates.length > 0,
  }
}

function handleAddVariant(
  graph: SceneGraph,
  figma: FigmaAPI,
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { output: unknown; mutates: boolean } {
  const setId = typeof args.set_id === 'string' ? args.set_id.trim() : ''
  assertNoReplacedIds(docKey, [setId])
  const setNode = graph.getNode(setId)
  if (!setNode) componentError('NODE_NOT_FOUND', `Component set "${setId}" not found`)
  if (setNode.type !== 'COMPONENT_SET') {
    componentError('WRONG_NODE_TYPE', `"${setId}" is a ${setNode.type}, expected COMPONENT_SET`)
  }
  const values = (args.values ?? {}) as Record<string, string>
  const axes = (setNode.componentPropertyDefinitions ?? []).filter((d) => d.type === 'VARIANT')
  const axisNames = axes.map((a) => a.name)

  for (const key of Object.keys(values)) {
    if (!axisNames.includes(key)) {
      componentError('INVALID_ARGUMENT', `Unknown variant axis "${key}"; axes are ${axisNames.join(', ')}`)
    }
  }
  for (const axis of axisNames) {
    if (typeof values[axis] !== 'string' || !values[axis].trim()) {
      componentError('INVALID_ARGUMENT', `Missing value for variant axis "${axis}"`)
    }
  }

  // Check if combination already exists.
  for (const childId of setNode.childIds) {
    const child = graph.getNode(childId)
    if (!child || child.type !== 'COMPONENT') continue
    const existing = variantValuesOfNode(graph, child) ?? {}
    if (axisNames.every((axis) => existing[axis] === values[axis])) {
      return { output: { alreadyExists: true, id: child.id, values: existing }, mutates: false }
    }
  }

  const templateId = setNode.childIds.find((id) => graph.getNode(id)?.type === 'COMPONENT')
  if (!templateId) {
    componentError('INVALID_ARGUMENT', `Component set "${setId}" has no template variant to clone`)
  }
  const templateProxy = figma.getNodeById(templateId)
  if (!templateProxy) {
    componentError('NODE_NOT_FOUND', `Template variant "${templateId}" not found`)
  }
  const clone = templateProxy.clone()
  const variantName =
    typeof args.name === 'string' && args.name.trim()
      ? args.name.trim()
      : formatVariantName(values, axisNames)
  graph.reparentNode(clone.id, setNode.id)
  const cloneNode = graph.getNode(clone.id)
  if (cloneNode) {
    graph.updateNode(clone.id, {
      name: variantName,
      componentPropertyValues: { ...(cloneNode.componentPropertyValues ?? {}), ...values },
    })
  }

  // Also ensure the set's variantOptions lists include any new values.
  const nextDefs = (setNode.componentPropertyDefinitions ?? []).map((def) => {
    if (def.type !== 'VARIANT') return def
    const nextVal = values[def.name]
    const options = def.variantOptions ?? []
    if (nextVal && !options.includes(nextVal)) {
      return { ...def, variantOptions: [...options, nextVal] }
    }
    return def
  })
  graph.updateNode(setNode.id, { componentPropertyDefinitions: nextDefs })

  return {
    output: { alreadyExists: false, id: clone.id, name: variantName, values },
    mutates: true,
  }
}

function handleRenameVariant(
  graph: SceneGraph,
  figma: FigmaAPI,
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { output: unknown; mutates: boolean } {
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  assertNoReplacedIds(docKey, [id])
  const node = graph.getNode(id)
  if (!node) componentError('NODE_NOT_FOUND', `Node "${id}" not found`)
  if (node.type !== 'COMPONENT' || !node.parentId) {
    componentError('WRONG_NODE_TYPE', `"${id}" must be a variant COMPONENT inside a COMPONENT_SET`)
  }
  const setNode = graph.getNode(node.parentId)
  if (!setNode || setNode.type !== 'COMPONENT_SET') {
    componentError('WRONG_NODE_TYPE', `"${id}" is not inside a COMPONENT_SET`)
  }
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  if (!name) componentError('INVALID_ARGUMENT', 'name must not be empty')

  const axes = (setNode.componentPropertyDefinitions ?? [])
    .filter((d) => d.type === 'VARIANT')
    .map((d) => d.name)
  const parsed = parseVariantName(name)
  const parsedKeys = Object.keys(parsed)
  if (parsedKeys.length !== axes.length || !axes.every((axis) => parsed[axis]?.trim())) {
    componentError(
      'INVALID_ARGUMENT',
      `Variant name "${name}" must specify exactly these axes: ${axes.join(', ')}`,
    )
  }

  // Setting proxy.name calls core's syncVariantName automatically.
  const proxy = figma.getNodeById(id)
  if (proxy) {
    proxy.name = name
  } else {
    graph.updateNode(id, { name })
  }

  const updatedNode = graph.getNode(id)!
  return {
    output: { id, name: updatedNode.name, values: variantValuesOfNode(graph, updatedNode) },
    mutates: true,
  }
}

function handleSetVariantProperties(
  graph: SceneGraph,
  figma: FigmaAPI,
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { output: unknown; mutates: boolean } {
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  assertNoReplacedIds(docKey, [id])
  const node = graph.getNode(id)
  if (!node) componentError('NODE_NOT_FOUND', `Node "${id}" not found`)

  const patch = (args.values ?? {}) as Record<string, string>
  const current = variantValuesOfNode(graph, node)
  if (!current) {
    componentError('WRONG_NODE_TYPE', `"${id}" must be a variant COMPONENT or an INSTANCE of one`)
  }
  const axes = Object.keys(current)
  for (const key of Object.keys(patch)) {
    if (!axes.includes(key)) {
      componentError('INVALID_ARGUMENT', `Unknown variant axis "${key}"; axes are ${axes.join(', ')}`)
    }
  }
  const merged = { ...current, ...patch }

  if (node.type === 'INSTANCE') {
    const comp = node.componentId ? graph.getNode(node.componentId) : undefined
    const setNode = comp?.parentId ? graph.getNode(comp.parentId) : undefined
    if (!setNode || setNode.type !== 'COMPONENT_SET') {
      componentError('INVALID_ARGUMENT', `Instance "${id}" is not linked to a component set`)
    }
    const target = setNode.childIds
      .map((cid) => graph.getNode(cid))
      .find((child) => {
        if (!child || child.type !== 'COMPONENT') return false
        const vals = variantValuesOfNode(graph, child) ?? {}
        return axes.every((axis) => vals[axis] === merged[axis])
      })
    if (!target) {
      componentError(
        'INVALID_ARGUMENT',
        `No variant matches ${JSON.stringify(merged)} in set "${setNode.name}"`,
      )
    }
    if (target.id !== node.componentId) {
      graph.swapInstanceComponent(node.id, target.id)
    }
    return { output: { id: node.id, componentId: target.id, values: merged }, mutates: target.id !== node.componentId }
  }

  // Variant component itself.
  const setNode = graph.getNode(node.parentId!)!
  const conflict = setNode.childIds
    .map((cid) => graph.getNode(cid))
    .find((child) => {
      if (!child || child.id === node.id || child.type !== 'COMPONENT') return false
      const vals = variantValuesOfNode(graph, child) ?? {}
      return axes.every((axis) => vals[axis] === merged[axis])
    })
  if (conflict) {
    componentError(
      'INVALID_ARGUMENT',
      `Variant values ${JSON.stringify(merged)} conflict with existing variant "${conflict.id}"`,
    )
  }
  const nextName = formatVariantName(merged, axes)
  const proxy = figma.getNodeById(node.id)
  if (proxy) {
    proxy.name = nextName
  } else {
    graph.updateNode(node.id, { name: nextName, componentPropertyValues: { ...(node.componentPropertyValues ?? {}), ...merged } })
  }
  return { output: { id: node.id, name: nextName, values: merged }, mutates: true }
}

function handleLayoutComponentSets(
  graph: SceneGraph,
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { output: unknown; mutates: boolean } {
  const columns = args.columns === undefined ? 3 : Number(args.columns)
  if (!Number.isInteger(columns) || columns < 1) {
    componentError('INVALID_ARGUMENT', `columns must be an integer >= 1 (got ${String(args.columns)})`)
  }
  const gapX = typeof args.gap_x === 'number' ? args.gap_x : 120
  const gapY = typeof args.gap_y === 'number' ? args.gap_y : 160
  const titleMode = args.title === 'none' ? 'none' : 'name'
  const sortMode = args.sort === 'current' ? 'current' : 'name'
  const dryRun = args.dry_run !== false

  let targetPage = resolveTargetPage(graph, args) ?? graph.getPages()[0]
  if (!targetPage) componentError('PAGE_NOT_FOUND', 'Document has no pages')

  let sets: SceneNode[]
  if (Array.isArray(args.ids) && args.ids.length > 0) {
    const ids = args.ids.map(String)
    assertNoReplacedIds(docKey, ids)
    const missing = ids.filter((id) => !graph.getNode(id))
    if (missing.length > 0) componentError('NODE_NOT_FOUND', missing.join(', '))
    const nodes = ids.map((id) => graph.getNode(id)!)
    const bad = nodes.filter((n) => n.type !== 'COMPONENT_SET')
    if (bad.length > 0) {
      componentError(
        'WRONG_NODE_TYPE',
        `layout_component_sets requires COMPONENT_SET nodes; got ${bad.map((n) => `${n.id} (${n.type})`).join(', ')}`,
      )
    }
    const owningPages = nodes.map((n) => findOwningPage(graph, n.id)).filter((p): p is SceneNode => p !== null)
    const uniquePageIds = new Set(owningPages.map((p) => p.id))
    if (uniquePageIds.size > 1) {
      componentError('INVALID_ARGUMENT', 'layout_component_sets ids must be on one page')
    }
    if (owningPages.length > 0 && !args.page_id && !args.page) {
      targetPage = owningPages[0]
    }
    sets = nodes
  } else {
    sets = getAllDescendants(graph, targetPage.id).filter((n) => n.type === 'COMPONENT_SET')
  }

  if (sortMode === 'name') {
    sets = [...sets].sort((a, b) => a.name.localeCompare(b.name, 'en'))
  }

  if (sets.length === 0) {
    return { output: { page_id: targetPage.id, placed: [], applied: false, columns, rows: 0 }, mutates: false }
  }

  const titleOffsetY = titleMode === 'name' ? 32 : 0
  const originBounds = sets.map(getAxisAlignedBounds)
  const startX = Math.min(...originBounds.map((b) => b.x))
  const startY = Math.min(
    ...sets.map((s, idx) => {
      const b = originBounds[idx]
      if (titleMode !== 'name') return b.y
      const titleName = `${s.name} / title`
      const parentId = s.parentId ?? targetPage.id
      const hasTitle = graph
        .getChildren(parentId)
        .some((c) => c.type === 'TEXT' && c.name === titleName)
      return hasTitle ? b.y - titleOffsetY : b.y
    }),
  )

  // Widest column in each column slot (including title width when enabled) so sets and titles never overlap.
  const rowCount = Math.ceil(sets.length / columns)
  const colWidths = new Array<number>(columns).fill(0)
  const rowHeights = new Array<number>(rowCount).fill(0)

  sets.forEach((s, idx) => {
    const row = Math.floor(idx / columns)
    const col = idx % columns
    const b = getAxisAlignedBounds(s)
    const cellWidth = titleMode === 'name' ? Math.max(120, b.width) : b.width
    colWidths[col] = Math.max(colWidths[col], cellWidth)
    rowHeights[row] = Math.max(rowHeights[row], b.height + titleOffsetY)
  })

  const placements = sets.map((s, idx) => {
    const row = Math.floor(idx / columns)
    const col = idx % columns
    let x = startX
    for (let c = 0; c < col; c++) x += colWidths[c] + gapX
    let y = startY + titleOffsetY
    for (let r = 0; r < row; r++) y += rowHeights[r] + gapY
    return { id: s.id, name: s.name, x, y, row, col, width: s.width, height: s.height }
  })

  const token = computePlanToken(graph, 'layout-sets', { pageId: targetPage.id, placements })
  if (dryRun) {
    return {
      output: {
        page_id: targetPage.id,
        columns,
        rows: rowCount,
        placed: placements,
        applied: false,
        planToken: token,
      },
      mutates: false,
    }
  }
  if (args.plan_token !== undefined) {
    assertPlanTokenMatches(
      token,
      typeof args.plan_token === 'string' ? args.plan_token : undefined,
      'layout_component_sets',
    )
  }

  for (const p of placements) {
    graph.updateNode(p.id, { x: p.x, y: p.y })
    if (titleMode === 'name') {
      const titleName = `${p.name} / title`
      const parentId = graph.getNode(p.id)?.parentId ?? targetPage.id
      const existing = graph
        .getChildren(parentId)
        .find((c) => c.type === 'TEXT' && c.name === titleName)
      if (existing) {
        graph.updateNode(existing.id, {
          x: p.x,
          y: p.y - 28,
          width: Math.max(120, p.width),
          height: 20,
          text: p.name,
        })
      } else {
        graph.createNode('TEXT', parentId, {
          name: titleName,
          text: p.name,
          x: p.x,
          y: p.y - 28,
          width: Math.max(120, p.width),
          height: 20,
          fontSize: 16,
        })
      }
    }
  }

  return {
    output: { page_id: targetPage.id, columns, rows: rowCount, placed: placements, applied: true },
    mutates: true,
  }
}

/**
 * Dispatches any Spec 61 component/library tool (new or wrapped existing).
 * Returns `{ handled: false }` for unrelated commands so the caller proceeds to core tools.
 */
export async function executeComponentMcpCommand(
  graph: SceneGraph,
  figma: FigmaAPI,
  command: string,
  args: Record<string, unknown>,
  ctx: ComponentMcpContext = {},
): Promise<{ handled: boolean; output?: unknown; mutates: boolean }> {
  const docKey = ctx.docKey ?? graph

  switch (command) {
    case 'convert_to_components': {
      const res = handleConvertToComponents(graph, figma, docKey, args)
      return { handled: true, ...res }
    }
    case 'list_components': {
      const res = await handleListComponents(graph, ctx, args)
      return { handled: true, ...res }
    }
    case 'combine_as_variants': {
      const res = handleCombineAsVariants(graph, figma, docKey, args)
      return { handled: true, ...res }
    }
    case 'set_behaviour': {
      const id = typeof args.id === 'string' ? args.id : ''
      if (id) assertNoReplacedIds(docKey, [id])
      const output = executeSetBehaviour(graph, figma, {
        id,
        behaviour: (args.behaviour ?? null) as never,
        auto_bind: args.auto_bind === true,
      })
      return { handled: true, output, mutates: true }
    }
    case 'get_behaviour': {
      const id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined
      if (id) {
        assertNoReplacedIds(docKey, [id])
        return { handled: false, mutates: false }
      }
      return { handled: true, output: { kinds: describeBehaviourKinds() }, mutates: false }
    }
    case 'create_instance': {
      const componentId = typeof args.component_id === 'string' ? args.component_id : ''
      if (componentId) assertNoReplacedIds(docKey, [componentId])
      return { handled: false, mutates: false }
    }
    case 'set_listing_role':
    case 'create_slot': {
      const id = typeof args.id === 'string' ? args.id : ''
      if (id) assertNoReplacedIds(docKey, [id])
      return { handled: false, mutates: false }
    }
    case 'list_libraries': {
      const libraries = await listDocumentLibraries(graph, ctx.readLibraryFile)
      return { handled: true, output: { count: libraries.length, libraries }, mutates: false }
    }
    case 'insert_library_component': {
      const libraryId = typeof args.library_id === 'string' ? args.library_id.trim() : ''
      const records = readEnabledLibraries(graph)
      const record = records.find((r) => r.libraryId === libraryId)
      if (!record || !record.enabled) {
        componentError('LIBRARY_NOT_ENABLED', `Library "${libraryId}" is not enabled in this document`)
      }
      ensureDocumentComponentCatalog(graph, ctx.readLibraryFile)
      return { handled: false, mutates: true }
    }
    case 'publish_library': {
      const res = await handlePublishLibrary(graph, args, ctx)
      return { handled: true, ...res }
    }
    case 'enable_library': {
      const res = await handleEnableLibrary(graph, args, ctx)
      return { handled: true, ...res }
    }
    case 'sync_library': {
      const res = await handleSyncLibrary(graph, args, ctx)
      return { handled: true, ...res }
    }
    case 'replace_matching_with_instance': {
      const res = handleReplaceMatchingWithInstance(graph, docKey, args)
      return { handled: true, ...res }
    }
    case 'add_variant': {
      const res = handleAddVariant(graph, figma, docKey, args)
      return { handled: true, ...res }
    }
    case 'rename_variant': {
      const res = handleRenameVariant(graph, figma, docKey, args)
      return { handled: true, ...res }
    }
    case 'set_variant_properties': {
      const res = handleSetVariantProperties(graph, figma, docKey, args)
      return { handled: true, ...res }
    }
    case 'layout_component_sets': {
      const res = handleLayoutComponentSets(graph, docKey, args)
      return { handled: true, ...res }
    }
    default:
      return { handled: false, mutates: false }
  }
}
