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
import { wireExportImage } from '../stdio/export-image.ts'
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
import { installHostFonts } from '../host-font-install.ts'
import { installHostFonts as publishHostFonts, type HostFontCatalog } from '../host-fonts.ts'
import { installFontTool } from '../font-tool.ts'
import {
  installSpec62ToolPatches,
  isSpec62McpCommand,
  isSpec62MutatingCommand,
  isUnifiedPrimaryCommand,
  executeSpec62Command,
  registerSpec62McpTools,
} from '../stdio/spec62/index.ts'
import { LIST_RECENT_DOCUMENTS_SCHEMA, SAVE_DOCUMENT_SCHEMA, wrapSpec62ToolRegistration } from '../stdio/spec62/patch.ts'
import { applyTargetPage, normalizeGetPageTreeArgs, resolveSwitchPageTarget } from '../mcp/page-target.ts'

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
    // parseFigFile tries a Web Worker first and falls back to the main thread on its own,
    // which is what happens inside Obsidian. populate: 'all' reads every page up front, so the
    // document does not depend on that worker later.
    const buffer = opts.data.buffer.slice(
      opts.data.byteOffset,
      opts.data.byteOffset + opts.data.byteLength,
    ) as ArrayBuffer
    return parseFigFile(buffer, { populate: 'all' })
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

  // A design file offers no board tools (sticky, shape, connector) and no Comment (out of scope):
  // restricting the tool state also drops their keys, not just their toolbar buttons.
  editor.setHostRestrictions({ tools: new Set(DESIGN_TOOLS) })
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

const LIVE_FILE_OUTPUT_TOOLS = new Set(['export_svg', 'get_jsx', 'export_image', 'export_pdf'])

export function registerMcpTools(mcpServer: McpServer, sendRPC: RPCSender): void {
  // The font tool lists this computer's installed fonts, and says so when it cannot (spec 49).
  installFontTool()
  installSpec62ToolPatches()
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
                error: `Writing "${name}" to path is not available on the live HTTP endpoint. Use the stdio MCP server or omit path.`,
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

export interface EditorToolContext extends PrototypeMcpContext, ComponentMcpContext {}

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
    if (command === 'switch_page') {
      const pageRef = typeof args.page === 'string' ? args.page : ''
      const pages = editor.graph.getPages()
      const target = pages.find((p) => p.name === pageRef) ?? pages.find((p) => p.id === pageRef)
      if (!target) {
        return { output: { error: `Page "${pageRef}" not found` }, mutates: false }
      }
      await editor.switchPage(target.id)
      editor.clearSelection()
      editor.requestRender()
      return { output: { page: target.name, id: target.id }, mutates: false }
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
      if (!failed) {
        editor.requestRender()
        const nodeIds = collectMcpNodeIds(args, output)
        if (nodeIds.length > 0) {
          notifyAgentEdit({ documentId: editor, pageId: editor.state.currentPageId, nodeIds })
        }
      }
      return { output, mutates: !failed }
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
    if (command === 'switch_page') {
      const target = resolveSwitchPageTarget(editor.graph, args, ctx?.documentPath)
      const changed = editor.state.currentPageId !== target.id
      if (changed) {
        editor.switchPage(target.id)
        editor.requestRender()
      }
      return { output: { page: target.name, id: target.id, changed }, mutates: false }
    }

    const tool = CORE_TOOLS_BY_NAME.get(command)
    if (!tool) throw mcpError('INVALID_ARGUMENT', `Unknown MCP tool: ${command}`)

    const figma = new FigmaAPI(editor.graph)
    applyTargetPage(editor.graph, figma, args, {
      documentId: ctx?.documentPath,
      fallbackCurrentPageId: editor.state.currentPageId,
    })
    wireExportImage(figma, editor.graph)
    const toolArgs = command === 'get_page_tree' ? normalizeGetPageTreeArgs(args) : args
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
  ctx?: ComponentMcpContext,
): Promise<{ output: unknown; updatedBytes?: Uint8Array }> {
  const isTokenTool = isTokensMcpCommand(command)
  const isComponentTool = isComponentMcpCommand(command)
  const isSpec62 = isSpec62McpCommand(command) || isUnifiedPrimaryCommand(command)
  const tool = isTokenTool || isComponentTool || isSpec62 ? undefined : CORE_TOOLS_BY_NAME.get(command)
  if (!isTokenTool && !isComponentTool && !isSpec62 && !tool) throw new Error(`Unknown MCP tool: ${command}`)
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
    if (failed || !isTokensMutatingCommand(command) || isTokensDryRun(command, args)) {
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
    const rawOut = await executeSpec62Command(figma, command, args)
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
    const target = resolveSwitchPageTarget(graph, args, ctx?.documentName)
    const changed = figma.currentPage.id !== target.id
    if (changed) {
      const proxy = figma.getNodeById(target.id)
      if (proxy) await figma.setCurrentPageAsync(proxy)
    }
    output = { page: target.name, id: target.id, changed }
    mutates = false
  } else {
    const resolvedTool = tool ?? CORE_TOOLS_BY_NAME.get(command)
    if (!resolvedTool) throw new Error(`Unknown MCP tool: ${command}`)
    applyTargetPage(graph, figma, args, { documentId: ctx?.documentName })
    const toolArgs = command === 'get_page_tree' ? normalizeGetPageTreeArgs(args) : args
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
