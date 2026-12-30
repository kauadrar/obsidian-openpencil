// Spec 63 stdio export, batch export, PDF inline guard, and screen verification tools.
// Wraps @open-pencil/mcp's export_image & export_pdf without editing node_modules, and registers export_frames
// and verify_screens using the exact same R1 write boundary and error code contract.
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { McpServer } from '@modelcontextprotocol/server'
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import { headlessRenderNodes } from '@open-pencil/core/io/formats/raster'
import * as v from 'valibot'
import {
  INLINE_PDF_MAX_BYTES,
  checkPdfInlineLimit,
  computeSpec69Scale,
  findUnknownExportImageField,
  normalizeSpec69Format,
  pathWriteUnavailableError,
  spec69Error,
  validateOnMissingGlyph,
} from '../export/spec69.ts'
import { preflightVaultExportPath, writeVaultExportFileAtomic } from '../export/vault-write.ts'
import { checkGlyphs, missingGlyphsToExportWarnings, type CheckGlyphsResult } from './spec62/glyphs.ts'
import { BATCH_TOOLS, type BatchEnv, type GlyphChecker } from '../export/batch.ts'
import { ExportError } from '../export/error.ts'
import { createNodeBatchIo, readImageHeaderSize, resolveExportPath, writeExportFile } from './export-paths'
import { renderedSize } from './export-image.ts'
import { loadHeadlessDocument } from './headless'
import { applyTargetPage } from '../mcp/page-target.ts'
import { attachTarget, buildTargetMetadata, resolveTarget } from '../mcp/target.ts'
import { readDocumentFile } from './vault-files'

const DEFAULT_INLINE_MAX_EDGE = 1280
const DEFAULT_RESULT_BYTE_LIMIT = 900_000

const MIME_BY_FORMAT: Readonly<Record<'PNG' | 'JPG' | 'WEBP', string>> = {
  PNG: 'image/png',
  JPG: 'image/jpeg',
  WEBP: 'image/webp',
}

function maxPdfInlineBytes(): number {
  const fromEnv = Number.parseInt(process.env.OPENPENCIL_MAX_RESULT_BYTES ?? '', 10)
  if (Number.isInteger(fromEnv) && fromEnv > 0) {
    return Math.min(INLINE_PDF_MAX_BYTES, fromEnv)
  }
  return INLINE_PDF_MAX_BYTES
}

function isAbsoluteExportPath(raw: string): boolean {
  return path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)
}

function mcpError(code: string, message: string, details?: Record<string, unknown>) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: message, code, ...(details ?? {}) }),
      },
    ],
    isError: true,
  }
}

function errorToMcp(err: unknown) {
  if (err instanceof ExportError) {
    return mcpError(err.code, err.message, err.details)
  }
  const obj = err as { code?: string; message?: string; payload?: Record<string, unknown> }
  if (obj && typeof obj.code === 'string' && obj.code) {
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(obj.payload ?? { error: obj.message ?? 'Error', code: obj.code }),
        },
      ],
      isError: true,
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  return mcpError('INTERNAL_ERROR', message)
}

function mcpJson(payload: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  }
}

/** A successful disk reply with its target in the JSON block, as a live reply carries it. */
function withDiskTarget<T extends { content: Array<{ type: string; text?: string }>; isError?: boolean }>(
  reply: T,
  document: unknown,
  pageId?: unknown,
): T {
  if (reply.isError) return reply
  const { documentPath, source, ...page } = resolveTarget({ document_id: document, page_id: pageId })
  const target = buildTargetMetadata(documentPath, page.pageId, source)
  const content = reply.content.map((block) =>
    block.type === 'text' && block.text
      ? { ...block, text: JSON.stringify(attachTarget(JSON.parse(block.text), target)) }
      : block,
  )
  return { ...reply, content }
}

export interface Spec63ToolContext {
  vaultRoot: string
  allowedRoots: readonly string[]
  /** Configured vault-relative exportRoots (default [""] = vault root). */
  exportRoots?: readonly string[]
  isLive: () => Promise<boolean>
  /** Returns true when the connected live plugin advertises the `export_write` capability (Spec 69 R2). */
  liveSupportsExportWrite?: () => Promise<boolean>
  /** Optional Spec 69 shared glyph checker override (defaults to `checkGlyphs`). */
  glyphChecker?: GlyphChecker
  checkGlyphsFn?: (graph: unknown, ids: readonly string[]) => Promise<CheckGlyphsResult>
}

/**
 * Intercepts `export_image` and `export_pdf` registration on the stdio McpServer so Spec 63 rules apply
 * without editing node_modules. All other tools register identically.
 */
export function wrapExportToolRegistration(mcpServer: McpServer, ctx: Spec63ToolContext): McpServer {
  const originalRegisterTool = mcpServer.registerTool.bind(mcpServer)
  const wrapped = Object.create(mcpServer) as McpServer

  wrapped.registerTool = ((
    name: string,
    config: Record<string, unknown>,
    cb: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean }>,
  ) => {
    if (name === 'export_image') {
      const extendedConfig = extendExportImageConfig(config)
      return (originalRegisterTool as Function)(name, extendedConfig, async (args: Record<string, unknown>, extra: unknown) => {
        try {
          const unknownField = findUnknownExportImageField(args)
          if (unknownField) {
            const err = spec69Error('UNKNOWN_FIELD', `Unknown field "${unknownField}" for export_image.`, { field: unknownField })
            return { content: [{ type: 'text' as const, text: JSON.stringify(err) }], isError: true }
          }
          if (await ctx.isLive()) {
            if (typeof args.path === 'string' && args.path.trim()) {
              const supported = ctx.liveSupportsExportWrite ? await ctx.liveSupportsExportWrite() : false
              if (!supported) {
                const err = pathWriteUnavailableError()
                return { content: [{ type: 'text' as const, text: JSON.stringify(err) }], isError: true }
              }
            }
            return await cb(args, extra)
          }
          return withDiskTarget(await runDiskExportImage(ctx, args), args.document_id, args.page_id)
        } catch (err) {
          return errorToMcp(err)
        }
      })
    }

    if (name === 'export_pdf') {
      const extendedConfig = extendExportPdfConfig(config)
      return (originalRegisterTool as Function)(name, extendedConfig, async (args: Record<string, unknown>, extra: unknown) => {
        try {
          if (await ctx.isLive()) {
            if (typeof args.path === 'string' && args.path.trim()) {
              const supported = ctx.liveSupportsExportWrite ? await ctx.liveSupportsExportWrite() : false
              if (!supported) {
                const err = pathWriteUnavailableError()
                return { content: [{ type: 'text' as const, text: JSON.stringify(err) }], isError: true }
              }
            }
            return await cb(args, extra)
          }
          return withDiskTarget(await runDiskExportPdf(ctx, args), args.document_id, args.page_id)
        } catch (err) {
          return errorToMcp(err)
        }
      })
    }

    return (originalRegisterTool as Function)(name, config, cb)
  }) as McpServer['registerTool']

  return wrapped
}

const exportImageWrappedSchema = v.looseObject({
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
  ids: v.optional(v.array(v.string())),
  path: v.optional(v.string()),
  format: v.optional(v.picklist(['PNG', 'JPG', 'WEBP', 'png', 'jpg', 'jpeg', 'webp']), 'PNG'),
  scale: v.optional(v.number(), 1),
  maxEdge: v.optional(v.number()),
  scale_policy: v.optional(v.string(), 'fit'),
  on_missing_glyph: v.optional(v.string(), 'warn'),
  overwrite: v.optional(v.boolean(), false),
})

const exportPdfWrappedSchema = v.strictObject({
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
  ids: v.optional(v.array(v.string())),
  path: v.optional(v.string()),
  mode: v.optional(v.picklist(['single', 'frames', 'pages']), 'single'),
  page_ids: v.optional(v.array(v.string())),
  overwrite: v.optional(v.boolean(), false),
})

function extendExportImageConfig(config: Record<string, unknown>): Record<string, unknown> {
  return {
    ...config,
    inputSchema: toolStandardJSONSchema(exportImageWrappedSchema),
  }
}

function extendExportPdfConfig(config: Record<string, unknown>): Record<string, unknown> {
  return {
    ...config,
    inputSchema: toolStandardJSONSchema(exportPdfWrappedSchema),
  }
}

function spec69McpError(payload: { ok: false; code: string; error?: string; message?: string; details?: Record<string, unknown> }) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    isError: true,
  }
}

async function runDiskExportImage(ctx: Spec63ToolContext, args: Record<string, unknown>) {
  const unknownField = findUnknownExportImageField(args)
  if (unknownField) {
    return spec69McpError(
      spec69Error('UNKNOWN_FIELD', `Unknown field "${unknownField}" for export_image.`, { field: unknownField }),
    )
  }

  const glyphPolicy = validateOnMissingGlyph(args.on_missing_glyph)
  if (!('value' in glyphPolicy)) {
    return spec69McpError(glyphPolicy)
  }

  const docId = args.document_id
  if (typeof docId !== 'string' || !docId.trim()) {
    throw new ExportError('DOCUMENT_REQUIRED', 'Missing document_id for export_image.')
  }

  const normalizedFmt = normalizeSpec69Format(args.format ?? 'PNG')
  if (!normalizedFmt || normalizedFmt === 'pdf') {
    return spec69McpError(spec69Error('INVALID_VALUE', `Unsupported image format: ${JSON.stringify(args.format)}`))
  }
  const format = normalizedFmt.toUpperCase() as 'PNG' | 'JPG' | 'WEBP'

  const targetPathArg = typeof args.path === 'string' && args.path.length > 0 ? args.path : null
  const overwrite = args.overwrite === true

  // Validate target path before doing any rendering work.
  let resolvedAbsoluteTarget: string | null = null
  let vaultRelativeTarget: string | null = null
  if (targetPathArg !== null) {
    if (isAbsoluteExportPath(targetPathArg)) {
      resolvedAbsoluteTarget = resolveExportPath(targetPathArg, ctx.allowedRoots, { format })
      if (existsSync(resolvedAbsoluteTarget) && !overwrite) {
        return spec69McpError(
          spec69Error('PATH_EXISTS', `File already exists: ${resolvedAbsoluteTarget}`, { path: resolvedAbsoluteTarget }),
        )
      }
    } else {
      const preflight = preflightVaultExportPath(ctx.vaultRoot, targetPathArg, {
        format: normalizedFmt,
        overwrite,
        exportRoots: ctx.exportRoots,
      })
      if (!('targetPath' in preflight)) {
        return spec69McpError(preflight)
      }
      vaultRelativeTarget = preflight.relPath
    }
  }

  const { file, data: fileBytes } = readDocumentFile(ctx.vaultRoot, docId)
  const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
  const { graph, figma } = await loadHeadlessDocument(fileBytes, ext)
  applyTargetPage(graph, figma, args, { documentId: docId })

  const requestedIds = Array.isArray(args.ids) && args.ids.length > 0 ? args.ids.map(String) : null
  const ids = requestedIds ?? figma.currentPage.children.map((n) => n.id)
  const missing = ids.find((id) => !figma.getNodeById(id))
  if (missing) {
    return spec69McpError(spec69Error('NODE_NOT_FOUND', `Node "${missing}" not found.`, { id: missing }))
  }
  const nodes = ids.map((id) => figma.getNodeById(id)).filter((n): n is NonNullable<typeof n> => n !== null)
  if (!nodes.some((n) => n.visible)) {
    return spec69McpError(spec69Error('NOTHING_TO_EXPORT', 'No visible content to export.'))
  }

  const size = renderedSize(graph, ids)
  if (!size) {
    return spec69McpError(spec69Error('NOTHING_TO_EXPORT', 'No visible content to export.'))
  }
  const scaleResult = computeSpec69Scale(size.width, size.height, args.scale, args.maxEdge, args.scale_policy)
  if (!('actualScale' in scaleResult)) {
    return spec69McpError(scaleResult)
  }

  // Run the single shared deterministic glyph checker (Spec 69 R1).
  const runCheckGlyphs = ctx.checkGlyphsFn ?? ((g: unknown, scope: readonly string[]) => checkGlyphs(g as never, scope))
  const glyphResult = await runCheckGlyphs(graph, ids)
  if (glyphPolicy.value === 'error' && glyphResult.missing.length > 0) {
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            ok: false,
            code: 'MISSING_GLYPH',
            error: `Missing ${glyphResult.missing.length} glyph(s) in export scope.`,
            missing: glyphResult.missing,
          }),
        },
      ],
      isError: true,
    }
  }
  const warnings = missingGlyphsToExportWarnings(glyphResult)

  const pageNode = figma.currentPage
  const bytes = await headlessRenderNodes(graph, pageNode.id, ids, {
    scale: scaleResult.actualScale,
    format,
  })
  if (!bytes || bytes.length === 0) {
    return spec69McpError(spec69Error('NOTHING_TO_EXPORT', 'The renderer returned no image for these nodes.'))
  }

  const headerSize = readImageHeaderSize(bytes, format)
  const outputSize = headerSize
    ? { w: headerSize.width, h: headerSize.height }
    : scaleResult.outputSize

  const spec69Meta = {
    scaled: scaleResult.scaled,
    actualScale: scaleResult.actualScale,
    originalSize: scaleResult.originalSize,
    outputSize,
    warnings,
  }

  if (vaultRelativeTarget !== null) {
    const written = writeVaultExportFileAtomic(ctx.vaultRoot, vaultRelativeTarget, bytes, {
      format: normalizedFmt,
      overwrite,
      exportRoots: ctx.exportRoots,
    })
    if (!('bytes' in written)) {
      return spec69McpError(written)
    }
    return mcpJson({
      ok: true,
      path: written.path,
      bytes: written.bytes,
      format: normalizedFmt,
      ...spec69Meta,
    })
  }

  if (resolvedAbsoluteTarget !== null) {
    const finalTarget = resolveExportPath(resolvedAbsoluteTarget, ctx.allowedRoots, { format })
    writeExportFile(finalTarget, bytes)
    return mcpJson({
      ok: true,
      path: finalTarget,
      written: finalTarget,
      bytes: bytes.length,
      byteLength: bytes.length,
      format: normalizedFmt,
      ...spec69Meta,
    })
  }

  const base64 = Buffer.from(bytes).toString('base64')
  return {
    content: [
      { type: 'image' as const, data: base64, mimeType: MIME_BY_FORMAT[format] },
      {
        type: 'text' as const,
        text: JSON.stringify({
          ok: true,
          mimeType: MIME_BY_FORMAT[format],
          format: normalizedFmt,
          bytes: bytes.length,
          byteLength: bytes.length,
          ...spec69Meta,
        }),
      },
    ],
  }
}

async function runDiskExportPdf(ctx: Spec63ToolContext, args: Record<string, unknown>) {
  const docId = args.document_id
  if (typeof docId !== 'string' || !docId.trim()) {
    throw new ExportError('DOCUMENT_REQUIRED', 'Missing document_id for export_pdf.')
  }
  const targetPathArg = typeof args.path === 'string' && args.path.length > 0 ? args.path : null
  const overwrite = args.overwrite === true

  let resolvedAbsoluteTarget: string | null = null
  let vaultRelativeTarget: string | null = null
  if (targetPathArg !== null) {
    if (isAbsoluteExportPath(targetPathArg)) {
      resolvedAbsoluteTarget = resolveExportPath(targetPathArg, ctx.allowedRoots, { format: 'PDF' })
      if (existsSync(resolvedAbsoluteTarget) && !overwrite) {
        return spec69McpError(
          spec69Error('PATH_EXISTS', `File already exists: ${resolvedAbsoluteTarget}`, { path: resolvedAbsoluteTarget }),
        )
      }
    } else {
      const preflight = preflightVaultExportPath(ctx.vaultRoot, targetPathArg, {
        format: 'pdf',
        overwrite,
        exportRoots: ctx.exportRoots,
      })
      if (!('targetPath' in preflight)) {
        return spec69McpError(preflight)
      }
      vaultRelativeTarget = preflight.relPath
    }
  }

  const pdfTool = ALL_TOOLS.find((t) => t.name === 'export_pdf')
  if (!pdfTool) throw new Error('export_pdf tool definition not found')

  const { file, data: fileBytes } = readDocumentFile(ctx.vaultRoot, docId)
  const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
  const { graph, figma } = await loadHeadlessDocument(fileBytes, ext)
  applyTargetPage(graph, figma, args, { documentId: docId })

  const coreArgs: Record<string, unknown> = {}
  if (args.ids !== undefined) coreArgs.ids = args.ids
  if (args.mode !== undefined) coreArgs.mode = args.mode
  if (args.page_ids !== undefined) coreArgs.page_ids = args.page_ids

  await pdfTool.loadFonts(figma, coreArgs)
  const result = (await pdfTool.execute(figma, coreArgs)) as Record<string, unknown>
  if (typeof result.error === 'string' && result.error) {
    const code = result.error === 'No visible nodes to export' ? 'NOTHING_TO_EXPORT' : 'EXPORT_FAILED'
    throw new ExportError(code, result.error)
  }

  const rawByteLength =
    typeof result.byteLength === 'number' && Number.isFinite(result.byteLength)
      ? result.byteLength
      : typeof result.base64 === 'string'
        ? Buffer.byteLength(result.base64, 'base64')
        : 0

  if (vaultRelativeTarget !== null) {
    const pdfBytes = Buffer.from(typeof result.base64 === 'string' ? result.base64 : '', 'base64')
    const written = writeVaultExportFileAtomic(ctx.vaultRoot, vaultRelativeTarget, pdfBytes, {
      format: 'pdf',
      overwrite,
      exportRoots: ctx.exportRoots,
    })
    if (!('bytes' in written)) {
      return spec69McpError(written)
    }
    return mcpJson({
      ok: true,
      path: written.path,
      bytes: written.bytes,
      byteLength: written.bytes,
      mimeType: 'application/pdf',
      pageCount: result.pageCount,
      pages: result.pages,
    })
  }

  if (resolvedAbsoluteTarget !== null) {
    const pdfBytes = Buffer.from(typeof result.base64 === 'string' ? result.base64 : '', 'base64')
    const finalTarget = resolveExportPath(resolvedAbsoluteTarget, ctx.allowedRoots, { format: 'PDF' })
    writeExportFile(finalTarget, pdfBytes)
    return mcpJson({
      ok: true,
      path: finalTarget,
      written: finalTarget,
      bytes: pdfBytes.length,
      byteLength: pdfBytes.length,
      mimeType: 'application/pdf',
      pageCount: result.pageCount,
      pages: result.pages,
    })
  }

  // Spec 69 R4 inline size guard on raw PDF bytes BEFORE emitting base64.
  const limitErr = checkPdfInlineLimit(rawByteLength, maxPdfInlineBytes())
  if (limitErr) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(limitErr) }],
      isError: true,
    }
  }

  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
}

/** Registers `export_frames` and `verify_screens` on the stdio MCP server (Spec 63 R3 & R5). */
export function registerExportAndVerifyTools(mcpServer: McpServer, ctx: Spec63ToolContext): void {
  const env: BatchEnv = {
    io: createNodeBatchIo(ctx.allowedRoots),
    loadDocument: async (docPath) => {
      const { file, data } = readDocumentFile(ctx.vaultRoot, docPath)
      return loadHeadlessDocument(data, file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig')
    },
    checkGlyphsFn: ctx.checkGlyphsFn,
    glyphChecker: ctx.glyphChecker,
  }

  for (const [name, tool] of Object.entries(BATCH_TOOLS)) {
    mcpServer.registerTool(
      name,
      { description: tool.description, inputSchema: toolStandardJSONSchema(tool.schema) },
      async (rawArgs) => {
        try {
          const args = rawArgs as Record<string, unknown>
          return withDiskTarget(mcpJson(await tool.run(env, args)), args.document_id ?? args.path)
        } catch (err) {
          return errorToMcp(err)
        }
      },
    )
  }
}
