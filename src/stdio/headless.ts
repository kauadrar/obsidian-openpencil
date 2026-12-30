// The disk executor for the stdio bridge (spec 34): runs one core tool on a .fig or .pen buffer and returns any
// updated bytes. The same logic as the plugin's executeHeadlessTool, but it imports only the core, so the stdio
// bundle carries no editor UI. Node-only.
import { createEditor } from '@open-pencil/core'
import { ALL_TOOLS, type ToolDef } from '@open-pencil/core/tools'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { penFormat } from '@open-pencil/core/io'
import { installHostFonts } from '../host-font-install.ts'
import { installFontTool } from '../font-tool.ts'
import {
  installSpec62ToolPatches,
  isSpec62McpCommand,
  isSpec62MutatingCommand,
  isUnifiedPrimaryCommand,
  executeSpec62Command,
} from './spec62/index.ts'
import { loadSystemFonts, readFontFile } from '../host-font-scan.ts'
import { installHostFonts as publishHostFonts } from '../host-fonts.ts'
import { wireExportImage } from './export-image.ts'
import { executePrototypeMcpCommand } from '../editor/prototype/mcp/handle.ts'
import { protoError } from '../editor/prototype/mcp/validate.ts'
import {
  executeTokensTool,
  isTokensDryRun,
  isTokensMcpCommand,
  isTokensMutatingCommand,
  isTokensNoOp,
} from '../editor/tokens/mcp/handle.ts'
import { executeComponentMcpCommand, isComponentMcpCommand } from '../editor/components/mcp/handle.ts'
import { findReplacedIdInArgs } from '../editor/components/mcp/errors.ts'
import type { LibraryFileReader } from '../editor/components/mcp/catalog.ts'
import { readDocumentFile } from './vault-files.ts'
import { applyTargetPage, coreToolArgs, resolveSwitchPageTarget } from '../mcp/page-target.ts'

export { wireExportImage }

/** The installed fonts, read once per process: the stdio bridge runs many calls in one session. */
let hostFonts: Promise<void> | null = null

/**
 * Reads this computer's installed fonts before a tool runs (spec 49). This path is why the fonts went missing on
 * Windows: the stdio bridge runs in Node, which has no `window.queryLocalFonts`, so the SDK listed Inter alone.
 * Reading the system font folders works in both Node and the Obsidian renderer, and the listing is cached.
 */
export function prepareHostFonts(): Promise<void> {
  hostFonts ??= (async () => {
    const catalog = await loadSystemFonts()
    publishHostFonts({ faces: catalog.faces, note: catalog.note })
    installHostFonts(readFontFile)
    installFontTool()
    installSpec62ToolPatches()
  })()
  return hostFonts
}

const TOOLS_BY_NAME = new Map<string, ToolDef>(ALL_TOOLS.map((tool) => [tool.name, tool]))

/** Parses a .fig or .pen buffer into a scene graph + wired FigmaAPI (single parse for reuse across checks). */
export async function loadHeadlessDocument(
  data: Uint8Array,
  extension: 'fig' | 'pen',
): Promise<{ graph: Awaited<ReturnType<typeof parseFigFile>>; figma: FigmaAPI }> {
  await prepareHostFonts()
  let graph
  if (extension === 'fig') {
    graph = await parseFigFile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  } else {
    if (!penFormat.readDocument) throw new Error('OpenPencil cannot read .pen files.')
    graph = (await penFormat.readDocument({ data })).graph
  }
  const figma = new FigmaAPI(graph)
  wireExportImage(figma, graph)
  return { graph, figma }
}

export async function executeHeadlessTool(
  data: Uint8Array,
  extension: 'fig' | 'pen',
  command: string,
  args: Record<string, unknown>,
  options?: { vaultRoot?: string; documentPath?: string; readLibraryFile?: LibraryFileReader; savedAt?: string },
): Promise<{ output: unknown; updatedBytes?: Uint8Array }> {
  if (command === 'prototype_audit') {
    let loaded: Awaited<ReturnType<typeof loadHeadlessDocument>>
    try {
      loaded = await loadHeadlessDocument(data, extension)
    } catch (err) {
      protoError('DOC_NOT_OPEN', `failed to parse "${options?.documentPath ?? 'document'}" from disk`, {
        document_id: options?.documentPath ?? null,
        reason: 'PARSE_FAILED',
        hint: 'Open the document in Obsidian, or call open_document first. Check that the saved file is valid.',
        cause: err instanceof Error ? err.message : String(err),
      })
    }
    const editor = createEditor({ graph: loaded.graph })
    const res = await executePrototypeMcpCommand(editor, 'prototype_audit', args, {
      documentPath: options?.documentPath,
      source: 'disk',
      savedAt: options?.savedAt,
    })
    return { output: res.output }
  }
  const isTokenTool = isTokensMcpCommand(command)
  const isComponentTool = isComponentMcpCommand(command)
  const isSpec62 = isSpec62McpCommand(command) || isUnifiedPrimaryCommand(command)
  const tool = isTokenTool || isComponentTool || isSpec62 ? undefined : TOOLS_BY_NAME.get(command)
  if (!isTokenTool && !isComponentTool && !isSpec62 && !tool) throw new Error(`Unknown MCP tool: ${command}`)
  const { graph, figma } = await loadHeadlessDocument(data, extension)
  const currentPage = graph.getPages()[0]
  const beforeCount = currentPage ? currentPage.childIds.length : 0
  if (isTokenTool) {
    const explicitPageId = applyTargetPage(graph, figma, args, {
      documentId: options?.documentPath,
    })
    const output = await executeTokensTool(graph, figma, command, args, {
      pageId: explicitPageId ?? currentPage?.id,
      headless: true,
    })
    const failed =
      output !== null &&
      typeof output === 'object' &&
      (('ok' in output && (output as { ok?: unknown }).ok === false) ||
        ('error' in output && typeof (output as { error: unknown }).error === 'string'))
    if (failed || !isTokensMutatingCommand(command) || isTokensDryRun(command, args) || isTokensNoOp(command, output)) {
      return { output }
    }
    if (extension === 'fig') return { output, updatedBytes: await exportFigFile(graph, { documentName: 'design' }) }
    if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
    const written = await penFormat.writeDocument(graph, { documentName: 'design' })
    const updatedBytes = typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
    return { output, updatedBytes }
  }
  if (isComponentTool) {
    const readLibraryFile: LibraryFileReader | undefined =
      options?.readLibraryFile ??
      (options?.vaultRoot
        ? async (libraryPath) => {
            try {
              const { data: libBytes } = readDocumentFile(options.vaultRoot!, libraryPath)
              return { data: libBytes, source: 'file' as const }
            } catch {
              return null
            }
          }
        : undefined)
    const docKey =
      options?.documentPath && options.documentPath.trim()
        ? options.documentPath.trim()
        : graph
    const res = await executeComponentMcpCommand(graph, figma, command, args, {
      docKey,
      documentPath: options?.documentPath,
      readLibraryFile,
    })
    if (res.handled) {
      if (!res.mutates) return { output: res.output }
      if (extension === 'fig') return { output: res.output, updatedBytes: await exportFigFile(graph, { documentName: 'design' }) }
      if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
      const written = await penFormat.writeDocument(graph, { documentName: 'design' })
      const updatedBytes = typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
      return { output: res.output, updatedBytes }
    }
  }
  let output: unknown
  let mutates = false
  if (isSpec62) {
    const explicitPageId = applyTargetPage(graph, figma, args, { documentId: options?.documentPath })
    const rawOut = await executeSpec62Command(figma, command, args, {
      graph,
      pageId: explicitPageId ?? figma.currentPage?.id ?? currentPage?.id,
    })
    const docKey =
      options?.documentPath && options.documentPath.trim()
        ? options.documentPath.trim()
        : graph
    const isNotFound =
      rawOut !== null &&
      typeof rawOut === 'object' &&
      'code' in rawOut &&
      (rawOut as { code?: unknown }).code === 'NODE_NOT_FOUND'
    const hit = isNotFound ? findReplacedIdInArgs(docKey, args) : null
    output = hit
      ? {
          code: 'NODE_ID_REPLACED',
          error: `NODE_ID_REPLACED: Node "${hit.oldId}" was replaced by "${hit.newId}".`,
          oldId: hit.oldId,
          newId: hit.newId,
        }
      : rawOut
    mutates = isSpec62MutatingCommand(command) && !hit
  } else if (command === 'switch_page') {
    const target = resolveSwitchPageTarget(graph, args, options?.documentPath)
    const changed = figma.currentPage.id !== target.id
    if (changed) {
      const proxy = figma.getNodeById(target.id)
      if (proxy) await figma.setCurrentPageAsync(proxy)
    }
    output = { page: target.name, id: target.id, changed }
    mutates = false
  } else {
    const resolvedTool = tool ?? TOOLS_BY_NAME.get(command)
    if (!resolvedTool) throw new Error(`Unknown MCP tool: ${command}`)
    applyTargetPage(graph, figma, args, { documentId: options?.documentPath })
    const toolArgs = coreToolArgs(resolvedTool, args)
    await resolvedTool.loadFonts(figma, toolArgs)
    const rawOut = await resolvedTool.execute(figma, toolArgs)
    const docKey =
      options?.documentPath && options.documentPath.trim()
        ? options.documentPath.trim()
        : graph
    const isNotFound =
      rawOut === null ||
      (rawOut !== null &&
        typeof rawOut === 'object' &&
        'error' in rawOut &&
        typeof (rawOut as { error?: unknown }).error === 'string' &&
        /not found/i.test((rawOut as { error: string }).error))
    const hit = isNotFound ? findReplacedIdInArgs(docKey, args) : null
    output = hit
      ? {
          code: 'NODE_ID_REPLACED',
          error: `NODE_ID_REPLACED: Node "${hit.oldId}" was replaced by "${hit.newId}".`,
          oldId: hit.oldId,
          newId: hit.newId,
        }
      : rawOut
    mutates = resolvedTool.mutates && !hit
  }
  if (!mutates) return { output }
  const afterCount = currentPage ? currentPage.childIds.length : 0
  if (beforeCount > 0 && afterCount === 0 && !command.includes('delete')) {
    throw new Error(`Refusing to overwrite non-empty page with empty page from ${command}`)
  }
  if (extension === 'fig') return { output, updatedBytes: await exportFigFile(graph, { documentName: 'design' }) }
  if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
  const written = await penFormat.writeDocument(graph, { documentName: 'design' })
  const updatedBytes = typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
  return { output, updatedBytes }
}
