// Obsidian defers the views of background tabs: the tab holds the document, but no editor view exists yet.
// Pure module: no Vue, Obsidian, or Node imports.

export interface DeferrableLeaf {
  getViewState(): { state?: { file?: unknown } }
  loadIfDeferred?: () => Promise<void>
}

/** The tab holding `path` (vault-relative), with its view loaded. */
export async function loadTab<L extends DeferrableLeaf>(leaves: L[], path: string): Promise<L | undefined> {
  const leaf = leaves.find((candidate) => candidate.getViewState().state?.file === path)
  await leaf?.loadIfDeferred?.()
  return leaf
}
