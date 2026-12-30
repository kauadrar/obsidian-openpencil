// MCP tool definitions and Valibot schemas for all Spec 60 token/variable/style tools.
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import { VARIABLE_TYPES } from '@open-pencil/scene-graph'
import * as v from 'valibot'
import { BIND_FIELD_PATHS } from './bind.ts'
import { ENHANCED_SELECTION_TOOLS, SELECTION_MCP_TOOLS } from './selection.ts'
import { ANALYZE_SPACING_DESCRIPTION, ANALYZE_SPACING_SCHEMA } from '../../../stdio/spec62/tools.ts'

const commonDocArgs = {
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
}

const VALUE_FORMATS =
  'hex for COLOR, a number for FLOAT, true or false for BOOLEAN, 250ms or 0.25s for TIMING, and for EASING a preset or CSS cubic-bezier()'

export interface TokenToolDef {
  name: string
  description: string
  schema: ReturnType<typeof v.strictObject>
  mutates: boolean
}

/**
 * Core tool names replaced by enhanced Spec 60 wrappers (same name, additive schemas/outputs).
 * These are passed to `registerTools(..., { policy: { disabledTools } })` so `tools/list` exposes
 * the enhanced schemas without modifying `node_modules/@open-pencil/*`.
 */
export const ENHANCED_CORE_TOKEN_TOOLS: readonly string[] = [
  'create_collection',
  'create_variable',
  'set_variable',
  'get_variable',
  'list_variables',
  'bind_variable',
  'list_collections',
  'analyze_spacing',
  'analyze_colors',
  'import_design_tokens',
  ...ENHANCED_SELECTION_TOOLS,
]

export const TOKENS_MCP_TOOLS: readonly TokenToolDef[] = [
  // ── P0-A: Mode & naming CRUD ──────────────────────────────────────────────
  {
    name: 'create_mode',
    mutates: true,
    description:
      'Add a mode to a variable collection (by ID or exact name). Optionally pass source_mode to copy values from an existing mode. Refuses duplicate names (DUPLICATE_NAME). One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      collection: v.string(),
      name: v.string(),
      source_mode: v.optional(v.string()),
    }),
  },
  {
    name: 'rename_mode',
    mutates: true,
    description:
      'Rename a mode in a variable collection (ID or exact name). Refuses duplicate or empty names. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      collection: v.string(),
      mode: v.string(),
      name: v.string(),
    }),
  },
  {
    name: 'delete_mode',
    mutates: true,
    description:
      'Delete a mode from a variable collection. Refuses deleting the only mode (LAST_MODE). Refuses deleting the default mode (DEFAULT_MODE) unless set_default_to names another mode. Supports dry_run. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      collection: v.string(),
      mode: v.string(),
      set_default_to: v.optional(v.string()),
      dry_run: v.optional(v.boolean()),
    }),
  },
  {
    name: 'set_default_mode',
    mutates: true,
    description:
      'Set the default mode of a variable collection (ID or exact name). One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      collection: v.string(),
      mode: v.string(),
    }),
  },
  {
    name: 'rename_variable',
    mutates: true,
    description: 'Rename a variable by ID. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      name: v.string(),
    }),
  },
  {
    name: 'rename_collection',
    mutates: true,
    description: 'Rename a variable collection by ID or exact name. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      name: v.string(),
    }),
  },

  // ── P0-A / P1-A: Enhanced core variable/collection tools ──────────────────
  {
    name: 'create_collection',
    mutates: true,
    description:
      'Create a new variable collection. Optionally pass modes (array of mode names; first renames default) and default_mode.',
    schema: v.strictObject({
      ...commonDocArgs,
      name: v.string(),
      modes: v.optional(v.array(v.string())),
      default_mode: v.optional(v.string()),
    }),
  },
  {
    name: 'create_variable',
    mutates: true,
    description:
      `Create a new variable in a collection (by ID or exact name). Pass value to populate every mode, and/or values (map of mode ID/name to value) to set per-mode values in one call. All values are validated before creation. Formats: ${VALUE_FORMATS}.`,
    schema: v.strictObject({
      ...commonDocArgs,
      name: v.string(),
      type: v.picklist(VARIABLE_TYPES),
      collection_id: v.string(),
      value: v.optional(v.string()),
      values: v.optional(v.record(v.string(), v.string())),
    }),
  },
  {
    name: 'set_variable',
    mutates: true,
    description:
      `Set the value of a variable for a specific mode (ID or exact name in the variable's collection). Give exactly one of value, formula, or css. Formats: ${VALUE_FORMATS}.`,
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      mode: v.string(),
      value: v.optional(v.string()),
      formula: v.optional(v.string()),
      css: v.optional(v.string()),
    }),
  },

  {
    name: 'get_variable',
    mutates: false,
    description:
      'Get a variable by ID with scopes (always present as an array) and metadata (description, code_syntax).',
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
    }),
  },
  {
    name: 'list_variables',
    mutates: false,
    description:
      'List design variables, optionally filtered by query, collection, or type. Each item includes scopes and metadata (description, code_syntax).',
    schema: v.strictObject({
      ...commonDocArgs,
      query: v.optional(v.string()),
      collection: v.optional(v.string()),
      type: v.optional(v.picklist(VARIABLE_TYPES)),
    }),
  },
  {
    name: 'bind_variable',
    mutates: true,
    description:
      'Bind a variable to a node property, unbind with variable_id: null, or bind composite textStyle atomically with field "textStyle" and value object of text subfields. Accepted field paths: ' +
      BIND_FIELD_PATHS,
    schema: v.strictObject({
      ...commonDocArgs,
      node_id: v.string(),
      field: v.string(),
      variable_id: v.optional(v.nullable(v.string())),
      value: v.optional(v.any()),
    }),
  },

  // ── P0-B: Batch binding & auto-tokenization ───────────────────────────────
  {
    name: 'batch_bind_variables',
    mutates: true,
    description:
      'Bind or unbind up to 10,000 variable-to-field operations atomically in one undo step. Supports composite field "textStyle" with object value. On rejection returns BATCH_VALIDATION_FAILED with sorted per-op errors. Supports dry_run (default false). Accepted field paths, besides textStyle: ' +
      BIND_FIELD_PATHS,
    schema: v.strictObject({
      ...commonDocArgs,
      operations: v.array(
        v.strictObject({
          node_id: v.string(),
          field: v.string(),
          variable_id: v.optional(v.nullable(v.string())),
          value: v.optional(v.any()),
        }),
      ),
      dry_run: v.optional(v.boolean()),
    }),
  },
  {
    name: 'bind_variables_by_value',
    mutates: true,
    description:
      'Auto-tokenize hard-coded COLOR (exact hex + alpha, solid fills/strokes/shadows) and FLOAT (exact default-mode match after alias resolution; formulas excluded) values to existing variables. Ambiguous matches are reported, never guessed. Defaults to dry_run: true.',
    schema: v.strictObject({
      ...commonDocArgs,
      scope: v.optional(v.strictObject({ ids: v.optional(v.array(v.string())) })),
      collection: v.optional(v.string()),
      types: v.optional(v.array(v.picklist(['COLOR', 'FLOAT']))),
      fields: v.optional(v.array(v.string())),
      dry_run: v.optional(v.boolean()),
    }),
  },
  {
    name: 'tokenize_selection',
    mutates: true,
    description:
      'Same as bind_variables_by_value, scoped to the current live editor selection. Defaults to dry_run: true. Live-only (returns NOT_LIVE when Obsidian is closed).',
    schema: v.strictObject({
      ...commonDocArgs,
      collection: v.optional(v.string()),
      types: v.optional(v.array(v.picklist(['COLOR', 'FLOAT']))),
      fields: v.optional(v.array(v.string())),
      dry_run: v.optional(v.boolean()),
    }),
  },

  // ── P1-B: Binding coverage ────────────────────────────────────────────────
  {
    name: 'list_collections',
    mutates: false,
    description:
      'List all variable collections with whole-document binding usage counts per VariableType (COLOR, FLOAT, STRING, BOOLEAN).',
    schema: v.strictObject({ ...commonDocArgs }),
  },
  {
    name: 'analyze_spacing',
    mutates: false,
    description: ANALYZE_SPACING_DESCRIPTION,
    schema: ANALYZE_SPACING_SCHEMA,
  },
  {
    name: 'analyze_colors',
    mutates: false,
    description:
      'Analyze color palette usage across the current page: solid fills, strokes, and shadow colors. Includes boundNodes and optional similar-color clusters.',
    schema: v.strictObject({
      ...commonDocArgs,
      limit: v.optional(v.number()),
      show_similar: v.optional(v.boolean()),
      threshold: v.optional(v.number()),
    }),
  },

  // ── P1-C: Style CRUD ──────────────────────────────────────────────────────
  {
    name: 'list_styles',
    mutates: false,
    description: 'List local TEXT, EFFECT, and PAINT styles (id, name, type, description).',
    schema: v.strictObject({
      ...commonDocArgs,
      type: v.optional(v.picklist(['TEXT', 'EFFECT', 'PAINT'])),
    }),
  },
  {
    name: 'create_style',
    mutates: true,
    description:
      'Create a TEXT, EFFECT, or PAINT style copied from an existing node (from_node_id). Refuses duplicate names within the same type, and a node with no fills (PAINT) or no effects (EFFECT). One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      type: v.picklist(['TEXT', 'EFFECT', 'PAINT']),
      name: v.string(),
      from_node_id: v.string(),
    }),
  },
  {
    name: 'rename_style',
    mutates: true,
    description: 'Rename an existing local style. Refuses duplicate names within its type. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      name: v.string(),
    }),
  },
  {
    name: 'delete_style',
    mutates: true,
    description:
      'Delete a local style. Layers using it keep their values and lose the style link. Supports dry_run to preview affected_nodes. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      dry_run: v.optional(v.boolean()),
    }),
  },
  {
    name: 'apply_style',
    mutates: true,
    description:
      'Apply a local TEXT, EFFECT, or PAINT style to one or more nodes (composite path for text/effect/paint styles). Pass empty style_id to detach. A stored PAINT or EFFECT style with nothing in it changes no node: applied is false and each id is in skipped with reason EMPTY_STYLE. One undo step.',
    schema: v.strictObject({
      ...commonDocArgs,
      ids: v.array(v.string()),
      style_id: v.string(),
      type: v.picklist(['TEXT', 'EFFECT', 'PAINT']),
    }),
  },

  // ── P2-A: Import ergonomics ───────────────────────────────────────────────
  {
    name: 'import_design_tokens',
    mutates: true,
    description:
      'Import W3C design token (DTCG) files as variables and text/effect styles. Each file accepts either text (string) or json (object); path is optional for a single file (defaults to tokens.json). Supports dry_run to plan without modifying the document.',
    schema: v.strictObject({
      ...commonDocArgs,
      files: v.array(
        v.strictObject({
          path: v.optional(v.string()),
          text: v.optional(v.string()),
          json: v.optional(v.record(v.string(), v.unknown())),
        }),
      ),
      add_missing: v.optional(v.boolean()),
      styles: v.optional(v.boolean()),
      dry_run: v.optional(v.boolean()),
    }),
  },
]

export function registerTokensMcpTools(
  mcpServer: McpServer,
  callDocTool: (
    command: string,
    args: Record<string, unknown>,
  ) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>,
): void {
  for (const tool of [...TOKENS_MCP_TOOLS, ...SELECTION_MCP_TOOLS]) {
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
