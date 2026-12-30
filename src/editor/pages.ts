import type { Editor } from '@open-pencil/core'

export function renamePageWithUndo(editor: Editor, pageId: string, name: string): void {
  const prevName = editor.graph.getNode(pageId)?.name
  if (prevName === undefined || prevName === name) return
  editor.recordEdit({ label: 'Rename page', selection: 'keep' }, () => editor.renamePage(pageId, name))
}

export function deletePageWithUndo(editor: Editor, pageId: string): void {
  const pages = editor.graph.getPages()
  if (pages.length <= 1) return
  if (!pages.some((p) => p.id === pageId)) return
  editor.recordEdit({ label: 'Delete page', selection: 'keep' }, () => editor.deletePage(pageId))
}

export function movePageWithUndo(editor: Editor, pageId: string, toIndex: number): void {
  const pages = editor.graph.getPages()
  const fromIndex = pages.findIndex((p) => p.id === pageId)
  if (fromIndex === -1 || fromIndex === toIndex) return
  editor.recordEdit({ label: 'Reorder pages', selection: 'keep' }, () => editor.movePage(pageId, toIndex))
}
