export interface OpenPencilSettings {
  snapToGeometry: boolean
  snapToObjects: boolean
  snapToPixelGrid: boolean
  zoomSpeed: number
  /** Whether the Insert icon popover searches and fetches icons from Iconify (needs internet access). */
  iconifyImport: boolean
  mcpPort: number
  /** Whether to show an animated highlight around nodes while an MCP agent edits them. */
  agentEditAnimationEnabled: boolean
  /** Custom `#rrggbb` color for the MCP agent edit highlight, or `''` for the theme default terracotta. */
  agentEditHighlightColor: string
  /** Extra absolute folders MCP export tools may write to (edited only in plugin settings UI). */
  exportRoots: string[]
}

export const DEFAULT_MCP_PORT = 3978

export const DEFAULT_SETTINGS: OpenPencilSettings = {
  snapToGeometry: true,
  snapToObjects: true,
  snapToPixelGrid: true,
  zoomSpeed: 1,
  iconifyImport: true,
  mcpPort: DEFAULT_MCP_PORT,
  agentEditAnimationEnabled: true,
  agentEditHighlightColor: '',
  exportRoots: [],
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

/** Normalizes a `#rrggbb` hex string to lowercase, returning `''` for empty or invalid values. */
export function normalizeHexColor(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : ''
}

export function sanitizeSettings(raw: unknown): OpenPencilSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const zoom =
    typeof obj.zoomSpeed === 'number' && Number.isFinite(obj.zoomSpeed)
      ? Math.min(3, Math.max(0.25, obj.zoomSpeed))
      : DEFAULT_SETTINGS.zoomSpeed
  const mcpPort =
    typeof obj.mcpPort === 'number' && Number.isInteger(obj.mcpPort) && obj.mcpPort >= 1024 && obj.mcpPort <= 65535
      ? obj.mcpPort
      : DEFAULT_MCP_PORT
  const exportRoots = Array.isArray(obj.exportRoots)
    ? obj.exportRoots
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : DEFAULT_SETTINGS.exportRoots
  return {
    snapToGeometry: typeof obj.snapToGeometry === 'boolean' ? obj.snapToGeometry : DEFAULT_SETTINGS.snapToGeometry,
    snapToObjects: typeof obj.snapToObjects === 'boolean' ? obj.snapToObjects : DEFAULT_SETTINGS.snapToObjects,
    snapToPixelGrid: typeof obj.snapToPixelGrid === 'boolean' ? obj.snapToPixelGrid : DEFAULT_SETTINGS.snapToPixelGrid,
    zoomSpeed: zoom,
    iconifyImport: typeof obj.iconifyImport === 'boolean' ? obj.iconifyImport : DEFAULT_SETTINGS.iconifyImport,
    mcpPort,
    agentEditAnimationEnabled:
      typeof obj.agentEditAnimationEnabled === 'boolean'
        ? obj.agentEditAnimationEnabled
        : DEFAULT_SETTINGS.agentEditAnimationEnabled,
    agentEditHighlightColor: normalizeHexColor(obj.agentEditHighlightColor),
    exportRoots,
  }
}
