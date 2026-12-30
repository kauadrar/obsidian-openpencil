import type { CommandPaletteGroup, CommandPaletteItem, CommandPaletteLabels } from '@open-pencil/vue/primitives/CommandPalette'
import type { MenuEntry } from '@open-pencil/vue/editor/menu-model'
import { editorCommandShortcuts, formatShortcutKeys, type EditorCommandId } from '@open-pencil/vue/editor/commands'

export const PALETTE_LABELS: CommandPaletteLabels = {
  searchPlaceholder: 'Type a command or search…',
  searchLabel: 'Search commands',
  paletteLabel: 'Command palette',
  empty: 'No commands found.',
  back: 'Back',
}

export interface PalettePageInfo {
  id: string
  name: string
  divider?: boolean
}

function keysForEntry(entry: Exclude<MenuEntry, { separator: true }>): string[] | undefined {
  if (entry.id) {
    const bound = editorCommandShortcuts(entry.id as EditorCommandId)
    if (bound.length > 0) return formatShortcutKeys(bound[0])
  }
  if (entry.shortcut) {
    return entry.shortcut.split(/\s*\+\s*/).filter(Boolean)
  }
  return undefined
}

function flattenEntries(
  entries: readonly MenuEntry[],
  groupId: string,
  close: () => void,
  prefix = '',
): CommandPaletteItem[] {
  const out: CommandPaletteItem[] = []
  entries.forEach((entry, idx) => {
    if (entry.separator) return
    const label = prefix ? `${prefix} › ${entry.label}` : entry.label
    if (entry.sub && entry.sub.length > 0) {
      out.push(...flattenEntries(entry.sub, groupId, close, label))
      return
    }
    const keys = keysForEntry(entry)
    out.push({
      id: entry.id ?? `${groupId}:${idx}:${label}`,
      label,
      disabled: Boolean(entry.disabled),
      shortcut: keys && keys.length > 0 ? { keys } : undefined,
      onSelect: () => {
        entry.action?.()
        close()
      },
    })
  })
  return out
}

export function buildCommandPaletteGroups(opts: {
  pages: readonly PalettePageInfo[]
  currentPageId: string
  recentPageIds: readonly string[]
  switchPage: (pageId: string) => void
  appMenu: readonly { label: string; items: MenuEntry[] }[]
  close: () => void
}): CommandPaletteGroup[] {
  const groups: CommandPaletteGroup[] = []
  const realPages = opts.pages.filter((p) => !p.divider)

  if (realPages.length > 1) {
    const byId = new Map(realPages.map((p) => [p.id, p]))
    const recentItems: CommandPaletteItem[] = opts.recentPageIds
      .map((id) => byId.get(id))
      .filter((p): p is PalettePageInfo => Boolean(p) && p!.id !== opts.currentPageId)
      .slice(0, 3)
      .map((p) => ({
        id: `page.recent:${p.id}`,
        label: p.name,
        description: 'Recent page',
        keywords: ['page', 'switch', p.name],
        onSelect: () => {
          opts.switchPage(p.id)
          opts.close()
        },
      }))

    const allPageItems: CommandPaletteItem[] = realPages.map((p) => ({
      id: `page:${p.id}`,
      label: p.name,
      disabled: p.id === opts.currentPageId,
      keywords: ['page', p.name],
      onSelect: () => {
        opts.switchPage(p.id)
        opts.close()
      },
    }))

    groups.push({
      id: 'pages',
      label: 'Pages',
      items: [
        ...recentItems,
        {
          id: 'pages.goTo',
          label: 'Go to page…',
          keywords: ['page', 'switch', 'navigate'],
          children: allPageItems,
        },
      ],
    })
  }

  for (const menu of opts.appMenu) {
    const items = flattenEntries(menu.items, menu.label.toLowerCase(), opts.close)
    if (items.length > 0) {
      groups.push({
        id: `menu:${menu.label.toLowerCase()}`,
        label: menu.label,
        items,
      })
    }
  }

  return groups
}
