// The clipboard entries of the canvas and Layers context menus (spec 46) and the several-layer
// rename entry (spec 47). Kept apart from Shell.vue so the grouping and the enabled states can be tested.
import type { formatShortcut } from '@open-pencil/vue/editor/commands'
import type { ContextMenuEntry } from './context'

export interface ClipboardMenuActions {
  copy: () => void
  cut: () => void
  copySVG: () => void
  copyPNG: () => void
  pasteHere: () => void
  pasteToReplace: () => void
  copyProperties: () => void
  pasteProperties: () => void
}

export interface ClipboardMenuOptions {
  /** Whether any layer is selected; copy and properties need one. */
  hasSelection: boolean
  /** Whether the selection sits inside a component instance, where the SDK refuses a replacement. */
  replaceBlocked?: boolean
  /** Turns the editor's key form (such as `Mod+C`) into the text shown on the menu item. */
  format: typeof formatShortcut
  actions: ClipboardMenuActions
}

/**
 * Copy, Cut and Copy as, then Paste here and Paste to replace, then Copy properties and Paste
 * properties, each group closed by a separator. Paste to replace needs a selection: with nothing
 * selected it is disabled, as OpenPencil's menu shows it. Paste properties stays enabled with a
 * selection even when nothing was copied, so the "Copy properties first" note can say so.
 */
export function clipboardMenuEntries(opts: ClipboardMenuOptions): ContextMenuEntry[] {
  const { hasSelection, replaceBlocked = false, format, actions } = opts
  return [
    { label: 'Copy', shortcut: format('Mod+C'), disabled: !hasSelection, action: actions.copy },
    { label: 'Cut', shortcut: format('Mod+X'), disabled: !hasSelection, action: actions.cut },
    {
      label: 'Copy as',
      sub: [
        { label: 'Copy as SVG', disabled: !hasSelection, action: actions.copySVG },
        { label: 'Copy as PNG', disabled: !hasSelection, action: actions.copyPNG },
      ],
    },
    { separator: true },
    { label: 'Paste here', shortcut: format('Mod+V'), action: actions.pasteHere },
    {
      label: 'Paste to replace',
      shortcut: format('Mod+Shift+R'),
      // A layer inside an instance cannot be replaced, so the item is off rather than doing nothing when clicked.
      disabled: !hasSelection || replaceBlocked,
      action: actions.pasteToReplace,
    },
    { separator: true },
    { label: 'Copy properties', shortcut: format('Mod+Alt+C'), disabled: !hasSelection, action: actions.copyProperties },
    { label: 'Paste properties', shortcut: format('Mod+Alt+V'), disabled: !hasSelection, action: actions.pasteProperties },
    { separator: true },
  ]
}

/** "Rename N layers" for two or more selected layers, when the dialog can open; one layer renames inline. */
export function renameMenuEntries(selectedCount: number, open: (() => void) | null): ContextMenuEntry[] {
  if (!open || selectedCount < 2) return []
  return [{ label: `Rename ${selectedCount} layers`, action: open }, { separator: true }]
}
