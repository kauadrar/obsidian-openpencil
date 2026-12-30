// Tool error replies on stdio keep what the failure carried. The SDK and the shared tool wrappers reply with the
// message of a thrown error only, which would drop `code` and the details of a plugin's or a core tool's error.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { McpServer } from '@modelcontextprotocol/server'

type Reply = { content?: Array<{ type: string; text?: string }>; isError?: boolean }
type PayloadError = Error & { payload: Record<string, unknown> }
type Callback = (args: unknown, extra: unknown) => Promise<Reply>

function hasPayload(err: unknown): err is PayloadError {
  return err instanceof Error && typeof (err as Partial<PayloadError>).payload === 'object'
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
          if (hasPayload(err)) return payloadReply(err)
          throw err
        }
      })
    })) as McpServer['registerTool']

  return async (body) => {
    try {
      return await send(body)
    } catch (err) {
      const call = calls.getStore()
      if (call && hasPayload(err)) call.error = err
      throw err
    }
  }
}
