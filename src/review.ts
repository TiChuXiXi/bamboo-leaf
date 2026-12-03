// Type reviewed Git scopes and native content identities for the window's review panel.
import { invoke } from '@tauri-apps/api/core'
import { gitError } from './git-workspace'
import type { Comparison } from './git-workspace'

export type ReviewRange = { kind: 'working'; paths: string[] } | { kind: 'revisions'; left: string; right: string }
export type ReviewState = 'reviewed' | 'changed' | 'unreviewed'
export type ReviewMode = 'index' | 'working'
export interface ReviewEntry {
  path: string; original: string | null; code: string; index: string; working: string
  fingerprint: string | null; stageable: boolean; conflict: boolean; state: ReviewState
  added: number | null; removed: number | null
}
export interface ReviewList {
  rows: ReviewEntry[]; stamp: string | null; baseline: string | null; target: string | null; limited: boolean
}
export interface ReviewDiff { diff: Comparison; fingerprint: string | null }

const errors: Record<string, string> = {
  review_changed: '文件或暂存版本已变化，请重新查看差异。',
  review_ambiguous_path: '同一路径有暂存删除和重新创建，请先在 Git 变更中处理。',
  review_range_invalid: '审阅范围不可用，请核对路径或完整提交 Hash。',
  review_storage_failed: '无法保存本地审阅标记。',
  review_content_unavailable: '当前文件无法读取稳定版本。',
}

/** Presents a known review failure in the current UI and preserves other Git error details. */
export function reviewError(failure: unknown) {
  return errors[String(failure)] ?? gitError(failure)
}

/** Reads one native review scope and its local markers. */
export const readReview = (repo: string, range: ReviewRange) => invoke<ReviewList>('git_review', { repo, request: { kind: 'list', range } })
/** Reads checked Diff bytes and the fingerprint corresponding to the displayed versions. */
export const compareReview = (repo: string, range: ReviewRange, path: string, mode: ReviewMode) =>
  invoke<ReviewDiff>('git_review', { repo, request: { kind: 'compare', range, path, mode } })
/** Changes a marker only if the currently displayed fingerprint still matches the native source. */
export const markReview = (repo: string, range: ReviewRange, path: string, fingerprint: string, reviewed: boolean) =>
  invoke<boolean>('git_review', { repo, request: { kind: 'mark', range, path, fingerprint, reviewed } })
