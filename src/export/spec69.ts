// Shared pure Spec 69 contracts (ZERO Node imports so both the Obsidian editor bundle and stdio MCP bundle share them).

export const INLINE_PDF_MAX_BYTES = 524_288 // 512 KiB raw PDF bytes before base64 encoding
export const MIN_EXPORT_WRITE_PLUGIN_VERSION = '0.6.2-beta.9'
export const EXPORT_WRITE_CAPABILITY = 'export_write'

export const ALLOWED_EXPORT_IMAGE_FIELDS: ReadonlySet<string> = new Set([
  'document_id',
  'page_id',
  'agent_name',
  'ids',
  'path',
  'overwrite',
  'format',
  'scale',
  'maxEdge',
  'scale_policy',
  'on_missing_glyph',
])

export type Spec69ExportFormat = 'png' | 'jpg' | 'webp' | 'svg' | 'pdf'
export type ScalePolicy = 'fit' | 'error'
export type MissingGlyphPolicy = 'warn' | 'error'

export interface Spec69Size {
  w: number
  h: number
}

export interface Spec69ScaleOk {
  ok: true
  scaled: boolean
  actualScale: number
  originalSize: Spec69Size
  outputSize: Spec69Size
  requestedSize: Spec69Size
}

export interface Spec69ErrorPayload {
  ok: false
  code: string
  error: string
  message: string
  details?: Record<string, unknown>
}

export function spec69Error(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Spec69ErrorPayload {
  return {
    ok: false,
    code,
    error: message,
    message,
    ...(details !== undefined ? { details } : {}),
  }
}

export function findUnknownExportImageField(args: Record<string, unknown>): string | null {
  for (const key of Object.keys(args)) {
    if (!ALLOWED_EXPORT_IMAGE_FIELDS.has(key)) return key
  }
  return null
}

export function validateOnMissingGlyph(value: unknown): { ok: true; value: MissingGlyphPolicy } | Spec69ErrorPayload {
  if (value === undefined) return { ok: true, value: 'warn' }
  if (value === 'warn' || value === 'error') return { ok: true, value }
  return spec69Error(
    'INVALID_VALUE',
    `Invalid on_missing_glyph value: ${JSON.stringify(value)}. Expected "warn" or "error".`,
  )
}

export function validateScalePolicy(value: unknown): { ok: true; value: ScalePolicy } | Spec69ErrorPayload {
  if (value === undefined) return { ok: true, value: 'fit' }
  if (value === 'fit' || value === 'error') return { ok: true, value }
  return spec69Error(
    'INVALID_VALUE',
    `Invalid scale_policy value: ${JSON.stringify(value)}. Expected "fit" or "error".`,
  )
}

export function validateExportScale(value: unknown): { ok: true; value: number } | Spec69ErrorPayload {
  if (value === undefined) return { ok: true, value: 1 }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.01 || value > 4) {
    return spec69Error(
      'INVALID_VALUE',
      `Invalid scale value: ${JSON.stringify(value)}. Expected a number between 0.01 and 4.`,
    )
  }
  return { ok: true, value }
}

export function validateExportMaxEdge(value: unknown): { ok: true; value: number | undefined } | Spec69ErrorPayload {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 16384) {
    return spec69Error(
      'INVALID_VALUE',
      `Invalid maxEdge value: ${JSON.stringify(value)}. Expected an integer between 1 and 16384.`,
    )
  }
  return { ok: true, value }
}

/**
 * Spec 69 R3 scale computation (identical on live HTTP and stdio).
 *
 * 1. originalSize = { w: w0, h: h0 } (bounding box at scale 1, whole pixels).
 * 2. requested = scale (default 1).
 * 3. If maxEdge is absent or max(w0, h0) * requested <= maxEdge: actualScale = requested, scaled = false.
 * 4. Otherwise:
 *    - "fit": actualScale = maxEdge / max(w0, h0), scaled = true.
 *    - "error": MAX_EDGE_EXCEEDED with details { requested: { w, h }, maxEdge }.
 * 5. outputSize = { w: max(1, floor(w0 * actualScale)), h: max(1, floor(h0 * actualScale)) }.
 */
export function computeSpec69Scale(
  rawWidth: number,
  rawHeight: number,
  scaleInput: unknown,
  maxEdgeInput: unknown,
  scalePolicyInput: unknown,
): Spec69ScaleOk | Spec69ErrorPayload {
  const s = validateExportScale(scaleInput)
  if (!('value' in s)) return s
  const me = validateExportMaxEdge(maxEdgeInput)
  if (!('value' in me)) return me
  const sp = validateScalePolicy(scalePolicyInput)
  if (!('value' in sp)) return sp

  const w0 = Math.max(0, Math.round(rawWidth))
  const h0 = Math.max(0, Math.round(rawHeight))
  if (w0 <= 0 || h0 <= 0) {
    return spec69Error('NOTHING_TO_EXPORT', 'No visible content to export.')
  }

  const requested = s.value
  const maxEdge = me.value
  const longest = Math.max(w0, h0)
  const requestedSize: Spec69Size = {
    w: Math.max(1, Math.floor(w0 * requested)),
    h: Math.max(1, Math.floor(h0 * requested)),
  }

  let actualScale: number
  let scaled: boolean
  if (maxEdge === undefined || longest * requested <= maxEdge) {
    actualScale = requested
    scaled = false
  } else if (sp.value === 'error') {
    return spec69Error(
      'MAX_EDGE_EXCEEDED',
      `Requested export size ${requestedSize.w}x${requestedSize.h} exceeds maxEdge ${maxEdge}.`,
      { requested: requestedSize, maxEdge },
    )
  } else {
    actualScale = maxEdge / longest
    scaled = true
  }

  const outputSize: Spec69Size = {
    w: Math.max(1, Math.floor(w0 * actualScale)),
    h: Math.max(1, Math.floor(h0 * actualScale)),
  }

  return {
    ok: true,
    scaled,
    actualScale,
    originalSize: { w: w0, h: h0 },
    outputSize,
    requestedSize,
  }
}

const FORMAT_EXT_MAP: Readonly<Record<Spec69ExportFormat, readonly string[]>> = {
  png: ['.png'],
  jpg: ['.jpg', '.jpeg'],
  webp: ['.webp'],
  svg: ['.svg'],
  pdf: ['.pdf'],
}

const DRIVE_LETTER_RE = /^[a-zA-Z]:/
const FORBIDDEN_TOP_SEGMENTS: ReadonlySet<string> = new Set(['.obsidian', '.git'])

/** Case-insensitive check for forbidden top-level vault folders (`.obsidian`, `.git`). */
export function isForbiddenTopSegment(segment: string): boolean {
  return FORBIDDEN_TOP_SEGMENTS.has(segment.toLowerCase())
}

export function normalizeSpec69Format(format: unknown): Spec69ExportFormat | null {
  if (typeof format !== 'string') return 'png'
  const lower = format.trim().toLowerCase()
  if (lower === 'jpeg') return 'jpg'
  if (lower === 'png' || lower === 'jpg' || lower === 'webp' || lower === 'svg' || lower === 'pdf') {
    return lower
  }
  return null
}

/**
 * Pure Spec 69 R2 validation steps 1 & 2 (syntax & format match), plus forbidden `.obsidian`/`.git` check.
 * Order (first failure wins):
 * 1. string, 1-512 chars, no NUL byte, no `\`, not absolute (leading `/` or drive letter), no `..` segment -> PATH_TRAVERSAL.
 * 2. extension matches format, when one is given (get_jsx has none) -> PATH_FORMAT_MISMATCH.
 * 3. (partial) paths under `.obsidian/` or `.git/` -> PATH_OUTSIDE_EXPORT_ROOTS.
 */
export function validateVaultRelativePathSyntax(
  rawPath: unknown,
  format?: Spec69ExportFormat,
): { ok: true; path: string; segments: string[] } | Spec69ErrorPayload {
  if (typeof rawPath !== 'string' || rawPath.length < 1 || rawPath.length > 512) {
    return spec69Error('PATH_TRAVERSAL', 'Export path must be a string between 1 and 512 characters.')
  }
  if (rawPath.includes('\0') || rawPath.includes('\\')) {
    return spec69Error('PATH_TRAVERSAL', `Invalid character in export path: ${JSON.stringify(rawPath)}`)
  }
  if (rawPath.startsWith('/') || DRIVE_LETTER_RE.test(rawPath)) {
    return spec69Error('PATH_TRAVERSAL', `Export path must be vault-relative: ${rawPath}`)
  }
  const segments = rawPath.split('/')
  if (segments.some((seg) => seg === '..')) {
    return spec69Error('PATH_TRAVERSAL', `Export path must not contain ".." segments: ${rawPath}`)
  }
  const cleanSegments = segments.filter((seg) => seg.length > 0 && seg !== '.')
  if (cleanSegments.length === 0) {
    return spec69Error('PATH_TRAVERSAL', `Export path must name a file: ${rawPath}`)
  }

  const last = cleanSegments[cleanSegments.length - 1]
  const dotIdx = last.lastIndexOf('.')
  const ext = dotIdx > 0 ? last.slice(dotIdx).toLowerCase() : ''
  const allowedExts = format && FORMAT_EXT_MAP[format]
  if (allowedExts && (!ext || !allowedExts.includes(ext))) {
    return spec69Error(
      'PATH_FORMAT_MISMATCH',
      `Extension "${ext || '(none)'}" does not match format "${format}" (expected ${allowedExts.join(', ')}).`,
    )
  }

  if (isForbiddenTopSegment(cleanSegments[0])) {
    return spec69Error(
      'PATH_OUTSIDE_EXPORT_ROOTS',
      `Refusing to write inside "${cleanSegments[0]}/": ${rawPath}`,
    )
  }

  return { ok: true, path: cleanSegments.join('/'), segments: cleanSegments }
}

export interface PdfInlineLimitError {
  ok: false
  code: 'RESULT_TOO_LARGE'
  message: string
  bytes: number
  limit_bytes: number
  hint: { param: 'path'; example: string }
}

/**
 * Spec 69 R4 inline PDF size guard. Call BEFORE base64 encoding.
 */
export function checkPdfInlineLimit(
  rawByteLength: number,
  limitBytes: number = INLINE_PDF_MAX_BYTES,
): PdfInlineLimitError | null {
  if (rawByteLength <= limitBytes) return null
  return {
    ok: false,
    code: 'RESULT_TOO_LARGE',
    message: `PDF is ${rawByteLength} bytes; the inline limit is ${limitBytes} bytes. Pass a path to write the file to the vault instead.`,
    bytes: rawByteLength,
    limit_bytes: limitBytes,
    hint: { param: 'path', example: 'exports/<name>.pdf' },
  }
}

export function pathWriteUnavailableError(): Spec69ErrorPayload {
  return spec69Error(
    'PATH_WRITE_UNAVAILABLE',
    `Live plugin does not advertise the "${EXPORT_WRITE_CAPABILITY}" capability. Upgrade the OpenPencil Obsidian plugin to version ${MIN_EXPORT_WRITE_PLUGIN_VERSION} or newer.`,
    { minPluginVersion: MIN_EXPORT_WRITE_PLUGIN_VERSION, requiredCapability: EXPORT_WRITE_CAPABILITY },
  )
}
