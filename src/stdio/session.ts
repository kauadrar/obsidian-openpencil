// The plugin's MCP endpoint is a streamable HTTP session: a client sends initialize, then notifications/initialized,
// and every later request carries the mcp-session-id it was given. This keeps one such session for the bin, opened
// on first use and reopened when the plugin has restarted. No auth header is sent. Node-only.

import { mcpError } from '../mcp/errors.ts'

const MCP_URL = (port: number) => `http://127.0.0.1:${port}/mcp`
const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }

/** Run-time limit (10 s) + queue allowance (30 s) per Spec 57 R2.4. */
export const DEFAULT_LIVE_CALL_TIMEOUT_MS = 40_000

interface Session {
  id: string
}

let session: Session | null = null
let nextId = 1

async function post(
  port: number,
  body: unknown,
  sessionId?: string,
  timeoutMs = DEFAULT_LIVE_CALL_TIMEOUT_MS,
): Promise<Response> {
  try {
    return await fetch(MCP_URL(port), {
      method: 'POST',
      headers: sessionId ? { ...HEADERS, 'mcp-session-id': sessionId } : HEADERS,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw mcpError('TIMEOUT', `plugin call exceeded ${timeoutMs} ms`, { retryable: false, mayHaveApplied: true })
    }
    throw err
  }
}

/** The text of an SSE or JSON response: the JSON-RPC envelope, with any `data:` framing removed. */
async function envelopeOf(res: Response): Promise<{ result?: unknown; error?: { message?: string } }> {
  const text = await res.text()
  const data = text.includes('data:') ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('') : text
  return JSON.parse(data || '{}')
}

/** Opens a session: initialize, then notifications/initialized. Returns the session id, or null if the plugin refuses. */
export async function openSession(port: number): Promise<string | null> {
  try {
    const init = await post(
      port,
      {
        jsonrpc: '2.0',
        id: nextId++,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'openpencil-mcp-stdio', version: '0.5.0' } },
      },
      undefined,
      10_000,
    )
    const id = init.headers.get('mcp-session-id')
    if (!init.ok || !id) return null
    await envelopeOf(init)
    await post(port, { jsonrpc: '2.0', method: 'notifications/initialized' }, id, 10_000)
    return id
  } catch {
    return null
  }
}

/** A session for `port`, opened on first use. */
export async function liveSession(port: number): Promise<string | null> {
  if (session) return session.id
  const id = await openSession(port)
  session = id ? { id } : null
  return id
}

/** Forgets the session, so the next call opens a new one (after the plugin restarted, for example). */
export function dropSession(): void {
  session = null
}

/** Calls one tool on the plugin in the bin's session. Throws on a plugin error; reopens the session once if it expired. */
export async function callLive(
  port: number,
  tool: string,
  args: unknown,
  timeoutMs = DEFAULT_LIVE_CALL_TIMEOUT_MS,
): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = await liveSession(port)
    if (!id) throw mcpError('EDITOR_BUSY', 'Obsidian is running, but the OpenPencil endpoint did not start a session')
    const res = await post(
      port,
      { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name: tool, arguments: args ?? {} } },
      id,
      timeoutMs,
    )
    if (res.status === 400 || res.status === 404) {
      dropSession()
      continue
    }
    const envelope = await envelopeOf(res)
    if (envelope.error) throw new Error(envelope.error.message ?? 'Plugin error')
    return envelope.result
  }
  throw mcpError('EDITOR_BUSY', 'The OpenPencil endpoint rejected the session twice')
}
