// The MCP client config snippet (spec 34): a stdio server the client launches with command and args. Pure, so
// the node test runner can load it. It carries no auth header and no token.

export interface ClientConfigInput {
  /** The vault folder the design files are in, for the disk fallback. */
  vaultPath?: string
  /** The vault folder on this computer, or '' when unknown. */
  vaultBase: string
  /** The plugin's folder inside the vault, such as .obsidian/plugins/openpencil-editor. */
  pluginDir: string
  port: number
}

/** The snippet a client pastes: the stdio command, the bin path inside the plugin folder, and the port. */
export function buildClientConfig(input: ClientConfigInput): string {
  const bin = `${input.vaultBase}/${input.pluginDir}/bin/openpencil-mcp.mjs`
  return JSON.stringify(
    {
      mcpServers: {
        'openpencil-obsidian': {
          command: 'node',
          args: input.vaultPath ? [bin, '--port', String(input.port), '--vault', input.vaultPath] : [bin, '--port', String(input.port)],
        },
      },
    },
    null,
    2,
  )
}
