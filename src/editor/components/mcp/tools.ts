// MCP tool definitions and Valibot schemas for new Spec 61 component/library tools.
// Existing core tools (`convert_to_components`, `list_components`,
// `set_behaviour`, `get_behaviour`, `list_libraries`, `insert_library_component`) are intercepted
// in executeEditorTool/executeHeadlessTool so we do not duplicate their registered MCP names.
// Core tools listed in `ENHANCED_CORE_COMPONENT_TOOLS` are disabled in core registration and
// re-registered with plugin-owned schemas here (`combine_as_variants`).
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'

const commonDocArgs = {
  document_id: v.optional(v.string()),
  path: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
}

export interface ComponentMcpToolDef {
  name: string
  description: string
  schema: ReturnType<typeof v.strictObject>
}

/**
 * Core tools whose schemas are owned by this plugin instead of `@open-pencil/core`.
 * Pass to `registerTools(..., { policy: { disabledTools } })` in both HTTP and stdio servers
 * so `tools/list` exposes the plugin schema with no duplicate registration.
 */
export const ENHANCED_CORE_COMPONENT_TOOLS: readonly string[] = [
  'combine_as_variants',
]

export const COMPONENT_MCP_TOOLS: readonly ComponentMcpToolDef[] = [
  {
    name: 'combine_as_variants',
    description:
      'Combine two or more COMPONENT nodes that share a parent into one COMPONENT_SET. Optional name sets the COMPONENT_SET name.',
    schema: v.strictObject({
      ...commonDocArgs,
      ids: v.pipe(v.array(v.string()), v.minLength(2)),
      name: v.optional(v.pipe(v.string(), v.maxLength(100))),
    }),
  },
  {
    name: 'publish_library',
    description:
      'Publish this document as a component library revision stored inside the file itself (root pluginData). Defaults to dry_run: true and returns a plan_token; pass dry_run: false with the plan_token to apply. Preserves existing asset keys across renames.',
    schema: v.strictObject({
      ...commonDocArgs,
      name: v.optional(v.string()),
      description: v.optional(v.string()),
      library_id: v.optional(v.string()),
      asset_ids: v.optional(v.array(v.string())),
      dry_run: v.optional(v.boolean()),
      plan_token: v.optional(v.string()),
    }),
  },
  {
    name: 'enable_library',
    description:
      'Enable, update pin/priority, or disable (enabled: false) a published .fig component library referenced by vault-relative library_path. Records the link in the consumer root pluginData under enabledLibraries and registers the cross-file ComponentCatalog.',
    schema: v.strictObject({
      ...commonDocArgs,
      library_path: v.string(),
      enabled: v.optional(v.boolean()),
      revision_id: v.optional(v.string()),
      priority: v.optional(v.number()),
    }),
  },
  {
    name: 'sync_library',
    description:
      'Sync outdated instances from enabled component libraries using planOutdatedLibraryInstances and updateLibraryDefinitions. Defaults to dry_run: true and returns a plan_token. Pinned libraries are never moved without an explicit revision_id. Orphaned overrides are preserved and reported.',
    schema: v.strictObject({
      ...commonDocArgs,
      library_id: v.optional(v.string()),
      revision_id: v.optional(v.string()),
      dry_run: v.optional(v.boolean()),
      keep_overrides: v.optional(v.boolean()),
      plan_token: v.optional(v.string()),
    }),
  },
  {
    name: 'replace_matching_with_instance',
    description:
      'Bulk replace matching INSTANCE nodes with instances of component_id using swapInstanceComponent in place (preserves node IDs, overrides, and wires). Defaults to dry_run: true and returns a plan_token. Limit max 500. Atomic: if any item fails precheck, nothing changes (PARTIAL_BLOCKED). mode: "create" (raw frames) requires Spec 58 wire remapping and is refused until available.',
    schema: v.strictObject({
      ...commonDocArgs,
      component_id: v.string(),
      match_ids: v.optional(v.array(v.string())),
      match_name: v.optional(v.string()),
      match_component_id: v.optional(v.string()),
      mode: v.optional(v.picklist(['swap', 'create'])),
      dry_run: v.optional(v.boolean()),
      plan_token: v.optional(v.string()),
      limit: v.optional(v.number()),
      allow_unmatched: v.optional(v.boolean()),
    }),
  },
  {
    name: 'add_variant',
    description:
      'Add a variant with the given axis values to a COMPONENT_SET. If that exact combination already exists, returns { alreadyExists: true, id } without changing the set.',
    schema: v.strictObject({
      ...commonDocArgs,
      set_id: v.string(),
      values: v.record(v.string(), v.string()),
      name: v.optional(v.string()),
    }),
  },
  {
    name: 'rename_variant',
    description:
      'Rename a variant component inside a COMPONENT_SET and sync its variant axis values from the new name. Refuses names that do not specify exactly the set axes.',
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      name: v.string(),
    }),
  },
  {
    name: 'set_variant_properties',
    description:
      'Update one or more variant axis values on a variant component or an instance of one. Subset allowed; unnamed axes keep their current value.',
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      values: v.record(v.string(), v.string()),
    }),
  },
  {
    name: 'layout_component_sets',
    description:
      'Arrange COMPONENT_SET nodes on a page in a non-overlapping grid with optional title text nodes above each set. Preserves set IDs and contents. Defaults to dry_run: true.',
    schema: v.strictObject({
      ...commonDocArgs,
      ids: v.optional(v.array(v.string())),
      columns: v.optional(v.number()),
      gap_x: v.optional(v.number()),
      gap_y: v.optional(v.number()),
      title: v.optional(v.picklist(['name', 'none'])),
      sort: v.optional(v.picklist(['name', 'current'])),
      dry_run: v.optional(v.boolean()),
      plan_token: v.optional(v.string()),
    }),
  },
]

export const COMPONENT_MCP_TOOL_NAMES: ReadonlySet<string> = new Set(
  COMPONENT_MCP_TOOLS.map((t) => t.name),
)

export function registerComponentMcpTools(
  mcpServer: McpServer,
  callDocTool: (
    command: string,
    args: Record<string, unknown>,
  ) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>,
): void {
  for (const tool of COMPONENT_MCP_TOOLS) {
    mcpServer.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: toolStandardJSONSchema(tool.schema),
      },
      (args) => callDocTool(tool.name, args as Record<string, unknown>),
    )
  }
}
