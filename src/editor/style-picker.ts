// Shared style picker rules (spec 42): what the picker shows and which bind call a choice makes. Pure, with
// type-only imports, so the unit tests run without the editor.
export interface StyleChoice {
  id: string
  name: string
}

/** The styles whose name contains the search text, case-insensitively, in their order. */
export function styleMatches<S extends StyleChoice>(styles: readonly S[], query: string): S[] {
  const q = query.trim().toLowerCase()
  if (q === '') return [...styles]
  return styles.filter((s) => s.name.toLowerCase().includes(q))
}

/** The picker shows when the document has styles of this kind, or when one is already applied. */
export function pickerVisible(styleCount: number, applied: boolean): boolean {
  return styleCount > 0 || applied
}

/** The name of the applied style, or null when none is applied or its style was deleted from the file. */
export function appliedStyleName(styles: readonly StyleChoice[], styleId: string | null): string | null {
  if (styleId === null) return null
  return styles.find((s) => s.id === styleId)?.name ?? null
}

/** The bind call a picker choice makes: "" is None and detaches the style, anything else binds that style. */
export function styleAction(choice: string): { kind: 'unbind' } | { kind: 'bind'; id: string } {
  return choice === '' ? { kind: 'unbind' } : { kind: 'bind', id: choice }
}
