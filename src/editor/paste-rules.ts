// Paste rules (spec 46): the messages and the choices that paste to replace, paste properties and
// paste here make. Kept apart from the clipboard so they can be tested without an editor.
import type { Vector } from '@open-pencil/scene-graph/primitives'

export const COPY_PROPERTIES_FIRST = 'Copy properties first'
export const NO_PROPERTIES_TAKEN = 'No layer took the properties'

/** Paste to replace replaces the selection; with nothing selected it behaves as Paste here. */
export function replaceSelectionFor(selectedCount: number): boolean {
  return selectedCount > 0
}

/** Says how many layers changed when properties were pasted. */
export function propertiesNotice(changed: number): string {
  if (changed <= 0) return NO_PROPERTIES_TAKEN
  return changed === 1 ? 'Pasted properties to 1 layer' : `Pasted properties to ${changed} layers`
}

/** Paste to replace with several layers selected says that only the first was replaced; null for one. */
export function replaceNotice(selectedCount: number): string | null {
  return selectedCount > 1 ? 'Replaced the first selected layer and removed the others' : null
}

/** Where Paste here puts the layers: the last canvas point under the pointer, or null for the default. */
export function pasteAnchor(point: Vector | null): Vector | undefined {
  return point ?? undefined
}

/** Why Paste to replace cannot work on a layer inside a component instance, or null when it can. */
export const REPLACE_IN_INSTANCE_NOTE =
  'This layer is inside a component instance, so it cannot be replaced. Detach the instance or edit the component.'

/**
 * Whether the selection can be replaced. The SDK only lets a layer change where its parent accepts children, so a
 * layer inside an instance's locked interior is refused — silently, until now (0.6.2-beta.3).
 */
export function replaceRefusal(parentAcceptsChildren: readonly boolean[]): string | null {
  return parentAcceptsChildren.some((accepts) => !accepts) ? REPLACE_IN_INSTANCE_NOTE : null
}
