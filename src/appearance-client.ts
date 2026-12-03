// Type the local appearance library, managed assets and preview commands.
import { invoke } from '@tauri-apps/api/core'

export type Builtin = 'light' | 'dark' | 'warm' | 'nord' | 'catppuccin' | 'midnight' | 'system'
export type RegionName = 'title' | 'tools' | 'files' | 'editor' | 'tabs' | 'git' | 'history' | 'details' | 'status' | 'divider' | 'overlay'

export const builtins: { label: string; value: Builtin }[] = [
  { label: '浅色', value: 'light' }, { label: '深色', value: 'dark' }, { label: '暖色', value: 'warm' },
  { label: 'Nord', value: 'nord' }, { label: 'Catppuccin', value: 'catppuccin' },
  { label: 'Midnight', value: 'midnight' }, { label: '跟随系统', value: 'system' },
]
export const regionOptions: { label: string; value: RegionName }[] = [
  { label: '标题栏', value: 'title' }, { label: '工具栏', value: 'tools' }, { label: '文件树', value: 'files' },
  { label: '编辑区', value: 'editor' }, { label: '标签栏', value: 'tabs' }, { label: 'Git 变更与审阅', value: 'git' },
  { label: '提交历史', value: 'history' }, { label: '提交详情', value: 'details' },
  { label: '状态栏', value: 'status' }, { label: '分割线', value: 'divider' }, { label: '弹层与菜单', value: 'overlay' },
]

export interface Region {
  background?: string | null
  opacity?: number | null
  text?: string | null
  muted?: string | null
  border?: string | null
  accent?: string | null
  selected?: string | null
  fontFamily?: string | null
  fontSize?: number | null
  height?: number | null
}
export interface Wallpaper {
  asset: string
  enabled: boolean
  opacity: number
  size: 'contain' | 'cover' | 'stretch' | 'tile'
  position: 'center' | 'left' | 'right' | 'top' | 'bottom'
  brightness: number
  tint: string
  tintOpacity: number
}
export interface EditorAppearance {
  fontFamily: string
  fontSize: number
  lineHeight: number
  scheme: 'inherit' | 'light' | 'dark' | 'warm' | 'nord'
  colors: Record<string, string>
}
export interface Theme {
  schemaVersion: 1
  id: string
  name: string
  base: Builtin
  tokens: Record<string, string>
  regions: Partial<Record<RegionName, Region>>
  wallpaper: Wallpaper | null
  editorWallpaper: Wallpaper | null
  editor: EditorAppearance
  density: 'compact' | 'normal' | 'comfortable'
  uiScale: number
  fontFamily: string
}
export interface Behavior {
  defaultTheme: string | null
  restoreTabs: boolean
  defaultEncoding: string | null
  showGenerated: boolean
  previewImages: boolean
  reviewShortcut: boolean
  searchGlob: string
}
export interface AppearanceBook { version: 1; themes: Theme[]; behavior: Behavior }
export interface AppearanceView { book: AppearanceBook; revision: string; warning: string | null }
export interface ImagePreview { url: string; width: number; height: number }

export interface Activity { operation: string; startedAt: number; durationMs: number; result: string }
export interface Diagnostics {
  version: string
  git: string | null
  ripgrep: string | null
  nativePrivateBytes: number | null
  nativeWorkingSetBytes: number | null
  projects: number
  gitTasks: number
  searchTasks: number
  historyTasks: number
  fileWatch: boolean
  gitWatch: boolean
  operations: Activity[]
}

/** Returns default preferences independent of a mounted workbench. */
export function emptyBook(): AppearanceBook {
  return { version: 1, themes: [], behavior: {
    defaultTheme: null, restoreTabs: true, defaultEncoding: null, showGenerated: false,
    previewImages: true, reviewShortcut: true, searchGlob: '',
  } }
}

/** Creates a unique local theme draft whose overrides initially inherit from its selected preset. */
export function newTheme(base: Builtin, name: string): Theme {
  return {
    schemaVersion: 1, id: 'theme-' + crypto.randomUUID(), name, base, tokens: {}, regions: {},
    editor: { fontSize: 13, fontFamily: '', lineHeight: 1.45, scheme: 'inherit', colors: {} },
    wallpaper: null, editorWallpaper: null, density: 'compact', uiScale: 1, fontFamily: '',
  }
}

/** Creates one wallpaper slot for the confirmed managed asset. */
export function newWallpaper(asset: string): Wallpaper {
  return { asset, enabled: true, opacity: 0.35, size: 'cover', position: 'center', brightness: 1, tint: '#000000', tintOpacity: 0 }
}

/** Loads the versioned local library. Performs no writes. */
export const readAppearance = () => invoke<AppearanceView>('appearance_state')
/** Saves one reviewed preference revision atomically and returns its new identity. */
export const saveAppearance = (revision: string, book: AppearanceBook) => invoke<AppearanceView>('appearance_update', { revision, book })
/** Copies a native-picked or project-scoped image to managed storage after validation. */
export const pickWallpaper = (projectPath?: string) => invoke<string | null>('appearance_pick_image', { projectPath })
/** Reads a managed image as a bounded data URL for local display. */
export const readWallpaper = (key: string) => invoke<ImagePreview>('appearance_image', { key })
/** Validates and imports a selected theme package without applying it automatically. */
export const importTheme = (projectPath?: string) => invoke<Theme | null>('appearance_import', { projectPath })
/** Exports to the user's selected destination. Returns false when the picker was cancelled. */
export const exportTheme = (theme: Theme, pack: boolean) => invoke<boolean>('appearance_export', { theme, package: pack })
/** Loads the native process/task snapshot for the calling workspace. */
export const diagnostics = () => invoke<Diagnostics>('workbench_diagnostics')
/** Signals cancellation to a task class scoped to this window. */
export const cancelTasks = (kind: 'git' | 'search' | 'history') => invoke<void>('workbench_cancel', { kind })
/** Renders a workspace Markdown file or its current editor buffer using the inert native renderer. */
export const markdownPreview = (name: string, source?: string) => invoke<string>('preview_markdown', { name, source })
/** Reads and validates one workspace-scoped raster image. */
export const rasterPreview = (name: string) => invoke<ImagePreview>('preview_raster', { name })

const errors: Record<string, string> = {
  theme_preferences_invalid: '外观配置无法读取，已使用默认设置。下次保存会保留原文件副本。',
  theme_settings_changed: '外观已在其他窗口更新，请关闭设置后重新打开。',
  theme_invalid_asset: '图片资源已缺失、损坏或与主题包不一致。',
  theme_asset_unavailable: '应用的本地图片目录不可用。',
  theme_schema_invalid: '主题或偏好包含无效字段。颜色使用六位 RGB，字体使用字体名。',
  theme_zip_invalid: '主题包文件结构不符合要求，或包含超限与越界条目。',
  theme_storage_failed: '无法写入应用数据目录或所选文件。',
  preview_file_unavailable: '无法读取此预览文件。',
  preview_size_or_type: '文件大小或类型超出预览范围。',
  preview_image_dimensions: '图片像素数或边长超过本地预览上限。',
  preview_image_format: '仅支持可解码的 PNG、JPEG 和 WebP 图片。',
}

/** Translates known local validation errors without displaying asset paths or raw decoder data. */
export function appearanceError(error: unknown) {
  const code = String(error)
  return errors[code] ?? code
}
