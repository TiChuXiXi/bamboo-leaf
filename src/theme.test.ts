// Verify the appearance adapters use the same semantic values.
import { describe, expect, it } from 'vitest'
import { cssTokens, naiveTokens, themes } from './theme'
import type { Appearance } from './theme'

describe('workspace appearance', () => {
  const appearances: Appearance[] = ['light', 'dark', 'warm']
  /** Checks each appearance's adapters. Returns no value and does not update the DOM. */
  function verifyAppearance(appearance: Appearance) {
    expect(cssTokens(appearance)['--accent']).toBe(themes[appearance].accent)
    expect(naiveTokens(appearance).overrides.common?.primaryColor).toBe(themes[appearance].accent)
    expect(Boolean(naiveTokens(appearance).theme)).toBe(appearance === 'dark')
  }
  it.each(appearances)('maps %s to CSS and Naive UI', verifyAppearance)
})
