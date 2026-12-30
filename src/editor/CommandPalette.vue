<script setup lang="ts">
// In-design command search (Mod+K) built on @open-pencil/vue CommandPaletteRoot (spec 51).
import { computed, nextTick, onMounted, ref } from 'vue'
import type { Editor } from '@open-pencil/core'
import { useMenuModel } from '@open-pencil/vue/editor/menu-model'
import { CommandPaletteRoot, type CommandPaletteItem, type CommandPaletteUI } from '@open-pencil/vue/primitives/CommandPalette'
import { buildCommandPaletteGroups, PALETTE_LABELS } from './command-palette'

const props = defineProps<{
  editor: Editor
  recentPageIds: readonly string[]
}>()

const emit = defineEmits<{
  close: []
}>()

const dialogRef = ref<HTMLElement | null>(null)
const { appMenu } = useMenuModel()

const ui: CommandPaletteUI = {
  root: 'op-cmdk-root',
  back: 'op-cmdk-back',
  searchWrapper: 'op-cmdk-search-wrap',
  search: 'op-cmdk-search',
  content: 'op-cmdk-content',
  group: 'op-cmdk-group',
  label: 'op-cmdk-label',
  item: 'op-cmdk-item',
  itemIcon: 'op-cmdk-item-icon',
  itemLabel: 'op-cmdk-item-label',
  itemDescription: 'op-cmdk-item-desc',
  shortcut: 'op-cmdk-shortcut',
  key: 'op-cmdk-key',
  empty: 'op-cmdk-empty',
}

const groups = computed(() => {
  const pages = props.editor.graph.getPages().map((p) => ({
    id: p.id,
    name: p.name,
    divider: (p as { isDivider?: boolean }).isDivider,
  }))
  return buildCommandPaletteGroups({
    pages,
    currentPageId: props.editor.state.currentPageId,
    recentPageIds: props.recentPageIds,
    switchPage: (id) => props.editor.switchPage(id),
    appMenu: appMenu.value,
    close: () => emit('close'),
  })
})

function onSelect(item: CommandPaletteItem) {
  if (item.disabled || item.children?.length) return
  // onSelect in buildCommandPaletteGroups already calls item action and close.
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  void nextTick(() => {
    const input = dialogRef.value?.querySelector('input[type="search"]') as HTMLInputElement | null
    input?.focus()
  })
})
</script>

<template>
  <div class="op-cmdk-backdrop" @mousedown.self="emit('close')" @keydown="onKeydown">
    <div ref="dialogRef" class="op-cmdk-dialog" role="dialog" aria-label="Command palette">
      <CommandPaletteRoot
        :groups="groups"
        :labels="PALETTE_LABELS"
        :ui="ui"
        :result-limit="50"
        @select="onSelect"
      />
    </div>
  </div>
</template>
