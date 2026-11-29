// The MCP client config snippet (spec 34): a stdio server the client launches with command and args. Pure, so
// the node test runner can load it. It carries no auth header and no token. The bin finds the vault and the port
// from its own plugin folder, so the snippet needs only the bin's path; --port is added only when it is set.

export interface ClientConfigInput {
  /** The plugin's folder inside the vault, such as .obsidian/plugins/openpencil-editor (its bin/ holds the bin). */
  pluginDir: string
  /** A port to pass explicitly, or none to use the plugin's saved setting. */
  port?: number
}

/** The snippet a client pastes: the stdio command and the bin's path in the plugin folder. */
export function buildClientConfig(input: ClientConfigInput): string {
  const bin = `${input.pluginDir}/bin/openpencil-mcp.mjs`
  const args = input.port !== undefined ? [bin, '--port', String(input.port)] : [bin]
  return JSON.stringify({ mcpServers: { 'openpencil-obsidian': { command: 'node', args } } }, null, 2)
}
