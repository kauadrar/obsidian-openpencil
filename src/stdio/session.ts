// The plugin's MCP endpoint is a streamable HTTP session: a client sends initialize, then notifications/initialized,
// and every later request carries the mcp-session-id it was given. This keeps one such session for the bin, opened
// on first use and reopened when the plugin has restarted. No auth header is sent. Node-only.

const MCP_URL = (port: number) => `http://127.0.0.1:${port}/mcp`
const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }

interface Session {
  id: string
}

let session: Session | null = null
let nextId = 1

async function post(port: number, body: unknown, sessionId?: string, timeoutMs = 10000): Promise<Response> {
  return await fetch(MCP_URL(port), {
    method: 'POST',
    headers: sessionId ? { ...HEADERS, 'mcp-session-id': sessionId } : HEADERS,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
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
    const init = await post(port, {
      jsonrpc: '2.0',
      id: nextId++,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'openpencil-mcp-stdio', version: '0.5.0' } },
    })
    const id = init.headers.get('mcp-session-id')
    if (!init.ok || !id) return null
    await envelopeOf(init)
    await post(port, { jsonrpc: '2.0', method: 'notifications/initialized' }, id)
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
export async function callLive(port: number, tool: string, args: unknown): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = await liveSession(port)
    if (!id) throw new Error('Obsidian is running, but the OpenPencil endpoint did not start a session')
    const res = await post(port, { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name: tool, arguments: args ?? {} } }, id)
    if (res.status === 400 || res.status === 404) {
      dropSession()
      continue
    }
    const envelope = await envelopeOf(res)
    if (envelope.error) throw new Error(envelope.error.message ?? 'Plugin error')
    return envelope.result
  }
  throw new Error('The OpenPencil endpoint rejected the session twice')
}
