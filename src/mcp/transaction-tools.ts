// MCP tool definitions and Valibot schemas for Spec 57 R7 named transactions.
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'

export interface TransactionToolDef {
  name: string
  description: string
  schema: ReturnType<typeof v.strictObject>
}

export const TRANSACTION_MCP_TOOLS: readonly TransactionToolDef[] = [
  {
    name: 'begin_transaction',
    description:
      'Start a named transaction on an open document (one active transaction per document). Holds autosave until commit or rollback. Returns { transaction_id, name, started_at }.',
    schema: v.strictObject({
      document_id: v.optional(v.string()),
      path: v.optional(v.string()),
      page_id: v.optional(v.string()),
      name: v.optional(v.string()),
    }),
  },
  {
    name: 'commit_transaction',
    description:
      'Commit an active transaction, releasing held autosave and flushing the document. Returns { committed: true, transaction_id, steps }.',
    schema: v.strictObject({
      transaction_id: v.string(),
    }),
  },
  {
    name: 'rollback_transaction',
    description:
      'Roll back an active transaction, reverting its steps and discarding held autosave. Returns { rolled_back: true, transaction_id, steps }.',
    schema: v.strictObject({
      transaction_id: v.string(),
    }),
  },
]

type McpToolResult = {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

export function registerTransactionMcpTools(
  mcpServer: McpServer,
  callDocTool: (command: string, args: Record<string, unknown>) => Promise<McpToolResult>,
): void {
  for (const tool of TRANSACTION_MCP_TOOLS) {
    mcpServer.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: toolStandardJSONSchema(tool.schema),
      },
      (args: Record<string, unknown>) => callDocTool(tool.name, args),
    )
  }
}
