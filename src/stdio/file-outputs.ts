// export_svg and get_jsx with `path` (Spec 69 R2): the SDK would write the file with its own root check only, which
// allows `.obsidian/` and `.git/`. So the file is written here, under the guard export_image uses, and the SDK gets
// the reply it would have made.
import path from 'node:path'
import { preflightVaultExportPath, writeVaultExportFileAtomic } from '../export/vault-write.ts'
import { resolveWriteTarget, writeExportFile } from './export-paths'

/** The tools whose `path` the SDK writes to, and the reply field holding the text. export_image/pdf are wrapped. */
const TEXT_OUTPUTS: Record<string, string> = { export_svg: 'svg', get_jsx: 'jsx' }

export interface FileOutputContext {
  vaultRoot: string
  allowedRoots: readonly string[]
  /** Configured vault-relative exportRoots, which bound a relative path. */
  exportRoots: readonly string[]
}

type Send = (body: Record<string, unknown>) => Promise<unknown>
type Refusal = { code: string; error?: string }

const refused = (payload: Refusal) => Object.assign(new Error(payload.error), { code: payload.code, payload })

/** Checks `target` before the tool runs, and returns what writes the text there. */
function prepareWrite(ctx: FileOutputContext, target: string): (data: Uint8Array) => string {
  if (path.isAbsolute(target)) {
    resolveWriteTarget(target, ctx.allowedRoots)
    return (data) => {
      const file = resolveWriteTarget(target, ctx.allowedRoots)
      writeExportFile(file, data)
      return file
    }
  }
  const options = { overwrite: true, exportRoots: ctx.exportRoots }
  const preflight = preflightVaultExportPath(ctx.vaultRoot, target, options)
  if (!('targetPath' in preflight)) throw refused(preflight)
  return (data) => {
    const written = writeVaultExportFileAtomic(ctx.vaultRoot, target, data, options)
    if (!('bytes' in written)) throw refused(written)
    return preflight.targetPath
  }
}

/** Wraps the RPC sender the SDK's tools use: a text output with a `path` comes back as `{ written, byteLength }`. */
export function guardFileOutputs(ctx: FileOutputContext, send: Send): Send {
  return async (body) => {
    const call = body.command === 'tool' ? (body.args as { name?: string; args?: { path?: unknown } }) : undefined
    const field = TEXT_OUTPUTS[call?.name ?? '']
    const target = call?.args?.path
    if (!field || typeof target !== 'string' || !target) return send(body)

    const write = prepareWrite(ctx, target)
    const reply = (await send(body)) as { ok?: boolean; result?: Record<string, unknown> }
    const text = reply.result?.[field]
    if (reply.ok === false || typeof text !== 'string') return reply
    const data = Buffer.from(text, 'utf8')
    return { ...reply, result: { written: write(data), byteLength: data.length, target: reply.result?.target } }
  }
}
