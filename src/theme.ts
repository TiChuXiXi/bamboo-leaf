// Adapt semantic workbench, regional and syntax tokens without replacing editor state.
import { darkTheme } from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'
import type { Builtin, RegionName, Theme } from './appearance-client'

export type Appearance = 'light' | 'dark' | 'warm'
type Preset = Exclude<Builtin, 'system'>

interface ThemeTokens {
  background: string
  panel: string
  editor: string
  text: string
  muted: string
  border: string
  accent: string
  accentHover: string
  selected: string
  warning: string
  success: string
  diffAdded: string
  diffRemoved: string
  diffInlineAdded: string
  diffInlineRemoved: string
  font: string
  mono: string
}

// Match Windows' desktop text metrics with a dedicated Simplified Chinese fallback.
const typography = { font: '"Segoe UI", "Microsoft YaHei UI", sans-serif', mono: 'Consolas, monospace' }
const lightDiff = { success: '#11603a', diffAdded: '#e3f4ec', diffRemoved: '#fce7e5', diffInlineAdded: '#b8dfca', diffInlineRemoved: '#f4b9b4' }
const darkDiff = { success: '#82deae', diffAdded: '#18392e', diffRemoved: '#46282a', diffInlineAdded: '#255745', diffInlineRemoved: '#733c40' }
// File-name colors carry Git state and need sufficient contrast on each theme's panel.
const gitFileLight = { modified: '#2157ad', added: '#ac2933', deleted: '#5e6771' }
const gitFileDark = { modified: '#86bcff', added: '#ff9299', deleted: '#b1b9c3' }

export const themes: Record<Preset, ThemeTokens> = {
  light: {
    ...typography, ...lightDiff, background: '#f2f6f4', panel: '#f5f8f7', editor: '#ffffff', text: '#17251f',
    muted: '#50635a', border: '#d8e3de', accent: '#267c66', accentHover: '#17644f', selected: '#d7f0e3', warning: '#925306',
  },
  dark: {
    ...typography, ...darkDiff, background: '#15202b', panel: '#1b2935', editor: '#111c25', text: '#e2edf5',
    muted: '#a9bac7', border: '#334754', accent: '#6edcc5', accentHover: '#94e7d4', selected: '#233b43', warning: '#ffbd7c',
  },
  warm: {
    ...typography, ...lightDiff, background: '#f4eee4', panel: '#f9f4ea', editor: '#fffaf1', text: '#312c25',
    muted: '#655e50', border: '#ddd3c2', accent: '#436e56', accentHover: '#315840', selected: '#e8eddf', warning: '#884414',
  },
  nord: {
    ...typography, ...darkDiff, background: '#292f3b', panel: '#313947', editor: '#252c38', text: '#e8eef6',
    muted: '#aebed2', border: '#475366', accent: '#89c4db', accentHover: '#a5d7e9', selected: '#3c4b60', warning: '#efc789',
  },
  catppuccin: {
    ...typography, ...darkDiff, background: '#242232', panel: '#2e2a3c', editor: '#211e2c', text: '#efedf8',
    muted: '#bdb5ce', border: '#51485d', accent: '#d2aff2', accentHover: '#e2c8f9', selected: '#453953', warning: '#f2c8a2',
  },
  midnight: {
    ...typography, ...darkDiff, background: '#0d131b', panel: '#141c27', editor: '#0a1018', text: '#e8eef7',
    muted: '#a2aec0', border: '#2d3b4e', accent: '#91baff', accentHover: '#b5d1ff', selected: '#243754', warning: '#ffc491',
  },
}

const syntax = {
  light: { keyword: '#7820b5', comment: '#33724e', string: '#087245', number: '#a04b10', type: '#1448aa', function: '#1749a0' },
  dark: { keyword: '#d3a9f1', comment: '#a2b3bf', string: '#83d4a0', number: '#ffb18c', type: '#83b9ee', function: '#adcaf8' },
  warm: { keyword: '#79508b', comment: '#6c6b52', string: '#356f45', number: '#9b4a24', type: '#35688c', function: '#574a80' },
  nord: { keyword: '#bdd0f2', comment: '#a7b5c8', string: '#a5cb9c', number: '#e1b69a', type: '#91c8d9', function: '#9db8e8' },
}
const regionTokenKeys = ['text', 'muted', 'border', 'accent', 'selected'] as const
export interface ActiveTheme { preset: Preset; dark: boolean; tokens: ThemeTokens; theme?: Theme }

/** Parses a validated RGB color for preview, falling back on the preset when a field is being cleared. */
function rgb(value: string | null | undefined, fallback: string) {
  return value && /^#[\da-f]{6}$/i.test(value) ? value : fallback
}

/** Returns a bounded CSS font family override if it contains names only. */
function family(value: string | null | undefined, fallback: string) {
  return value && /^[\p{L}\p{N} ,_-]{1,128}$/u.test(value) ? value : fallback
}

/** Resolves a selected theme and applies the optional live draft over the inherited palette. */
export function resolveTheme(selection: string, library: Theme[], systemDark: boolean, draft?: Theme): ActiveTheme {
  const chosen = draft ?? library.find(theme => theme.id === selection)
  const name = chosen?.base ?? selection
  const preset = name === 'system' ? (systemDark ? 'dark' : 'light') : Object.hasOwn(themes, name) ? name as Preset : 'light'
  const tokens = { ...themes[preset] }
  if (chosen) {
    for (const key of Object.keys(tokens) as (keyof ThemeTokens)[]) {
      if (key !== 'font' && key !== 'mono') tokens[key] = rgb(chosen.tokens[key], tokens[key])
    }
    tokens.font = family(chosen.fontFamily, tokens.font)
    tokens.mono = family(chosen.editor.fontFamily, tokens.mono)
  }
  return { preset, dark: preset !== 'light' && preset !== 'warm', tokens, theme: chosen }
}

/** Converts one application theme to inherited CSS variables, including independent editor syntax. */
export function cssTokens(appearance: ActiveTheme | Appearance): Record<string, string> {
  const active = typeof appearance === 'string' ? resolveTheme(appearance, [], false) : appearance
  const { tokens, theme } = active
  const css = Object.fromEntries(Object.entries(tokens).map(([key, value]) => ['--' + key, value]))
  const gitFile = active.dark ? gitFileDark : gitFileLight
  for (const [state, color] of Object.entries(gitFile)) css['--git-file-' + state] = color
  css['--ui-scale'] = String(theme?.uiScale ?? 1)
  css['--control-height'] = theme?.density === 'comfortable' ? '34px' : theme?.density === 'normal' ? '30px' : '26px'
  css['--editor-font-size'] = (theme?.editor.fontSize ?? 14) + 'px'
  css['--editor-line-height'] = String(theme?.editor.lineHeight ?? 1.45)
  const scheme = theme?.editor.scheme && theme.editor.scheme !== 'inherit' ? theme.editor.scheme
    : active.preset === 'warm' || active.preset === 'nord' ? active.preset : active.dark ? 'dark' : 'light'
  const editorColors: Record<string, string> = {
    ...syntax[scheme], gutter: tokens.muted, line: tokens.selected, caret: tokens.text,
    // Use a stronger accent for selection than the passive current-row fill in each preset.
    selection: `color-mix(in srgb, ${tokens.accent} ${active.dark ? 36 : 30}%, ${tokens.editor})`,
    search: tokens.warning, blame: tokens.muted, indent: tokens.border,
  }
  for (const [key, value] of Object.entries(editorColors)) css['--syntax-' + key] = rgb(theme?.editor.colors[key], value)
  return css
}

/** Creates local overrides for one region, keeping surface opacity separate from foregrounds. */
export function regionTokens(active: ActiveTheme, name: RegionName): Record<string, string> {
  const area = active.theme?.regions[name]
  if (!area) return {}
  const css: Record<string, string> = {}
  for (const key of regionTokenKeys) if (area[key]) css['--' + key] = rgb(area[key], active.tokens[key])
  if (area.background || area.opacity !== null && area.opacity !== undefined) {
    const surface = rgb(area.background, name === 'editor' ? active.tokens.editor : active.tokens.panel)
    css['--region-surface'] = 'color-mix(in srgb, ' + surface + ' ' + ((area.opacity ?? 1) * 100) + '%, transparent)'
    css['--panel'] = css['--region-surface']
    if (name === 'editor') css['--editor'] = css['--region-surface']
    if (name === 'divider') css['--border'] = css['--region-surface']
  }
  if (area.fontFamily) css['--font'] = family(area.fontFamily, active.tokens.font)
  if (area.fontSize) css['--region-font-size'] = area.fontSize + 'px'
  if (area.height) css['--region-height'] = area.height + 'px'
  return css
}

/** Adapts semantic colors to Naive UI without writing its component fields into user themes. */
export function naiveTokens(appearance: ActiveTheme | Appearance) {
  const active = typeof appearance === 'string' ? resolveTheme(appearance, [], false) : appearance
  const { tokens, theme } = active
  const overlay = theme?.regions.overlay
  const base = rgb(overlay?.background, tokens.panel)
  const surface = overlay?.opacity === undefined || overlay.opacity === null ? base
    : 'color-mix(in srgb, ' + base + ' ' + overlay.opacity * 100 + '%, transparent)'
  const row = theme?.density === 'comfortable' ? '34px' : theme?.density === 'normal' ? '28px' : '22px'
  const overrides: GlobalThemeOverrides = {
    common: {
      fontFamily: tokens.font, fontFamilyMono: tokens.mono, borderColor: tokens.border,
      primaryColor: tokens.accent, primaryColorHover: tokens.accentHover,
      primaryColorPressed: tokens.accent, primaryColorSuppl: tokens.accentHover,
      textColor1: tokens.text, textColor2: tokens.text, textColor3: tokens.muted,
      bodyColor: tokens.background, cardColor: surface, popoverColor: surface,
      ...(theme ? { heightSmall: row } : {}),
    },
    Tree: {
      nodeHeight: theme?.regions.files?.height ? theme.regions.files.height + 'px' : theme ? row : '24px',
    },
    Popover: { textColor: rgb(overlay?.text, tokens.text) },
    Modal: { color: surface, textColor: rgb(overlay?.text, tokens.text) },
  }
  return { theme: active.dark ? darkTheme : null, overrides }
}
