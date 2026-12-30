// Tool error replies on stdio keep what the failure carried. The SDK and the shared tool wrappers reply with the
// message of a thrown error only, which would drop `code` and the details of a plugin's or a core tool's error.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { McpServer } from '@modelcontextprotocol/server'
import { detailsOf } from '../mcp/error-code.ts'

type Reply = { content?: Array<{ type: string; text?: string }>; isError?: boolean }
type PayloadError = Error & { payload: Record<string, unknown> }
type Callback = (args: unknown, extra: unknown) => Promise<Reply>

/** The error with its payload: the reply it came from, else the details it was thrown with. */
function withPayload(err: unknown): PayloadError | undefined {
  if (!(err instanceof Error)) return undefined
  if (typeof (err as Partial<PayloadError>).payload === 'object') return err as PayloadError
  const details = detailsOf(err)
  if (Object.keys(details).length === 0) return undefined
  return Object.assign(err, { payload: { error: err.message, ...details } })
}

const payloadReply = (err: PayloadError): Reply => ({
  content: [{ type: 'text', text: JSON.stringify(err.payload) }],
  isError: true,
})

/**
 * Wraps `server.registerTool` and `send`, so an error reply made from the message of a failed RPC carries that
 * error's whole payload. Returns the sender the tools must use. A reply a tool worded itself is left alone.
 */
export function keepErrorPayloads<Body>(
  server: McpServer,
  send: (body: Body) => Promise<unknown>,
): (body: Body) => Promise<unknown> {
  const calls = new AsyncLocalStorage<{ error?: PayloadError }>()
  const register = (server.registerTool as Function).bind(server)
  server.registerTool = ((name: string, config: unknown, cb: Callback) =>
    register(name, config, (args: unknown, extra: unknown) => {
      const call: { error?: PayloadError } = {}
      return calls.run(call, async () => {
        try {
          const reply = await cb(args, extra)
          const message = call.error?.message
          const text = reply.content?.[0]?.text
          const isBare = reply.isError && message !== undefined && (text === message || text === JSON.stringify({ error: message }))
          return isBare ? payloadReply(call.error!) : reply
        } catch (err) {
          const kept = withPayload(err)
          if (kept) return payloadReply(kept)
          throw err
        }
      })
    })) as McpServer['registerTool']

  return async (body) => {
    try {
      return await send(body)
    } catch (err) {
      const call = calls.getStore()
      const kept = withPayload(err)
      if (call && kept) call.error = kept
      throw err
    }
  }
}
