// Mirror the Rust workspace response types and expose only the three scoped commands.
import { invoke } from '@tauri-apps/api/core'

export type GitStatus =
  | { kind: 'unavailable' }
  | { kind: 'ordinaryDirectory' }
  | { kind: 'failed'; reason: string }
  | { kind: 'repository'; root: string; staged: number; unstaged: number; untracked: number }

export interface WorkspaceSnapshot {
  root: string
  files: string[]
  listingLimited: boolean
  git: GitStatus
  ripgrep: string | null
}

export interface DocumentInfo {
  text: string
  encoding: string
  bom: boolean
  eol: string
  guessed: boolean
}

/** Opens the native picker for the calling window. Returns whether this window gained a root. */
export const pickWorkspace = () => invoke<boolean>('pick_workspace')

/** Returns the current window's bounded snapshot, or null for an empty launcher. Reads disk state. */
export const getWorkspace = () => invoke<WorkspaceSnapshot | null>('workspace_snapshot')

/** Reads a root-level filename in the current window. Returns decoded text and disk metadata. */
export const readDocument = (name: string) => invoke<DocumentInfo>('read_document', { name })
