// The editor bundle. Obsidian's main.js imports this file as an ES module from the plugin
// folder, so OpenPencil's WASM (CanvasKit, Taffy, Zstd) and fonts load relative to it.

// Points Core at CanvasKit's .wasm and the bundled fonts. Vite turns its `?url` imports into
// files under dist/editor/assets, resolved against this module's URL.
import '@open-pencil/core/runtime-assets/install'

import { MOBILE_RESTRICTIONS } from './mobile-policy'
import { createApp, defineComponent, h, provide, reactive, ref, type App as VueApp } from 'vue'
import {
  NOTIFY,
  OPEN_BATCH_RENAME,
  OPEN_VARIABLES,
  PICK_IMAGE,
  RESOLVE_DROP_FILES,
  SHOW_CONTEXT_MENU,
  WRITE_EXPORT,
  type ContextMenuEntry,
  type Notify,
  type PickImage,
  type ResolveDropFiles,
  type ShowContextMenu,
  type WriteExport,
} from './context'

export type { ContextMenuEntry, Notify, PickImage, ResolveDropFiles, ShowContextMenu, WriteExport }
import { createDefaultEditorState, createDocumentGraph, createEditor, type Editor, type Tool } from '@open-pencil/core'
import { PAGE_DEFAULT_BACKGROUNDS } from '@open-pencil/core/constants'
import { setPageBackgrounds, FigmaAPI } from '@open-pencil/core/figma-api'
import { renderedSize, wireExportImage } from '../stdio/export-image.ts'
import { BATCH_TOOLS, isBatchCommand, type BatchEnv, type BatchIo, type BatchToolName } from '../export/batch.ts'
import { ExportError } from '../export/error.ts'
import { ALL_TOOLS, CODEGEN_PROMPT, toolStandardJSONSchema, type ToolDef } from '@open-pencil/core/tools'
import type { McpServer } from '@modelcontextprotocol/server'
import { registerTools } from '../../node_modules/@open-pencil/mcp/src/tool/registration'
import type { RPCSender } from '../../node_modules/@open-pencil/mcp/src/tool/rpc'
import * as v from 'valibot'
import { exportFigFile, parseFigFile, setFigCanvasCompressor } from '@open-pencil/core/io/formats/fig'
import { buildFigKiwi, loadFigDataCompressor } from '@open-pencil/kiwi/fig/container'
import { penFormat } from '@open-pencil/core/io'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { SceneGraph } from '@open-pencil/scene-graph'
import { provideEditor } from '@open-pencil/vue'
import type { OpenPencilSettings } from '../settings'
import { prepareGraphFonts } from '@open-pencil/core/text'
import { installHostFonts } from '../host-font-install.ts'
import { prepareFigWorker } from './fig-worker.ts'
import { cancellableArrange } from './elk-engine.ts'
import { installHostFonts as publishHostFonts, type HostFontCatalog } from '../host-fonts.ts'
import { installFontTool } from '../font-tool.ts'
import {
  installSpec62ToolPatches,
  isSpec62McpCommand,
  isSpec62MutatingCommand,
  isUnifiedPrimaryCommand,
  executeSpec62Command,
  registerSpec62McpTools,
  checkGlyphs,
  missingGlyphsToExportWarnings,
} from '../stdio/spec62/index.ts'
import { LIST_RECENT_DOCUMENTS_SCHEMA, SAVE_DOCUMENT_SCHEMA, wrapSpec62ToolRegistration } from '../stdio/spec62/patch.ts'
import { addErrorCodes } from '../mcp/error-code'
import { addBaseVersion } from '../mcp/base-version.ts'
import { applyTargetPage, coreToolArgs, resolveSwitchPageTarget } from '../mcp/page-target.ts'
import {
  checkPdfInlineLimit,
  computeSpec69Scale,
  findUnknownExportImageField,
  normalizeSpec69Format,
  spec69Error,
  validateOnMissingGlyph,
  validateVaultRelativePathSyntax,
} from '../export/spec69.ts'

import Shell from './Shell.vue'
import VariablesDialog from './VariablesDialog.vue'
import BatchRenameDialog from './BatchRenameDialog.vue'
import { executePrototypeMcpCommand, isPrototypeMcpCommand, type PrototypeMcpContext } from './prototype/mcp/handle.ts'
import { enqueueEditorOp } from './prototype/mcp/write.ts'
import { registerPrototypeMcpTools } from './prototype/mcp/tools.ts'
import { buildUpdateNodeStandardSchema } from './prototype/mcp/node-scroll.ts'
import { registerTransactionMcpTools } from '../mcp/transaction-tools.ts'
import { mcpError } from '../mcp/errors.ts'
import {
  executeTokensTool,
  isTokensDryRun,
  isTokensMcpCommand,
  isTokensMutatingCommand,
  isTokensNoOp,
} from './tokens/mcp/handle.ts'
import { ENHANCED_CORE_TOKEN_TOOLS, registerTokensMcpTools } from './tokens/mcp/tools.ts'
import { selectionResponse, validateSelectionIds } from './tokens/mcp/selection.ts'
import { executeComponentMcpCommand, isComponentMcpCommand, type ComponentMcpContext } from './components/mcp/handle.ts'
import {
  ENHANCED_CORE_COMPONENT_TOOLS,
  registerComponentMcpTools,
} from './components/mcp/tools.ts'
import { clearReplacedIds, findReplacedIdInArgs } from './components/mcp/errors.ts'
import { registerPresentOpener, unregisterPresentOpener } from './prototype/present/controller.ts'
import { removeWiresTo } from './prototype/persist.ts'
import {
  AGENT_EDIT_CSS_VARS,
  buildAgentEditColorVars,
  isAgentEditAnimationEnabled,
  notifyAgentEdit,
  notifyMcpEdit,
  setAgentEditAnimationEnabled,
} from './agent-edit/store'
import { collectMcpNodeIds } from './agent-edit/timing'

export {
  AGENT_EDIT_CSS_VARS,
  buildAgentEditColorVars,
  isAgentEditAnimationEnabled,
  notifyAgentEdit,
  notifyMcpEdit,
  setAgentEditAnimationEnabled,
}

// OpenPencil compresses a .fig save in a Web Worker loaded from this bundle's folder. Inside
// Obsidian that folder is served from another origin than the page, so the Worker cannot start
// and every save fails. Compress on the main thread instead, as OpenPencil does without workers.
setFigCanvasCompressor(async (parts) =>
  buildFigKiwi(
    parts.schemaDeflated,
    parts.kiwiData,
    parts.figKiwiVersion,
    await loadFigDataCompressor(parts.compressionLevel),
    parts.kind,
  ),
)

export type DesignExtension = 'fig' | 'pen'

export interface MountOptions {
  data: Uint8Array
  fileName: string
  extension: DesignExtension
  /** Reads a file the document names relative to itself, such as a .pen document's images. */
  readAsset?: (path: string) => Promise<Uint8Array | null>
  /** Called after every recorded edit, undo or redo. */
  onChange: () => void
  /** Called when the person presses Mod+S inside the editor. */
  onSaveRequest: () => void
  /** Writes a file from the Design panel's Export section; resolves to where it went. Without
   *  it, the browser downloads the file. */
  writeExport?: WriteExport
  /** Opens a context menu at viewport coordinates; Obsidian's Menu in the plugin. */
  showContextMenu?: ShowContextMenu
  /** Shows a brief user notice (Obsidian's Notice). */
  notify?: Notify
  /** Resolves vault drags (e.g. from Obsidian's file explorer) into File objects. */
  resolveDropFiles?: ResolveDropFiles
  /** Opens a vault image picker for Image fills; falls back to browser file input when omitted. */
  pickImage?: PickImage
  /** Initial plugin preferences (snapping and zoom speed). */
  initialSettings?: OpenPencilSettings
  /** Aborted when the view closes while the document is still opening; a parse in a worker then stops. */
  signal?: AbortSignal
  /** Read-only full-bleed preview mode (mobile). */
  previewOnly?: boolean
  /** The fonts installed on this computer, read by `main.ts` (spec 49). Given as a promise when the plugin reads
   *  them in the background, so the design opens at once; without them the picker offers the bundled Inter family
   *  only. */
  hostFonts?: HostFontCatalog | Promise<HostFontCatalog>
  /** Reads one installed font file for the renderer, by the path `hostFonts` names. */
  readHostFont?: (path: string) => Promise<ArrayBuffer | null>
  /** Opens the Variables dialog; the Design panel's Variables section offers it. Not offered in preview mode. */
  openVariables?: () => void
  /** Opens the batch rename dialog for the selected layers (spec 47). */
  openBatchRename?: () => void
}

export interface MountedEditor {
  readonly editor: Editor
  /** Whether this editor takes keyboard input; Obsidian can show several editors at once. */
  setActive(active: boolean): void
  /** Applies updated plugin preferences live. */
  applySettings(next: OpenPencilSettings): void
  /** Whether OpenPencil can write this document's own format back; false for .pen today. */
  readonly canWrite: boolean
  /** The document in its own format. Throws when `canWrite` is false. */
  exportNative(documentName?: string): Promise<Uint8Array>
  /** The document as a .fig file. */
  exportFig(documentName?: string): Promise<Uint8Array>
  canRunCommand(id: string): boolean
  runCommand(id: string): void
  placeFiles(files: File[], cx?: number, cy?: number): Promise<boolean>
  openCommandPalette(): void
  destroy(): void
}

async function readGraph(opts: MountOptions): Promise<SceneGraph> {
  if (opts.data.byteLength === 0) return new SceneGraph()
  if (opts.extension === 'fig') {
    // parseFigFile parses in a worker (fig-worker.ts), so a large file does not freeze Obsidian (spec 71), and
    // falls back to the main thread when it cannot. On mobile it stays on the main thread. populate: 'all' reads every page up front, so the
    // document does not depend on that worker later.
    const buffer = opts.data.buffer.slice(
      opts.data.byteOffset,
      opts.data.byteOffset + opts.data.byteLength,
    ) as ArrayBuffer
    if (!opts.previewOnly) await prepareFigWorker()
    return parseFigFile(buffer, { populate: 'all', signal: opts.signal })
  }
  const result = await penFormat.readDocument!({
    name: opts.fileName,
    data: opts.data,
    readAsset: opts.readAsset,
  })
  return result.graph
}

type Theme = 'light' | 'dark'

/** Obsidian's interface theme, which the editor follows as OpenPencil follows its own. */
function obsidianTheme(): Theme {
  return document.body.classList.contains('theme-dark') ? 'dark' : 'light'
}

const RULER_THEMES = {
  dark: {
    background: { r: 0.14, g: 0.14, b: 0.14, a: 1 },
    tick: { r: 0.4, g: 0.4, b: 0.4, a: 1 },
    text: { r: 0.6, g: 0.6, b: 0.6, a: 1 },
  },
  light: {
    background: { r: 0.98, g: 0.98, b: 0.98, a: 1 },
    tick: { r: 0.75, g: 0.75, b: 0.75, a: 1 },
    text: { r: 0.45, g: 0.45, b: 0.45, a: 1 },
  },
} as const

/**
 * Gives pages that store no background the default for the interface theme, as OpenPencil does
 * for a page made in it. Without this they draw on core's light fallback even in a dark theme.
 */
function fillMissingPageBackgrounds(graph: SceneGraph, theme: Theme) {
  for (const page of graph.getPages()) {
    const raw = page.source?.fig?.rawNodeFields
    if (raw && (raw.backgroundPaints !== undefined || raw.backgroundColor !== undefined)) continue
    try {
      setPageBackgrounds(graph, page, [
        { type: 'SOLID', color: { ...PAGE_DEFAULT_BACKGROUNDS[theme] }, opacity: 1, visible: true, blendMode: 'NORMAL' },
      ])
    } catch (e) {
      console.warn('[openpencil] could not set a page background', e)
    }
  }
}

/** Asked of OpenPencil itself, so the plugin follows it if it learns to write .pen. */
const penWritable = !!penFormat.support.writeDocument && !!penFormat.writeDocument

const DESIGN_TOOLS: Tool[] = [
  'SELECT', 'SCALE', 'FRAME', 'SECTION', 'RECTANGLE', 'LINE', 'ELLIPSE', 'POLYGON', 'STAR',
  'PEN', 'PENCIL', 'TEXT', 'HAND', 'EYEDROPPER',
]

export async function mountEditor(el: HTMLElement, opts: MountOptions): Promise<MountedEditor> {
  const graph = await readGraph(opts)
  opts.signal?.throwIfAborted()
  // The fonts installed on this computer (spec 49): the picker offers them and the renderer draws them. The plugin
  // reads them in the background, so a design opens at once and the list fills in when they arrive; without them only
  // the bundled Inter family is offered, and the picker says so.
  const fonts = opts.hostFonts ?? { faces: [] }
  if (fonts instanceof Promise) {
    void fonts.then((catalog) => {
      publishHostFonts(catalog)
      installHostFonts(async (path) => (await opts.readHostFont?.(path)) ?? null)
    })
  } else {
    publishHostFonts(fonts)
    installHostFonts(async (path) => (await opts.readHostFont?.(path)) ?? null)
  }
  installFontTool()
  const theme = obsidianTheme()
  fillMissingPageBackgrounds(graph, theme)
  const page = graph.getPages()[0]
  if (!page) throw new Error('This document has no pages.')

  const editor = createEditor({
    graph,
    // showRulers is not in the SDK's default state, but its guide input reads it: without it the
    // rulers are drawn and dragging a guide out of them does nothing.
    state: reactive({ ...createDefaultEditorState(page.id), showRulers: true }),
    // The canvas sits between the sidebar and the Design panel, so measure it, not the host.
    getViewportSize: () => {
      const canvas = el.querySelector<HTMLElement>('.op-canvas') ?? el
      return { width: canvas.clientWidth || 800, height: canvas.clientHeight || 600 }
    },
  })

  cancellableArrange(editor)

  // A design file offers no board tools (sticky, shape, connector) and no Comment (out of scope):
  // restricting the tool state also drops their keys, not just their toolbar buttons.
  editor.setHostRestrictions({ tools: new Set(DESIGN_TOOLS) })
  // The page on screen may have been prepared before the installed fonts arrived, with no font for its CJK text.
  void Promise.resolve(fonts).then(async () => {
    const shown = editor.graph.getNode(editor.state.currentPageId)
    if (shown && (await prepareGraphFonts(editor.graph, shown.childIds)).changed) editor.requestRender()
  }).catch((e: unknown) => console.warn('[openpencil] could not load the fonts of the page', e))

  // On mobile the document is read-only: the core refuses every edit, from menus, shortcuts and API calls alike.
  if (opts.previewOnly) {
    editor.setHostRestrictions(MOBILE_RESTRICTIONS)
    editor.setReadOnly(true)
  }

  const applyTheme = (t: Theme) => {
    editor.state.theme = t
    editor.state.rulerTheme = { ...RULER_THEMES[t] }
  }
  applyTheme(theme)
  const themeObserver = new MutationObserver(() => applyTheme(obsidianTheme()))
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] })

  const canWrite = opts.extension === 'fig' || penWritable
  const active = ref(true)
  const zoomSpeed = ref(opts.initialSettings?.zoomSpeed ?? 1)
  const iconifyImport = ref(opts.initialSettings?.iconifyImport ?? true)
  if (opts.initialSettings) {
    editor.state.snappingPreferences.geometry = opts.initialSettings.snapToGeometry
    editor.state.snappingPreferences.objects = opts.initialSettings.snapToObjects
    editor.state.snappingPreferences.pixelGrid = opts.initialSettings.snapToPixelGrid
  }
  const offHistory = editor.onEditorEvent('history:changed', (change) => {
    if (change !== 'clear') opts.onChange()
  })

  const shellRef = ref<{
    canRunCommand(id: string): boolean
    runCommand(id: string): void
    placeFiles(files: File[], cx?: number, cy?: number): Promise<boolean>
    openCommandPalette(): void
  } | null>(null)

  // provideEditor must sit in a parent of the components that call useEditor(), since Vue's
  // inject() does not see a component's own provides.
  const Root = defineComponent({
    setup() {
      provideEditor(editor)
      if (opts.writeExport) provide(WRITE_EXPORT, opts.writeExport)
      if (opts.showContextMenu) provide(SHOW_CONTEXT_MENU, opts.showContextMenu)
      if (opts.notify) provide(NOTIFY, opts.notify)
      if (opts.resolveDropFiles) provide(RESOLVE_DROP_FILES, opts.resolveDropFiles)
      if (opts.pickImage) provide(PICK_IMAGE, opts.pickImage)
      if (opts.openVariables && !opts.previewOnly) provide(OPEN_VARIABLES, opts.openVariables)
      if (opts.openBatchRename && !opts.previewOnly) provide(OPEN_BATCH_RENAME, opts.openBatchRename)
      return () =>
        h(Shell, {
          ref: shellRef,
          editor,
          active,
          zoomSpeed,
          iconifyImport,
          readOnly: !canWrite,
          previewOnly: Boolean(opts.previewOnly),
          fileName: opts.fileName.replace(/\.[^.]+$/, ''),
          onSave: () => opts.onSaveRequest(),
        })
    },
  })
  const applyAgentEditStyles = (color: string) => {
    const shellEl = el.querySelector('.op-shell') as HTMLElement | null
    if (!shellEl) return
    const vars = buildAgentEditColorVars(color)
    for (const key of AGENT_EDIT_CSS_VARS) {
      const value = vars[key]
      if (value) shellEl.style.setProperty(key, value)
      else shellEl.style.removeProperty(key)
    }
  }
  const app: VueApp = createApp(Root)
  app.mount(el)
  if (opts.initialSettings) {
    setAgentEditAnimationEnabled(opts.initialSettings.agentEditAnimationEnabled)
    applyAgentEditStyles(opts.initialSettings.agentEditHighlightColor)
  }
  registerPresentOpener(editor, () => shellRef.value?.runCommand('app.present'))

  const exportFig = async (documentName?: string) =>
    // CanvasKit is already loaded by the canvas; it draws the file's thumbnail.png.
    exportFigFile(editor.graph, {
      ck: await getCanvasKit(),
      renderer: editor.renderer ?? undefined,
      documentName,
    })

  return {
    editor,
    setActive(next) {
      active.value = next
    },
    applySettings(next) {
      editor.state.snappingPreferences.geometry = next.snapToGeometry
      editor.state.snappingPreferences.objects = next.snapToObjects
      editor.state.snappingPreferences.pixelGrid = next.snapToPixelGrid
      zoomSpeed.value = next.zoomSpeed
      iconifyImport.value = next.iconifyImport
      setAgentEditAnimationEnabled(next.agentEditAnimationEnabled)
      applyAgentEditStyles(next.agentEditHighlightColor)
    },
    canWrite,
    async exportNative(documentName) {
      if (opts.extension === 'fig') return exportFig(documentName)
      if (!penWritable) throw new Error('OpenPencil cannot write .pen files.')
      const result = await penFormat.writeDocument!(editor.graph, { documentName })
      return typeof result.data === 'string' ? new TextEncoder().encode(result.data) : new Uint8Array(result.data)
    },
    exportFig,
    canRunCommand: (id) => shellRef.value?.canRunCommand(id) ?? false,
    runCommand: (id) => shellRef.value?.runCommand(id),
    placeFiles: (files, cx, cy) => shellRef.value?.placeFiles(files, cx, cy) ?? Promise.resolve(false),
    openCommandPalette: () => shellRef.value?.openCommandPalette(),
    destroy() {
      offHistory()
      themeObserver.disconnect()
      unregisterPresentOpener(editor)
      clearReplacedIds(editor)
      app.unmount()
      editor.dispose()
    },
  }
}

/** An empty one-page .fig document, for "New OpenPencil design". */
export interface VariablesDialogOptions {
  /** A document that cannot be changed here (read-only or preview): the form is disabled. */
  readOnly: boolean
  /** Lets the person pick a token .json file from the vault; resolves to null when they cancel. */
  pickTokenFile: () => Promise<{ path: string; text: string } | null>
  /** Writes token files next to the design; resolves to the folder they went to. */
  saveTokenFiles: (files: { path: string; text: string }[]) => Promise<string>
}

/** Mounts the Variables dialog's form into `el` for an open editor. Returns the function that unmounts it. */
export function mountVariablesDialog(el: HTMLElement, editor: Editor, opts: VariablesDialogOptions): () => void {
  const Root = defineComponent({
    setup() {
      provideEditor(editor)
      return () => h(VariablesDialog, { ...opts })
    },
  })
  const app: VueApp = createApp(Root)
  app.mount(el)
  return () => app.unmount()
}

/** Mounts the batch rename dialog (spec 47) for the selected layers `ids` into `el`. Returns the unmount function. */
export function mountBatchRenameDialog(el: HTMLElement, editor: Editor, ids: string[], close: () => void): () => void {
  const Root = defineComponent({
    setup() {
      provideEditor(editor)
      return () => h(BatchRenameDialog, { ids, close })
    },
  })
  const app: VueApp = createApp(Root)
  app.mount(el)
  return () => app.unmount()
}

/** Installs the fonts installed on this computer, for a tool run before any editor mounts (spec 49). */
export function setHostFonts(catalog: HostFontCatalog, readFont: (path: string) => Promise<ArrayBuffer | null>): void {
  publishHostFonts(catalog)
  installHostFonts(readFont)
  installFontTool()
}

export async function createBlankFig(documentName: string): Promise<Uint8Array> {
  return exportFigFile(createDocumentGraph('design', obsidianTheme()), { documentName })
}

export async function createEmptyDesignBytes(extension: DesignExtension, documentName = 'design'): Promise<Uint8Array> {
  if (extension === 'fig') {
    return await createBlankFig(documentName)
  }
  const graph = createDocumentGraph('design', obsidianTheme())
  if (!penFormat.writeDocument) {
    throw new Error('OpenPencil cannot write .pen files.')
  }
  const result = await penFormat.writeDocument(graph, { documentName })
  return typeof result.data === 'string' ? new TextEncoder().encode(result.data) : new Uint8Array(result.data)
}

const CORE_TOOLS_BY_NAME = new Map<string, ToolDef>(ALL_TOOLS.map((tool) => [tool.name, tool]))

export function getCodegenPrompt(): string {
  return CODEGEN_PROMPT
}

const LIVE_FILE_OUTPUT_TOOLS = new Set(['export_svg', 'get_jsx'])

const LIVE_EXPORT_IMAGE_SCHEMA = v.looseObject({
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

const LIVE_EXPORT_PDF_SCHEMA = v.strictObject({
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
  ids: v.optional(v.array(v.string())),
  path: v.optional(v.string()),
  mode: v.optional(v.picklist(['single', 'frames', 'pages']), 'single'),
  page_ids: v.optional(v.array(v.string())),
  overwrite: v.optional(v.boolean(), false),
})

export function registerMcpTools(mcpServer: McpServer, sendRPC: RPCSender): void {
  // The font tool lists this computer's installed fonts, and says so when it cannot (spec 49).
  installFontTool()
  installSpec62ToolPatches()
  // Must run before any tool is registered.
  addErrorCodes(mcpServer)
  addBaseVersion(mcpServer, sendRPC)
  const spec62Server = wrapSpec62ToolRegistration(mcpServer, sendRPC)
  const originalRegisterTool = spec62Server.registerTool.bind(spec62Server)
  const patchedServer = Object.create(spec62Server) as McpServer
  patchedServer.registerTool = ((name: string, config: unknown, cb: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>) => {
    if (name === 'save_document') {
      return (originalRegisterTool as Function)(
        name,
        {
          ...(config && typeof config === 'object' ? (config as Record<string, unknown>) : {}),
          inputSchema: toolStandardJSONSchema(SAVE_DOCUMENT_SCHEMA),
        },
        async (args: Record<string, unknown>) => {
          const res = (await sendRPC({ command: 'save_document', args })) as { ok?: boolean; result?: unknown; error?: string }
          if (res.ok === false) {
            return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
          }
          return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
        },
      )
    }
    if (name === 'update_node') {
      const updateTool = ALL_TOOLS.find((entry) => entry.name === 'update_node')
      if (updateTool) {
        return (originalRegisterTool as Function)(
          name,
          {
            ...(config && typeof config === 'object' ? (config as Record<string, unknown>) : {}),
            inputSchema: buildUpdateNodeStandardSchema(updateTool.input),
          },
          cb,
        )
      }
    }
    if (name === 'export_image') {
      return (originalRegisterTool as Function)(
        name,
        {
          ...(config && typeof config === 'object' ? (config as Record<string, unknown>) : {}),
          inputSchema: toolStandardJSONSchema(LIVE_EXPORT_IMAGE_SCHEMA),
        },
        async (args: Record<string, unknown>) => {
          const unknownField = findUnknownExportImageField(args)
          if (unknownField) {
            return {
              content: [{ type: 'text' as const, text: JSON.stringify(spec69Error('UNKNOWN_FIELD', `Unknown field "${unknownField}" for export_image.`, { field: unknownField })) }],
              isError: true,
            }
          }
          const res = (await sendRPC({ command: 'export_image', args })) as { ok?: boolean; result?: unknown; error?: string }
          if (res.ok === false) {
            return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
          }
          const r = res.result as Record<string, unknown> | undefined
          if (r && r.ok === false && typeof r.code === 'string') {
            return { content: [{ type: 'text' as const, text: JSON.stringify(r) }], isError: true }
          }
          if (r && r.__mcpImage === true && typeof r.data === 'string' && typeof r.mimeType === 'string') {
            return {
              content: [
                { type: 'image' as const, data: r.data, mimeType: r.mimeType },
                { type: 'text' as const, text: JSON.stringify(r.meta ?? {}) },
              ],
            }
          }
          return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
        },
      )
    }
    if (name === 'export_pdf') {
      return (originalRegisterTool as Function)(
        name,
        {
          ...(config && typeof config === 'object' ? (config as Record<string, unknown>) : {}),
          inputSchema: toolStandardJSONSchema(LIVE_EXPORT_PDF_SCHEMA),
        },
        async (args: Record<string, unknown>) => {
          const res = (await sendRPC({ command: 'export_pdf', args })) as { ok?: boolean; result?: unknown; error?: string }
          if (res.ok === false) {
            return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
          }
          const r = res.result as Record<string, unknown> | undefined
          if (r && r.ok === false && typeof r.code === 'string') {
            return { content: [{ type: 'text' as const, text: JSON.stringify(r) }], isError: true }
          }
          return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
        },
      )
    }
    if (!LIVE_FILE_OUTPUT_TOOLS.has(name)) {
      return (originalRegisterTool as Function)(name, config, cb)
    }
    return (originalRegisterTool as Function)(name, config, async (args: Record<string, unknown>, extra: unknown) => {
      if (typeof args?.path === 'string' && args.path.trim().length > 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                error: `Writing "${name}" to path is not available while Obsidian is running. Omit path, or use the stdio MCP server with Obsidian closed.`,
                code: 'PATH_WRITE_UNAVAILABLE',
                path: args.path,
              }),
            },
          ],
          isError: true,
        }
      }
      return await cb(args, extra)
    })
  }) as McpServer['registerTool']

  registerTools(wrapSpec62ToolRegistration(patchedServer, sendRPC), {
    policy: {
      disabledTools: [...ENHANCED_CORE_TOKEN_TOOLS, ...ENHANCED_CORE_COMPONENT_TOOLS],
      allowEval: false,
      scope: 'document',
    },
    sendRPC,
  })

  const callDocTool = async (command: string, args: Record<string, unknown>) => {
    const res = (await sendRPC({ command, args })) as { ok?: boolean; result?: unknown; error?: string }
    if (res.ok === false) {
      return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
    }
    const r = res.result as { __mcpImage?: boolean; data?: string; mimeType?: string; meta?: unknown } | undefined
    if (r && r.__mcpImage === true && typeof r.data === 'string' && typeof r.mimeType === 'string') {
      return {
        content: [
          { type: 'image' as const, data: r.data, mimeType: r.mimeType },
          { type: 'text' as const, text: JSON.stringify(r.meta ?? {}) },
        ],
      }
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
  }

  // Spec 70 R3: the batch export tools stdio registers, with the same schemas, over the live server.
  for (const [name, tool] of Object.entries(BATCH_TOOLS)) {
    mcpServer.registerTool(
      name,
      { description: tool.description, inputSchema: toolStandardJSONSchema(tool.schema) },
      async (args: unknown) => {
        const res = await callDocTool(name, args as Record<string, unknown>)
        const out = JSON.parse(res.isError ? '{}' : (res.content[0] as { text: string }).text) as Record<string, unknown>
        return typeof out.error === 'string' && typeof out.code === 'string' ? { ...res, isError: true } : res
      },
    )
  }

  mcpServer.registerTool(
    'open_document',
    {
      description: 'Open a .fig or .pen design file in an Obsidian tab.',
      inputSchema: toolStandardJSONSchema(v.strictObject({ path: v.string() })),
    },
    (args) => callDocTool('open_document', args as Record<string, unknown>),
  )

  mcpServer.registerTool(
    'create_document',
    {
      description: 'Create a new .fig or .pen design file in the Obsidian vault and open it.',
      inputSchema: toolStandardJSONSchema(v.strictObject({ path: v.string() })),
    },
    (args) => callDocTool('create_document', args as Record<string, unknown>),
  )

  mcpServer.registerTool(
    'list_recent_documents',
    {
      description: 'List recently opened .fig and .pen design files in the Obsidian vault.',
      inputSchema: toolStandardJSONSchema(LIST_RECENT_DOCUMENTS_SCHEMA),
    },
    (args) => callDocTool('list_recent_documents', args as Record<string, unknown>),
  )

  const callTextDocTool = async (command: string, args: Record<string, unknown>) => {
    const res = (await sendRPC({ command, args })) as { ok?: boolean; result?: unknown; error?: string }
    if (res.ok === false) {
      return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
  }

  registerPrototypeMcpTools(mcpServer, callDocTool)
  registerTransactionMcpTools(mcpServer, callTextDocTool)
  registerTokensMcpTools(mcpServer, callTextDocTool)
  registerComponentMcpTools(mcpServer, callTextDocTool)
  registerSpec62McpTools(mcpServer, callTextDocTool)
}

export async function parseDesignCounts(
  data: Uint8Array,
  extension: DesignExtension,
): Promise<{ nodeCount: number; pageCount: number }> {
  let graph
  if (extension === 'fig') {
    graph = await parseFigFile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  } else {
    if (!penFormat.readDocument) throw new Error('OpenPencil cannot read .pen files.')
    graph = (await penFormat.readDocument({ data })).graph
  }
  const pages = graph.getPages()
  let nodeCount = 0
  for (const page of pages) {
    const stack = [...graph.getChildren(page.id).map((n) => n.id)]
    while (stack.length > 0) {
      const id = stack.pop()!
      nodeCount += 1
      const node = graph.getNode(id)
      if (node) stack.push(...node.childIds)
    }
  }
  return { nodeCount, pageCount: pages.length }
}

export type ExportFileWriter = (
  relPath: string,
  bytes: Uint8Array,
  options: { format: 'png' | 'jpg' | 'webp' | 'svg' | 'pdf'; overwrite?: boolean },
) => Promise<{ ok: true; path: string; bytes: number } | { ok: false; code: string; error: string; message: string; details?: Record<string, unknown> }>

export interface EditorToolContext extends PrototypeMcpContext, ComponentMcpContext {
  writeExportFile?: ExportFileWriter
  /** The desktop file system for `export_frames` and `verify_screens`; absent where the plugin cannot write. */
  batchIo?: () => Promise<BatchIo | undefined>
}

/** `export_frames` and `verify_screens` over an already loaded document. A refusal comes back as `{ error, code }`. */
async function runBatchCommand(
  command: BatchToolName,
  args: Record<string, unknown>,
  loadDocument: BatchEnv['loadDocument'],
  batchIo: EditorToolContext['batchIo'],
): Promise<unknown> {
  const io = await batchIo?.()
  if (!io) return spec69Error('PATH_WRITE_UNAVAILABLE', 'Live plugin export_write handler is unavailable.')
  try {
    return await BATCH_TOOLS[command].run({ io, loadDocument, checkGlyphsFn: (graph, ids) => checkGlyphs(graph as SceneGraph, ids) }, args)
  } catch (err) {
    if (err instanceof ExportError) return err.toPayload()
    throw err
  }
}

const MIME_BY_EXPORT_FORMAT: Readonly<Record<'PNG' | 'JPG' | 'WEBP', string>> = {
  PNG: 'image/png',
  JPG: 'image/jpeg',
  WEBP: 'image/webp',
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function readPngSizeBrowser(bytes: Uint8Array): { w: number; h: number } | null {
  if (bytes.length < 24) return null
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { w: dv.getUint32(16, false), h: dv.getUint32(20, false) }
}

async function runLiveExportImage(
  graph: SceneGraph,
  figma: FigmaAPI,
  args: Record<string, unknown>,
  writeExportFile?: ExportFileWriter,
): Promise<unknown> {
  const unknownField = findUnknownExportImageField(args)
  if (unknownField) {
    return spec69Error('UNKNOWN_FIELD', `Unknown field "${unknownField}" for export_image.`, { field: unknownField })
  }
  const glyphPolicy = validateOnMissingGlyph(args.on_missing_glyph)
  if (!('value' in glyphPolicy)) return glyphPolicy

  const normalizedFmt = normalizeSpec69Format(args.format ?? 'PNG')
  if (!normalizedFmt || normalizedFmt === 'pdf') {
    return spec69Error('INVALID_VALUE', `Unsupported image format: ${JSON.stringify(args.format)}`)
  }
  const format = normalizedFmt.toUpperCase() as 'PNG' | 'JPG' | 'WEBP'
  const targetPath = typeof args.path === 'string' && args.path.length > 0 ? args.path : null
  const overwrite = args.overwrite === true

  if (targetPath !== null) {
    const syntax = validateVaultRelativePathSyntax(targetPath, normalizedFmt)
    if (!('segments' in syntax)) return syntax
    if (!writeExportFile) {
      return spec69Error('PATH_WRITE_UNAVAILABLE', 'Live plugin export_write handler is unavailable.')
    }
  }

  const requestedIds = Array.isArray(args.ids) && args.ids.length > 0 ? args.ids.map(String) : null
  const ids = requestedIds ?? figma.currentPage.children.map((n) => n.id)
  const missing = ids.find((id) => !figma.getNodeById(id))
  if (missing) return spec69Error('NODE_NOT_FOUND', `Node "${missing}" not found.`, { id: missing })
  const nodes = ids.map((id) => figma.getNodeById(id)).filter((n): n is NonNullable<typeof n> => n !== null)
  if (!nodes.some((n) => n.visible)) {
    return spec69Error('NOTHING_TO_EXPORT', 'No visible content to export.')
  }

  const size = renderedSize(graph, ids)
  if (!size) {
    return spec69Error('NOTHING_TO_EXPORT', 'No visible content to export.')
  }
  const scaleResult = computeSpec69Scale(size.width, size.height, args.scale, args.maxEdge, args.scale_policy)
  if (!('actualScale' in scaleResult)) return scaleResult

  const glyphResult = await checkGlyphs(graph, ids)
  if (glyphPolicy.value === 'error' && glyphResult.missing.length > 0) {
    return {
      ok: false,
      code: 'MISSING_GLYPH',
      error: `Missing ${glyphResult.missing.length} glyph(s) in export scope.`,
      missing: glyphResult.missing,
    }
  }
  const warnings = missingGlyphsToExportWarnings(glyphResult)

  if (!figma.exportImage) {
    return spec69Error('NOTHING_TO_EXPORT', 'Image export is not available in this environment.')
  }
  const bytes = await figma.exportImage(ids, { scale: scaleResult.actualScale, format })
  if (!bytes || bytes.length === 0) {
    return spec69Error('NOTHING_TO_EXPORT', 'The renderer returned no image for these nodes.')
  }

  const pngSize = format === 'PNG' ? readPngSizeBrowser(bytes) : null
  const outputSize = pngSize ?? scaleResult.outputSize
  const meta = {
    scaled: scaleResult.scaled,
    actualScale: scaleResult.actualScale,
    originalSize: scaleResult.originalSize,
    outputSize,
    warnings,
  }

  if (targetPath !== null && writeExportFile) {
    const written = await writeExportFile(targetPath, bytes, { format: normalizedFmt, overwrite })
    if (!('bytes' in written)) return written
    return {
      ok: true,
      path: written.path,
      bytes: written.bytes,
      format: normalizedFmt,
      ...meta,
    }
  }

  return {
    __mcpImage: true,
    data: uint8ToBase64(bytes),
    mimeType: MIME_BY_EXPORT_FORMAT[format],
    meta: {
      ok: true,
      mimeType: MIME_BY_EXPORT_FORMAT[format],
      format: normalizedFmt,
      bytes: bytes.byteLength,
      ...meta,
    },
  }
}

async function runLiveExportPdf(
  figma: FigmaAPI,
  pdfTool: ToolDef,
  args: Record<string, unknown>,
  writeExportFile?: ExportFileWriter,
): Promise<unknown> {
  const targetPath = typeof args.path === 'string' && args.path.length > 0 ? args.path : null
  const overwrite = args.overwrite === true
  if (targetPath !== null) {
    const syntax = validateVaultRelativePathSyntax(targetPath, 'pdf')
    if (!('segments' in syntax)) return syntax
    if (!writeExportFile) {
      return spec69Error('PATH_WRITE_UNAVAILABLE', 'Live plugin export_write handler is unavailable.')
    }
  }
  const coreArgs: Record<string, unknown> = {}
  if (args.ids !== undefined) coreArgs.ids = args.ids
  if (args.mode !== undefined) coreArgs.mode = args.mode
  if (args.page_ids !== undefined) coreArgs.page_ids = args.page_ids
  await pdfTool.loadFonts(figma, coreArgs)
  const result = (await pdfTool.execute(figma, coreArgs)) as Record<string, unknown>
  if (typeof result.error === 'string' && result.error) {
    const code = result.error === 'No visible nodes to export' ? 'NOTHING_TO_EXPORT' : 'EXPORT_FAILED'
    return spec69Error(code, result.error)
  }
  const rawBytesLength =
    typeof result.byteLength === 'number' && Number.isFinite(result.byteLength)
      ? result.byteLength
      : typeof result.base64 === 'string'
        ? Math.floor((result.base64.length * 3) / 4)
        : 0
  if (targetPath !== null && writeExportFile) {
    const pdfBytes = base64ToUint8(typeof result.base64 === 'string' ? result.base64 : '')
    const written = await writeExportFile(targetPath, pdfBytes, { format: 'pdf', overwrite })
    if (!('bytes' in written)) return written
    return {
      ok: true,
      path: written.path,
      bytes: written.bytes,
      byteLength: written.bytes,
      mimeType: 'application/pdf',
      pageCount: result.pageCount,
      pages: result.pages,
    }
  }
  const limitErr = checkPdfInlineLimit(rawBytesLength)
  if (limitErr) return limitErr
  return result
}

export async function executeEditorTool(
  editor: Editor,
  command: string,
  args: Record<string, unknown>,
  ctx?: EditorToolContext,
): Promise<{ output: unknown; mutates: boolean }> {
  if (isPrototypeMcpCommand(command)) {
    const res = await executePrototypeMcpCommand(editor, command, args, ctx)
    if (res.mutates) {
      const nodeIds = collectMcpNodeIds(args, res.output).filter((id) => Boolean(editor.graph.getNode(id)))
      if (nodeIds.length > 0) {
        notifyAgentEdit({ documentId: editor, pageId: editor.state.currentPageId, nodeIds })
      }
    }
    return res
  }
  // Reuse the same per-editor FIFO queue as prototype_* tools (Spec 57 R2.3) so concurrent calls on one document never interleave.
  return await enqueueEditorOp(editor, async () => {
    // Spec 66 R2: Single shared selection state per open document session.
    if (command === 'set_selection') {
      const validated = validateSelectionIds(editor.graph, editor.state.currentPageId, args.ids)
      if (!validated.ok) {
        return {
          output: {
            ok: false,
            code: validated.code,
            field: validated.field,
            reason: validated.reason,
            error: validated.error,
          },
          mutates: false,
        }
      }
      if (validated.ids.length === 0) {
        editor.clearSelection()
      } else {
        editor.select(validated.ids)
      }
      editor.requestRender()
      return { output: selectionResponse([...editor.state.selectedIds]), mutates: false }
    }
    if (command === 'get_selection') {
      return { output: selectionResponse([...editor.state.selectedIds]), mutates: false }
    }
    if (isBatchCommand(command)) {
      const loadDocument = async () => {
        const figma = new FigmaAPI(editor.graph)
        applyTargetPage(editor.graph, figma, {}, { fallbackCurrentPageId: editor.state.currentPageId })
        return { graph: editor.graph, figma }
      }
      return { output: await runBatchCommand(command, args, loadDocument, ctx?.batchIo), mutates: false }
    }
    if (command === 'switch_page') {
      const target = resolveSwitchPageTarget(editor.graph, args, ctx?.documentPath)
      const changed = editor.state.currentPageId !== target.id
      if (changed) {
        await editor.switchPage(target.id)
      }
      // The editor drops a switch that another one superseded: success only means the page is really on screen.
      if (editor.state.currentPageId !== target.id) {
        throw mcpError('EDITOR_BUSY', `page "${target.name}" did not become active`)
      }
      editor.clearSelection()
      editor.requestRender()
      return { output: { page: target.name, id: target.id, changed }, mutates: false }
    }

    if (isTokensMcpCommand(command)) {
      const figma = new FigmaAPI(editor.graph)
      const explicitPageId = applyTargetPage(editor.graph, figma, args, {
        documentId: ctx?.documentPath,
        fallbackCurrentPageId: editor.state.currentPageId,
      })
      const tokenCtx = {
        readOnly: ctx?.readOnly,
        mobile: ctx?.mobile,
        selectedIds: [...editor.state.selectedIds],
        pageId: explicitPageId ?? editor.state.currentPageId,
        headless: false,
      }
      const mutates = isTokensMutatingCommand(command) && !isTokensDryRun(command, args)
      if (!mutates) {
        const output = await executeTokensTool(editor.graph, figma, command, args, tokenCtx)
        return { output, mutates: false }
      }
      const output = await editor.recordEditAsync({ label: `MCP: ${command}` }, async () =>
        executeTokensTool(editor.graph, figma, command, args, tokenCtx),
      )
      const failed =
        output !== null &&
        typeof output === 'object' &&
        (('ok' in output && (output as { ok?: unknown }).ok === false) ||
          ('error' in output && typeof (output as { error: unknown }).error === 'string'))
      const changed = !failed && !isTokensNoOp(command, output)
      if (changed) {
        editor.requestRender()
        const nodeIds = collectMcpNodeIds(args, output)
        if (nodeIds.length > 0) {
          notifyAgentEdit({ documentId: editor, pageId: editor.state.currentPageId, nodeIds })
        }
      }
      return { output, mutates: changed }
    }
    if (isComponentMcpCommand(command)) {
      const figma = new FigmaAPI(editor.graph)
      const componentCtx: ComponentMcpContext = {
        ...ctx,
        docKey: ctx?.docKey ?? editor,
        documentName: ctx?.documentName ?? ctx?.documentPath?.split('/').pop()?.replace(/\.[^.]+$/, ''),
      }
      const probe = await editor.recordEditAsync({ label: `MCP: ${command}` }, async () =>
        executeComponentMcpCommand(editor.graph, figma, command, args, componentCtx),
      )
      if (probe.handled) {
        if (probe.mutates) {
          editor.requestRender()
          const nodeIds = collectMcpNodeIds(args, probe.output)
          if (nodeIds.length > 0) {
            notifyAgentEdit({ documentId: editor, pageId: editor.state.currentPageId, nodeIds })
          }
        }
        return { output: probe.output, mutates: probe.mutates }
      }
    }
    if (isSpec62McpCommand(command) || isUnifiedPrimaryCommand(command)) {
      const figma = new FigmaAPI(editor.graph)
      applyTargetPage(editor.graph, figma, args, {
        documentId: ctx?.documentPath,
        fallbackCurrentPageId: editor.state.currentPageId,
      })
      wireExportImage(figma, editor.graph)
      const mutates = isSpec62MutatingCommand(command)
      if (!mutates) {
        const output = await executeSpec62Command(figma, command, args, {
          readOnlyPlatform: ctx?.mobile,
          graph: editor.graph,
          pageId: editor.state.currentPageId,
        })
        if (output && typeof output === 'object' && 'code' in output && (output as { code?: unknown }).code === 'NODE_NOT_FOUND') {
          const hit = findReplacedIdInArgs(ctx?.docKey ?? editor, args)
          if (hit) {
            return {
              output: {
                code: 'NODE_ID_REPLACED',
                error: `NODE_ID_REPLACED: Node "${hit.oldId}" was replaced by "${hit.newId}".`,
                oldId: hit.oldId,
                newId: hit.newId,
              },
              mutates: false,
            }
          }
        }
        return { output, mutates: false }
      }
      const output = await editor.recordEditAsync({ label: `MCP: ${command}` }, () =>
        executeSpec62Command(figma, command, args, { readOnlyPlatform: ctx?.mobile }),
      )
      editor.requestRender()
      const nodeIds = collectMcpNodeIds(args, output)
      if (nodeIds.length > 0) {
        notifyAgentEdit({ documentId: editor, pageId: editor.state.currentPageId, nodeIds })
      }
      return { output, mutates: true }
    }

    const tool = CORE_TOOLS_BY_NAME.get(command)
    if (!tool) throw mcpError('INVALID_ARGUMENT', `Unknown MCP tool: ${command}`)

    const figma = new FigmaAPI(editor.graph)
    applyTargetPage(editor.graph, figma, args, {
      documentId: ctx?.documentPath,
      fallbackCurrentPageId: editor.state.currentPageId,
    })
    wireExportImage(figma, editor.graph)
    if (command === 'export_image') {
      return { output: await runLiveExportImage(editor.graph, figma, args, ctx?.writeExportFile), mutates: false }
    }
    if (command === 'export_pdf') {
      return { output: await runLiveExportPdf(figma, tool, args, ctx?.writeExportFile), mutates: false }
    }
    const toolArgs = coreToolArgs(tool, args)
    await tool.loadFonts(figma, toolArgs)

    const replacedCheck = (res: unknown): unknown => {
      const docKey = ctx?.docKey ?? editor
      const isNotFound =
        res === null ||
        (res !== null &&
          typeof res === 'object' &&
          'error' in res &&
          typeof (res as { error?: unknown }).error === 'string' &&
          /not found/i.test((res as { error: string }).error))
      if (!isNotFound) return res
      const hit = findReplacedIdInArgs(docKey, args)
      if (!hit) return res
      return {
        code: 'NODE_ID_REPLACED',
        error: `NODE_ID_REPLACED: Node "${hit.oldId}" was replaced by "${hit.newId}".`,
        oldId: hit.oldId,
        newId: hit.newId,
      }
    }

    if (!tool.mutates) {
      return { output: replacedCheck(await tool.execute(figma, toolArgs)), mutates: false }
    }

    const pageIds = editor.graph.getPages().map((p) => p.id)
    const beforeIds = new Set<string>()
    for (const pageId of pageIds) {
      const stack = [...editor.graph.getChildren(pageId).map((n) => n.id)]
      while (stack.length > 0) {
        const id = stack.pop()!
        beforeIds.add(id)
        const node = editor.graph.getNode(id)
        if (node) stack.push(...node.childIds)
      }
    }
    const versionBefore = editor.state.sceneVersion
    try {
      const output = await editor.recordEditAsync({ label: `MCP: ${tool.name}` }, async () => {
        const res = await tool.execute(figma, toolArgs)
        const deletedIds = new Set<string>()
        for (const id of beforeIds) {
          if (!editor.graph.getNode(id)) deletedIds.add(id)
        }
        if (deletedIds.size > 0) {
          for (const pageId of pageIds) {
            if (editor.graph.getNode(pageId)) removeWiresTo(editor.graph, pageId, deletedIds)
          }
        }
        return replacedCheck(res)
      })
      editor.requestRender()
      const nodeIds = collectMcpNodeIds(args, output)
      if (nodeIds.length > 0) {
        notifyAgentEdit({ documentId: editor, pageId: editor.state.currentPageId, nodeIds })
      }
      return { output, mutates: true }
    } catch (err) {
      // If a write mutated the document before throwing, still pulse the touched node IDs (spec 56).
      if (editor.state.sceneVersion !== versionBefore) {
        const nodeIds = collectMcpNodeIds(args, null)
        if (nodeIds.length > 0) {
          notifyAgentEdit({ documentId: editor, pageId: editor.state.currentPageId, nodeIds })
        }
      }
      throw err
    }
  })
}

export async function executeHeadlessTool(
  data: Uint8Array,
  extension: DesignExtension,
  command: string,
  args: Record<string, unknown>,
  ctx?: ComponentMcpContext & Pick<EditorToolContext, 'writeExportFile' | 'batchIo'>,
): Promise<{ output: unknown; updatedBytes?: Uint8Array }> {
  const isTokenTool = isTokensMcpCommand(command)
  const isComponentTool = isComponentMcpCommand(command)
  const isSpec62 = isSpec62McpCommand(command) || isUnifiedPrimaryCommand(command)
  const tool = isTokenTool || isComponentTool || isSpec62 ? undefined : CORE_TOOLS_BY_NAME.get(command)
  const isBatch = isBatchCommand(command)
  if (!isTokenTool && !isComponentTool && !isSpec62 && !isBatch && !tool) throw new Error(`Unknown MCP tool: ${command}`)
  installFontTool()
  installSpec62ToolPatches()
  let graph
  if (extension === 'fig') {
    graph = await parseFigFile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  } else {
    if (!penFormat.readDocument) throw new Error('OpenPencil cannot read .pen files.')
    graph = (await penFormat.readDocument({ data })).graph
  }
  const figma = new FigmaAPI(graph)
  wireExportImage(figma, graph)
  if (isBatchCommand(command)) {
    return { output: await runBatchCommand(command, args, async () => ({ graph, figma }), ctx?.batchIo) }
  }
  const currentPage = graph.getPages()[0]
  const beforeCount = currentPage ? currentPage.childIds.length : 0
  if (isTokenTool) {
    const explicitPageId = applyTargetPage(graph, figma, args, {
      documentId: ctx?.documentName,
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
    if (extension === 'fig') {
      return { output, updatedBytes: await exportFigFile(graph, { documentName: 'design' }) }
    }
    if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
    const written = await penFormat.writeDocument(graph, { documentName: 'design' })
    const updatedBytes =
      typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
    return { output, updatedBytes }
  }
  if (isComponentTool) {
    const res = await executeComponentMcpCommand(graph, figma, command, args, {
      ...ctx,
      docKey: ctx?.docKey ?? graph,
    })
    if (res.handled) {
      if (!res.mutates) return { output: res.output }
      if (extension === 'fig') {
        return { output: res.output, updatedBytes: await exportFigFile(graph, { documentName: ctx?.documentName ?? 'design' }) }
      }
      if (!penFormat.writeDocument) throw new Error('OpenPencil cannot write .pen files.')
      const written = await penFormat.writeDocument(graph, { documentName: ctx?.documentName ?? 'design' })
      const updatedBytes =
        typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
      return { output: res.output, updatedBytes }
    }
  }
  let output: unknown
  let mutates = false
  if (isSpec62) {
    applyTargetPage(graph, figma, args, { documentId: ctx?.documentName })
    const rawOut = await executeSpec62Command(figma, command, args, { graph })
    const docKey = ctx?.docKey ?? graph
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
    // A file read from disk has no page on screen to switch (Spec 65 decision 9).
    throw mcpError('DOC_NOT_OPEN', `"${ctx?.documentPath}" must be open in an OpenPencil tab to run "switch_page"`, {
      document_id: ctx?.documentPath ?? null,
      hint: 'Open the document in Obsidian, or call open_document first.',
    })
  } else if (command === 'export_image') {
    applyTargetPage(graph, figma, args, { documentId: ctx?.documentName })
    output = await runLiveExportImage(graph, figma, args, ctx?.writeExportFile)
    mutates = false
  } else if (command === 'export_pdf' && tool) {
    applyTargetPage(graph, figma, args, { documentId: ctx?.documentName })
    output = await runLiveExportPdf(figma, tool, args, ctx?.writeExportFile)
    mutates = false
  } else {
    const resolvedTool = tool ?? CORE_TOOLS_BY_NAME.get(command)
    if (!resolvedTool) throw new Error(`Unknown MCP tool: ${command}`)
    applyTargetPage(graph, figma, args, { documentId: ctx?.documentName })
    const toolArgs = coreToolArgs(resolvedTool, args)
    await resolvedTool.loadFonts(figma, toolArgs)
    const rawOut = await resolvedTool.execute(figma, toolArgs)
    const docKey = ctx?.docKey ?? graph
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
  if (!mutates) {
    return { output }
  }
  const afterCount = currentPage ? currentPage.childIds.length : 0
  if (beforeCount > 0 && afterCount === 0 && !command.includes('delete')) {
    throw new Error(`Refusing to overwrite non-empty page with empty page from ${command}`)
  }
  if (extension === 'fig') {
    return { output, updatedBytes: await exportFigFile(graph, { documentName: 'design' }) }
  }
  if (!penFormat.writeDocument) {
    throw new Error('OpenPencil cannot write .pen files.')
  }
  const written = await penFormat.writeDocument(graph, { documentName: 'design' })
  const updatedBytes =
    typeof written.data === 'string' ? new TextEncoder().encode(written.data) : new Uint8Array(written.data)
  return { output, updatedBytes }
}
