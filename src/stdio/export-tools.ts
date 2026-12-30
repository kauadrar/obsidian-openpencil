// Spec 63 stdio export, batch export, PDF inline guard, and screen verification tools.
// Wraps @open-pencil/mcp's export_image & export_pdf without editing node_modules, and registers export_frames
// and verify_screens using the exact same R1 write boundary and error code contract.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path, { join } from 'node:path'
import type { McpServer } from '@modelcontextprotocol/server'
import { createLinter } from '@open-pencil/core/lint'
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import { headlessRenderNodes } from '@open-pencil/core/io/formats/raster'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import pixelmatch from 'pixelmatch'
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
import {
  ExportError,
  dedupeFrameFilenames,
  formatFrameFilename,
  isInsideRoot,
  readImageHeaderSize,
  resolveExportPath,
  sanitizeFrameName,
  writeExportFile,
  type ExportFormat,
} from './export-paths'
import { loadHeadlessDocument } from './headless'
import { readDocumentFile } from './vault-files'

const DEFAULT_INLINE_MAX_EDGE = 1280
const DEFAULT_PATH_MAX_EDGE = 8192
const MAX_PATH_EDGE = 8192
const MAX_PATH_PIXELS = 64_000_000
const MAX_BATCH_FRAMES = 50
const BATCH_WALL_CLOCK_MS = 60_000
const OVERLAP_MIN_AREA_PX2 = 16
const DEFAULT_RESULT_BYTE_LIMIT = 900_000

const FRAME_NODE_TYPES = new Set(['FRAME', 'COMPONENT', 'INSTANCE', 'SECTION'])
const MEDIA_NODE_TYPES = new Set(['IMAGE', 'VECTOR', 'RECTANGLE', 'ELLIPSE', 'POLYGON', 'STAR'])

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

export interface ScaleInfo {
  scaled: boolean
  requestedScale: number
  actualScale: number
  originalSize: { width: number; height: number }
  estimatedOutputSize: { width: number; height: number }
  exceedsHardCap: boolean
}

export function computeScaleInfo(
  rawWidth: number,
  rawHeight: number,
  requestedScale: number,
  maxEdge: number,
  enforcePixelCap = false,
): ScaleInfo {
  const origW = Math.ceil(rawWidth * requestedScale)
  const origH = Math.ceil(rawHeight * requestedScale)
  const longest = Math.max(rawWidth, rawHeight)
  let actualScale = longest > 0 ? Math.min(requestedScale, maxEdge / longest) : 0
  let exceedsHardCap = false

  if (enforcePixelCap && actualScale > 0) {
    const estW = Math.ceil(rawWidth * actualScale)
    const estH = Math.ceil(rawHeight * actualScale)
    if (estW > MAX_PATH_EDGE || estH > MAX_PATH_EDGE || estW * estH > MAX_PATH_PIXELS) {
      exceedsHardCap = true
    }
  }
  if (origW > MAX_PATH_EDGE || origH > MAX_PATH_EDGE || (enforcePixelCap && origW * origH > MAX_PATH_PIXELS)) {
    exceedsHardCap = enforcePixelCap && actualScale * rawWidth * actualScale * rawHeight > MAX_PATH_PIXELS
  }

  const scaled = actualScale > 0 && actualScale < requestedScale - 1e-6
  return {
    scaled,
    requestedScale,
    actualScale,
    originalSize: { width: origW, height: origH },
    estimatedOutputSize: {
      width: Math.ceil(rawWidth * actualScale),
      height: Math.ceil(rawHeight * actualScale),
    },
    exceedsHardCap,
  }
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

function pageForDocument(figma: { currentPage: { id: string; name: string; children: unknown[] }; root: { children: Array<{ id: string; name: string; type: string; children: unknown[] }> } }, pageId?: string) {
  if (!pageId) return figma.currentPage
  const found = figma.root.children.find((p) => p.id === pageId)
  if (!found) throw new ExportError('NODE_NOT_FOUND', `Page "${pageId}" not found`, { page_id: pageId })
  return found
}

function unionBounds(nodes: Array<{ absoluteBoundingBox: { x: number; y: number; width: number; height: number } }>) {
  return nodes.reduce(
    (acc, node) => {
      const box = node.absoluteBoundingBox
      return {
        minX: Math.min(acc.minX, box.x),
        minY: Math.min(acc.minY, box.y),
        maxX: Math.max(acc.maxX, box.x + box.width),
        maxY: Math.max(acc.maxY, box.y + box.height),
      }
    },
    {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  )
}

export interface GlyphIssue {
  check: 'glyph'
  severity: 'error' | 'warning' | 'info'
  nodeId: string
  nodeName: string
  path: string
  message: string
}

/** Pluggable hook for Spec 62 missing-glyph detection so Spec 63 never duplicates it. */
export type GlyphChecker = (
  graph: unknown,
  ids: readonly string[],
) => Promise<{ status: 'pass' | 'fail'; issues: GlyphIssue[] }>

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
          return await runDiskExportImage(ctx, args)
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
          return await runDiskExportPdf(ctx, args)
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

  const bounds = unionBounds(nodes)
  const rawWidth = bounds.maxX - bounds.minX
  const rawHeight = bounds.maxY - bounds.minY
  const scaleResult = computeSpec69Scale(rawWidth, rawHeight, args.scale, args.maxEdge, args.scale_policy)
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
  const { figma } = await loadHeadlessDocument(fileBytes, ext)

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

const exportFramesSchema = v.strictObject({
  document_id: v.optional(v.string()),
  path: v.optional(v.string()),
  page_id: v.optional(v.string()),
  ids: v.optional(v.array(v.string())),
  output_dir: v.optional(v.string()),
  format: v.optional(v.picklist(['PNG', 'JPG', 'WEBP']), 'PNG'),
  scale: v.optional(v.number(), 1),
  max_edge: v.optional(v.number(), DEFAULT_PATH_MAX_EDGE),
  scale_policy: v.optional(v.picklist(['fit', 'error']), 'fit'),
  name_pattern: v.optional(v.string(), '{index:02}-{name}'),
  overwrite: v.optional(v.boolean(), false),
  max_frames: v.optional(v.number(), MAX_BATCH_FRAMES),
})

const verifyScreensSchema = v.strictObject({
  document_id: v.optional(v.string()),
  path: v.optional(v.string()),
  page_id: v.optional(v.string()),
  ids: v.array(v.string()),
  baseline_dir: v.optional(v.string()),
  diff_threshold: v.optional(v.number(), 0.1),
  max_changed_ratio: v.optional(v.number(), 0.001),
  lint_preset: v.optional(v.picklist(['recommended', 'strict', 'accessibility']), 'accessibility'),
  checks: v.optional(v.array(v.picklist(['diff', 'lint', 'glyph', 'overlap', 'clip', 'contrast']))),
  artifacts_dir: v.optional(v.string()),
  fail_on: v.optional(v.picklist(['error', 'warning']), 'error'),
  limit: v.optional(v.number(), 50),
})

/** Registers `export_frames` and `verify_screens` on the stdio MCP server (Spec 63 R3 & R5). */
export function registerExportAndVerifyTools(mcpServer: McpServer, ctx: Spec63ToolContext): void {
  mcpServer.registerTool(
    'export_frames',
    {
      description:
        'Batch export multiple frames to individual PNG/JPG/WEBP files inside an allowed export root (vault, configured exportRoots, or temp openpencil-exports). Atomic preflight; returns per-frame metadata with no base64.',
      inputSchema: toolStandardJSONSchema(exportFramesSchema),
    },
    async (rawArgs) => {
      try {
        return await runExportFrames(ctx, rawArgs as Record<string, unknown>)
      } catch (err) {
        return errorToMcp(err)
      }
    },
  )

  mcpServer.registerTool(
    'verify_screens',
    {
      description:
        'Composite screen verification gate: runs diff (when baseline_dir provided), lint, contrast, overlap, clip, and pluggable glyph check in a single document parse. Returns pass/fail and capped findings with no base64.',
      inputSchema: toolStandardJSONSchema(verifyScreensSchema),
    },
    async (rawArgs) => {
      try {
        return await runVerifyScreens(ctx, rawArgs as Record<string, unknown>)
      } catch (err) {
        return errorToMcp(err)
      }
    },
  )
}

export async function runExportFrames(ctx: Spec63ToolContext, args: Record<string, unknown>) {
  const outputDirRaw = typeof args.output_dir === 'string' ? args.output_dir.trim() : ''
  if (!outputDirRaw) {
    throw new ExportError('OUTPUT_DIR_REQUIRED', 'export_frames requires output_dir.')
  }

  const format = (typeof args.format === 'string' ? args.format.toUpperCase() : 'PNG') as 'PNG' | 'JPG' | 'WEBP'
  const requestedScale = typeof args.scale === 'number' && Number.isFinite(args.scale) ? args.scale : 1
  if (requestedScale < 0.1 || requestedScale > 4) {
    throw new ExportError('INVALID_SCALE', `scale must be >=0.1 and <=4 (received ${requestedScale})`)
  }
  const rawMaxEdge = typeof args.max_edge === 'number' && Number.isFinite(args.max_edge) ? args.max_edge : DEFAULT_PATH_MAX_EDGE
  const maxEdge = Math.min(MAX_PATH_EDGE, Math.max(64, rawMaxEdge))
  const scalePolicy = args.scale_policy === 'error' ? 'error' : 'fit'
  const pattern = typeof args.name_pattern === 'string' ? args.name_pattern : '{index:02}-{name}'
  const overwrite = args.overwrite === true
  const requestedMaxFrames =
    typeof args.max_frames === 'number' && Number.isInteger(args.max_frames) ? args.max_frames : MAX_BATCH_FRAMES
  const maxFrames = Math.min(MAX_BATCH_FRAMES, Math.max(1, requestedMaxFrames))

  // Resolve and validate output_dir against R1 roots.
  const outputDir = resolveExportPath(outputDirRaw, ctx.allowedRoots, { isDirectoryTarget: true })
  if (existsSync(outputDir) && !statSync(outputDir).isDirectory()) {
    throw new ExportError('NOT_A_DIRECTORY', `output_dir exists and is not a directory: ${outputDir}`, {
      output_dir: outputDir,
    })
  }

  const docPath = args.document_id ?? args.path
  if (typeof docPath !== 'string' || !docPath.trim()) {
    throw new ExportError('DOCUMENT_REQUIRED', 'Pass document_id or path to identify the design file.')
  }
  const { file, data } = readDocumentFile(ctx.vaultRoot, docPath)
  const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
  const { graph, figma } = await loadHeadlessDocument(data, ext)
  const page = pageForDocument(figma as never, typeof args.page_id === 'string' ? args.page_id : undefined)

  // Determine frame list.
  const hasExplicitIds = Array.isArray(args.ids) && args.ids.length > 0
  let targetNodes: Array<{ id: string; name: string; type: string; visible: boolean; absoluteBoundingBox: { x: number; y: number; width: number; height: number } }>

  if (hasExplicitIds) {
    const ids = (args.ids as string[]).map(String)
    const missing = ids.find((id) => !figma.getNodeById(id))
    if (missing) {
      throw new ExportError('NODE_NOT_FOUND', `Node "${missing}" not found`, { id: missing })
    }
    targetNodes = ids.map((id) => figma.getNodeById(id) as NonNullable<typeof targetNodes[number]>)
  } else {
    targetNodes = (page.children as typeof targetNodes).filter((node) => FRAME_NODE_TYPES.has(node.type))
  }

  if (targetNodes.length > maxFrames) {
    throw new ExportError(
      'FRAME_LIMIT_EXCEEDED',
      `Requested ${targetNodes.length} frames, exceeding limit of ${maxFrames}. Pass explicit ids to export a subset.`,
      { count: targetNodes.length, limit: maxFrames },
    )
  }

  // Atomic preflight: compute every filename and check collisions & path rules before rendering anything.
  const rawNames = targetNodes.map((node, i) =>
    formatFrameFilename(
      pattern,
      {
        index: i + 1,
        total: targetNodes.length,
        id: node.id,
        name: node.name,
        page: page.name,
      },
      format,
    ),
  )
  const finalNames = dedupeFrameFilenames(rawNames)
  const targetPaths = finalNames.map((fname) =>
    resolveExportPath(join(outputDir, fname), ctx.allowedRoots, { format }),
  )

  if (!overwrite) {
    const conflicts = targetPaths.filter((p) => existsSync(p))
    if (conflicts.length > 0) {
      throw new ExportError('FILE_EXISTS', `Refusing to overwrite ${conflicts.length} existing file(s).`, {
        files: conflicts,
      })
    }
  }

  mkdirSync(outputDir, { recursive: true })
  const startedAt = Date.now()
  const files: Array<Record<string, unknown>> = []
  let okCount = 0
  let failedCount = 0
  let totalBytes = 0

  for (let i = 0; i < targetNodes.length; i++) {
    const node = targetNodes[i]
    const targetPath = targetPaths[i]
    if (Date.now() - startedAt > BATCH_WALL_CLOCK_MS) {
      files.push({
        index: i + 1,
        id: node.id,
        name: node.name,
        status: 'error',
        error: { code: 'TIMEOUT', message: 'Batch export exceeded 60s wall-clock limit.' },
      })
      failedCount++
      continue
    }

    if (!node.visible) {
      files.push({
        index: i + 1,
        id: node.id,
        name: node.name,
        status: 'error',
        error: { code: 'NO_VISIBLE_CONTENT', message: 'Frame is hidden (visible: false).' },
      })
      failedCount++
      continue
    }

    const box = node.absoluteBoundingBox
    if (box.width <= 0 || box.height <= 0) {
      files.push({
        index: i + 1,
        id: node.id,
        name: node.name,
        status: 'error',
        error: { code: 'NO_VISIBLE_CONTENT', message: 'Frame has zero width or height.' },
      })
      failedCount++
      continue
    }

    const scaleInfo = computeScaleInfo(box.width, box.height, requestedScale, maxEdge, true)
    if (scalePolicy === 'error' && (scaleInfo.scaled || scaleInfo.exceedsHardCap)) {
      files.push({
        index: i + 1,
        id: node.id,
        name: node.name,
        status: 'error',
        error: {
          code: 'OUTPUT_EXCEEDS_MAX_EDGE',
          message: `Frame "${node.name}" (${scaleInfo.originalSize.width}x${scaleInfo.originalSize.height}) exceeds maxEdge ${maxEdge}`,
        },
      })
      failedCount++
      continue
    }

    try {
      const bytes = await headlessRenderNodes(graph, page.id, [node.id], {
        scale: scaleInfo.actualScale,
        format,
      })
      if (!bytes || bytes.length === 0) {
        files.push({
          index: i + 1,
          id: node.id,
          name: node.name,
          status: 'error',
          error: { code: 'NO_VISIBLE_CONTENT', message: 'Renderer returned empty output.' },
        })
        failedCount++
        continue
      }
      const checkedPath = resolveExportPath(targetPath, ctx.allowedRoots, { format })
      writeExportFile(checkedPath, bytes)
      const outputSize = readImageHeaderSize(bytes, format) ?? scaleInfo.estimatedOutputSize
      totalBytes += bytes.length
      okCount++
      files.push({
        index: i + 1,
        id: node.id,
        name: node.name,
        status: 'ok',
        file: checkedPath,
        byteLength: bytes.length,
        scaled: scaleInfo.scaled,
        actualScale: scaleInfo.actualScale,
        originalSize: scaleInfo.originalSize,
        outputSize,
      })
    } catch (err) {
      failedCount++
      const e = err as { code?: string; message?: string }
      files.push({
        index: i + 1,
        id: node.id,
        name: node.name,
        status: 'error',
        error: {
          code: e?.code ?? 'EXPORT_FAILED',
          message: e?.message ?? String(err),
        },
      })
    }
  }

  const writingToVaultRoot = isInsideRoot(outputDir, ctx.allowedRoots[0]) && outputDir === ctx.allowedRoots[0]
  return mcpJson({
    output_dir: outputDir,
    format,
    count: targetNodes.length,
    ok: okCount,
    failed: failedCount,
    totalBytes,
    ...(writingToVaultRoot ? { note: 'Exporting directly into the vault root; consider a subfolder or temp openpencil-exports.' } : {}),
    files,
  })
}

interface ScreenIssue {
  check: 'lint' | 'overlap' | 'clip' | 'contrast' | 'glyph'
  severity: 'error' | 'warning' | 'info'
  nodeId: string
  nodeName: string
  path: string
  message: string
}

interface SceneBox {
  x: number
  y: number
  width: number
  height: number
}

interface WalkableNode {
  id: string
  name: string
  type: string
  visible?: boolean
  layoutMode?: string
  clipsContent?: boolean
  absoluteBoundingBox: SceneBox
  children?: WalkableNode[]
}

function intersectArea(a: SceneBox, b: SceneBox): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return xOverlap * yOverlap
}

function extendsOutside(child: SceneBox, container: SceneBox, tolerance = 0.5): boolean {
  return (
    child.x < container.x - tolerance ||
    child.y < container.y - tolerance ||
    child.x + child.width > container.x + container.width + tolerance ||
    child.y + child.height > container.y + container.height + tolerance
  )
}

function collectOverlapAndClip(root: WalkableNode): { overlap: ScreenIssue[]; clip: ScreenIssue[] } {
  const overlap: ScreenIssue[] = []
  const clip: ScreenIssue[] = []

  const walk = (node: WalkableNode, ancestors: string[], clipFrame: { node: WalkableNode; clipsContent: boolean } | null) => {
    if (node.visible === false) return
    const pathNames = [...ancestors, node.name]
    const pathStr = pathNames.join(' / ')

    // Clip check for TEXT nodes against nearest frame ancestor.
    if (node.type === 'TEXT' && clipFrame) {
      if (extendsOutside(node.absoluteBoundingBox, clipFrame.node.absoluteBoundingBox)) {
        clip.push({
          check: 'clip',
          severity: clipFrame.clipsContent ? 'error' : 'info',
          nodeId: node.id,
          nodeName: node.name,
          path: pathStr,
          message: clipFrame.clipsContent
            ? `Text extends outside clipping frame "${clipFrame.node.name}".`
            : `Text extends outside non-clipping frame "${clipFrame.node.name}".`,
        })
      }
    }

    const children = Array.isArray(node.children) ? node.children.filter((c) => c.visible !== false) : []

    // Overlap check: only under non-auto-layout parents.
    const isAutoLayout = node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL'
    if (!isAutoLayout && children.length > 1) {
      for (let i = 0; i < children.length; i++) {
        for (let j = i + 1; j < children.length; j++) {
          const a = children[i]
          const b = children[j]
          const area = intersectArea(a.absoluteBoundingBox, b.absoluteBoundingBox)
          if (area <= OVERLAP_MIN_AREA_PX2) continue
          const aText = a.type === 'TEXT'
          const bText = b.type === 'TEXT'
          if (aText && bText) {
            overlap.push({
              check: 'overlap',
              severity: 'error',
              nodeId: a.id,
              nodeName: a.name,
              path: [...pathNames, a.name].join(' / '),
              message: `TEXT "${a.name}" overlaps TEXT "${b.name}" by ${Math.round(area)} px².`,
            })
          } else if (
            (aText && MEDIA_NODE_TYPES.has(b.type)) ||
            (bText && MEDIA_NODE_TYPES.has(a.type))
          ) {
            const textNode = aText ? a : b
            const otherNode = aText ? b : a
            overlap.push({
              check: 'overlap',
              severity: 'warning',
              nodeId: textNode.id,
              nodeName: textNode.name,
              path: [...pathNames, textNode.name].join(' / '),
              message: `TEXT "${textNode.name}" intersects ${otherNode.type} "${otherNode.name}" by ${Math.round(area)} px².`,
            })
          }
        }
      }
    }

    const nextClipFrame =
      node.type === 'FRAME' || node.type === 'COMPONENT' || node.type === 'INSTANCE'
        ? { node, clipsContent: Boolean(node.clipsContent) }
        : clipFrame

    for (const child of children) {
      walk(child, pathNames, nextClipFrame)
    }
  }

  walk(root, [], null)
  return { overlap, clip }
}

function capIssues<T>(items: T[], limit: number): { issues: T[]; truncated?: number } {
  if (items.length <= limit) return { issues: items }
  return { issues: items.slice(0, limit), truncated: items.length - limit }
}

export async function runVerifyScreens(ctx: Spec63ToolContext, args: Record<string, unknown>) {
  const ids = Array.isArray(args.ids) ? args.ids.map(String) : []
  if (ids.length === 0) {
    throw new ExportError('MISSING_IDS', 'verify_screens requires at least 1 frame id in ids.')
  }
  if (ids.length > MAX_BATCH_FRAMES) {
    throw new ExportError(
      'FRAME_LIMIT_EXCEEDED',
      `verify_screens supports at most ${MAX_BATCH_FRAMES} frames (received ${ids.length}).`,
      { count: ids.length, limit: MAX_BATCH_FRAMES },
    )
  }

  const allChecks = ['diff', 'lint', 'glyph', 'overlap', 'clip', 'contrast'] as const
  const explicitChecks = Array.isArray(args.checks) && args.checks.length > 0
  const selected = new Set<string>(explicitChecks ? (args.checks as string[]) : allChecks)
  const failOn = args.fail_on === 'warning' ? 'warning' : 'error'
  const limit = Math.min(200, Math.max(1, typeof args.limit === 'number' && Number.isInteger(args.limit) ? args.limit : 50))
  const lintPreset =
    args.lint_preset === 'recommended' || args.lint_preset === 'strict' || args.lint_preset === 'accessibility'
      ? args.lint_preset
      : 'accessibility'
  const diffThreshold = typeof args.diff_threshold === 'number' ? Math.min(1, Math.max(0, args.diff_threshold)) : 0.1
  const maxChangedRatio = typeof args.max_changed_ratio === 'number' ? Math.min(1, Math.max(0, args.max_changed_ratio)) : 0.001

  const docPath = args.document_id ?? args.path
  if (typeof docPath !== 'string' || !docPath.trim()) {
    throw new ExportError('DOCUMENT_REQUIRED', 'Pass document_id or path to identify the design file.')
  }

  const { file, data } = readDocumentFile(ctx.vaultRoot, docPath)
  const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
  const { graph, figma } = await loadHeadlessDocument(data, ext)
  const page = pageForDocument(figma as never, typeof args.page_id === 'string' ? args.page_id : undefined)

  const missing = ids.find((id) => !figma.getNodeById(id))
  if (missing) {
    throw new ExportError('NODE_NOT_FOUND', `Node "${missing}" not found`, { id: missing })
  }

  const checksOut: Record<string, unknown> = {}
  const checkFailed = (status: string) => status === 'fail' || status === 'unavailable_explicit'
  let overallPass = true

  // Run lint once when lint or contrast is requested.
  let lintMessages: Array<{ ruleId: string; severity: 'error' | 'warning' | 'info'; nodeId: string; nodeName: string; nodePath: string[]; message: string }> = []
  let lintErrors = 0
  let lintWarnings = 0
  let lintInfo = 0
  if (selected.has('lint') || selected.has('contrast')) {
    const lintRes = createLinter({ preset: lintPreset }).lintGraph(graph, ids)
    lintMessages = lintRes.messages
    lintErrors = lintRes.errorCount
    lintWarnings = lintRes.warningCount
    lintInfo = lintRes.infoCount
  }

  if (selected.has('lint')) {
    const fail = lintErrors > 0 || (failOn === 'warning' && lintWarnings > 0)
    if (fail) overallPass = false
    const mapped: ScreenIssue[] = lintMessages.map((m) => ({
      check: 'lint',
      severity: m.severity,
      nodeId: m.nodeId,
      nodeName: m.nodeName,
      path: m.nodePath.join(' / '),
      message: m.message,
    }))
    checksOut.lint = {
      status: fail ? 'fail' : 'pass',
      errors: lintErrors,
      warnings: lintWarnings,
      info: lintInfo,
      ...capIssues(mapped, limit),
    }
  }

  if (selected.has('contrast')) {
    const contrastMsgs = lintMessages.filter((m) => m.ruleId === 'color-contrast')
    const hasErr = contrastMsgs.some((m) => m.severity === 'error')
    const hasWarn = contrastMsgs.some((m) => m.severity === 'warning')
    const fail = hasErr || (failOn === 'warning' && hasWarn)
    if (fail) overallPass = false
    const mapped: ScreenIssue[] = contrastMsgs.map((m) => ({
      check: 'contrast',
      severity: m.severity,
      nodeId: m.nodeId,
      nodeName: m.nodeName,
      path: m.nodePath.join(' / '),
      message: m.message,
    }))
    checksOut.contrast = {
      status: fail ? 'fail' : 'pass',
      ...capIssues(mapped, limit),
    }
  }

  if (selected.has('overlap') || selected.has('clip')) {
    const overlapAll: ScreenIssue[] = []
    const clipAll: ScreenIssue[] = []
    for (const id of ids) {
      const node = figma.getNodeById(id) as unknown as WalkableNode
      const found = collectOverlapAndClip(node)
      overlapAll.push(...found.overlap)
      clipAll.push(...found.clip)
    }
    if (selected.has('overlap')) {
      const hasErr = overlapAll.some((i) => i.severity === 'error')
      const hasWarn = overlapAll.some((i) => i.severity === 'warning')
      const fail = hasErr || (failOn === 'warning' && hasWarn)
      if (fail) overallPass = false
      checksOut.overlap = {
        status: fail ? 'fail' : 'pass',
        ...capIssues(overlapAll, limit),
      }
    }
    if (selected.has('clip')) {
      const hasErr = clipAll.some((i) => i.severity === 'error')
      const hasWarn = clipAll.some((i) => i.severity === 'warning')
      const fail = hasErr || (failOn === 'warning' && hasWarn)
      if (fail) overallPass = false
      checksOut.clip = {
        status: fail ? 'fail' : 'pass',
        ...capIssues(clipAll, limit),
      }
    }
  }

  if (selected.has('glyph')) {
    if (ctx.checkGlyphsFn) {
      const res = await ctx.checkGlyphsFn(graph, ids)
      if (res.missing.length > 0 || res.missing_fonts.length > 0) overallPass = false
      checksOut.glyph = {
        status: res.missing.length > 0 || res.missing_fonts.length > 0 ? 'fail' : 'pass',
        checked_nodes: res.checked_nodes,
        missing_count: res.missing.length,
        missing: res.missing,
        missing_fonts: res.missing_fonts,
        ...capIssues(res.missing, limit),
      }
    } else if (ctx.glyphChecker) {
      const res = await ctx.glyphChecker(graph, ids)
      if (res.status === 'fail') overallPass = false
      checksOut.glyph = {
        status: res.status,
        ...capIssues(res.issues, limit),
      }
    } else {
      const explicitlyRequested = explicitChecks
      if (explicitlyRequested) overallPass = false
      checksOut.glyph = {
        status: 'unavailable',
        code: 'GLYPH_CHECK_UNAVAILABLE',
        issues: [],
      }
    }
  }

  const artifactsDirRaw = typeof args.artifacts_dir === 'string' && args.artifacts_dir.trim() ? args.artifacts_dir.trim() : null
  const artifactFiles: string[] = []
  let resolvedArtifactsDir: string | null = null
  if (artifactsDirRaw) {
    resolvedArtifactsDir = resolveExportPath(artifactsDirRaw, ctx.allowedRoots, { isDirectoryTarget: true })
    if (existsSync(resolvedArtifactsDir) && !statSync(resolvedArtifactsDir).isDirectory()) {
      throw new ExportError('NOT_A_DIRECTORY', `artifacts_dir exists and is not a directory: ${resolvedArtifactsDir}`)
    }
    mkdirSync(resolvedArtifactsDir, { recursive: true })
  }

  if (selected.has('diff')) {
    const baselineDirRaw = typeof args.baseline_dir === 'string' && args.baseline_dir.trim() ? args.baseline_dir.trim() : null
    if (!baselineDirRaw) {
      checksOut.diff = {
        status: 'skipped',
        failedFrames: [],
        skipped: ids.map((id) => ({ id, code: 'BASELINE_NOT_FOUND', message: 'No baseline_dir provided.' })),
      }
    } else {
      const baselineDir = resolveExportPath(baselineDirRaw, ctx.allowedRoots, { isDirectoryTarget: true })
      const failedFrames: Array<{ id: string; changedRatio: number; changedBounds: { minX: number; minY: number; maxX: number; maxY: number } | null }> = []
      const skippedFrames: Array<{ id: string; code: string; message: string }> = []
      const ck = await getCanvasKit()

      for (const id of ids) {
        const node = figma.getNodeById(id) as unknown as WalkableNode
        const candidateName = `${sanitizeFrameName(node.name)}.png`
        const baselinePath = join(baselineDir, candidateName)
        if (!existsSync(baselinePath)) {
          skippedFrames.push({ id, code: 'BASELINE_NOT_FOUND', message: `Baseline PNG not found: ${candidateName}` })
          continue
        }
        const baselineBytes = readFileSync(baselinePath)
        const baseImg = ck.MakeImageFromEncoded(baselineBytes)
        if (!baseImg) {
          skippedFrames.push({ id, code: 'BASELINE_NOT_FOUND', message: `Could not decode baseline PNG: ${candidateName}` })
          continue
        }
        const bw = baseImg.width()
        const bh = baseImg.height()
        const box = node.absoluteBoundingBox
        const scale = box.width > 0 ? bw / box.width : 1
        const rendered = await headlessRenderNodes(graph, page.id, [id], { scale, format: 'PNG' })
        const curImg = rendered ? ck.MakeImageFromEncoded(rendered) : null
        if (!curImg) {
          skippedFrames.push({ id, code: 'NO_VISIBLE_CONTENT', message: `Could not render frame "${node.name}"` })
          baseImg.delete()
          continue
        }
        const w = Math.max(bw, curImg.width())
        const h = Math.max(bh, curImg.height())
        const info = { width: w, height: h, alphaType: ck.AlphaType.Unpremul, colorType: ck.ColorType.RGBA_8888, colorSpace: ck.ColorSpace.SRGB }
        const readRgba = (img: typeof baseImg) => {
          const surface = ck.MakeSurface(w, h)
          if (!surface) return new Uint8Array(w * h * 4)
          surface.getCanvas().clear(ck.TRANSPARENT)
          surface.getCanvas().drawImage(img, 0, 0)
          const pixels = surface.getCanvas().readPixels(0, 0, info)
          surface.delete()
          return pixels ? new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) : new Uint8Array(w * h * 4)
        }
        const bufA = readRgba(baseImg)
        const bufB = readRgba(curImg)
        baseImg.delete()
        curImg.delete()

        const diffOut = new Uint8Array(w * h * 4)
        const changed = pixelmatch(bufA, bufB, diffOut, w, h, { threshold: diffThreshold })
        const changedRatio = w * h > 0 ? changed / (w * h) : 0
        if (changedRatio > maxChangedRatio) {
          let minX = w
          let minY = h
          let maxX = -1
          let maxY = -1
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const off = (y * w + x) * 4
              if (diffOut[off] === 255 && diffOut[off + 1] === 0 && diffOut[off + 2] === 0) {
                minX = Math.min(minX, x)
                minY = Math.min(minY, y)
                maxX = Math.max(maxX, x + 1)
                maxY = Math.max(maxY, y + 1)
              }
            }
          }
          failedFrames.push({
            id,
            changedRatio,
            changedBounds: maxX < 0 ? null : { minX, minY, maxX, maxY },
          })
          if (resolvedArtifactsDir) {
            const diffImg = ck.MakeImage(info, diffOut, w * 4)
            if (diffImg) {
              const encoded = diffImg.encodeToBytes()
              diffImg.delete()
              if (encoded) {
                const diffFile = join(resolvedArtifactsDir, `diff-${sanitizeFrameName(node.name)}.png`)
                writeFileSync(diffFile, encoded)
                artifactFiles.push(diffFile)
              }
            }
          }
        }
      }

      const diffStatus = failedFrames.length > 0 ? 'fail' : skippedFrames.length === ids.length ? 'skipped' : 'pass'
      if (diffStatus === 'fail') overallPass = false
      checksOut.diff = {
        status: diffStatus,
        failedFrames,
        skipped: skippedFrames,
      }
    }
  }

  // Silence unused helper warning
  void checkFailed

  const report: Record<string, unknown> = {
    pass: overallPass,
    frames: ids.length,
    checks: checksOut,
  }

  if (resolvedArtifactsDir) {
    const reportPath = join(resolvedArtifactsDir, 'verify-report.json')
    writeFileSync(reportPath, JSON.stringify(report, null, 2))
    artifactFiles.push(reportPath)
    report.artifacts = { dir: resolvedArtifactsDir, files: artifactFiles }
  }

  return mcpJson(report)
}
