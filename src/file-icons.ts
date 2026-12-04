// Resolve one consistent symbol from a path in every file navigation surface.
import type { Component } from 'vue'
import {
  BookOpen, Braces, CodeXml, FileArchive, FileCode, FileText, Folder, FolderCode, FolderCog,
  FolderGit2, FolderOpen, Image, Settings2, Table,
} from '@lucide/vue'

type Symbol = { kind: string; icon: Component; text?: string }

// Reuse the same known folder roles whether a project tree row is open or closed.
const folders = {
  source: { kind: 'source-folder', icon: FolderCode },
  tests: { kind: 'test-folder', icon: FolderCode },
  resources: { kind: 'asset-folder', icon: FolderOpen },
  configuration: { kind: 'config-folder', icon: FolderCog },
  repository: { kind: 'git-folder', icon: FolderGit2 },
} satisfies Record<string, Symbol>

const defaultFile: Symbol = { kind: 'text', icon: FileText }
const fileTypes: ReadonlyArray<[RegExp, Symbol]> = [
  [/\.java$/i, { kind: 'java', icon: FileCode, text: 'J' }],
  [/\.vue$/i, { kind: 'vue', icon: FileCode, text: 'V' }],
  [/\.(ts|tsx|mts|cts)$/i, { kind: 'typescript', icon: FileCode, text: 'TS' }],
  [/\.(js|jsx|mjs|cjs)$/i, { kind: 'javascript', icon: FileCode, text: 'JS' }],
  [/\.py$/i, { kind: 'python', icon: FileCode, text: 'Py' }],
  [/\.rs$/i, { kind: 'rust', icon: FileCode, text: 'Rs' }],
  [/\.(md|markdown|rst|adoc)$/i, { kind: 'document', icon: BookOpen }],
  [/\.(jsonc?|jsonl)$/i, { kind: 'data', icon: Braces }],
  [/\.(ya?ml|toml|ini|cfg|conf|properties)$/i, { kind: 'config', icon: Settings2 }],
  [/\.(html?|xml|xhtml|css|scss|less)$/i, { kind: 'markup', icon: CodeXml }],
  [/\.(png|webp|jpe?g|gif|svg|ico|avif)$/i, { kind: 'image', icon: Image }],
  [/\.(zip|7z|rar|gz|tar)$/i, { kind: 'archive', icon: FileArchive }],
  [/\.(csv|tsv|sql)$/i, { kind: 'table', icon: Table }],
  [/\.(sh|ps1|bat|cmd|go|cs|cpp|h)$/i, { kind: 'source', icon: FileCode }],
]

/** Returns an icon role and optional language mark for the given path. Reads no file contents. */
export function fileSymbol(path: string, directory = false, expanded = false): Symbol {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase() ?? ''
  if (!directory) return fileTypes.find(([pattern]) => pattern.test(name))?.[1] ?? defaultFile
  if (['src', 'source', 'lib', 'java', 'main', 'components', 'composables', 'service', 'model'].includes(name)) return folders.source
  if (['test', 'tests', '__tests__', 'spec', 'specs'].includes(name)) return folders.tests
  if (['resources', 'assets', 'public', 'static', 'images', 'styles'].includes(name)) return folders.resources
  if (['config', 'configs', '.vscode', '.idea', '.github'].includes(name)) return folders.configuration
  if (name === '.git') return folders.repository
  return { kind: 'folder', icon: expanded ? FolderOpen : Folder }
}
