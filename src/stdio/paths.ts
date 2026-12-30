// Where the bin finds its plugin folder, the vault and the port (spec 34). Pure apart from reading the plugin's data.json,
// so the node test runner can load it without starting the server.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The plugin's folder: the bin lives in <plugin>/bin, so the plugin's data.json and the vault are found from here. */
export function pluginDirFromBin(binUrl: string): string {
  return dirname(dirname(fileURLToPath(binUrl)))
}

/** The vault: three folders up from the plugin folder (<vault>/.obsidian/plugins/<id>). */
export function vaultFromPluginDir(pluginDir: string): string {
  return dirname(dirname(dirname(pluginDir)))
}

/**
 * The port: --port when given and valid, else the plugin's saved mcpPort from its data.json (found from the bin's own
 * path), else the default 3978.
 */
export function configuredPort(argPort: string | undefined, pluginDir: string): number {
  const fromArg = Number.parseInt(argPort ?? '', 10)
  if (Number.isInteger(fromArg) && fromArg >= 1024 && fromArg <= 65535) return fromArg
  try {
    const data = JSON.parse(readFileSync(join(pluginDir, 'data.json'), 'utf8'))
    if (Number.isInteger(data.mcpPort) && data.mcpPort >= 1024 && data.mcpPort <= 65535) return data.mcpPort
  } catch {
    // No saved settings yet: the default applies.
  }
  return 3978
}

/**
 * Extra allowed export roots from the plugin's saved data.json (`exportRoots: string[]`),
 * or an empty array when missing/invalid.
 */
export function configuredExportRoots(pluginDir: string): string[] {
  try {
    const data = JSON.parse(readFileSync(join(pluginDir, 'data.json'), 'utf8'))
    if (Array.isArray(data.exportRoots)) {
      return data.exportRoots
        .filter((item: unknown): item is string => typeof item === 'string')
        .map((item: string) => item.trim())
        .filter(Boolean)
    }
  } catch {
    // No saved settings yet.
  }
  return []
}
