'use client'

import { useEffect, useMemo, useState } from 'react'
import { BookmarkCheck, Camera, Download, Eye, Globe, Layers, Lightbulb, RotateCcw, Sparkles, Stamp, Sun, Sunset } from 'lucide-react'
import {
  DEFAULT_SITE,
  dayOfYearFromMonthDay,
  solarPositionForSite,
  type SiteFrame,
  type ViewMood,
} from '@permitzip/bim-kernel'
export { atmosphereControlsFromView, viewAtmosphereFromControls } from './view-atmosphere-adapter'
import type { SceneLightingPreset } from '@permitzip/bim-viewer-3d'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Field, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '../../ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/select'
import { Separator } from '../../ui/separator'
import { Slider } from '../../ui/slider'
import { Switch } from '../../ui/switch'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'

/** Environment IBL / HDRI source preset exposed by the atmosphere popover. */
export type AtmosphereHdriPreset =
  | 'physical_sky'
  | 'studio-neutral'
  | 'overcast-daylight'
  | 'golden-hour'
  | 'custom'

/** Per-layer visibility toggles for 3D site context. */
export interface AtmosphereSiteLayers {
  readonly terrain: boolean
  readonly imagery: boolean
  readonly massing: boolean
  readonly scatter: boolean
}

export const DEFAULT_ATMOSPHERE_SITE_LAYERS: AtmosphereSiteLayers = {
  terrain: true,
  imagery: true,
  massing: true,
  scatter: true,
}

/** Controlled state for `AtmosphereControlsPopover`. */
export interface AtmosphereControlsValue {
  readonly preset: SceneLightingPreset
  readonly useSolarTime: boolean
  /** Local standard time in decimal hours `[0, 24]`. */
  readonly localTimeHours: number
  /** Non-leap day of year `[1, 365]` (Jan 1 = 1, Jun 21 = 172, Dec 21 = 355). */
  readonly dayOfYear: number
  readonly hdriPreset: AtmosphereHdriPreset
  /** Custom `.hdr` or `.exr` URL applied when `hdriPreset === 'custom'`. */
  readonly customHdriUrl: string
  /** Preserve the saved map settings through edits to the other controls. */
  readonly hdriIntensity?: number
  readonly hdriRotationDeg?: number
  /** Render the active HDRI environment directly as the scene sky background. */
  readonly hdriAsBackground: boolean
  /** Additive exposure offset in `[-4, 4]` (default `0`). */
  readonly exposureOffset?: number
  /** Master luminaire dimmer multiplier in `[0, 2]` (displayed as `0%–200%`). */
  readonly emitterDimmer: number
  /** Optional Kelvin color temperature override in `[2700, 6500]`; `null` preserves native luminaire CCT. */
  readonly emitterColorTempK: number | null
  /** Enable hero interior spotlight shadows within the WebGL sampler budget. */
  readonly spotShadows: boolean
  readonly siteLayers: AtmosphereSiteLayers
  /** Darkness, fog, flicker and flashlight as the view saved them, kept when it is saved again. */
  readonly mood?: ViewMood
}

export const DEFAULT_ATMOSPHERE_CONTROLS_VALUE: AtmosphereControlsValue = {
  preset: 'noon',
  useSolarTime: false,
  localTimeHours: 14.0,
  dayOfYear: 172,
  hdriPreset: 'physical_sky',
  customHdriUrl: '',
  hdriAsBackground: false,
  exposureOffset: 0,
  emitterDimmer: 1.0,
  emitterColorTempK: null,
  spotShadows: false,
  siteLayers: DEFAULT_ATMOSPHERE_SITE_LAYERS,
}

export interface AtmosphereControlsPopoverProps {
  readonly value: AtmosphereControlsValue
  readonly onChange: (next: AtmosphereControlsValue) => void
  /** Georeferenced site frame used for live solar ephemeris readout (defaults to `DEFAULT_SITE`). */
  readonly site?: SiteFrame
  /** Disable opening or editing atmosphere controls (e.g. outside 3D views). */
  readonly disabled?: boolean
  /** Optional extra classes for the trigger button. */
  readonly className?: string
  /** Popover horizontal alignment relative to the trigger button. */
  readonly align?: 'start' | 'center' | 'end'
  /** Unified 3D visual style state (`true` = Realistic PBR, `false` = Shaded). */
  readonly realistic?: boolean
  /** Toggle between Shaded and Realistic PBR rendering inside the unified popover. */
  readonly onToggleRealistic?: () => void
  /** Current 3D rendering quality tier. */
  readonly renderQuality?: 'draft' | 'standard' | 'high'
  /** Change 3D rendering quality tier inside the unified popover. */
  readonly onRenderQualityChange?: (quality: 'draft' | 'standard' | 'high') => void
  /** Trigger binary glTF (.glb) export from the unified popover. */
  readonly onExportGlb?: () => void
  /** True while a GLB export is in flight. */
  readonly exportingGlb?: boolean
  /** Name of the active saved 3D view, enabling "Save to View" persistence. */
  readonly savedViewName?: string
  /** Persist the current atmosphere settings onto the active saved 3D view. */
  readonly onSaveToView?: () => void
  /** True when the current user may edit and save the active 3D view. */
  readonly canSaveToView?: boolean
  /** Open the high-resolution Still Render & Camera Flythrough dialog. */
  readonly onOpenRenderExport?: () => void
  /** Open the georeferenced Site Context Import dialog. */
  readonly onOpenSiteContext?: () => void
  /** Open the 3D Surface Decals placement dialog. */
  readonly onOpenDecals?: () => void
  /** Current number of placed 3D surface decals (shown as a compact count badge). */
  readonly decalCount?: number
}

interface PresetChip {
  readonly id: SceneLightingPreset
  readonly label: string
}

const PRESET_CHIPS: readonly PresetChip[] = [
  { id: 'morning', label: 'Morning' },
  { id: 'noon', label: 'Noon' },
  { id: 'afternoon', label: 'Afternoon' },
  { id: 'evening', label: 'Evening' },
  { id: 'night', label: 'Night' },
  { id: 'night_blackout', label: 'Blackout' },
]

interface HdriOption {
  readonly id: AtmosphereHdriPreset
  readonly label: string
}

const HDRI_OPTIONS: readonly HdriOption[] = [
  { id: 'physical_sky', label: 'Physical Sky' },
  { id: 'studio-neutral', label: 'Studio Neutral' },
  { id: 'overcast-daylight', label: 'Overcast Daylight' },
  { id: 'golden-hour', label: 'Golden Hour' },
  { id: 'custom', label: 'Custom (.hdr / .exr)' },
]

interface MonthSpec {
  readonly month: number
  readonly label: string
  readonly days: number
}

const MONTHS: readonly MonthSpec[] = [
  { month: 1, label: 'Jan', days: 31 },
  { month: 2, label: 'Feb', days: 28 },
  { month: 3, label: 'Mar', days: 31 },
  { month: 4, label: 'Apr', days: 30 },
  { month: 5, label: 'May', days: 31 },
  { month: 6, label: 'Jun', days: 30 },
  { month: 7, label: 'Jul', days: 31 },
  { month: 8, label: 'Aug', days: 31 },
  { month: 9, label: 'Sep', days: 30 },
  { month: 10, label: 'Oct', days: 31 },
  { month: 11, label: 'Nov', days: 30 },
  { month: 12, label: 'Dec', days: 31 },
]

interface SiteLayerSpec {
  readonly key: keyof AtmosphereSiteLayers
  readonly label: string
  readonly testId: string
}

const SITE_LAYER_SPECS: readonly SiteLayerSpec[] = [
  { key: 'terrain', label: 'Terrain', testId: 'atmosphere-site-terrain-switch' },
  { key: 'imagery', label: 'Imagery Drape', testId: 'atmosphere-site-imagery-switch' },
  { key: 'massing', label: 'Surrounding Massing', testId: 'atmosphere-site-massing-switch' },
  { key: 'scatter', label: 'Site Trees / Scatter', testId: 'atmosphere-site-scatter-switch' },
]

const MIN_CCT_K = 2700
const MAX_CCT_K = 6500
const DEFAULT_SLIDER_CCT_K = 4000
const SAFE_CUSTOM_HDRI_URI_RE =
  /^(?:https:\/\/[^\s/][^\s]*|\/(?!\/)[^\s]+|data:application\/octet-stream;base64,[A-Za-z0-9+/=]+)$/

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min
  if (n < min) return min
  if (n > max) return max
  return n
}

function isHdriPreset(v: string): v is AtmosphereHdriPreset {
  return HDRI_OPTIONS.some((opt) => opt.id === v)
}

/** Format a `[0, 24]` hour value as `HH:MM` (keeping `24.0` as `24:00`). */
export function formatSolarTimeHours(hours: number): string {
  const safe = clamp(hours, 0, 24)
  const totalMinutes = Math.round(safe * 60)
  if (totalMinutes >= 24 * 60) return '24:00'
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0')
  const mm = String(totalMinutes % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

function formatClockHour(hour: number | null): string {
  if (hour === null || !Number.isFinite(hour)) return '—'
  const wrapped = ((hour % 24) + 24) % 24
  const totalMinutes = Math.round(wrapped * 60) % (24 * 60)
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0')
  const mm = String(totalMinutes % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

/** Convert a non-leap day-of-year `[1, 365]` back to calendar `{ month, day }`. */
export function monthDayFromDayOfYear(dayOfYear: number): { readonly month: number; readonly day: number } {
  let remaining = Math.round(clamp(dayOfYear, 1, 365))
  for (const spec of MONTHS) {
    if (remaining <= spec.days) {
      return { month: spec.month, day: remaining }
    }
    remaining -= spec.days
  }
  return { month: 12, day: 31 }
}

function daysInMonth(month: number): number {
  const idx = Math.round(clamp(month, 1, 12)) - 1
  return MONTHS[idx]?.days ?? 31
}

function presetLabel(preset: SceneLightingPreset): string {
  const found = PRESET_CHIPS.find((c) => c.id === preset)
  if (found) return found.label
  if (preset === 'night_blackout_90min') return 'Blackout 90m'
  if (preset === 'no_shadows') return 'No Shadows'
  return preset
}

/**
 * Compact 3D Atmosphere popover for realistic architectural rendering:
 * sun & solar ephemeris time-of-day, HDRI environment & sky background,
 * interior luminaire dimming/CCT/hero shadows, and site context layer toggles.
 */
export function AtmosphereControlsPopover({
  value,
  onChange,
  site,
  disabled = false,
  className,
  align = 'end',
  realistic,
  onToggleRealistic,
  renderQuality,
  onRenderQualityChange,
  onExportGlb,
  exportingGlb = false,
  savedViewName,
  onSaveToView,
  canSaveToView = true,
  onOpenRenderExport,
  onOpenSiteContext,
  onOpenDecals,
  decalCount = 0,
}: AtmosphereControlsPopoverProps) {
  const [open, setOpen] = useState(false)
  const [draftHdriUrl, setDraftHdriUrl] = useState(value.customHdriUrl)
  const [hdriUrlError, setHdriUrlError] = useState<string | null>(null)

  useEffect(() => {
    setDraftHdriUrl(value.customHdriUrl)
  }, [value.customHdriUrl])

  const effectiveSite = site ?? DEFAULT_SITE
  const { month, day } = useMemo(
    () => monthDayFromDayOfYear(value.dayOfYear),
    [value.dayOfYear],
  )
  const maxDayForMonth = daysInMonth(month)
  const dayChoices = useMemo(
    () => Array.from({ length: maxDayForMonth }, (_, idx) => idx + 1),
    [maxDayForMonth],
  )

  const solar = useMemo(
    () =>
      solarPositionForSite(effectiveSite, {
        localTimeHours: value.localTimeHours,
        dayOfYear: value.dayOfYear,
      }),
    [effectiveSite, value.localTimeHours, value.dayOfYear],
  )

  const dimmerPct = Math.round(clamp(value.emitterDimmer, 0, 2) * 100)
  const cctSliderValue =
    value.emitterColorTempK !== null
      ? Math.round(clamp(value.emitterColorTempK, MIN_CCT_K, MAX_CCT_K))
      : DEFAULT_SLIDER_CCT_K
  const solarTimeLabel = formatSolarTimeHours(value.localTimeHours)
  const statusBadgeText = value.useSolarTime
    ? `${solarTimeLabel} · ${solar.altitudeDeg.toFixed(0)}°`
    : presetLabel(value.preset)
  const hasRenderSection = Boolean(onToggleRealistic || onRenderQualityChange || onExportGlb || onOpenRenderExport)
  const triggerLabel = hasRenderSection
    ? `${value.useSolarTime ? solarTimeLabel : presetLabel(value.preset)} · ${realistic ? 'Realistic' : 'Shaded'}`
    : 'Atmosphere'

  const update = (patch: Partial<AtmosphereControlsValue>) => {
    onChange({ ...value, ...patch })
  }

  const handleApplyCustomHdri = () => {
    const trimmed = draftHdriUrl.trim()
    if (!SAFE_CUSTOM_HDRI_URI_RE.test(trimmed)) {
      setHdriUrlError('Enter a valid https:// or /path URL to a .hdr or .exr file.')
      return
    }
    setHdriUrlError(null)
    update({ hdriPreset: 'custom', customHdriUrl: trimmed })
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={realistic ? 'default' : 'outline'}
          size="sm"
          disabled={disabled}
          className={cn('h-7 gap-1.5 px-2.5 text-xs', className)}
          data-testid="atmosphere-controls-trigger"
          title="3D Render Style, Quality, Sun & Solar Time, HDRI Environment, Interior Lighting, and Site Context"
        >
          <Sun data-icon="inline-start" className="size-3.5" />
          <span className="tabular-nums">{triggerLabel}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={8}
        collisionPadding={12}
        className="w-80 overflow-hidden border border-border bg-background p-0 text-foreground"
        data-testid="atmosphere-controls-popover"
      >
        <PopoverHeader className="flex-row items-center justify-between border-b border-border px-3 py-2.5">
          <PopoverTitle className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Sun className="size-3.5 text-muted-foreground" />
            {hasRenderSection ? 'Render & Atmosphere' : 'Atmosphere'}
          </PopoverTitle>
          <Badge variant="secondary" className="px-1.5 py-0 text-[11px] font-medium tabular-nums">
            {statusBadgeText}
          </Badge>
        </PopoverHeader>

        <div className="max-h-[min(60vh,480px)] overflow-y-auto">
          <div className="flex flex-col gap-3 p-3">
            {hasRenderSection && (
              <>
                <section className="flex flex-col gap-2" aria-label="Render Style and Quality">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <Eye className="size-3.5" />
                      Render &amp; Export
                    </h3>
                    <div className="flex items-center gap-1">
                      {onSaveToView && savedViewName && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={!canSaveToView}
                          onClick={onSaveToView}
                          className="h-6 gap-1 px-2 text-[11px]"
                          data-testid="atmosphere-save-to-view"
                          title={`Save lighting & atmosphere settings onto "${savedViewName}"`}
                        >
                          <BookmarkCheck className="size-3" />
                          Save to View
                        </Button>
                      )}
                      {onExportGlb && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={exportingGlb}
                          onClick={onExportGlb}
                          className="h-6 gap-1 px-2 text-[11px]"
                          data-testid="export-glb-button"
                        >
                          <Download className="size-3" />
                          {exportingGlb ? 'Exporting…' : 'Export GLB'}
                        </Button>
                      )}
                    </div>
                  </div>
                  {onToggleRealistic && (
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      size="sm"
                      value={realistic ? 'realistic' : 'shaded'}
                      onValueChange={(next) => {
                        if ((next === 'realistic' && !realistic) || (next === 'shaded' && realistic)) {
                          onToggleRealistic()
                        }
                      }}
                      aria-label="3D visual style"
                      className="grid w-full grid-cols-2"
                      data-testid="realistic-style-toggle"
                    >
                      <ToggleGroupItem value="shaded" className="h-7 text-xs" data-testid="style-shaded-option">
                        Shaded
                      </ToggleGroupItem>
                      <ToggleGroupItem value="realistic" className="h-7 text-xs" data-testid="style-realistic-option">
                        Realistic PBR
                      </ToggleGroupItem>
                    </ToggleGroup>
                  )}
                  {onRenderQualityChange && renderQuality && (
                    <div className="flex flex-col gap-1">
                      <Label className="flex items-center gap-1 text-[11px] font-normal text-muted-foreground">
                        <Sparkles className="size-3" />
                        Quality
                      </Label>
                      <ToggleGroup
                        type="single"
                        variant="outline"
                        size="sm"
                        value={renderQuality}
                        onValueChange={(next) => {
                          if (next === 'draft' || next === 'standard' || next === 'high') {
                            onRenderQualityChange(next)
                          }
                        }}
                        aria-label="Render quality"
                        className="grid w-full grid-cols-3"
                        data-testid="render-quality-toggle"
                      >
                        <ToggleGroupItem value="draft" className="h-6 px-1 text-[11px]">Draft</ToggleGroupItem>
                        <ToggleGroupItem value="standard" className="h-6 px-1 text-[11px]">Standard</ToggleGroupItem>
                        <ToggleGroupItem value="high" className="h-6 px-1 text-[11px]">High</ToggleGroupItem>
                      </ToggleGroup>
                    </div>
                  )}
                  {onOpenRenderExport && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 w-full justify-start gap-1.5 px-2.5 text-xs"
                      data-testid="render-export-trigger"
                      onClick={() => {
                        setOpen(false)
                        onOpenRenderExport()
                      }}
                    >
                      <Camera className="size-3.5 text-muted-foreground" />
                      <span>Render Stills &amp; Flythrough…</span>
                    </Button>
                  )}
                </section>
                <Separator />
              </>
            )}

            {/* Section 1: Sun & Time of Day */}
            <section className="flex flex-col gap-2" aria-label="Sun and Time of Day">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Sun className="size-3.5" />
                  Sun &amp; Time of Day
                </h3>
              </div>

              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={value.useSolarTime ? 'solar' : 'presets'}
                onValueChange={(next) => {
                  if (next === 'presets') update({ useSolarTime: false })
                  else if (next === 'solar') update({ useSolarTime: true })
                }}
                aria-label="Sun and time mode"
                className="grid w-full grid-cols-2"
                data-testid="atmosphere-sun-mode-toggle"
              >
                <ToggleGroupItem
                  value="presets"
                  className="h-7 text-xs"
                  data-testid="atmosphere-mode-presets"
                >
                  Presets
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="solar"
                  className="h-7 text-xs"
                  data-testid="atmosphere-mode-solar"
                >
                  Solar Time
                </ToggleGroupItem>
              </ToggleGroup>

              {!value.useSolarTime ? (
                <div
                  className="grid grid-cols-3 gap-1.5"
                  role="group"
                  aria-label="Lighting presets"
                  data-testid="atmosphere-preset-chips"
                >
                  {PRESET_CHIPS.map((chip) => {
                    const active = value.preset === chip.id
                    return (
                      <Button
                        key={chip.id}
                        type="button"
                        size="xs"
                        variant={active ? 'default' : 'outline'}
                        aria-pressed={active}
                        className="w-full justify-center"
                        data-testid={`atmosphere-preset-${chip.id}`}
                        onClick={() => update({ preset: chip.id, useSolarTime: false })}
                      >
                        {chip.label}
                      </Button>
                    )
                  })}
                </div>
              ) : (
                <div className="flex flex-col gap-2.5" data-testid="atmosphere-solar-controls">
                  <Field className="gap-1.5">
                    <div className="flex items-center justify-between">
                      <FieldLabel className="text-xs font-normal text-foreground">
                        Time of Day
                      </FieldLabel>
                      <span
                        className="text-xs font-medium tabular-nums text-foreground"
                        data-testid="atmosphere-solar-time-value"
                      >
                        {solarTimeLabel}
                      </span>
                    </div>
                    <Slider
                      min={0}
                      max={24}
                      step={0.25}
                      value={[clamp(value.localTimeHours, 0, 24)]}
                      onValueChange={([hours]) => {
                        if (hours !== undefined) update({ localTimeHours: hours })
                      }}
                      aria-label="Time of Day"
                      data-testid="atmosphere-solar-time-slider"
                    />
                  </Field>

                  <div className="grid grid-cols-2 gap-2">
                    <Field className="gap-1">
                      <FieldLabel
                        htmlFor="atmosphere-solar-month"
                        className="text-xs font-normal text-muted-foreground"
                      >
                        Month
                      </FieldLabel>
                      <Select
                        value={String(month)}
                        onValueChange={(nextMonthStr) => {
                          const nextMonth = Number(nextMonthStr)
                          if (!Number.isFinite(nextMonth)) return
                          const clampedDay = Math.min(day, daysInMonth(nextMonth))
                          update({ dayOfYear: dayOfYearFromMonthDay(nextMonth, clampedDay) })
                        }}
                      >
                        <SelectTrigger
                          id="atmosphere-solar-month"
                          size="sm"
                          aria-label="Solar month"
                          data-testid="atmosphere-solar-month-select"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MONTHS.map((m) => (
                            <SelectItem key={m.month} value={String(m.month)} className="text-xs">
                              {m.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>

                    <Field className="gap-1">
                      <FieldLabel
                        htmlFor="atmosphere-solar-day"
                        className="text-xs font-normal text-muted-foreground"
                      >
                        Day
                      </FieldLabel>
                      <Select
                        value={String(day)}
                        onValueChange={(nextDayStr) => {
                          const nextDay = Number(nextDayStr)
                          if (!Number.isFinite(nextDay)) return
                          update({ dayOfYear: dayOfYearFromMonthDay(month, nextDay) })
                        }}
                      >
                        <SelectTrigger
                          id="atmosphere-solar-day"
                          size="sm"
                          aria-label="Solar day"
                          data-testid="atmosphere-solar-day-select"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {dayChoices.map((d) => (
                            <SelectItem key={d} value={String(d)} className="text-xs">
                              {d}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>

                  <div
                    className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md border border-border bg-muted px-2.5 py-2 text-[11px]"
                    data-testid="atmosphere-solar-readout"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-muted-foreground">Altitude</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {solar.altitudeDeg.toFixed(1)}°
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-muted-foreground">Azimuth</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {solar.azimuthTrueDeg.toFixed(1)}°
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-muted-foreground">Sunrise</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {formatClockHour(solar.sunriseHour)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-muted-foreground">Sunset</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {formatClockHour(solar.sunsetHour)}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </section>

            <Separator />

            {/* Section 2: Environment & HDRI */}
            <section className="flex flex-col gap-2.5" aria-label="Environment and HDRI">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Sunset className="size-3.5" />
                Environment &amp; HDRI
              </h3>

              <Field className="gap-1">
                <FieldLabel
                  htmlFor="atmosphere-hdri-select"
                  className="text-xs font-normal text-foreground"
                >
                  Environment Preset
                </FieldLabel>
                <Select
                  value={value.hdriPreset}
                  onValueChange={(next) => {
                    if (!isHdriPreset(next)) return
                    setHdriUrlError(null)
                    if (realistic === false && onToggleRealistic) {
                      onToggleRealistic()
                    }
                    const nextShowSky =
                      next === 'studio-neutral' ||
                      next === 'overcast-daylight' ||
                      next === 'golden-hour'
                        ? true
                        : value.hdriAsBackground
                    update({ hdriPreset: next, hdriAsBackground: nextShowSky })
                  }}
                >
                  <SelectTrigger
                    id="atmosphere-hdri-select"
                    size="sm"
                    aria-label="Environment HDRI preset"
                    data-testid="atmosphere-hdri-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {HDRI_OPTIONS.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id} className="text-xs">
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {realistic === false && onToggleRealistic ? (
                  <p className="text-[11px] text-muted-foreground">
                    Changing HDRI or sky switches to Realistic PBR.
                  </p>
                ) : null}
              </Field>

              {value.hdriPreset === 'custom' ? (
                <div className="flex flex-col gap-1.5" data-testid="atmosphere-hdri-custom-row">
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="url"
                      value={draftHdriUrl}
                      onChange={(e) => {
                        setDraftHdriUrl(e.target.value)
                        if (hdriUrlError) setHdriUrlError(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleApplyCustomHdri()
                        }
                      }}
                      placeholder="https://…/sky.hdr or /assets/sky.exr"
                      aria-label="Custom HDRI URL"
                      className="h-7 text-xs"
                      data-testid="atmosphere-hdri-url-input"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-7 shrink-0 px-2.5 text-xs"
                      onClick={handleApplyCustomHdri}
                      data-testid="atmosphere-hdri-url-apply"
                    >
                      Apply
                    </Button>
                  </div>
                  {hdriUrlError ? (
                    <p
                      role="alert"
                      className="text-[11px] text-destructive"
                      data-testid="atmosphere-hdri-url-error"
                    >
                      {hdriUrlError}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex items-center justify-between gap-2">
                <Label
                  htmlFor="atmosphere-hdri-sky-switch"
                  className="text-xs font-normal text-foreground"
                >
                  Show HDRI as Sky
                </Label>
                <Switch
                  id="atmosphere-hdri-sky-switch"
                  checked={value.hdriAsBackground}
                  onCheckedChange={(checked) => {
                    if (checked && realistic === false && onToggleRealistic) {
                      onToggleRealistic()
                    }
                    update({ hdriAsBackground: checked })
                  }}
                  data-testid="atmosphere-hdri-sky-switch"
                />
              </div>
            </section>

            <Separator />

            {/* Section 3: Interior Lighting */}
            <section className="flex flex-col gap-2.5" aria-label="Interior Lighting">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Lightbulb className="size-3.5" />
                Interior Lighting
              </h3>

              <Field className="gap-1.5">
                <div className="flex items-center justify-between">
                  <FieldLabel className="text-xs font-normal text-foreground">
                    Luminaire Dimmer
                  </FieldLabel>
                  <span
                    className="text-xs font-medium tabular-nums text-foreground"
                    data-testid="atmosphere-dimmer-value"
                  >
                    {dimmerPct}%
                  </span>
                </div>
                <Slider
                  min={0}
                  max={200}
                  step={5}
                  value={[dimmerPct]}
                  onValueChange={([pct]) => {
                    if (pct !== undefined) {
                      update({ emitterDimmer: Math.round(pct) / 100 })
                    }
                  }}
                  aria-label="Luminaire Dimmer"
                  data-testid="atmosphere-dimmer-slider"
                />
              </Field>

              <Field className="gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel className="text-xs font-normal text-foreground">
                    Color Temperature
                  </FieldLabel>
                  <div className="flex items-center gap-1.5">
                    <span
                      className="text-xs font-medium tabular-nums text-foreground"
                      data-testid="atmosphere-cct-value"
                    >
                      {value.emitterColorTempK !== null ? `${cctSliderValue}K` : 'Auto / Luminaire'}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant={value.emitterColorTempK === null ? 'secondary' : 'ghost'}
                      disabled={value.emitterColorTempK === null}
                      onClick={() => update({ emitterColorTempK: null })}
                      data-testid="atmosphere-cct-reset"
                      title="Reset to native luminaire color temperature"
                    >
                      <RotateCcw data-icon="inline-start" className="size-3" />
                      Auto / Luminaire
                    </Button>
                  </div>
                </div>
                <Slider
                  min={MIN_CCT_K}
                  max={MAX_CCT_K}
                  step={100}
                  value={[cctSliderValue]}
                  onValueChange={([kelvin]) => {
                    if (kelvin !== undefined) {
                      update({ emitterColorTempK: Math.round(kelvin) })
                    }
                  }}
                  aria-label="Color Temperature Kelvin"
                  data-testid="atmosphere-cct-slider"
                />
              </Field>

              <div className="flex items-center justify-between gap-2">
                <Label
                  htmlFor="atmosphere-spot-shadows-switch"
                  className="text-xs font-normal text-foreground"
                >
                  Hero Interior Shadows
                </Label>
                <Switch
                  id="atmosphere-spot-shadows-switch"
                  checked={value.spotShadows}
                  onCheckedChange={(checked) => update({ spotShadows: checked })}
                  data-testid="atmosphere-spot-shadows-switch"
                />
              </div>
            </section>

            <Separator />

            {/* Section 4: Site Context Layers */}
            <section className="flex flex-col gap-2" aria-label="Site Context Layers">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Layers className="size-3.5" />
                Site Context Layers
              </h3>

              <div className="flex flex-col gap-2">
                {SITE_LAYER_SPECS.map((layer) => {
                  const switchId = `atmosphere-site-${layer.key}`
                  return (
                    <div key={layer.key} className="flex items-center justify-between gap-2">
                      <Label
                        htmlFor={switchId}
                        className="text-xs font-normal text-foreground"
                      >
                        {layer.label}
                      </Label>
                      <Switch
                        id={switchId}
                        checked={value.siteLayers[layer.key]}
                        onCheckedChange={(checked) =>
                          update({
                            siteLayers: {
                              ...value.siteLayers,
                              [layer.key]: checked,
                            },
                          })
                        }
                        data-testid={layer.testId}
                      />
                    </div>
                  )
                })}
              </div>

              {(onOpenSiteContext || onOpenDecals) && (
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {onOpenSiteContext && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 justify-start gap-1.5 px-2 text-xs"
                      data-testid="site-context-trigger"
                      onClick={() => {
                        setOpen(false)
                        onOpenSiteContext()
                      }}
                    >
                      <Globe className="size-3.5 text-muted-foreground" />
                      <span>Import Site…</span>
                    </Button>
                  )}
                  {onOpenDecals && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 justify-between gap-1 px-2 text-xs"
                      data-testid="decal-placement-trigger"
                      onClick={() => {
                        setOpen(false)
                        onOpenDecals()
                      }}
                    >
                      <span className="flex items-center gap-1.5">
                        <Stamp className="size-3.5 text-muted-foreground" />
                        <span>Decals</span>
                      </span>
                      {decalCount > 0 && (
                        <Badge variant="secondary" className="h-4 px-1 text-[10px] tabular-nums">
                          {decalCount}
                        </Badge>
                      )}
                    </Button>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
