// A tool error worded 'CODE: message', or a result over the size limit, states its code as a field on the live and
// stdio servers: a JSON reply gains `code`, and a bare text reply becomes {error: text, code}. Shared by both.
import type { McpServer } from '@modelcontextprotocol/server'

type Reply = { content?: Array<{ type: string; text?: string }>; isError?: boolean }
type Callback = (...args: unknown[]) => Promise<Reply>

const CODED_MESSAGE = /^([A-Z][A-Z0-9_]+):/
// The SDK's size limit refusal (`resultTooLargeMessage`) and its root check (`resolveSafePath`) have no code of their own.
const TOO_LARGE_MESSAGE = / is too large \(\d+KB, limit \d+KB\)\./
const OUTSIDE_ROOT_MESSAGE = /^Path is outside the allowed roots?(:|$)/

function codeOf(message: unknown): string | undefined {
  if (typeof message !== 'string') return undefined
  if (TOO_LARGE_MESSAGE.test(message)) return 'RESULT_TOO_LARGE'
  if (OUTSIDE_ROOT_MESSAGE.test(message)) return 'PATH_OUTSIDE_ALLOWED_ROOTS'
  return CODED_MESSAGE.exec(message)?.[1]
}

function parseObject(text: string): { error?: unknown; code?: unknown } | null {
  if (!text.startsWith('{')) return null
  try {
    return JSON.parse(text) as { error?: unknown; code?: unknown }
  } catch {
    return null
  }
}

const DETAIL_KEYS = ['document_id', 'hint', 'reason'] as const

/** What a thrown error says beside its message: on the error itself, or in a prototype error's `details`. */
export function detailsOf(err: Error): Record<string, unknown> {
  const source = { ...(err as { details?: Record<string, unknown> }).details, ...err } as Record<string, unknown>
  return Object.fromEntries(DETAIL_KEYS.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]))
}

function withErrorCode(reply: Reply): Reply {
  const [first, ...rest] = reply.content ?? []
  if (first?.type !== 'text' || !first.text) return reply
  const parsed = parseObject(first.text)
  // Bare text is an error only when the reply says so; a successful result may be any text.
  const body = parsed ?? (reply.isError ? { error: first.text } : null)
  const code = codeOf(body?.error)
  if (!code || body?.code !== undefined) return reply
  return { ...reply, content: [{ ...first, text: JSON.stringify({ ...body, code }) }, ...rest] }
}

/** Wraps `server.registerTool`, so every tool registered from here on replies with the `code` of its error. */
export function addErrorCodes(server: McpServer): void {
  const register = (server.registerTool as Function).bind(server)
  server.registerTool = ((name: string, config: unknown, cb: Callback) =>
    register(name, config, async (...args: unknown[]) => {
      try {
        return withErrorCode(await cb(...args))
      } catch (err) {
        // The SDK would reply with this message as bare text.
        if (!(err instanceof Error) || !codeOf(err.message)) throw err
        const text = JSON.stringify({ error: err.message, ...detailsOf(err) })
        return withErrorCode({ content: [{ type: 'text', text }], isError: true })
      }
    })) as McpServer['registerTool']
}
