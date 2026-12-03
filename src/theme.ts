// Adapt the workspace's semantic colors to CSS, Naive UI and the editor.
import { darkTheme } from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'

export type Appearance = 'light' | 'dark' | 'warm'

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
  font: string
  mono: string
}

const typography = { font: '"Segoe UI Variable", "Microsoft YaHei UI", sans-serif', mono: 'Consolas, monospace' }

export const themes: Record<Appearance, ThemeTokens> = {
  light: {
    ...typography, background: '#f2f5f8', panel: '#f8fafc', editor: '#ffffff', text: '#172b3a',
    muted: '#526776', border: '#d7e0e8', accent: '#087467', accentHover: '#076457',
    selected: '#e2f2ef', warning: '#8b490b',
  },
  dark: {
    ...typography, background: '#15202b', panel: '#1b2935', editor: '#111c25', text: '#e2edf5',
    muted: '#a9bac7', border: '#334754', accent: '#6edcc5', accentHover: '#94e7d4',
    selected: '#233b43', warning: '#ffbd7c',
  },
  warm: {
    ...typography, background: '#f4eee4', panel: '#f9f4ea', editor: '#fffaf1', text: '#312c25',
    muted: '#655e50', border: '#ddd3c2', accent: '#436e56', accentHover: '#315840',
    selected: '#e8eddf', warning: '#884414',
  },
}

/** Returns the workbench's CSS variables for appearance. Does not mutate the DOM. */
export function cssTokens(appearance: Appearance) {
  return Object.fromEntries(Object.entries(themes[appearance]).map(([key, value]) => ['--' + key, value]))
}

/** Returns the Naive UI preset and component variables for appearance. Has no side effects. */
export function naiveTokens(appearance: Appearance) {
  const tokens = themes[appearance]
  const overrides: GlobalThemeOverrides = {
    common: {
      fontFamily: tokens.font, fontFamilyMono: tokens.mono, borderColor: tokens.border,
      primaryColor: tokens.accent, primaryColorHover: tokens.accentHover,
      primaryColorPressed: tokens.accent, primaryColorSuppl: tokens.accentHover,
      textColor1: tokens.text, textColor2: tokens.text, textColor3: tokens.muted,
      bodyColor: tokens.background, cardColor: tokens.panel, popoverColor: tokens.panel,
    },
  }
  return { theme: appearance === 'dark' ? darkTheme : null, overrides }
}
