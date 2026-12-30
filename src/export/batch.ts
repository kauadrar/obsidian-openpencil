// Batch export and screen verification (Spec 63 R3 & R5), shared by the stdio server and the plugin's live HTTP
// server (Spec 70 R3). No Node imports: the file system comes in as `BatchIo`, so the editor bundle can use it.
import type { FigmaAPI } from '@open-pencil/core/figma-api'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { headlessRenderNodes } from '@open-pencil/core/io/formats/raster'
import { createLinter } from '@open-pencil/core/lint'
import pixelmatch from 'pixelmatch'
import * as v from 'valibot'
import { pageOf, renderedSize } from '../stdio/export-image.ts'
import type { CheckGlyphsResult } from '../stdio/spec62/glyphs.ts'
import type { ExportFormat } from '../stdio/export-paths.ts'
import { ExportError } from './error.ts'

const DEFAULT_PATH_MAX_EDGE = 8192
const MAX_PATH_EDGE = 8192
const MAX_PATH_PIXELS = 64_000_000
const MAX_BATCH_FRAMES = 50
const BATCH_WALL_CLOCK_MS = 60_000
const OVERLAP_MIN_AREA_PX2 = 16

const FRAME_NODE_TYPES = new Set(['FRAME', 'COMPONENT', 'INSTANCE', 'SECTION'])
const MEDIA_NODE_TYPES = new Set(['IMAGE', 'VECTOR', 'RECTANGLE', 'ELLIPSE', 'POLYGON', 'STAR'])

export interface BatchIo {
  /** Canonical vault root, the first allowed write root. */
  vaultRoot: string
  resolvePath: (input: string, options: { format?: ExportFormat; isDirectoryTarget?: boolean }) => string
  join: (dir: string, name: string) => string
  exists: (target: string) => boolean
  isDirectory: (target: string) => boolean
  mkdir: (dir: string) => void
  readFile: (file: string) => Uint8Array
  writeFile: (file: string, data: Uint8Array | string) => void
  /** Atomic write. */
  writeExportFile: (file: string, data: Uint8Array) => void
  readImageHeaderSize: (bytes: Uint8Array, format: ExportFormat) => { width: number; height: number } | null
  sanitizeFrameName: (raw: string) => string
  formatFrameFilename: (
    pattern: string,
    ctx: { index: number; total: number; id: string; name: string; page: string },
    format: ExportFormat,
  ) => string
  dedupeFrameFilenames: (filenames: readonly string[]) => string[]
}

export interface BatchEnv {
  io: BatchIo
  loadDocument: (docPath: string) => Promise<{ graph: Parameters<typeof headlessRenderNodes>[0]; figma: FigmaAPI }>
  glyphChecker?: GlyphChecker
  checkGlyphsFn?: (graph: unknown, ids: readonly string[]) => Promise<CheckGlyphsResult>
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

function pageForDocument(figma: { currentPage: { id: string; name: string; children: unknown[] }; root: { children: Array<{ id: string; name: string; type: string; children: unknown[] }> } }, pageId?: string) {
  if (!pageId) return figma.currentPage
  const found = figma.root.children.find((p) => p.id === pageId)
  if (!found) throw new ExportError('NODE_NOT_FOUND', `Page "${pageId}" not found`, { page_id: pageId })
  return found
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

async function runExportFrames(env: BatchEnv, args: Record<string, unknown>) {
  const { io } = env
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
  const outputDir = io.resolvePath(outputDirRaw, { isDirectoryTarget: true })
  if (io.exists(outputDir) && !io.isDirectory(outputDir)) {
    throw new ExportError('NOT_A_DIRECTORY', `output_dir exists and is not a directory: ${outputDir}`, {
      output_dir: outputDir,
    })
  }

  const docPath = args.document_id ?? args.path
  if (typeof docPath !== 'string' || !docPath.trim()) {
    throw new ExportError('DOCUMENT_REQUIRED', 'Pass document_id or path to identify the design file.')
  }
  const { graph, figma } = await env.loadDocument(docPath)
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
    io.formatFrameFilename(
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
  const finalNames = io.dedupeFrameFilenames(rawNames)
  const targetPaths = finalNames.map((fname) =>
    io.resolvePath(io.join(outputDir, fname), { format }),
  )

  if (!overwrite) {
    const conflicts = targetPaths.filter((p) => io.exists(p))
    if (conflicts.length > 0) {
      throw new ExportError('FILE_EXISTS', `Refusing to overwrite ${conflicts.length} existing file(s).`, {
        files: conflicts,
      })
    }
  }

  io.mkdir(outputDir)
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

    const size = renderedSize(graph, [node.id])
    if (!size) {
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

    const scaleInfo = computeScaleInfo(size.width, size.height, requestedScale, maxEdge, true)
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
      const bytes = await headlessRenderNodes(graph, pageOf(figma, node.id) ?? page.id, [node.id], {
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
      const checkedPath = io.resolvePath(targetPath, { format })
      io.writeExportFile(checkedPath, bytes)
      const outputSize = io.readImageHeaderSize(bytes, format) ?? scaleInfo.estimatedOutputSize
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

  const writingToVaultRoot = outputDir === io.vaultRoot
  return {
    output_dir: outputDir,
    format,
    count: targetNodes.length,
    ok: okCount,
    failed: failedCount,
    totalBytes,
    ...(writingToVaultRoot ? { note: 'Exporting directly into the vault root; consider a subfolder or temp openpencil-exports.' } : {}),
    files,
  }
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

async function runVerifyScreens(env: BatchEnv, args: Record<string, unknown>) {
  const { io } = env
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

  const { graph, figma } = await env.loadDocument(docPath)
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
    if (env.checkGlyphsFn) {
      const res = await env.checkGlyphsFn(graph, ids)
      if (res.missing.length > 0 || res.missing_fonts.length > 0) overallPass = false
      checksOut.glyph = {
        status: res.missing.length > 0 || res.missing_fonts.length > 0 ? 'fail' : 'pass',
        checked_nodes: res.checked_nodes,
        missing_count: res.missing.length,
        missing: res.missing,
        missing_fonts: res.missing_fonts,
        ...capIssues(res.missing, limit),
      }
    } else if (env.glyphChecker) {
      const res = await env.glyphChecker(graph, ids)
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
    resolvedArtifactsDir = io.resolvePath(artifactsDirRaw, { isDirectoryTarget: true })
    if (io.exists(resolvedArtifactsDir) && !io.isDirectory(resolvedArtifactsDir)) {
      throw new ExportError('NOT_A_DIRECTORY', `artifacts_dir exists and is not a directory: ${resolvedArtifactsDir}`)
    }
    io.mkdir(resolvedArtifactsDir)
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
      const baselineDir = io.resolvePath(baselineDirRaw, { isDirectoryTarget: true })
      const failedFrames: Array<{ id: string; changedRatio: number; changedBounds: { minX: number; minY: number; maxX: number; maxY: number } | null }> = []
      const skippedFrames: Array<{ id: string; code: string; message: string }> = []
      const ck = await getCanvasKit()

      for (const id of ids) {
        const node = figma.getNodeById(id) as unknown as WalkableNode
        const candidateName = `${io.sanitizeFrameName(node.name)}.png`
        const baselinePath = io.join(baselineDir, candidateName)
        if (!io.exists(baselinePath)) {
          skippedFrames.push({ id, code: 'BASELINE_NOT_FOUND', message: `Baseline PNG not found: ${candidateName}` })
          continue
        }
        const baselineBytes = io.readFile(baselinePath)
        const baseImg = ck.MakeImageFromEncoded(baselineBytes)
        if (!baseImg) {
          skippedFrames.push({ id, code: 'BASELINE_NOT_FOUND', message: `Could not decode baseline PNG: ${candidateName}` })
          continue
        }
        const bw = baseImg.width()
        const bh = baseImg.height()
        // The baseline is an export, so it covers the rendered bounds, not the frame's box.
        const size = renderedSize(graph, [id])
        const scale = size ? bw / size.width : 1
        const rendered = await headlessRenderNodes(graph, pageOf(figma, id) ?? page.id, [id], { scale, format: 'PNG' })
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
                const diffFile = io.join(resolvedArtifactsDir, `diff-${io.sanitizeFrameName(node.name)}.png`)
                io.writeFile(diffFile, encoded)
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
    const reportPath = io.join(resolvedArtifactsDir, 'verify-report.json')
    io.writeFile(reportPath, JSON.stringify(report, null, 2))
    artifactFiles.push(reportPath)
    report.artifacts = { dir: resolvedArtifactsDir, files: artifactFiles }
  }

  return report
}

export const BATCH_TOOLS = {
  export_frames: {
    description: 'Batch export multiple frames to individual PNG/JPG/WEBP files inside an allowed export root (vault, configured exportRoots, or temp openpencil-exports). Atomic preflight; returns per-frame metadata with no base64.',
    schema: exportFramesSchema,
    run: runExportFrames,
  },
  verify_screens: {
    description: 'Composite screen verification gate: runs diff (when baseline_dir provided), lint, contrast, overlap, clip, and pluggable glyph check in a single document parse. Returns pass/fail and capped findings with no base64.',
    schema: verifyScreensSchema,
    run: runVerifyScreens,
  },
}

export type BatchToolName = keyof typeof BATCH_TOOLS

export function isBatchCommand(command: string): command is BatchToolName {
  return Object.hasOwn(BATCH_TOOLS, command)
}
