// The stdio MCP bridge (spec 34): one process a client launches with command and args. A tool call goes to the
// running Obsidian plugin when its endpoint answers (no auth header, 127.0.0.1 only); otherwise it runs on the .fig
// file on disk. Node-only: it is the bin entry, not part of the plugin bundle.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

export interface BridgeOptions {
  port: number
  /** Directory the file-scoped tools may read and write. */
  root: string
}

/** Default liveness probe timeout (Spec 57 R9.2). Overridable via OPENPENCIL_MCP_PROBE_MS. */
export const DEFAULT_PROBE_TIMEOUT_MS = 2000

export function configuredProbeTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.OPENPENCIL_MCP_PROBE_MS
  if (!raw) return DEFAULT_PROBE_TIMEOUT_MS
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PROBE_TIMEOUT_MS
}

/** Whether the plugin's endpoint on `port` answers. No auth header is sent. */
export async function liveReachable(port: number, timeoutMs = configuredProbeTimeoutMs()): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    // A live plugin answers with a session error, not a crash: any response counts as reachable, and the real
    // check is that a session opens (see session.ts). Only a failed connection means Obsidian is not running.
    return res.status > 0
  } catch {
    return false
  }
}

/** The file a call names, resolved inside the allowed root. Refuses paths outside it. */
export function documentPath(root: string, name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Missing document path')
  const full = resolve(root, name.trim())
  if (!full.startsWith(resolve(root) + '/') && full !== resolve(root)) {
    throw new Error(`Document is outside the allowed folder: ${name}`)
  }
  if (!existsSync(full)) throw new Error(`Design file not found: ${name}`)
  return full
}

/** Runs one tool on a .fig file on disk, through the core's headless executor. Writes the file back when it changed. */
export async function runOnDisk(
  tool: string,
  args: Record<string, unknown>,
  file: string,
  execute: (data: Uint8Array, ext: 'fig' | 'pen', command: string, args: Record<string, unknown>) => Promise<{ output: unknown; updatedBytes?: Uint8Array }>,
): Promise<unknown> {
  const data = new Uint8Array(readFileSync(file))
  const ext = file.toLowerCase().endsWith('.pen') ? 'pen' : 'fig'
  const result = await execute(data, ext, tool, args)
  if (result.updatedBytes) writeFileSync(file, result.updatedBytes)
  return result.output
}
