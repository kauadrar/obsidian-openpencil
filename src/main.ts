// The Obsidian side: registers a view for .fig/.pen files and loads the ES-module editor bundle
// (editor/editor.js) on first use, unpacking it from main.js into the plugin folder if needed.
import type { BatchIo } from './export/batch'
import {
  App,
  FileView,
  FuzzySuggestModal,
  Menu,
  Modal,
  MenuItem,
  Notice,
  Platform,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  normalizePath,
  type WorkspaceLeaf,
} from 'obsidian'
import type * as EditorModule from './editor/index'
import { PLUGIN_COMMANDS } from './commands'
import { createDesignEmbedExtension, DesignEmbedManager, processDesignEmbeds } from './embeds'
import { DEFAULT_SETTINGS, sanitizeSettings, type OpenPencilSettings } from './settings'
import { ensureEditorUnpacked, ensureStdioUnpacked } from './unpack'
import { EditorLoadError, editorFailureText } from './editor-failure'
import { isBlockedOnMobile } from './editor/mobile-policy'
import { loadEditorBlobs, type LoadedEditor } from './android/blob-loader'
import { readEditorFiles } from './android/editor-files'
import { withTimeout } from './timeout'
import { buildClientConfig } from './mcp/client-config'
import { loadTab } from './mcp/deferred-tab'
import { toVaultPath } from './mcp/vault-path'
import { createMcpRpcSender, type McpDocumentSummary, type McpHost, type McpRecentFile, type UndoRedoResult } from './mcp/adapter'
import { mcpError } from './mcp/errors'
import { buildSaveProof } from './mcp/save-proof'
import { TransactionManager } from './mcp/transaction'
import { DocumentVersions } from './mcp/versions'
import type { McpServerController, McpServerStatus } from './mcp/server'
import type { HostFontCatalog } from './host-fonts'

export const VIEW_TYPE = 'openpencil-design'
const EXTENSIONS = ['fig', 'pen'] as const
const MOUNT_TIMEOUT_MS = 20000
const MCP_MOUNT_WAIT_MS = 5000
const AUTOSAVE_MS = 1500

export default class OpenPencilPlugin extends Plugin {
  private editorModule: Promise<typeof EditorModule> | null = null
  /** Android only: the editor's chunks as blob URLs, revoked on unload. */
  private editorBlobs: LoadedEditor | null = null
  private embedManager: DesignEmbedManager | null = null
  private mcpServer: McpServerController | null = null
  readonly versions = new DocumentVersions()
  readonly transactions = new TransactionManager({
    onAutoExpire: (record) => {
      const leaf = this.app.workspace
        .getLeavesOfType(VIEW_TYPE)
        .find((l) => l.view instanceof DesignView && l.view.file?.path === record.documentPath)
      const view = leaf?.view instanceof DesignView ? leaf.view : undefined
      if (view) {
        view.setTransactionHeld(false)
        for (let i = 0; i < record.steps; i++) {
          if (view.canRunCommand('edit.undo')) view.runCommand('edit.undo')
        }
      }
    },
  })
  settings: OpenPencilSettings = { ...DEFAULT_SETTINGS }

  async onload() {
    this.settings = sanitizeSettings(await this.loadData())
    this.addSettingTab(new OpenPencilSettingTab(this.app, this))

    this.embedManager = new DesignEmbedManager(this.app)
    this.registerMarkdownPostProcessor((el, ctx) => processDesignEmbeds(this.app, this.embedManager!, el, ctx))
    this.registerEditorExtension(createDesignEmbedExtension(this.app, this.embedManager))
    this.registerEvent(this.app.vault.on('modify', (file) => this.embedManager?.refreshPath(file.path)))
    this.registerEvent(this.app.vault.on('delete', (file) => this.embedManager?.refreshPath(file.path)))
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.embedManager?.refreshPath(oldPath)
      this.embedManager?.refreshPath(file.path)
    }))

    this.registerView(VIEW_TYPE, (leaf) => new DesignView(leaf, this))
    this.registerExtensions([...EXTENSIONS], VIEW_TYPE)

    // Mobile is read-only (spec 25), so creating a design is not offered there.
    if (!Platform.isMobile) this.addRibbonIcon('pen-tool', 'New OpenPencil design', () => this.createDesign())
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (!(file instanceof TFolder) || Platform.isMobile) return
        menu.addItem((item) =>
          item
            .setTitle('New design')
            .setIcon('pen-tool')
            .onClick(() => void this.createDesign(file)),
        )
      }),
    )
    this.addCommand({
      id: 'new-design',
      name: 'New design',
      checkCallback: (checking) => {
        if (Platform.isMobile && isBlockedOnMobile('new-design')) return false
        if (!checking) void this.createDesign()
        return true
      },
    })
    this.addCommand({
      id: 'save-as-fig',
      name: 'Save as .fig',
      checkCallback: (checking) => {
        if (Platform.isMobile && isBlockedOnMobile('save-as-fig')) return false
        const view = this.app.workspace.getActiveViewOfType(DesignView)
        if (!view?.file) return false
        if (!checking) void view.saveAsFig()
        return true
      },
    })
    this.addCommand({
      id: 'variables-open',
      name: 'Open variables',
      checkCallback: (checking) => {
        // Variables are edited on desktop only; mobile is preview-only (spec 25).
        if (Platform.isMobile) return false
        const view = this.app.workspace.getActiveViewOfType(DesignView)
        if (!view) return false
        if (!checking) void view.openVariablesDialog()
        return true
      },
    })
    this.addCommand({
      id: 'rename-layers',
      name: 'Rename layers',
      checkCallback: (checking) => {
        // Renaming edits the design; mobile is read-only (spec 25).
        if (Platform.isMobile) return false
        const view = this.app.workspace.getActiveViewOfType(DesignView)
        if (!view?.canRenameLayers()) return false
        if (!checking) void view.openBatchRename()
        return true
      },
    })
    for (const cmd of PLUGIN_COMMANDS) {
      this.addCommand({
        id: cmd.id,
        name: cmd.name,
        checkCallback: (checking) => {
          // Mobile is read-only: every command but saving is blocked there (spec 25).
          if (Platform.isMobile && isBlockedOnMobile(cmd.id)) return false
          const view = this.app.workspace.getActiveViewOfType(DesignView)
          if (!view?.isFigActive()) return false
          if (cmd.id === 'app.place') {
            if (!checking) new PlaceFileModal(this.app, (file) => void view.placeVaultFile(file)).open()
            return true
          }
          if (!view.canRunCommand(cmd.id)) return false
          if (!checking) view.runCommand(cmd.id)
          return true
        },
      })
    }

    if (Platform.isDesktopApp) {
      const { McpServerController } = await import('./mcp/server')
      // The stdio bin and its runtime files ship inside main.js; unpack them once per version so the client can run them.
      const dirForStdio = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`
      void ensureStdioUnpacked(this.app.vault.adapter, dirForStdio).catch((err) => console.error('[openpencil] stdio files could not be unpacked', err))
      this.mcpServer = new McpServerController({
        sendRPC: createMcpRpcSender(this.createMcpHost()),
        loadRegisterTools: async () => (await this.loadEditor()).registerMcpTools,
      })
      void this.mcpServer.start(this.settings.mcpPort)
    }
  }

  onunload() {
    this.editorBlobs?.dispose()
    this.editorBlobs = null
    void this.mcpServer?.stop()
    this.mcpServer = null
    this.embedManager?.destroy()
    this.embedManager = null
  }

  /** The fonts installed on this computer, read once per session (spec 49). Node-only, so not on mobile; the Node
   *  modules load on first use so mobile's main.js never requires them, and the listing is cached between sessions. */
  private hostFontsPromise: Promise<HostFontCatalog> | null = null
  /** The listing once it has arrived, so later opens start with it and never wait. */
  private hostFontsReady: HostFontCatalog | null = null

  systemFonts(): Promise<HostFontCatalog> {
    this.hostFontsPromise ??= import('./host-font-scan')
      .then(async (scan) => {
        const started = performance.now()
        const found = await scan.loadSystemFonts()
        console.debug(`[openpencil] listed ${found.faces.length} installed faces in ${Math.round(performance.now() - started)}ms`)
        return { faces: found.faces, note: found.note }
      })
      .catch((e: unknown) => {
        console.warn('[openpencil] could not read the installed fonts', e)
        return { faces: [], note: `The system font folders could not be read: ${message(e)}` }
      })
    return this.hostFontsPromise
  }

  /**
   * The installed fonts for a design that is opening now: the cached listing when it is ready, else a promise the
   * editor fills in when it arrives. Never blocks the open (spec 49, startup regression).
   */
  systemFontsCached(): HostFontCatalog | Promise<HostFontCatalog> {
    const ready = this.hostFontsReady
    if (ready) return ready
    return this.systemFonts().then((catalog) => {
      this.hostFontsReady = catalog
      return catalog
    })
  }

  /** One installed font file, for the renderer to draw a family the picker offers. */
  async readFontFile(path: string): Promise<ArrayBuffer | null> {
    const scan = await import('./host-font-scan')
    return await scan.readFontFile(path)
  }

  /** Loads the editor bundle once. A dynamic import of the plugin folder's own URL keeps
   *  import.meta.url pointing there, so OpenPencil finds its .wasm and font files. */
  loadEditor(): Promise<typeof EditorModule> {
    if (!this.editorModule) {
      const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`
      const adapter = this.app.vault.adapter
      this.editorModule = ensureEditorUnpacked(adapter, dir).then(async (editorDir) => {
        if (Platform.isAndroidApp) {
          // Android's WebView refuses module imports from the file URL, so the chunks load as blobs (see src/android).
          const files = await readEditorFiles(adapter, editorDir)
          console.info(`[openpencil] android: read ${files.length} editor files from ${editorDir}`)
          const loaded = loadEditorBlobs(files)
          console.info('[openpencil] android: editor chunks loaded as blobs')
          this.editorBlobs = loaded
          return import(/* @vite-ignore */ loaded.entryUrl) as Promise<typeof EditorModule>
        }
        // Obsidian appends ?<mtime> to resource URLs, so an updated bundle is not served from cache.
        const url = adapter.getResourcePath(normalizePath(`${editorDir}/editor.js`))
        return import(/* @vite-ignore */ url) as Promise<typeof EditorModule>
      }).catch((err: unknown) => {
        throw new EditorLoadError(err)
      })
      this.editorModule.catch((err) => {
        this.editorModule = null
        console.error('[openpencil] editor failed to load', err)
        if (Platform.isMobile) new Notice(editorFailureText(err instanceof EditorLoadError ? err.original : err, this.manifest.version, Platform.isAndroidApp), 10000)
      })
    }
    return this.editorModule
  }

  async updateSettings(patch: Partial<OpenPencilSettings>): Promise<void> {
    const prevPort = this.settings.mcpPort
    this.settings = sanitizeSettings({ ...this.settings, ...patch })
    await this.saveData(this.settings)
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof DesignView) leaf.view.applySettings(this.settings)
    }
    if (this.mcpServer && this.settings.mcpPort !== prevPort) {
      await this.mcpServer.start(this.settings.mcpPort)
    }
  }

  getMcpStatus(): McpServerStatus {
    return (
      this.mcpServer?.getStatus() ?? {
        running: false,
        port: this.settings.mcpPort,
        address: null,
        error: Platform.isDesktopApp ? null : 'Desktop only',
      }
    )
  }

  async restartMcpServer(): Promise<McpServerStatus> {
    if (!this.mcpServer) return this.getMcpStatus()
    return await this.mcpServer.start(this.settings.mcpPort)
  }

  private createMcpHost(): McpHost {
    const isDesignFile = (file: TFile): boolean => {
      const ext = file.extension.toLowerCase()
      return ext === 'fig' || ext === 'pen'
    }

    const getOpenViews = (): DesignView[] =>
      this.app.workspace
        .getLeavesOfType(VIEW_TYPE)
        .map((leaf) => leaf.view)
        .filter((view): view is DesignView => view instanceof DesignView)

    const findOpenView = (path: string): DesignView | undefined => {
      const normalized = normalizePath(toVaultPath(vaultBase(this), path))
      return getOpenViews().find((view) => view.file?.path === normalized)
    }

    return {
      listDocuments: (): McpDocumentSummary[] => {
        const activeView = this.app.workspace.getActiveViewOfType(DesignView)
        const windowFocused = typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true
        const openByPath = new Map<string, DesignView>()
        for (const view of getOpenViews()) {
          if (view.file) openByPath.set(view.file.path, view)
        }
        return this.app.vault
          .getFiles()
          .filter(isDesignFile)
          .map((file) => {
            const view = openByPath.get(file.path)
            return {
              path: file.path,
              name: file.name,
              open: Boolean(view),
              active: Boolean(windowFocused && view && activeView === view),
              dirty: view?.isDirty() ?? false,
              mounted: Boolean(view?.isMounted()),
              source: 'live' as const,
              window_focused: windowFocused,
            }
          })
      },
      openDocument: async (path: string): Promise<McpDocumentSummary> => {
        const normalized = normalizePath(toVaultPath(vaultBase(this), path))
        const file = this.app.vault.getAbstractFileByPath(normalized)
        if (!(file instanceof TFile)) {
          throw mcpError('INVALID_ARGUMENT', `Design file not found: ${normalized}`)
        }
        // A file already in a tab is activated, not opened a second time. Another tab keeps its unsaved changes.
        let leaf = this.app.workspace
          .getLeavesOfType(VIEW_TYPE)
          .find((l) => l.view instanceof DesignView && l.view.file?.path === normalized)
        if (!leaf) {
          leaf = this.app.workspace.getLeaf('tab')
          await leaf.openFile(file)
        }
        this.app.workspace.setActiveLeaf(leaf, { focus: true })
        const view = leaf.view instanceof DesignView ? leaf.view : undefined
        const mounted = view ? await view.waitForMount(MCP_MOUNT_WAIT_MS) : false
        const active = this.app.workspace.getActiveViewOfType(DesignView)?.file?.path === normalized
        return {
          path: file.path,
          name: file.name,
          open: true,
          active,
          dirty: view?.isDirty() ?? false,
          mounted,
          source: 'live',
        }
      },
      closeDocument: async (path: string, unsaved = 'error'): Promise<void> => {
        const normalized = normalizePath(path)
        let closed = false
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
          const view = leaf.view
          if (view instanceof DesignView && view.file?.path === normalized) {
            if (view.isDirty()) {
              if (unsaved === 'save') {
                await view.save()
              } else if (unsaved === 'discard') {
                view.discardChanges()
              } else {
                throw new Error(`Document has unsaved changes: ${normalized}`)
              }
            }
            leaf.detach()
            closed = true
          }
        }
        if (!closed) {
          throw new Error(`Document is not open: ${normalized}`)
        }
      },
      activateDocument: async (path: string): Promise<void> => {
        const normalized = normalizePath(path)
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
          const view = leaf.view
          if (view instanceof DesignView && view.file?.path === normalized) {
            this.app.workspace.setActiveLeaf(leaf, { focus: true })
            return
          }
        }
        throw new Error(`Document is not open: ${normalized}`)
      },
      createDocument: async (path: string): Promise<McpDocumentSummary> => {
        // The core reads .pen but cannot write it, so a new .pen is refused (spec 35). Same text as the stdio router.
        if (path.toLowerCase().endsWith('.pen')) throw new Error('OpenPencil cannot create .pen files yet. Create a .fig file instead.')
        const vaultPath = toVaultPath(vaultBase(this), path)
        const normalized = normalizePath(vaultPath.endsWith('.fig') ? vaultPath : `${vaultPath}.fig`)
        if (this.app.vault.getAbstractFileByPath(normalized)) {
          throw new Error(`File already exists: ${normalized}`)
        }
        const root = Platform.isDesktopApp ? vaultBase(this) : null
        if (root) {
          const { documentWriteTarget } = await import('./stdio/vault-files')
          documentWriteTarget(root, normalized)
        }
        const mod = await this.loadEditor()
        const bytes = await mod.createEmptyDesignBytes('fig')
        const file = await this.app.vault.createBinary(normalized, bytes.buffer as ArrayBuffer)
        const leaf = this.app.workspace.getLeaf('tab')
        await leaf.openFile(file)
        return { path: file.path, name: file.name, open: true, active: true, dirty: false }
      },
      saveDocument: async (path: string) => {
        const normalized = normalizePath(toVaultPath(vaultBase(this), path))
        if (this.transactions.hasActiveTransaction(normalized)) {
          const activeTx = this.transactions.getActiveForDocument(normalized)
          throw mcpError(
            'TRANSACTION_ACTIVE',
            `cannot save "${normalized}" while transaction "${activeTx?.id ?? ''}" is active; commit or rollback first`,
          )
        }
        const view = findOpenView(normalized)
        if (view) {
          await view.saveForMcp()
          const file = this.app.vault.getAbstractFileByPath(normalized)
          if (!(file instanceof TFile)) {
            throw mcpError('SAVE_FAILED', `Design file not found after save: ${normalized}`)
          }
          const readBack = new Uint8Array(await this.app.vault.readBinary(file))
          const ext = file.extension.toLowerCase() === 'pen' ? 'pen' : 'fig'
          const mod = await this.loadEditor()
          return await buildSaveProof({
            path: file.path,
            source: 'live',
            data: readBack,
            ext,
            parseCounts: (bytes, extension) => mod.parseDesignCounts(bytes, extension),
          })
        }
        const file = this.app.vault.getAbstractFileByPath(normalized)
        if (!(file instanceof TFile)) {
          throw mcpError('INVALID_ARGUMENT', `Design file not found: ${normalized}`)
        }
        const readBack = new Uint8Array(await this.app.vault.readBinary(file))
        const ext = file.extension.toLowerCase() === 'pen' ? 'pen' : 'fig'
        const mod = await this.loadEditor()
        return await buildSaveProof({
          path: file.path,
          source: 'disk',
          data: readBack,
          ext,
          parseCounts: (bytes, extension) => mod.parseDesignCounts(bytes, extension),
        })
      },
      listRecentDocuments: (): McpRecentFile[] => {
        // Obsidian's own recent list (its order is taken as newest first), plus any open design tabs not yet flushed.
        const seen = new Set<string>()
        const out: McpRecentFile[] = []
        const pushFile = (file: TFile) => {
          if (seen.has(file.path) || file.path.split('/').some((part) => part.startsWith('.'))) return
          if (!(file.path.toLowerCase().endsWith('.fig') || file.path.toLowerCase().endsWith('.pen'))) return
          seen.add(file.path)
          out.push({ path: file.path, name: file.name, updated_at: new Date(file.stat.mtime).toISOString() })
        }
        for (const p of this.app.workspace.getLastOpenFiles()) {
          if (out.length === 20) break
          const file = this.app.vault.getAbstractFileByPath(p)
          if (file instanceof TFile) pushFile(file)
        }
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
          if (out.length === 20) break
          const view = leaf.view
          if (view instanceof DesignView && view.file) pushFile(view.file)
        }
        return out
      },
      undo: async (path?: string): Promise<UndoRedoResult> => {
        const view = path ? findOpenView(path) : this.app.workspace.getActiveViewOfType(DesignView)
        if (!view) {
          throw mcpError('DOC_NOT_OPEN', 'Document is not open; undo/redo only works in open tabs')
        }
        if (!view.isMounted()) {
          return { ok: false, reason: 'NOT_MOUNTED', documentId: view.file?.path ?? null, source: path ? 'named' : 'active_tab' }
        }
        if (!view.canRunCommand('edit.undo')) {
          return { ok: false, reason: 'NOTHING_TO_UNDO', documentId: view.file?.path ?? null, source: path ? 'named' : 'active_tab' }
        }
        view.runCommand('edit.undo')
        return { ok: true, documentId: view.file?.path ?? null, source: path ? 'named' : 'active_tab' }
      },
      redo: async (path?: string): Promise<UndoRedoResult> => {
        const view = path ? findOpenView(path) : this.app.workspace.getActiveViewOfType(DesignView)
        if (!view) {
          throw mcpError('DOC_NOT_OPEN', 'Document is not open; undo/redo only works in open tabs')
        }
        if (!view.isMounted()) {
          return { ok: false, reason: 'NOT_MOUNTED', documentId: view.file?.path ?? null, source: path ? 'named' : 'active_tab' }
        }
        if (!view.canRunCommand('edit.redo')) {
          return { ok: false, reason: 'NOTHING_TO_UNDO', documentId: view.file?.path ?? null, source: path ? 'named' : 'active_tab' }
        }
        view.runCommand('edit.redo')
        return { ok: true, documentId: view.file?.path ?? null, source: path ? 'named' : 'active_tab' }
      },
      beginTransaction: async (path?: string, name?: unknown, pageId?: string) => {
        if (Platform.isMobile) {
          throw mcpError('READ_ONLY', 'transactions are not supported on mobile')
        }
        const view = path ? findOpenView(path) : this.app.workspace.getActiveViewOfType(DesignView)
        if (!view || !view.file) {
          throw mcpError('DOC_NOT_OPEN', 'Document must be open in an OpenPencil tab to begin a transaction')
        }
        const started = this.transactions.begin(view.file.path, name, pageId ?? null)
        view.setTransactionHeld(true)
        return started
      },
      commitTransaction: async (transactionId: unknown) => {
        if (Platform.isMobile) {
          throw mcpError('READ_ONLY', 'transactions are not supported on mobile')
        }
        // Save BEFORE finalizing commit so SAVE_FAILED leaves the transaction active & retryable.
        const active = this.transactions.peekActive(transactionId)
        const view = findOpenView(active.documentPath)
        if (view && view.isDirty()) {
          await view.saveForMcp()
        }
        const committed = this.transactions.commit(transactionId)
        if (view) {
          view.setTransactionHeld(false)
        }
        return {
          committed: committed.committed,
          transaction_id: committed.transaction_id,
          steps: committed.steps,
        }
      },
      rollbackTransaction: async (transactionId: unknown) => {
        if (Platform.isMobile) {
          throw mcpError('READ_ONLY', 'transactions are not supported on mobile')
        }
        const rolled = this.transactions.rollback(transactionId)
        const view = findOpenView(rolled.documentPath)
        if (view) {
          view.setTransactionHeld(false)
          for (let i = 0; i < rolled.steps; i++) {
            if (view.canRunCommand('edit.undo')) view.runCommand('edit.undo')
          }
        }
        return {
          rolled_back: rolled.rolled_back,
          transaction_id: rolled.transaction_id,
          steps: rolled.steps,
        }
      },
      getSettings: (): Record<string, unknown> => ({
        snapToGeometry: this.settings.snapToGeometry,
        snapToObjects: this.settings.snapToObjects,
        snapToPixelGrid: this.settings.snapToPixelGrid,
        zoomSpeed: this.settings.zoomSpeed,
        mcpPort: this.settings.mcpPort,
        exportRoots: [...this.settings.exportRoots],
        ...(Platform.isDesktopApp ? { capabilities: ['export_write'] } : {}),
      }),
      updateSettings: async (patch: Record<string, unknown>): Promise<Record<string, unknown>> => {
        const nested =
          patch.settings && typeof patch.settings === 'object' && !Array.isArray(patch.settings)
            ? (patch.settings as Record<string, unknown>)
            : null
        if ('exportRoots' in patch || (nested && 'exportRoots' in nested)) {
          throw new Error('exportRoots cannot be changed via update_settings; edit it in plugin settings UI.')
        }
        await this.updateSettings((nested ?? patch) as Partial<OpenPencilSettings>)
        return {
          snapToGeometry: this.settings.snapToGeometry,
          snapToObjects: this.settings.snapToObjects,
          snapToPixelGrid: this.settings.snapToPixelGrid,
          zoomSpeed: this.settings.zoomSpeed,
          mcpPort: this.settings.mcpPort,
          exportRoots: [...this.settings.exportRoots],
        }
      },
      getCodegenPrompt: async (): Promise<string> => {
        const mod = await this.loadEditor()
        return mod.getCodegenPrompt()
      },
      writeExportFile: (relPath, bytes, options) => this.writeExportFile(relPath, bytes, options),
      versioning: {
        versions: this.versions,
        key: (path) =>
          path
            ? normalizePath(toVaultPath(vaultBase(this), path))
            : this.app.workspace.getActiveViewOfType(DesignView)?.file?.path,
        stamp: (path) => {
          if (findOpenView(path)) return undefined
          const file = this.app.vault.getAbstractFileByPath(path)
          return file instanceof TFile ? fileStamp(file) : undefined
        },
        transactionId: (path) => this.transactions.getActiveForDocument(path)?.id,
      },
      executeCoreTool: async (command, args, documentPath, onMutated) => {
        let targetView = documentPath
          ? findOpenView(documentPath)
          : this.app.workspace.getActiveViewOfType(DesignView)
        // A background tab not loaded yet has no view to switch.
        if (!targetView && documentPath && command === 'switch_page') {
          const path = normalizePath(toVaultPath(vaultBase(this), documentPath))
          const leaf = await loadTab(this.app.workspace.getLeavesOfType(VIEW_TYPE), path)
          if (leaf?.view instanceof DesignView) targetView = leaf.view
        }
        if (targetView) {
          return await targetView.executeMcpTool(command, args, onMutated)
        }
        if (!documentPath) {
          if (command.startsWith('prototype_')) {
            throw mcpError(
              'DOC_NOT_OPEN',
              `document must be open in an OpenPencil tab to run "${command}"`,
              {
                document_id: null,
                hint: 'Open the document in Obsidian, or call open_document first.',
              },
            )
          }
          throw mcpError('INVALID_ARGUMENT', 'no document named and no active tab')
        }
        const normalized = normalizePath(documentPath)
        if (command.startsWith('prototype_')) {
          throw mcpError(
            'DOC_NOT_OPEN',
            `"${normalized}" must be open in an OpenPencil tab to run "${command}"`,
            {
              document_id: normalized,
              hint: 'Open the document in Obsidian, or call open_document first.',
            },
          )
        }
        const file = this.app.vault.getAbstractFileByPath(normalized)
        if (!(file instanceof TFile)) {
          throw mcpError('INVALID_ARGUMENT', `Design file not found: ${normalized}`)
        }
        const mod = await this.loadEditor()
        const raw = new Uint8Array(await this.app.vault.readBinary(file))
        const ext = file.extension.toLowerCase() === 'pen' ? 'pen' : 'fig'
        // The installed fonts, so a headless tool lists and renders them too (spec 49).
        mod.setHostFonts(await this.systemFonts(), (path) => this.readFontFile(path))
        const result = await mod.executeHeadlessTool(raw, ext, command, args, {
          documentPath: file.path,
          documentName: file.basename,
          readLibraryFile: (libraryPath) => this.readLibraryFile(libraryPath),
          writeExportFile: (relPath, bytes, options) => this.writeExportFile(relPath, bytes, options),
          batchIo: () => this.batchExportIo(),
        })
        if (result.updatedBytes) {
          if (findOpenView(normalized)) {
            throw new Error(`Refusing headless write: ${normalized} is open in an Editor tab`)
          }
          console.debug('[OpenPencil MCP] headless write', {
            path: normalized,
            command,
            bytes: result.updatedBytes.byteLength,
            timestamp: new Date().toISOString(),
          })
          await this.app.vault.modifyBinary(file, result.updatedBytes.buffer as ArrayBuffer)
          this.versions.note(file.path, fileStamp(file))
          onMutated?.()
        }
        return result.output
      },
    }
  }

  private async createDesign(folder?: TFolder) {
    try {
      const mod = await this.loadEditor()
      const parent = folder ?? this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? '')
      const targetPath = (fileName: string) =>
        parent.isRoot() ? `${fileName}.fig` : normalizePath(`${parent.path}/${fileName}.fig`)
      let name = 'Untitled design'
      let path = targetPath(name)
      for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) {
        name = `Untitled design ${i}`
        path = targetPath(name)
      }
      const data = await mod.createBlankFig(name)
      const file = await this.app.vault.createBinary(path, toArrayBuffer(data))
      await this.app.workspace.getLeaf(true).openFile(file)
    } catch (e) {
      reportError('Could not create a design', e)
    }
  }

  /** Atomically writes a vault-relative export file (Spec 69 R2). Desktop only. */
  async writeExportFile(
    relPath: string,
    bytes: Uint8Array,
    options: { format: 'png' | 'jpg' | 'webp' | 'svg' | 'pdf'; overwrite?: boolean },
  ): Promise<{ ok: true; path: string; bytes: number } | { ok: false; code: string; error: string; message: string; details?: Record<string, unknown> }> {
    if (!Platform.isDesktopApp) {
      return {
        ok: false,
        code: 'PATH_WRITE_UNAVAILABLE',
        error: 'Export file writes are only supported on desktop.',
        message: 'Export file writes are only supported on desktop.',
      }
    }
    const vaultRoot = vaultBase(this)
    if (!vaultRoot) {
      return {
        ok: false,
        code: 'PATH_WRITE_UNAVAILABLE',
        error: 'Vault root path is unavailable on this adapter.',
        message: 'Vault root path is unavailable on this adapter.',
      }
    }
    const { writeVaultExportFileAtomic } = await import('./export/vault-write')
    return writeVaultExportFileAtomic(vaultRoot, relPath, bytes, {
      format: options.format,
      overwrite: options.overwrite,
      exportRoots: this.settings.exportRoots,
    })
  }

  /** The file system for `export_frames` and `verify_screens`, with the same allowed roots as stdio. Desktop only. */
  async batchExportIo(): Promise<BatchIo | undefined> {
    const vaultRoot = Platform.isDesktopApp ? vaultBase(this) : null
    if (!vaultRoot) return undefined
    const { createNodeBatchIo, resolveExportRoots } = await import('./stdio/export-paths')
    return createNodeBatchIo(
      resolveExportRoots(vaultRoot, {
        configuredRoots: this.settings.exportRoots,
        envRoot: process.env.OPENPENCIL_MCP_ROOT,
        log: (line) => console.warn(line),
      }),
    )
  }

  /** Reads a vault-relative .fig library file for Spec 61 cross-file library tools. */
  async readLibraryFile(
    libraryPath: string,
  ): Promise<{ data: Uint8Array; source: 'file' | 'open'; unsavedChanges?: boolean } | null> {
    const normalized = normalizePath(libraryPath)
    const file = this.app.vault.getAbstractFileByPath(normalized)
    if (!(file instanceof TFile)) return null
    const data = new Uint8Array(await this.app.vault.readBinary(file))
    const openView = this.app.workspace
      .getLeavesOfType(VIEW_TYPE)
      .map((leaf) => leaf.view)
      .find((view): view is DesignView => view instanceof DesignView && view.file?.path === normalized)
    if (openView) {
      return { data, source: 'open', unsavedChanges: openView.isDirty() }
    }
    return { data, source: 'file' }
  }
}

class DesignView extends FileView {
  private mounted: EditorModule.MountedEditor | null = null
  private mountingPromise: Promise<void> | null = null
  private transactionHeld = false
  private host: HTMLElement | null = null
  private dirty = false
  private saving: Promise<void> | null = null
  private saveTimer: number | null = null
  private opening: AbortController | null = null
  /** The last bytes we wrote, so our own modify event does not reload the editor. */
  private lastWritten: number | null = null

  isMounted(): boolean {
    return this.mounted !== null
  }

  setTransactionHeld(held: boolean): void {
    this.transactionHeld = held
    if (held && this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
  }

  async waitForMount(timeoutMs = MCP_MOUNT_WAIT_MS): Promise<boolean> {
    if (this.mounted) return true
    const leaf = this.leaf as WorkspaceLeaf & { isDeferred?: boolean; loadIfDeferred?: () => Promise<void> }
    if (!this.mountingPromise && leaf.isDeferred && typeof leaf.loadIfDeferred === 'function') {
      try {
        await withTimeout(leaf.loadIfDeferred(), timeoutMs, 'EDITOR_NOT_MOUNTED: deferred tab did not load in time')
      } catch {
        return this.mounted !== null
      }
    }
    if (this.mountingPromise) {
      try {
        await withTimeout(this.mountingPromise, timeoutMs, 'EDITOR_NOT_MOUNTED: editor did not mount in time')
      } catch {
        return this.mounted !== null
      }
    }
    return this.mounted !== null
  }

  constructor(leaf: WorkspaceLeaf, private plugin: OpenPencilPlugin) {
    super(leaf)
    this.allowNoFile = false
    this.navigation = true
  }

  getViewType() {
    return VIEW_TYPE
  }
  getDisplayText() {
    return this.file?.basename ?? 'OpenPencil'
  }
  getIcon() {
    return 'pen-tool'
  }
  isFigActive(): boolean {
    return this.file?.extension === 'fig' && this.mounted !== null
  }
  canRunCommand(id: string): boolean {
    return this.mounted?.canRunCommand(id) ?? false
  }
  /** Several layers are selected in an editable design (spec 47). */
  canRenameLayers(): boolean {
    return !!this.mounted?.canWrite && this.mounted.editor.state.selectedIds.size > 1
  }
  /** Opens the batch rename dialog (spec 47) over the selected layers. */
  async openBatchRename(): Promise<void> {
    const mounted = this.mounted
    if (!mounted?.canWrite) return
    const ids = [...mounted.editor.state.selectedIds]
    if (ids.length < 2) return
    const mod = await this.plugin.loadEditor()
    if (this.mounted !== mounted) return // the design was closed meanwhile
    new BatchRenameModal(this.app, ids.length, (el, close) =>
      mod.mountBatchRenameDialog(el, mounted.editor, ids, close),
    ).open()
  }
  runCommand(id: string): void {
    this.mounted?.runCommand(id)
  }

  isDirty(): boolean {
    return this.dirty
  }

  discardChanges(): void {
    this.dirty = false
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
  }

  async executeMcpTool(command: string, args: Record<string, unknown>, onMutated?: () => void): Promise<unknown> {
    if (!this.mounted) {
      const ready = await this.waitForMount(MCP_MOUNT_WAIT_MS)
      if (!ready || !this.mounted) {
        throw mcpError('EDITOR_NOT_MOUNTED', `editor for "${this.file?.path ?? 'document'}" did not finish mounting within ${MCP_MOUNT_WAIT_MS / 1000} s`)
      }
    }
    const activeTx = this.file?.path ? this.plugin.transactions.getActiveForDocument(this.file.path) : null
    const txId =
      typeof args.transaction_id === 'string' && args.transaction_id.trim()
        ? args.transaction_id.trim()
        : activeTx?.id
    const mod = await this.plugin.loadEditor()
    const { output, mutates } = await mod.executeEditorTool(this.mounted.editor, command, args, {
      readOnly: !this.mounted.canWrite,
      mobile: Platform.isMobile,
      documentPath: this.file?.path,
      documentName: this.file?.basename,
      readLibraryFile: (libraryPath) => this.plugin.readLibraryFile(libraryPath),
      writeExportFile: (relPath, bytes, options) => this.plugin.writeExportFile(relPath, bytes, options),
      batchIo: () => this.plugin.batchExportIo(),
    })
    if (mutates) {
      if (txId) {
        this.plugin.transactions.recordStep(txId)
      }
      this.markDirty()
      onMutated?.()
    }
    return output
  }
  async notifyMcpEdit(nodeIds: readonly string[], pageId?: string | null): Promise<void> {
    if (!this.mounted || nodeIds.length === 0) return
    const mod = await this.plugin.loadEditor()
    mod.notifyMcpEdit(this.mounted.editor, nodeIds, pageId ?? this.mounted.editor.state.currentPageId)
  }
  applySettings(next: OpenPencilSettings): void {
    this.mounted?.applySettings(next)
  }
  async placeVaultFile(file: TFile): Promise<void> {
    if (!this.mounted) return
    const bytes = await this.app.vault.readBinary(file)
    await this.mounted.placeFiles([toDroppedFile(file, bytes)])
  }
  private pickVaultImage(): Promise<File | null> {
    return new Promise((resolve) => {
      let chosen = false
      const modal = new PlaceFileModal(
        this.app,
        async (file) => {
          chosen = true
          try {
            const bytes = await this.app.vault.readBinary(file)
            resolve(toDroppedFile(file, bytes))
          } catch (e) {
            reportError('Could not read image', e)
            resolve(null)
          }
        },
        RASTER_EXTENSIONS,
        'Choose image from vault…',
      )
      modal.onClose = () => {
        setTimeout(() => {
          if (!chosen) resolve(null)
        }, 0)
      }
      modal.open()
    })
  }
  private async resolveDropFiles(dt: DataTransfer): Promise<File[] | null> {
    const draggable = (this.app as unknown as { dragManager?: { draggable?: { type?: string; file?: unknown } } }).dragManager?.draggable
    if (draggable?.type === 'file' && draggable.file instanceof TFile) {
      const bytes = await this.app.vault.readBinary(draggable.file)
      return [toDroppedFile(draggable.file, bytes)]
    }
    const raw = dt.getData('text/plain')?.trim()
    if (!raw) return null
    let targetPath: string | null = null
    if (raw.startsWith('obsidian://')) {
      try {
        targetPath = new URL(raw).searchParams.get('file')
      } catch {
        targetPath = null
      }
    } else if (raw.startsWith('[[') && raw.endsWith(']]')) {
      targetPath = raw.slice(2, -2).split('|')[0]?.trim() ?? null
    }
    if (!targetPath) return null
    const abstract = this.app.vault.getAbstractFileByPath(targetPath) ?? this.app.metadataCache.getFirstLinkpathDest(targetPath, '')
    if (!(abstract instanceof TFile)) return null
    const bytes = await this.app.vault.readBinary(abstract)
    return [toDroppedFile(abstract, bytes)]
  }
  canAcceptExtension(extension: string) {
    return (EXTENSIONS as readonly string[]).includes(extension)
  }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source)
    if (Platform.isMobile) return
    const itemsBefore = (menu as { items?: unknown[] }).items
    if (source === 'more-options' && this.file && Array.isArray(itemsBefore) && itemsBefore.length === 0) {
      this.app.workspace.trigger('file-menu', menu, this.file, 'more-options', this.leaf)
    }
    const paletteHint = Platform.isMacOS ? '⌘K' : 'Ctrl+K'
    const saveHint = Platform.isMacOS ? '⌘S' : 'Ctrl+S'
    const existingItems = (menu as { items?: unknown[] }).items
    if (!Array.isArray(existingItems) || existingItems.length > 0) {
      menu.addSeparator()
    }
    menu.addItem((item) => {
      item
        .setTitle(menuTitle('Command palette…', paletteHint))
        .setIcon('search')
        .setDisabled(!this.mounted)
        .onClick(() => this.mounted?.openCommandPalette())
    })
    menu.addSeparator()
    menu.addItem((item) => {
      item
        .setTitle(menuTitle('Save', saveHint))
        .setIcon('save')
        .setDisabled(!this.mounted?.canWrite)
        .onClick(() => void this.save())
    })
    menu.addItem((item) => {
      item
        .setTitle('Variables…')
        .setIcon('sliders-horizontal')
        .setDisabled(!this.mounted)
        .onClick(() => void this.openVariablesDialog())
    })
  }

  async onOpen() {
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => this.mounted?.setActive(leaf === this.leaf)),
    )
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (file !== this.file || !(file instanceof TFile)) return
        if (this.lastWritten !== null && file.stat.mtime <= this.lastWritten + 50) return
        if (this.dirty) {
          new Notice(`${file.name} changed on disk while you were editing; your version is kept.`)
          return
        }
        void this.onLoadFile(file) // changed elsewhere (sync, another app): reload
      }),
    )
  }

  async onLoadFile(file: TFile) {
    this.teardown()
    const host = this.contentEl.createDiv({ cls: 'openpencil-host' })
    this.host = host
    const opening = new AbortController()
    this.opening = opening
    const loading = host.createDiv({ cls: 'openpencil-loading', text: `Opening ${file.name}…` })

    let loadTask: Promise<void> | null = null
    loadTask = (async () => {
      try {
        const [mod, data] = await Promise.all([this.plugin.loadEditor(), this.app.vault.readBinary(file)])
        if (this.host !== host) return // another file was opened meanwhile
        loading.remove()
        // Advances the version when the file changed since we last saw it, such as a reload after a sync.
        this.plugin.versions.current(file.path, fileStamp(file))
        console.info(`[openpencil] mounting ${file.name}`)
        // The fonts installed on this computer (spec 49). They are read in the background, so a design opens at once
        // and the picker lists the system fonts a moment later; blocking here delayed every open by the whole scan.
        const hostFonts = Platform.isMobile ? { faces: [] } : this.plugin.systemFontsCached()
        const mounting = mod.mountEditor(host, {
          data: new Uint8Array(data),
          signal: opening.signal,
          fileName: file.name,
          extension: file.extension as EditorModule.DesignExtension,
          readAsset: (rel) => this.readSibling(file, rel),
          onChange: () => {
            this.plugin.versions.bump(file.path) // every recorded edit, undo and redo, the person's included
            if (!Platform.isMobile) this.markDirty()
          },
          onSaveRequest: () => {
            if (!Platform.isMobile) void this.save()
          },
          previewOnly: Platform.isMobile,
          writeExport: (name, bytes) => this.writeExport(file, name, bytes),
          showContextMenu: (entries, pos) => this.showContextMenu(entries, pos),
          notify: (msg) => new Notice(msg),
          resolveDropFiles: (dt) => this.resolveDropFiles(dt),
          pickImage: () => this.pickVaultImage(),
          openVariables: () => void this.openVariablesDialog(),
          openBatchRename: () => void this.openBatchRename(),
          hostFonts,
          readHostFont: (path) => this.plugin.readFontFile(path),
          initialSettings: this.plugin.settings,
        })
        // On Android a mount that never settles left the view blank with no error, so it gets a limit there.
        this.mounted = Platform.isAndroidApp
          ? await withTimeout(mounting, MOUNT_TIMEOUT_MS, `the editor did not start within ${MOUNT_TIMEOUT_MS / 1000} seconds`)
          : await mounting
        console.info(`[openpencil] mounted ${file.name}`)
        this.mounted.setActive(this.app.workspace.getActiveViewOfType(DesignView) === this)
      } catch (e) {
        if (opening.signal.aborted) return // the view closed or opened another file while this one was opening
        loading.setText('')
        const detail = e instanceof EditorLoadError
          ? editorFailureText(e.original, this.plugin.manifest.version, Platform.isAndroidApp)
          : `OpenPencil v${this.plugin.manifest.version}: ${message(e)}`
        host.createDiv({ cls: 'openpencil-error', text: `OpenPencil could not open ${file.name}: ${detail}` })
        if (Platform.isMobile) new Notice(detail, 10000)
        console.error('[openpencil]', e)
      } finally {
        if (this.mountingPromise === loadTask) {
          this.mountingPromise = null
        }
      }
    })()
    this.mountingPromise = loadTask
    await loadTask
  }

  async onUnloadFile(_file: TFile) {
    await this.flush()
    this.teardown()
  }

  async onClose() {
    await this.flush()
    this.teardown()
  }

  private markDirty() {
    if (Platform.isMobile) return
    if (!this.mounted?.canWrite) return // OpenPencil cannot write this format back
    this.dirty = true
    if (this.transactionHeld) return // Spec 57 R7.4: hold autosave during an active transaction
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.save(), AUTOSAVE_MS)
  }

  private async flush() {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer)
    this.saveTimer = null
    if (this.dirty) await this.save()
    else await this.saving
  }

  async save(): Promise<void> {
    if (Platform.isMobile) return
    const file = this.file
    const mounted = this.mounted
    if (!file || !mounted) return
    if (!mounted.canWrite) {
      new Notice(`OpenPencil cannot write .${file.extension} files. Use “Save as .fig”.`)
      return
    }
    if (this.saving) return this.saving.then(() => (this.dirty ? this.save() : undefined))
    this.dirty = false
    this.saving = (async () => {
      try {
        const bytes = await mounted.exportNative(file.basename)
        this.lastWritten = Date.now()
        await this.app.vault.modifyBinary(file, toArrayBuffer(bytes))
        this.plugin.versions.note(file.path, fileStamp(file))
      } catch (e) {
        this.dirty = true
        reportError(`Could not save ${file.name}`, e)
      } finally {
        this.saving = null
      }
    })()
    return this.saving
  }

  /** Save variant for MCP that propagates errors as `SAVE_FAILED` instead of swallowing them (Spec 57 R5.2). */
  async saveForMcp(): Promise<void> {
    if (Platform.isMobile) {
      throw mcpError('READ_ONLY', 'saving via MCP is not supported on mobile')
    }
    const file = this.file
    const mounted = this.mounted
    if (!file || !mounted) {
      throw mcpError('EDITOR_NOT_MOUNTED', 'editor is not mounted for save')
    }
    if (!mounted.canWrite) {
      throw mcpError('READ_ONLY', `OpenPencil cannot write .${file.extension} files`)
    }
    if (this.saving) {
      await this.saving
    }
    this.dirty = false
    const saveOp = (async () => {
      try {
        const bytes = await mounted.exportNative(file.basename)
        this.lastWritten = Date.now()
        await this.app.vault.modifyBinary(file, toArrayBuffer(bytes))
        this.plugin.versions.note(file.path, fileStamp(file))
      } catch (e) {
        this.dirty = true
        throw mcpError('SAVE_FAILED', e instanceof Error ? e.message : String(e))
      } finally {
        this.saving = null
      }
    })()
    this.saving = saveOp
    await saveOp
  }

  /** Writes an exported image next to the design, overwriting an existing file of the same name. */
  async writeExport(file: TFile, name: string, bytes: Uint8Array): Promise<string> {
    const base = file.parent?.path ?? ''
    const path = base ? normalizePath(`${base}/${name}`) : normalizePath(name)
    const existing = this.app.vault.getAbstractFileByPath(path)
    if (existing instanceof TFile) {
      await this.app.vault.modifyBinary(existing, toArrayBuffer(bytes))
      new Notice(`Replaced ${existing.path}`)
      return existing.path
    }
    if (existing) {
      throw new Error(`Cannot overwrite non-file at ${path}`)
    }
    const created = await this.app.vault.createBinary(path, toArrayBuffer(bytes))
    new Notice(`Exported ${created.path}`)
    return created.path
  }

  /** Opens the Variables dialog (spec 39) over the open design, in a modal that shares its editor. */
  async openVariablesDialog(): Promise<void> {
    const mounted = this.mounted
    const file = this.file
    if (!mounted || !file) {
      new Notice('Open a design first')
      return
    }
    const mod = await this.plugin.loadEditor()
    if (this.mounted !== mounted) return // the design was closed meanwhile
    new VariablesModal(this.app, (el) =>
      mod.mountVariablesDialog(el, mounted.editor, {
        readOnly: !mounted.canWrite,
        pickTokenFile: () => this.pickTokenFile(),
        saveTokenFiles: (files) => this.saveTokenFiles(file, files),
      }),
    ).open()
  }

  private pickTokenFile(): Promise<{ path: string; text: string } | null> {
    return new Promise((resolve) => {
      let chosen = false
      const modal = new PlaceFileModal(
        this.app,
        async (file) => {
          chosen = true
          try {
            resolve({ path: file.path, text: await this.app.vault.read(file) })
          } catch (e) {
            reportError('Could not read token file', e)
            resolve(null)
          }
        },
        TOKEN_EXTENSIONS,
        'Choose design tokens file…',
      )
      modal.onClose = () => {
        setTimeout(() => {
          if (!chosen) resolve(null)
        }, 0)
      }
      modal.open()
    })
  }

  /** Writes token files into a new "<design> tokens" folder next to the design; never overwrites. */
  private async saveTokenFiles(file: TFile, files: { path: string; text: string }[]): Promise<string> {
    const base = file.parent?.path ?? ''
    const inBase = (name: string) => normalizePath(base ? `${base}/${name}` : name)
    const { vault } = this.app
    let folder = inBase(`${file.basename} tokens`)
    for (let n = 2; await vault.adapter.exists(folder); n++) {
      folder = inBase(`${file.basename} tokens ${n}`)
    }
    await vault.createFolder(folder)
    for (const token of files) {
      const target = normalizePath(`${folder}/${token.path}`)
      const dir = target.slice(0, target.lastIndexOf('/'))
      if (dir !== folder && !(await vault.adapter.exists(dir))) await vault.createFolder(dir)
      await vault.create(target, token.text)
    }
    return folder
  }

  async saveAsFig() {
    const file = this.file
    if (!file || !this.mounted) return
    const base = file.parent?.path ?? ''
    let path = normalizePath(`${base}/${file.basename}.fig`)
    for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) {
      path = normalizePath(`${base}/${file.basename} ${i}.fig`)
    }
    try {
      const bytes = await this.mounted.exportFig(file.basename)
      const created = await this.app.vault.createBinary(path, toArrayBuffer(bytes))
      new Notice(`Saved ${created.name}`)
      await this.leaf.openFile(created)
    } catch (e) {
      reportError('Could not save as .fig', e)
    }
  }

  private async readSibling(file: TFile, rel: string): Promise<Uint8Array | null> {
    const path = normalizePath(`${file.parent?.path ?? ''}/${rel}`)
    const target = this.app.vault.getAbstractFileByPath(path)
    if (!(target instanceof TFile)) return null
    return new Uint8Array(await this.app.vault.readBinary(target))
  }

  private showContextMenu(entries: EditorModule.ContextMenuEntry[], pos: { x: number; y: number }) {
    const menu = new Menu()
    menu.setNoIcon()
    this.populateMenu(menu, entries, pos)
    menu.showAtPosition(pos)
  }

  private populateMenu(menu: Menu, entries: EditorModule.ContextMenuEntry[], pos: { x: number; y: number }) {
    for (const entry of entries) {
      if (entry.separator) {
        menu.addSeparator()
        continue
      }
      const actionEntry = entry
      menu.addItem((item) => {
        item.setTitle(menuTitle(actionEntry.label, actionEntry.shortcut))
        if (actionEntry.disabled) item.setDisabled(true)
        if (actionEntry.checked) item.setChecked(true)
        if (actionEntry.sub?.length) {
          const setSubmenu = (item as MenuItem & { setSubmenu?: () => Menu }).setSubmenu
          if (typeof setSubmenu === 'function') {
            const subMenu = setSubmenu.call(item)
            subMenu.setNoIcon()
            this.populateMenu(subMenu, actionEntry.sub, pos)
          } else {
            item.onClick(() => this.showContextMenu(actionEntry.sub!, pos))
          }
        } else if (actionEntry.action) {
          item.onClick(() => actionEntry.action!())
        }
      })
    }
  }

  private teardown() {
    this.opening?.abort()
    this.opening = null
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.dirty = false
    try {
      this.mounted?.destroy()
    } catch (e) {
      console.warn('[openpencil] teardown', e)
    }
    this.mounted = null
    this.host = null
    this.contentEl.empty()
  }
}

const TOKEN_EXTENSIONS = new Set(['json'])

/** Hosts the Variables dialog's form; `mountDialog` returns the function that unmounts it. */
class BatchRenameModal extends Modal {
  private unmount: (() => void) | null = null
  constructor(
    app: App,
    private count: number,
    private mountDialog: (el: HTMLElement, close: () => void) => () => void,
  ) {
    super(app)
  }
  onOpen(): void {
    this.setTitle(`Rename ${this.count} layers`)
    this.unmount = this.mountDialog(this.contentEl, () => this.close())
  }
  onClose(): void {
    this.unmount?.()
    this.unmount = null
    this.contentEl.empty()
  }
}

class VariablesModal extends Modal {
  private unmount: (() => void) | null = null
  constructor(
    app: App,
    private mountDialog: (el: HTMLElement) => () => void,
  ) {
    super(app)
  }
  onOpen(): void {
    this.setTitle('Variables')
    this.modalEl.addClass('op-variables-modal')
    this.unmount = this.mountDialog(this.contentEl)
  }
  onClose(): void {
    this.unmount?.()
    this.unmount = null
    this.contentEl.empty()
  }
}

const RASTER_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'])
const PLACEABLE_EXTENSIONS = new Set([...RASTER_EXTENSIONS, 'svg'])
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
}

function toDroppedFile(file: TFile, bytes: ArrayBuffer): File {
  return new File([bytes], file.name, { type: MIME_BY_EXT[file.extension.toLowerCase()] ?? 'application/octet-stream' })
}

/**
 * Copies text from a click. The copy runs synchronously inside the user's gesture: a textarea and execCommand first
 * (Obsidian's WebView allows that without a permission prompt), then the Clipboard API if that fails. An async step
 * before the copy would lose the gesture, which is why an earlier version did nothing.
 */
function copyText(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  if (ok) return true
  // Fallback: the Clipboard API, started from the same gesture (no await before it).
  void navigator.clipboard?.writeText(text).catch(() => undefined)
  return Boolean(navigator.clipboard?.writeText)
}

/** The vault's folder on this computer, for the stdio config path (desktop only). */
function fileStamp(file: TFile): string {
  return `${file.stat.mtime}:${file.stat.size}`
}

function vaultBase(plugin: OpenPencilPlugin): string {
  const adapter = plugin.app.vault.adapter as { getBasePath?: () => string }
  return adapter.getBasePath?.() ?? ''
}


class OpenPencilSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: OpenPencilPlugin) {
    super(app, plugin)
  }

  display(): void {
    const { containerEl } = this
    containerEl.empty()

    new Setting(containerEl)
      .setName('Snap to geometry')
      .setDesc('Snap layers and vector points to nearby geometry while dragging.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.snapToGeometry).onChange((value) => {
          void this.plugin.updateSettings({ snapToGeometry: value })
        }),
      )

    new Setting(containerEl)
      .setName('Snap to objects')
      .setDesc('Snap moving layers to edges and centres of sibling layers.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.snapToObjects).onChange((value) => {
          void this.plugin.updateSettings({ snapToObjects: value })
        }),
      )

    new Setting(containerEl)
      .setName('Snap to pixel grid')
      .setDesc('Align moved layers, resized edges, and vector points to whole pixels.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.snapToPixelGrid).onChange((value) => {
          void this.plugin.updateSettings({ snapToPixelGrid: value })
        }),
      )

    new Setting(containerEl)
      .setName('Zoom speed')
      .setDesc('Multiplier for mouse wheel and trackpad pinch zoom speed.')
      .addSlider((slider) =>
        slider
          .setLimits(0.25, 3, 0.25)
          .setValue(this.plugin.settings.zoomSpeed)
          .setDynamicTooltip()
          .onChange((value) => {
            void this.plugin.updateSettings({ zoomSpeed: value })
          }),
      )

    new Setting(containerEl)
      .setName('Iconify import')
      .setDesc('Search and insert icons from Iconify. Needs an internet connection; offline, the icon search shows nothing.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.iconifyImport).onChange((value) => {
          void this.plugin.updateSettings({ iconifyImport: value })
        }),
      )

    new Setting(containerEl)
      .setName('MCP agent edit animation')
      .setDesc('Show an animated highlight around components while an MCP agent edits them.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.agentEditAnimationEnabled).onChange((value) => {
          void this.plugin.updateSettings({ agentEditAnimationEnabled: value })
        }),
      )

    const defaultHighlightHex = document.body.classList.contains('theme-light') ? '#c45d3a' : '#d97757'
    const highlightSetting = new Setting(containerEl)
      .setName('MCP agent highlight color')
      .setDesc('Color of the outline, glow, and sparkle icon for MCP edits. Leave default for terracotta.')
    let pickerRef: { setValue(value: string): unknown } | null = null
    highlightSetting.addColorPicker((picker) => {
      pickerRef = picker
      picker
        .setValue(this.plugin.settings.agentEditHighlightColor || defaultHighlightHex)
        .onChange((value) => {
          void this.plugin.updateSettings({ agentEditHighlightColor: value })
        })
    })
    highlightSetting.addExtraButton((btn) =>
      btn
        .setIcon('reset')
        .setTooltip('Reset to default terracotta')
        .onClick(() => {
          void this.plugin.updateSettings({ agentEditHighlightColor: '' }).then(() => {
            pickerRef?.setValue(defaultHighlightHex)
          })
        }),
    )

    containerEl.createEl('h3', { text: 'MCP Server' })

    if (!Platform.isDesktopApp) {
      containerEl.createEl('p', {
        text: 'The in-plugin MCP server is only available on desktop Obsidian.',
        cls: 'setting-item-description',
      })
      return
    }

    const status = this.plugin.getMcpStatus()
    const statusText = status.running
      ? `Running — ${status.address}`
      : `Stopped${status.error ? ` (${status.error})` : ''}`

    const statusSetting = new Setting(containerEl).setName('Server status').setDesc(statusText)

    let snippetCodeEl: HTMLElement | null = null
    // The client launches the stdio bridge (spec 34): no auth header, the port from settings.
    const buildSnippet = () =>
      buildClientConfig({
        pluginDir: `${vaultBase(this.plugin)}/${this.plugin.manifest.dir ?? `.obsidian/plugins/${this.plugin.manifest.id}`}`,
      })

    new Setting(containerEl)
      .setName('Port')
      .setDesc('Local TCP port on 127.0.0.1 (1024–65535). Changing it restarts the server. You can also change the port passing --port to the MCP server.')
      .addText((text) =>
        text
          .setPlaceholder('3978')
          .setValue(String(this.plugin.settings.mcpPort))
          .onChange((value) => {
            const parsed = Number.parseInt(value.trim(), 10)
            if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
              void this.plugin.updateSettings({ mcpPort: parsed }).then(() => {
                const next = this.plugin.getMcpStatus()
                statusSetting.setDesc(
                  next.running
                    ? `Running — ${next.address}`
                    : `Stopped${next.error ? ` (${next.error})` : ''}`,
                )
                if (snippetCodeEl) snippetCodeEl.setText(buildSnippet())
              })
            }
          }),
      )

    new Setting(containerEl)
      .setName('Export roots')
      .setDesc('Extra absolute folders MCP export tools may write to (one path per line). The vault folder and system temp openpencil-exports folder are always allowed. Restart MCP clients after changing.')
      .addTextArea((area) => {
        area
          .setPlaceholder('/absolute/path/to/exports')
          .setValue(this.plugin.settings.exportRoots.join('\n'))
          .onChange((value) => {
            const roots = value
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
            void this.plugin.updateSettings({ exportRoots: roots })
          })
        area.inputEl.rows = 3
        area.inputEl.style.width = '100%'
      })

    const snippetSetting = new Setting(containerEl)
      .setName('Client config snippet')
      .setDesc('Paste into an MCP client that launches a stdio server (Claude Desktop, Cursor, and others). Drag to select part of it; Copy takes the whole snippet.')
      .addButton((btn) =>
        btn.setButtonText('Copy').onClick(() => {
          if (!copyText(buildSnippet())) {
            new Notice('Could not copy. Select the snippet and copy it by hand.')
            return
          }
          btn.setButtonText('Copied')
          window.setTimeout(() => btn.setButtonText('Copy'), 1500)
        }),
      )

    const pre = snippetSetting.settingEl.createEl('pre', { cls: 'openpencil-mcp-snippet' })
    // Selectable by a drag: the text must not be user-select: none, which Obsidian's own rules could impose.
    pre.style.userSelect = 'text'
    pre.style.setProperty('-webkit-user-select', 'text')
    pre.style.overflowX = 'auto'
    pre.style.marginTop = '8px'
    snippetCodeEl = pre.createEl('code', { text: buildSnippet() })
  }
}

class PlaceFileModal extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private onPick: (file: TFile) => void,
    private extensions: Set<string> = PLACEABLE_EXTENSIONS,
    placeholder = 'Place image or SVG from vault…',
  ) {
    super(app)
    this.setPlaceholder(placeholder)
  }
  getItems(): TFile[] {
    return this.app.vault.getFiles().filter((f) => this.extensions.has(f.extension.toLowerCase()))
  }
  getItemText(file: TFile): string {
    return file.path
  }
  onChooseItem(file: TFile): void {
    this.onPick(file)
  }
}

function menuTitle(label: string, shortcut?: string): string | DocumentFragment {
  if (!shortcut) return label
  const frag = document.createDocumentFragment()
  const title = document.createElement('span')
  title.className = 'op-menu-label'
  title.textContent = label
  const kbd = document.createElement('span')
  kbd.className = 'op-menu-kbd'
  kbd.textContent = shortcut
  frag.append(title, '  ', kbd)
  return frag
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}
function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
function reportError(prefix: string, e: unknown) {
  console.error('[openpencil]', prefix, e)
  new Notice(`${prefix}: ${message(e)}`)
}
