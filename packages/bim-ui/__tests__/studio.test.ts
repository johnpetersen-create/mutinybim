import { STUDIO_PRESETS, studioTheme, themeContrastProblems, themeProblems, type StudioPreset } from '../src'

describe.each(Object.keys(STUDIO_PRESETS) as StudioPreset[])('%s workspace palette', preset => {
  test.each(['light', 'dark'] as const)('has legible UI and paper selections in %s', scheme => {
    const theme = studioTheme(preset, scheme)
    expect(themeProblems(theme)).toEqual([])
    expect(themeContrastProblems(theme)).toEqual([])
    expect(theme.colors.accent).toBe(STUDIO_PRESETS[preset][scheme])
  })
})
