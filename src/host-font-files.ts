// Where the operating system keeps its fonts (spec 49). No SDK imports, so the plugin's main.js can list the files
// without pulling the editor's code into it; the editor bundle parses them. Node only: mobile has no font folders,
// and Obsidian's mobile build never loads this file.
import { readdir } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import { join, posix, win32 } from 'node:path'

/** The folders a platform installs fonts in, most specific first. Missing folders are skipped. */
export function fontDirectories(
  os: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string[] {
  // Each platform's own separator, so the paths read right even when the test asks about another system.
  if (os === 'win32') {
    const join = win32.join
    const windows = env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows'
    const localAppData = env.LOCALAPPDATA
    return [
      join(windows, 'Fonts'),
      ...(localAppData ? [join(localAppData, 'Microsoft', 'Windows', 'Fonts')] : []),
    ]
  }
  const join = posix.join
  if (os === 'darwin') {
    return ['/System/Library/Fonts', '/Library/Fonts', join(home, 'Library', 'Fonts')]
  }
  return [
    '/usr/share/fonts',
    '/usr/local/share/fonts',
    join(home, '.local', 'share', 'fonts'),
    join(home, '.fonts'),
  ]
}

/** Whether the file is a single font the parser reads. Collections (.ttc) hold several fonts and are skipped. */
export function isFontFile(name: string): boolean {
  return /\.(ttf|otf)$/i.test(name)
}

/** Every font file in `dirs`, each folder searched to any depth. A folder that cannot be read is skipped. */
export async function listFontFiles(dirs: string[]): Promise<string[]> {
  const found: string[] = []
  const seen = new Set<string>()
  const walk = async (dir: string): Promise<void> => {
    if (seen.has(dir)) return
    seen.add(dir)
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && isFontFile(entry.name)) found.push(path)
    }
  }
  for (const dir of dirs) await walk(dir)
  return found
}

/** The font files this computer has installed. Empty when no folder can be read. */
export async function systemFontFiles(): Promise<string[]> {
  return listFontFiles(fontDirectories(platform()))
}
