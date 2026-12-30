// Routing for the stdio MCP bridge (spec 34). Pure: no I/O, so the node test runner can load it. Each tool call
// goes to the running Obsidian plugin when its endpoint answers; otherwise it runs on the .fig file on disk, and a
// tool that needs live state says Obsidian is not running instead of guessing.

/**
 * Tools that need the running editor: the selection, the viewport, which page or tab is showing, undo and redo, eval,
 * and the plugin's settings. Document files are not in this list: the stdio bin works on them on disk (create, open,
 * save, list and close, under the vault root), so they work with Obsidian closed too.
 */
export const LIVE_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'set_selection',
  'set_viewport',
  'zoom_to_fit',
  'switch_page',
  'activate_document',
  'eval',
  'undo',
  'redo',
  'get_settings',
  'update_settings',
  'prototype_get_state',
  'prototype_list_frames',
  'prototype_list_device_presets',
  'prototype_add_flow',
  'prototype_rename_flow',
  'prototype_remove_flow',
  'prototype_add_interaction',
  'prototype_update_interaction',
  'prototype_remove_interaction',
  'prototype_clear_node_interactions',
  'prototype_get_presentation_settings',
  'prototype_set_presentation_settings',
  'prototype_set_flow_presentation',
  'prototype_present_open',
  'prototype_present_close',
  'prototype_present_back',
  'prototype_present_forward',
  'prototype_present_restart',
  'prototype_present_switch_flow',
  'prototype_present_set_controls',
  'prototype_present_get_state',
  'prototype_present_tap',
  'prototype_present_screenshot',
])

export type Route = { kind: 'live' } | { kind: 'disk' } | { kind: 'unavailable'; message: string }

/**
 * Where a tool call goes. `liveReachable` is whether the plugin's endpoint answered; `portNote` says the port was
 * not reachable so the response can say it fell back to disk (spec 34, edge cases).
 */
export function routeTool(tool: string, liveReachable: boolean): Route {
  if (liveReachable) return { kind: 'live' }
  if (LIVE_ONLY_TOOLS.has(tool)) {
    return {
      kind: 'unavailable',
      message: `"${tool}" needs Obsidian to be running with the design open. Start Obsidian, then try again.`,
    }
  }
  return { kind: 'disk' }
}
