// Routing for the stdio MCP bridge (spec 34 / spec 57). Pure: no I/O, so the node test runner can load it.
// Each tool call goes to the running Obsidian plugin when its endpoint answers; when a probe fails within 60 s of
// a successful live reply, the plugin is treated as busy (never falls back to disk); otherwise it runs on the .fig
// file on disk, and a tool that needs live state says Obsidian is not running instead of guessing.

/**
 * Tools that need the running editor: the selection, the viewport, which page or tab is showing, undo and redo, eval,
 * transactions, and the plugin's settings. Document files are not in this list: the stdio bin works on them on disk
 * (create, open, save, list and close, under the vault root), so they work with Obsidian closed too.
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
  'begin_transaction',
  'commit_transaction',
  'rollback_transaction',
  'prototype_get_state',
  'prototype_list_frames',
  'prototype_audit',
  'prototype_list_device_presets',
  'prototype_add_flow',
  'prototype_rename_flow',
  'prototype_remove_flow',
  'prototype_add_interaction',
  'prototype_batch_interactions',
  'prototype_propagate_interactions',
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
  'tokenize_selection',
])

export type Route = { kind: 'live' } | { kind: 'disk' } | { kind: 'unavailable'; message: string }

/** Window after the last successful live reply during which a probe failure means "busy", not "closed" (Spec 57 R9.1). */
export const RECENT_LIVE_WINDOW_MS = 60_000

export function obsidianNotRunningMessage(tool: string): string {
  return `OBSIDIAN_NOT_RUNNING: "${tool}" needs Obsidian to be running with the design open. Start Obsidian, then try again.`
}

/**
 * Where a tool call goes. `liveReachable` is whether the plugin's endpoint answered.
 * When `liveReachable` is false and `recentlyLive` is true (Spec 57 R9.1), returns `unavailable` with `EDITOR_BUSY`
 * so callers never silently fall back to disk under an open tab (F5 / F6).
 */
export function routeTool(tool: string, liveReachable: boolean, recentlyLive = false): Route {
  if (liveReachable) return { kind: 'live' }
  if (recentlyLive) {
    return {
      kind: 'unavailable',
      message: `EDITOR_BUSY: Obsidian plugin did not respond in time for "${tool}". Retry shortly.`,
    }
  }
  if (LIVE_ONLY_TOOLS.has(tool)) {
    return {
      kind: 'unavailable',
      message: obsidianNotRunningMessage(tool),
    }
  }
  return { kind: 'disk' }
}
