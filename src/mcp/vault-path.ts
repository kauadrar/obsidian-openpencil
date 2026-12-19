// The SDK resolves a document path to an absolute path on this computer, but Obsidian's vault API takes
// vault-relative paths and adds the vault folder itself. Strips the vault folder when present; other paths pass
// through unchanged.
export function toVaultPath(base: string, path: string): string {
  const p = path.replace(/\\/g, '/')
  const root = base.replace(/\\/g, '/').replace(/\/+$/, '')
  return root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p
}
