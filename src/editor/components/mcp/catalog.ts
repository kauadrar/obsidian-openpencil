// Cross-file library enablement storage and ComponentCatalog implementation (Spec 61 R4/R10).
// Pure TypeScript with no Vue/Obsidian imports so unit tests and headless stdio run it directly.
import * as v from 'valibot'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { jsonPluginDataField, readPluginData, withPluginData } from '@open-pencil/scene-graph/plugin-data'
import { parseFigFile } from '@open-pencil/core/io/formats/fig'
import {
  isLibraryComponentAsset,
  isLibraryRevisionIntegrityError,
  librarySummary,
  materializeLibraryAsset,
  readPublishedLibraryRevision,
  type ComponentLibraryRevision,
  type LibrarySummary,
} from '@open-pencil/core/library'
import {
  registerComponentCatalog,
  type ComponentCatalog,
  type ComponentCatalogInsertInput,
  type ComponentCatalogLibraryAsset,
} from '@open-pencil/core/tools'
import { componentError, ComponentMcpError } from './errors.ts'

export const ENABLED_LIBRARIES_KEY = 'enabledLibraries'

export interface EnabledLibraryRecord {
  libraryId: string
  libraryPath: string
  pinnedRevisionId: string | null
  enabled: boolean
  priority: number
}

const enabledLibraryRecordSchema = v.object({
  libraryId: v.string(),
  libraryPath: v.string(),
  pinnedRevisionId: v.nullable(v.string()),
  enabled: v.boolean(),
  priority: v.number(),
})

const ENABLED_LIBRARIES_FIELD = jsonPluginDataField(
  ENABLED_LIBRARIES_KEY,
  'bookkeeping',
  v.array(enabledLibraryRecordSchema),
)

export interface LibraryFileReadResult {
  data: Uint8Array
  source: 'file' | 'open'
  unsavedChanges?: boolean
}

export type LibraryFileReader = (libraryPath: string) => Promise<LibraryFileReadResult | null>

export function readEnabledLibraries(graph: SceneGraph): EnabledLibraryRecord[] {
  const root = graph.getNode(graph.rootId)
  const raw = readPluginData(root?.pluginData, ENABLED_LIBRARIES_FIELD)
  if (!raw) return []
  return raw.map((rec) => ({
    libraryId: rec.libraryId,
    libraryPath: rec.libraryPath,
    pinnedRevisionId: rec.pinnedRevisionId ?? null,
    enabled: rec.enabled !== false,
    priority: Number.isInteger(rec.priority) ? rec.priority : 0,
  }))
}

export function writeEnabledLibraries(graph: SceneGraph, records: readonly EnabledLibraryRecord[]): void {
  const root = graph.getNode(graph.rootId)
  if (!root) return
  graph.updateNode(root.id, {
    pluginData: withPluginData(root.pluginData, ENABLED_LIBRARIES_FIELD, [...records]),
  } as Partial<SceneNode>)
}

/**
 * Loads a published library revision from a vault-relative `.fig` path via `readLibraryFile`.
 * Rejects missing files, unpublished files, schema/integrity errors, and mismatched pinned revisions.
 */
export async function loadPublishedLibraryFromPath(
  libraryPath: string,
  readLibraryFile: LibraryFileReader,
  pinnedRevisionId?: string | null,
): Promise<{
  revision: ComponentLibraryRevision
  source: 'file' | 'open'
  unsavedChanges: boolean
}> {
  const fileResult = await readLibraryFile(libraryPath)
  if (!fileResult) {
    componentError('LIBRARY_NOT_FOUND', `Library file not found: ${libraryPath}`)
  }
  const bytes = fileResult.data
  let libraryGraph: SceneGraph
  try {
    libraryGraph = await parseFigFile(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    )
  } catch (err) {
    componentError(
      'LIBRARY_INTEGRITY_ERROR',
      `Failed to parse library "${libraryPath}": ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  let revision: ComponentLibraryRevision | null
  try {
    revision = await readPublishedLibraryRevision(libraryGraph)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (isLibraryRevisionIntegrityError(err) || message.toLowerCase().includes('schema') || message.toLowerCase().includes('version')) {
      componentError('LIBRARY_INTEGRITY_ERROR', `Library "${libraryPath}" failed integrity check: ${message}`)
    }
    componentError('LIBRARY_INTEGRITY_ERROR', `Library "${libraryPath}" could not be read: ${message}`)
  }
  if (!revision) {
    componentError('LIBRARY_NOT_FOUND', `File "${libraryPath}" has no published library revision`)
  }
  if (pinnedRevisionId && revision.manifest.revisionId !== pinnedRevisionId) {
    componentError(
      'LIBRARY_REVISION_NOT_FOUND',
      `Revision "${pinnedRevisionId}" is not available in "${libraryPath}" (latest is "${revision.manifest.revisionId}")`,
    )
  }
  return {
    revision,
    source: fileResult.source,
    unsavedChanges: Boolean(fileResult.unsavedChanges),
  }
}

export interface ExtendedLibrarySummary extends LibrarySummary {
  pinnedRevisionId: string | null
  enabled: boolean
  priority: number
  libraryPath: string
  status: 'ok' | 'missing' | 'conflict' | 'integrity_error'
  error?: string
  source?: 'file' | 'open'
  warning?: string
}

/**
 * Lists all enabled/recorded libraries in `graph` with live status read from disk via `readLibraryFile`.
 */
export async function listDocumentLibraries(
  graph: SceneGraph,
  readLibraryFile?: LibraryFileReader,
): Promise<ExtendedLibrarySummary[]> {
  const records = readEnabledLibraries(graph)
  const results: ExtendedLibrarySummary[] = []
  for (const record of records) {
    if (!readLibraryFile) {
      results.push({
        libraryId: record.libraryId,
        name: record.libraryId,
        latestRevisionId: record.pinnedRevisionId ?? '',
        publishedAt: '',
        assetCount: 0,
        pinnedRevisionId: record.pinnedRevisionId,
        enabled: record.enabled,
        priority: record.priority,
        libraryPath: record.libraryPath,
        status: 'missing',
        error: 'No vault file reader configured',
      })
      continue
    }
    try {
      const loaded = await loadPublishedLibraryFromPath(
        record.libraryPath,
        readLibraryFile,
        record.pinnedRevisionId,
      )
      const summary = librarySummary(loaded.revision.manifest)
      results.push({
        ...summary,
        pinnedRevisionId: record.pinnedRevisionId,
        enabled: record.enabled,
        priority: record.priority,
        libraryPath: record.libraryPath,
        status: 'ok',
        source: loaded.source,
        ...(loaded.unsavedChanges
          ? { warning: 'library has unsaved changes; the published revision is used' }
          : {}),
      })
    } catch (err) {
      const status: ExtendedLibrarySummary['status'] =
        err instanceof ComponentMcpError
          ? err.code === 'LIBRARY_NOT_FOUND'
            ? 'missing'
            : err.code === 'LIBRARY_REVISION_NOT_FOUND' || err.code === 'LIBRARY_REVISION_CONFLICT'
              ? 'conflict'
              : 'integrity_error'
          : 'integrity_error'
      results.push({
        libraryId: record.libraryId,
        name: record.libraryId,
        latestRevisionId: record.pinnedRevisionId ?? '',
        publishedAt: '',
        assetCount: 0,
        pinnedRevisionId: record.pinnedRevisionId,
        enabled: record.enabled,
        priority: record.priority,
        libraryPath: record.libraryPath,
        status,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return results
}

/**
 * Creates a `ComponentCatalog` backed by the consumer document's `enabledLibraries` records
 * and vault `.fig` files loaded through `readLibraryFile`.
 */
export function createDocumentComponentCatalog(
  graph: SceneGraph,
  readLibraryFile: LibraryFileReader,
): ComponentCatalog {
  return {
    async listLibraries(): Promise<LibrarySummary[]> {
      return listDocumentLibraries(graph, readLibraryFile)
    },

    async listComponents(input: {
      name?: string
      libraryId?: string
      enabledOnly?: boolean
    }): Promise<ComponentCatalogLibraryAsset[]> {
      const records = readEnabledLibraries(graph).filter((rec) => {
        if (input.enabledOnly !== false && !rec.enabled) return false
        if (input.libraryId && rec.libraryId !== input.libraryId) return false
        return true
      })
      const nameFilter = input.name?.toLowerCase()
      const assets: ComponentCatalogLibraryAsset[] = []
      for (const rec of records) {
        let loaded
        try {
          loaded = await loadPublishedLibraryFromPath(rec.libraryPath, readLibraryFile, rec.pinnedRevisionId)
        } catch {
          continue
        }
        const { manifest } = loaded.revision
        for (const asset of manifest.assets) {
          if (!isLibraryComponentAsset(asset)) continue
          if (nameFilter && !asset.name.toLowerCase().includes(nameFilter)) continue
          assets.push({
            libraryId: manifest.libraryId,
            libraryName: manifest.name,
            revisionId: manifest.revisionId,
            enabled: rec.enabled,
            priority: rec.priority,
            asset,
          })
        }
      }
      return assets
    },

    async insertComponent(input: ComponentCatalogInsertInput): Promise<{ id: string; componentId: string }> {
      const records = readEnabledLibraries(graph)
      const record = records.find((r) => r.libraryId === input.libraryId)
      if (!record || !record.enabled) {
        componentError('LIBRARY_NOT_ENABLED', `Library "${input.libraryId}" is not enabled in this document`)
      }
      const targetRev = input.revisionId ?? record.pinnedRevisionId
      const loaded = await loadPublishedLibraryFromPath(record.libraryPath, readLibraryFile, targetRev)
      const materialized = materializeLibraryAsset(graph, loaded.revision, input.assetKey)
      const parentId = input.parentId ?? graph.getPages()[0]?.id ?? graph.rootId
      const instance = graph.createInstance(materialized.componentId, parentId, {
        ...(input.x !== undefined ? { x: input.x } : {}),
        ...(input.y !== undefined ? { y: input.y } : {}),
      })
      if (!instance) {
        componentError('LIBRARY_ASSET_MISSING', `Failed to create instance for asset "${input.assetKey}"`)
      }
      return { id: instance.id, componentId: materialized.componentId }
    },
  }
}

/**
 * Registers the cross-file `ComponentCatalog` on `graph` so core tools (`list_libraries`,
 * `list_components`, `insert_library_component`) resolve against enabled vault libraries.
 */
export function ensureDocumentComponentCatalog(
  graph: SceneGraph,
  readLibraryFile?: LibraryFileReader,
): (() => void) | undefined {
  if (!readLibraryFile) return undefined
  return registerComponentCatalog(graph, createDocumentComponentCatalog(graph, readLibraryFile))
}
