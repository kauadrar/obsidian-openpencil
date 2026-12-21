// Export plan rules (spec 43): the button label, the zip name, duplicate rows, and clashing file names. Pure, so
// the unit tests run without the editor.

export type ExportTargetKind = 'page' | 'node' | 'selection'

/** The export button's label: the page name, the one layer's name, or the number of selected layers. */
export function exportButtonLabel(kind: ExportTargetKind, name: string, count: number): string {
  if (kind === 'selection' && count > 1) return `Export ${count} layers`
  if (kind === 'page') return `Export ${name || 'page'}`
  return `Export ${name || 'Export'}`
}

/** The zip's file name: the button label without its "Export " prefix. */
export function zipFileName(label: string): string {
  return `${label.replace(/^Export /, '')}.zip`
}

/** Rows with the same format and scale are exported once; `duplicates` counts the rows that were dropped. */
export function dedupeSettings<S extends { format: string; scale: number }>(settings: readonly S[]): { settings: S[]; duplicates: number } {
  const seen = new Set<string>()
  const kept: S[] = []
  for (const s of settings) {
    const key = `${s.format}@${s.scale}`
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(s)
  }
  return { settings: kept, duplicates: settings.length - kept.length }
}

/** A file name not in `taken`: "name.ext" becomes "name-2.ext", then "name-3.ext", and so on. */
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`
    if (!taken.has(candidate)) return candidate
  }
}
