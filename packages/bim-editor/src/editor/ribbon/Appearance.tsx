'use client'

import { Button as UiButton, STUDIO_PRESETS, Separator, ThemeToggle, ToggleGroup, ToggleGroupItem, useStudioAppearance, type StudioPreset } from '@permitzip/bim-ui'
import Check from 'lucide-react/icons/check'
import Palette from 'lucide-react/icons/palette'
import { Button } from '../../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { TooltipHint } from '../../ui/tooltip'
import { EDITOR_LAYOUTS, FOCUSED_ROLE_PRESETS, type EditorLayout, type FocusedRolePreset } from '../layout/focused-layout'
import { useLayoutPrefs } from '../layout/LayoutPrefsProvider'

function isLayout(value: string): value is EditorLayout {
  return EDITOR_LAYOUTS.some((l) => l.id === value)
}

/** Theme and workspace palette (standalone windows only), then the layout (Full or Focused) and Focused role preset, saved with the person's layout. */
export function Appearance() {
  const studio = useStudioAppearance()
  const prefs = useLayoutPrefs()
  const chosen = EDITOR_LAYOUTS.find((l) => l.id === prefs.layout) ?? EDITOR_LAYOUTS[0]
  const chosenPreset = FOCUSED_ROLE_PRESETS.find((p) => p.id === prefs.focusedPreset) ?? FOCUSED_ROLE_PRESETS[0]
  const selectPreset = (preset: FocusedRolePreset) => {
    prefs.setFocusedPreset(preset)
    if (prefs.layout !== 'focused') prefs.setLayout('focused')
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" title="Appearance" aria-label="Appearance" data-testid="appearance"><Palette /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        {studio?.allowPaletteSwitch && (
          <>
            <div className="mb-2 flex items-center justify-between border-b pb-3">
              <span className="text-sm font-semibold">Theme</span>
              <ThemeToggle />
            </div>
            <div className="px-2 py-1 text-xs text-muted-foreground">Workspace palette</div>
            {(Object.keys(STUDIO_PRESETS) as StudioPreset[]).map(id => (
              <Button key={id} variant="ghost" className="w-full justify-start gap-2" aria-pressed={id === studio.preset} onClick={() => studio.choose(id)}>
                <svg viewBox="0 0 16 16" className="size-4" aria-hidden><circle cx="8" cy="8" r="7" fill={STUDIO_PRESETS[id][studio.resolved]} /></svg>
                {STUDIO_PRESETS[id].label}
                {id === studio.preset && <Check className="ml-auto" />}
              </Button>
            ))}
            <p className="mt-2 px-2 text-xs text-muted-foreground">Palette applies to this window.</p>
            <Separator className="my-3" />
          </>
        )}
        <div className="flex items-center justify-between gap-2" data-testid="appearance-layout">
          <span id="appearance-layout-label" className="text-sm font-semibold">Layout</span>
          <ToggleGroup type="single" value={prefs.layout} onValueChange={(value) => { if (isLayout(value)) prefs.setLayout(value) }} aria-labelledby="appearance-layout-label">
            {EDITOR_LAYOUTS.map(l => (
              // The hint sits on a wrapper: a tooltip trigger's own data-state would hide the item's on/off state.
              <TooltipHint key={l.id} text={l.description}>
                <span className="inline-flex">
                  <ToggleGroupItem value={l.id} className="w-auto px-2 text-xs" data-testid={`layout-${l.id}`}>
                    {l.label}
                  </ToggleGroupItem>
                </span>
              </TooltipHint>
            ))}
          </ToggleGroup>
        </div>
        {prefs.layout === 'focused' && (
          <>
            <Separator className="my-3" />
            <div className="flex flex-col gap-2" data-testid="appearance-layout-presets">
              <span id="appearance-layout-presets-label" className="text-xs font-medium text-(--mutiny-muted)">Role preset</span>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-labelledby="appearance-layout-presets-label">
                {FOCUSED_ROLE_PRESETS.map((preset) => {
                  const active = preset.id === prefs.focusedPreset
                  return (
                    <TooltipHint key={preset.id} text={preset.description}>
                      <UiButton
                        type="button"
                        variant={active ? 'default' : 'outline'}
                        size="sm"
                        className="w-full justify-between px-2 text-xs"
                        aria-pressed={active}
                        onClick={() => selectPreset(preset.id)}
                        data-testid={`layout-preset-${preset.id}`}
                      >
                        <span className="truncate">{preset.label}</span>
                        {active && <Check className="size-3 shrink-0" aria-hidden />}
                      </UiButton>
                    </TooltipHint>
                  )
                })}
              </div>
            </div>
          </>
        )}
        {chosen && (
          <p className="mt-2 text-xs text-(--mutiny-muted)" data-testid="appearance-layout-note">
            {prefs.layout === 'focused' && chosenPreset ? chosenPreset.description : chosen.description}. Saved with your layout. F9 still hides everything.
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
