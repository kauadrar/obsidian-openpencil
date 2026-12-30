// Adds the optional `base_version` argument to every tool that changes a document, on the live and stdio servers.
import type { McpServer } from '@modelcontextprotocol/server'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import { isTokensMutatingCommand } from '../editor/tokens/mcp/handle.ts'
import { isSpec62MutatingCommand } from '../stdio/spec62/tools.ts'
import type { RPCSender } from './adapter.ts'

// The core marks these as mutating, but they only change the view or run arbitrary code.
const VIEW_ONLY = new Set(['switch_page', 'zoom_to_fit', 'set_selection', 'set_viewport'])

const MUTATIONS = new Set([
  ...ALL_TOOLS.filter((tool) => tool.mutates && !VIEW_ONLY.has(tool.name)).map((tool) => tool.name),
  'undo',
  'redo',
  ...['add_flow', 'rename_flow', 'remove_flow', 'add_interaction', 'batch_interactions', 'propagate_interactions',
    'update_interaction', 'remove_interaction', 'clear_node_interactions', 'set_presentation_settings',
    'set_flow_presentation'].map((name) => `prototype_${name}`),
  'combine_as_variants', 'publish_library', 'enable_library', 'sync_library', 'replace_matching_with_instance',
  'add_variant', 'rename_variant', 'set_variant_properties', 'layout_component_sets',
])

export function isDocumentMutation(name: string): boolean {
  return MUTATIONS.has(name) || isTokensMutatingCommand(name) || isSpec62MutatingCommand(name)
}

type Result = { issues?: unknown; value?: unknown }
type Standard = {
  validate(input: unknown): Result | Promise<Result>
  jsonSchema: { input(options: unknown): Record<string, unknown>; output(options: unknown): Record<string, unknown> }
}

function withBaseVersion(schema: { '~standard': Standard }): { '~standard': Standard } {
  const standard = schema['~standard']
  return {
    '~standard': {
      ...standard,
      validate(input: unknown) {
        if (!input || typeof input !== 'object' || !('base_version' in input)) return standard.validate(input)
        const { base_version, ...rest } = input as Record<string, unknown>
        if (!Number.isSafeInteger(base_version)) {
          return { issues: [{ message: 'base_version must be an integer', path: ['base_version'] }] }
        }
        const add = (result: Result) =>
          result.issues ? result : { value: { ...(result.value as object), base_version } }
        const result = standard.validate(rest)
        return result instanceof Promise ? result.then(add) : add(result)
      },
      jsonSchema: {
        ...standard.jsonSchema,
        input(options: unknown) {
          const json = standard.jsonSchema.input(options)
          const base_version = { type: 'integer', description: 'document_version this change is based on' }
          return { ...json, properties: { ...(json.properties as object), base_version } }
        },
      },
    },
  }
}

/** Wraps `server.registerTool`; call it after `addErrorCodes` and before any tool is registered. */
export function addBaseVersion(server: McpServer, sendRPC: RPCSender): void {
  const register = (server.registerTool as Function).bind(server)
  server.registerTool = ((name: string, config: { inputSchema?: { '~standard': Standard } }, cb: Function) => {
    if (!isDocumentMutation(name) || !config.inputSchema) return register(name, config, cb)
    // The SDK's undo and redo handlers forward only the target, which would drop base_version.
    const handler =
      name === 'undo' || name === 'redo'
        ? async ({ agent_name: _name, ...args }: Record<string, unknown>) => {
            const reply = (await sendRPC({ command: name, args })) as { ok?: boolean; result?: unknown; error?: string }
            const body = reply.ok === false ? { error: reply.error } : reply.result
            return { content: [{ type: 'text', text: JSON.stringify(body ?? {}) }], isError: reply.ok === false }
          }
        : cb
    return register(name, { ...config, inputSchema: withBaseVersion(config.inputSchema) }, handler)
  }) as McpServer['registerTool']
}
