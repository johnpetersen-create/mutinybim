'use client'

import { STUDIO_PRESETS, Separator, ThemeToggle, ToggleGroup, ToggleGroupItem, useStudioAppearance, type StudioPreset } from '@permitzip/bim-ui'
import Check from 'lucide-react/icons/check'
import Palette from 'lucide-react/icons/palette'
import { Button } from '../../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { TooltipHint } from '../../ui/tooltip'
import { EDITOR_LAYOUTS, type EditorLayout } from '../layout/focused-layout'
import { useLayoutPrefs } from '../layout/LayoutPrefsProvider'

function isLayout(value: string): value is EditorLayout {
  return EDITOR_LAYOUTS.some((l) => l.id === value)
}

/** Theme and workspace palette (standalone windows only), then the layout: Full or Focused, saved with the person's layout. */
export function Appearance() {
  const studio = useStudioAppearance()
  const prefs = useLayoutPrefs()
  const chosen = EDITOR_LAYOUTS.find((l) => l.id === prefs.layout) ?? EDITOR_LAYOUTS[0]
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" title="Appearance" aria-label="Appearance" data-testid="appearance"><Palette /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3">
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
        {chosen && <p className="mt-2 text-xs text-(--mutiny-muted)" data-testid="appearance-layout-note">{chosen.description}. Saved with your layout. F9 still hides everything.</p>}
      </PopoverContent>
    </Popover>
  )
}
