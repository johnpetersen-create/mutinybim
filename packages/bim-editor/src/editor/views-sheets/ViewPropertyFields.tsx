'use client'

import { useState, type ReactNode } from 'react'
import {
  CUT_FILLS,
  DEFAULT_CUT_HEIGHT_MM,
  DRAFTING_CATEGORIES,
  LAYER_JOINT_MAX_SCALE,
  ROOM_LABEL_FORMATS,
  SURFACE_COLORS,
  VISUAL_STYLES,
  activeCategoryRegistry,
  disciplineLabel,
  fillsFaces,
  graphicsProfiles,
  isBuildingStoryLevel,
  isRoofDatumLevel,
  listDisciplines,
  type CutFill,
  type CutPattern,
  type DetailLevel,
  type DraftingCategory,
  type Level,
  type ModelState,
  type RoomLabelFormat,
  type SurfaceColors,
  type ViewElement,
  type ViewProps,
  type ViewPropsPatch,
  type VisualStyle,
} from '@permitzip/bim-kernel'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'

export function GraphicsProfileField({ id, model, value, disabled, onChange }: {
  id: string
  model?: ModelState | null
  value: string | undefined
  disabled: boolean
  onChange: (profile: string | null) => void
}) {
  const profiles = model ? withModelStatePacks(model, graphicsProfiles) : graphicsProfiles()
  if (!profiles.length && !value) return null
  const missing = value && !profiles.some((profile) => profile.id === value)
  return (
    <Field>
      <FieldLabel className="text-xs" htmlFor={id}>Graphics profile</FieldLabel>
      <Select
        value={value ? `profile:${value}` : 'none'}
        disabled={disabled}
        onValueChange={(choice) => {
          if (choice === 'none') onChange(null)
          else {
            const picked = profiles.find((profile) => `profile:${profile.id}` === choice)
            if (picked) onChange(picked.id)
          }
        }}
      >
        <SelectTrigger id={id} size="sm" className="w-full min-w-0"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="none">No profile</SelectItem>
            {missing && <SelectItem value={`profile:${value}`} disabled>Unavailable ({value})</SelectItem>}
            {profiles.map((profile) => <SelectItem key={profile.id} value={`profile:${profile.id}`}>{profile.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
      <FieldDescription className="text-xs">
        {missing ? 'Printing is blocked. Enable the add-on or change the profile.' : 'Sets paper line widths for detail drawings.'}
      </FieldDescription>
    </Field>
  )
}

export const FT = 304.8

export const DETAIL_LEVELS: readonly DetailLevel[] = ['coarse', 'medium', 'fine']

export const VISUAL_STYLE_LABEL: Record<VisualStyle, { label: string; hint: string }> = {
  wireframe: { label: 'Wireframe', hint: 'Every edge, nothing hides anything.' },
  hidden_line: { label: 'Hidden line', hint: 'Edges behind nearer elements are hidden.' },
  shaded: { label: 'Shaded', hint: 'Surfaces filled in their own colors, no edges.' },
  shaded_edges: { label: 'Shaded with edges', hint: 'Surfaces filled in their own colors with their edges.' },
  realistic: { label: 'Realistic', hint: 'Physically based materials, procedural/external PBR textures, physical sky, ambient occlusion, and bloom.' },
}

export const SURFACE_COLORS_LABEL: Record<SurfaceColors, { label: string; hint: string }> = {
  material: { label: 'Material', hint: 'The same colors as the 3D view. A black and white print turns them gray.' },
  gray: { label: 'Gray', hint: 'Prints in grays as light or dark as each material. The live model keeps its colors.' },
}

export const DETAIL_HINT: Record<DetailLevel, string> = {
  coarse: 'All runs single-line with schematic fitting, rise/drop symbols and inline service codes.',
  medium: 'Double-line ducts. Single-line pipes and raceways with fitting and rise/drop symbols.',
  fine: 'All runs double-line with fitting bodies and turning vanes.',
}

export const CUT_PATTERN_LABEL: Record<CutPattern, string> = { cross: 'Cross', solid: 'Solid', hatch: 'Hatch' }
export const CUT_FILL_LABEL: Record<CutFill, string> = { solid: 'Solid', material: 'By material' }

export const DRAFTING_LABEL: Record<DraftingCategory, string> = {
  detail_lines: 'Detail lines',
  hatching: 'Hatching and fills',
  masking: 'Masking regions',
  components: 'Detail components',
  insulation: 'Batt insulation (drafted)',
  text: 'Text and notes',
  dimensions: 'Dimensions',
  tags: 'Tags',
  callouts: 'Callouts',
  clouds: 'Revision clouds',
}

export const ROOM_LABEL_FORMAT_LABELS: Record<RoomLabelFormat, string> = {
  two_lines: 'Name, number below',
  one_line: 'Name and number on one line',
  name_only: 'Name only',
  number_only: 'Number only',
}

/** The on/off settings that tick at once: they show the new value before the view redraws. */
export type QuickProps = Partial<
  Pick<
    ViewPropsPatch,
    | 'hiddenCategories'
    | 'hiddenElementIds'
    | 'halftoneElementIds'
    | 'fullInkElementIds'
    | 'showClearanceOutlines'
    | 'showClearanceLabels'
    | 'hideDeviceMarks'
    | 'partMarkFilter'
    | 'typeMarkFallback'
    | 'roomLabelFormat'
    | 'hideUnplacedMarks'
    | 'embeddedBeyond'
    | 'hiddenDraftingCategories'
    | 'showHiddenLines'
    | 'hiddenLineCategories'
    | 'linkedHiddenLines'
    | 'showLineCodes'
    | 'offsetStackedRuns'
    | 'stackedRunCallout'
    | 'cropView'
    | 'showCropBox'
    | 'annotationCrop'
  >
>

/**
 * Disciplines a view can be drawn for, from the registry (the model's add-ons and firm rows included); documentation and general draw nothing of their own.
 * A discipline the view already carries that this registry doesn't know (an add-on turned off since) stays listed, in its own words, so the field never reads blank.
 */
export function viewDisciplineChoices(current?: string | null): ReadonlyArray<{ readonly value: string; readonly label: string }> {
  const rows = [
    { value: 'all', label: 'All in ink' },
    ...listDisciplines()
      .filter((d) => d.id !== 'documentation' && d.id !== 'general')
      .map((d) => ({ value: d.id, label: d.parent ? `${disciplineLabel(d.parent)} › ${d.label}` : d.label })),
  ]
  return current && !rows.some((r) => r.value === current)
    ? [...rows, { value: current, label: `${disciplineLabel(current)} (not in this model's add-ons)` }]
    : rows
}

/**
 * Lines and colours: how the view (or view template) draws (visual style, detail, hidden lines,
 * cut fill), symbol scaling, and inline service codes.
 */
export function LinesFields({
  view,
  canEditDetail,
  canEditVisual,
  set,
  setQuick,
  onOpenTextStyles,
  showVisual = true,
  showDetail = true,
  showPlanDetailOptions,
  showCutPattern,
  showVisibilityGraphicsLink = true,
  idPrefix = 'vp',
  children,
}: {
  view: ViewElement
  canEditDetail: boolean
  canEditVisual: boolean
  set: (patch: ViewPropsPatch, label: string) => void
  setQuick: (patch: QuickProps, label: string) => void
  onOpenTextStyles?: () => void
  showVisual?: boolean
  showDetail?: boolean
  showPlanDetailOptions?: boolean
  showCutPattern?: boolean
  showVisibilityGraphicsLink?: boolean
  idPrefix?: string
  children?: ReactNode
}) {
  const props = view.props ?? {}
  const style = props.visualStyle ?? 'hidden_line'
  const surfaceColors = props.surfaceColors ?? 'material'
  const detail = props.detailLevel ?? 'medium'
  const hiddenLinesUnavailable = !canEditVisual || style === 'wireframe' || style === 'shaded'
  const globalHidden = props.showHiddenLines === true
  const hiddenOverrideCount = (props.hiddenLineCategories ?? []).length
  const isDefaultPrefix = idPrefix === 'vp'
  const planDetails = showPlanDetailOptions ?? (view.viewType === 'floor_plan' || view.viewType === 'ceiling_plan')
  const cutPatternVisible = showCutPattern ?? view.viewType === 'section'
  const cutFillVisible = showCutPattern ?? (view.viewType === 'section' || view.viewType === 'elevation')

  const openVisibilityGraphics = () => {
    const section = document.querySelector('[data-testid="panel-section-vp-visibility-graphics"]')
    if (section?.getAttribute('data-collapsed') === 'true') {
      const toggle = section.querySelector<HTMLButtonElement>('[data-testid="panel-section-toggle-vp-visibility-graphics"]')
      toggle?.click()
    }
    const target = document.getElementById('view-visibility-graphics')
    target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  return (
    <FieldSet
      id={isDefaultPrefix ? 'view-lines' : `${idPrefix}-lines`}
      data-testid={isDefaultPrefix ? 'view-graphics' : `${idPrefix}-graphics`}
      className="scroll-mt-4"
    >
      <FieldGroup className="gap-3">
        {showVisual && (
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-style`}>Visual style</FieldLabel>
            <Select
              value={style}
              onValueChange={(v) => {
                const picked = VISUAL_STYLES.find((s) => s === v)
                if (picked) set({ visualStyle: picked }, 'change the visual style')
              }}
              disabled={!canEditVisual}
            >
              <SelectTrigger
                id={`${idPrefix}-style`}
                size="sm"
                data-testid={isDefaultPrefix ? 'view-visual-style' : `${idPrefix}-visual-style`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {VISUAL_STYLES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {VISUAL_STYLE_LABEL[s].label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription className="text-xs">{VISUAL_STYLE_LABEL[style].hint}</FieldDescription>
          </Field>
        )}
        {showVisual && fillsFaces(style) && (
          <Field>
            <FieldLabel>Surface colors</FieldLabel>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={surfaceColors}
              onValueChange={(v) => {
                const picked = SURFACE_COLORS.find((c) => c === v)
                if (picked) set({ surfaceColors: picked }, 'change the surface colors')
              }}
              disabled={!canEditVisual}
              data-testid={isDefaultPrefix ? 'view-surface-colors' : `${idPrefix}-surface-colors`}
            >
              {SURFACE_COLORS.map((c) => (
                <ToggleGroupItem key={c} value={c}>
                  {SURFACE_COLORS_LABEL[c].label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <FieldDescription className="text-xs">{SURFACE_COLORS_LABEL[surfaceColors].hint}</FieldDescription>
          </Field>
        )}
        {showDetail && (
          <Field>
            <FieldLabel>Detail level</FieldLabel>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={detail}
              disabled={!canEditDetail}
              aria-label="Detail level"
              data-testid={isDefaultPrefix ? 'view-detail-level' : `${idPrefix}-detail-level`}
              onValueChange={(v) => {
                const level = DETAIL_LEVELS.find((d) => d === v)
                if (level) set({ detailLevel: level }, 'change the detail level')
              }}
            >
              <ToggleGroupItem value="coarse" data-testid={isDefaultPrefix ? undefined : `${idPrefix}-detail-level-coarse`}>
                Coarse
              </ToggleGroupItem>
              <ToggleGroupItem value="medium" data-testid={isDefaultPrefix ? undefined : `${idPrefix}-detail-level-medium`}>
                Medium
              </ToggleGroupItem>
              <ToggleGroupItem value="fine" data-testid={isDefaultPrefix ? undefined : `${idPrefix}-detail-level-fine`}>
                Fine
              </ToggleGroupItem>
            </ToggleGroup>
            <FieldDescription className="text-xs">{DETAIL_HINT[detail]}</FieldDescription>
          </Field>
        )}
        {showDetail && planDetails && (
          <>
            <Field>
              <FieldLabel htmlFor={`${idPrefix}-symbol-scale`}>Symbol size</FieldLabel>
              <Select
                value={String(props.symbolScale ?? 1)}
                disabled={!canEditDetail}
                onValueChange={(v) => {
                  const n = Number(v)
                  if (Number.isFinite(n) && n >= 0.5 && n <= 3) set({ symbolScale: n }, 'change the symbol size')
                }}
              >
                <SelectTrigger
                  id={`${idPrefix}-symbol-scale`}
                  data-testid={isDefaultPrefix ? 'view-symbol-scale' : `${idPrefix}-symbol-scale`}
                  className="h-8 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="0.75">75% (compact)</SelectItem>
                    <SelectItem value="1">100% (standard)</SelectItem>
                    <SelectItem value="1.25">125% (large)</SelectItem>
                    <SelectItem value="1.5">150% (extra large)</SelectItem>
                    <SelectItem value="2">200% (presentation)</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription className="text-xs">Scales annotative symbols and minimum paper floors on this plan without moving elements.</FieldDescription>
            </Field>
            {onOpenTextStyles && (
              <Field>
                <FieldLabel>Text styles</FieldLabel>
                <Button variant="outline" size="sm" className="w-full" onClick={onOpenTextStyles} data-testid="view-open-text-styles">
                  Edit text styles…
                </Button>
                <FieldDescription className="text-xs">Fonts, heights and backgrounds for marks, circuit labels, tags, room names and view titles.</FieldDescription>
              </Field>
            )}
            <Field orientation="horizontal">
              <Checkbox
                id={`${idPrefix}-line-codes`}
                data-testid={isDefaultPrefix ? undefined : `${idPrefix}-line-codes`}
                checked={props.showLineCodes !== false}
                disabled={!canEditDetail}
                onCheckedChange={(v) => setQuick({ showLineCodes: v === true }, v === true ? 'show inline service codes' : 'hide inline service codes')}
              />
              <FieldContent>
                <FieldLabel htmlFor={`${idPrefix}-line-codes`} className="font-normal">
                  Inline service codes
                </FieldLabel>
                <FieldDescription className="text-xs">Print repeating system codes (CW, SAN, G…) along single-line schematic runs.</FieldDescription>
              </FieldContent>
            </Field>
            {(() => {
              const stackedOn = view.viewType === 'ceiling_plan' ? props.offsetStackedRuns === true : props.offsetStackedRuns !== false
              const spacingNum = props.stackedRunSpacingMm ?? 1.6
              const spacingVal = String(spacingNum)
              const presets: readonly { readonly value: string; readonly label: string }[] = [
                { value: '1', label: '1.0 mm (tight)' },
                { value: '1.6', label: '1.6 mm (standard)' },
                { value: '1.8', label: '1.8 mm (medium)' },
                { value: '2.2', label: '2.2 mm (wide)' },
                { value: '3', label: '3.0 mm (extra wide)' },
              ]
              const hasPreset = presets.some((p) => p.value === spacingVal)
              return (
                <>
                  <Field orientation="horizontal">
                    <Checkbox
                      id={`${idPrefix}-offset-stacked-runs`}
                      data-testid={`${idPrefix}-offset-stacked-runs`}
                      checked={stackedOn}
                      disabled={!canEditDetail}
                      onCheckedChange={(v) => setQuick({ offsetStackedRuns: v === true }, v === true ? 'offset stacked runs on plan' : 'draw stacked runs at true 3D position')}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor={`${idPrefix}-offset-stacked-runs`} className="font-normal">
                        Offset stacked runs (2D schematic)
                      </FieldLabel>
                      <FieldDescription className="text-xs">
                        Visually fan out vertically stacked single-line runs on plan &amp; PDF (clear of walls) without moving 3D geometry.
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                  {stackedOn && (
                    <div className="flex flex-col gap-2 pl-6">
                      <Field>
                        <FieldLabel htmlFor={`${idPrefix}-stacked-run-spacing`} className="font-normal">
                          Stacked-run spacing (paper)
                        </FieldLabel>
                        <Select
                          value={spacingVal}
                          disabled={!canEditDetail}
                          onValueChange={(v) => {
                            const n = Number(v)
                            if (Number.isFinite(n)) set({ stackedRunSpacingMm: n }, `stacked run spacing ${n} mm`)
                          }}
                        >
                          <SelectTrigger id={`${idPrefix}-stacked-run-spacing`} data-testid={`${idPrefix}-stacked-run-spacing`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {!hasPreset && <SelectItem value={spacingVal}>{spacingNum} mm (custom)</SelectItem>}
                              {presets.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field orientation="horizontal">
                        <Checkbox
                          id={`${idPrefix}-stacked-run-callout`}
                          data-testid={`${idPrefix}-stacked-run-callout`}
                          checked={props.stackedRunCallout === true}
                          disabled={!canEditDetail}
                          onCheckedChange={(v) => setQuick({ stackedRunCallout: v === true }, v === true ? 'show combined stacked-run callouts' : 'hide combined stacked-run callouts')}
                        />
                        <FieldContent>
                          <FieldLabel htmlFor={`${idPrefix}-stacked-run-callout`} className="font-normal">
                            Combined stacked-run callout tag
                          </FieldLabel>
                          <FieldDescription className="text-xs">
                            List each stacked run&apos;s service code, size, and elevation in one multi-line callout box.
                          </FieldDescription>
                        </FieldContent>
                      </Field>
                    </div>
                  )}
                </>
              )
            })()}
          </>
        )}
        {showVisual && (
          <Field orientation="horizontal">
            <Checkbox
              id={`${idPrefix}-hidden-lines`}
              data-testid={isDefaultPrefix ? undefined : `${idPrefix}-hidden-lines`}
              checked={globalHidden}
              disabled={hiddenLinesUnavailable}
              onCheckedChange={(v) => setQuick({ showHiddenLines: v === true }, v === true ? 'show hidden lines' : 'remove hidden lines')}
            />
            <FieldContent>
              <FieldLabel htmlFor={`${idPrefix}-hidden-lines`} className="font-normal">
                Show hidden lines (all categories)
              </FieldLabel>
              <FieldDescription className="text-xs">
                {style === 'wireframe'
                  ? 'Wireframe already draws every edge.'
                  : style === 'shaded'
                    ? 'Shaded draws no edges; pick Shaded with edges or Hidden line.'
                    : showVisibilityGraphicsLink
                      ? 'Draw obscured edges dashed. For overrides, use the Hidden column in '
                      : 'Draw obscured edges dashed. Configure per-category hidden lines in Visibility / Graphics.'}
                {showVisibilityGraphicsLink && style !== 'wireframe' && style !== 'shaded' && (
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto max-w-full p-0 text-left align-baseline text-xs whitespace-normal text-foreground underline"
                    data-testid="vp-open-visibility-graphics"
                    onClick={openVisibilityGraphics}
                  >
                    Visibility / Graphics (Categories){hiddenOverrideCount > 0 ? ` (${hiddenOverrideCount} active)` : ''}
                  </Button>
                )}
                {showVisibilityGraphicsLink && style !== 'wireframe' && style !== 'shaded' && '.'}
              </FieldDescription>
            </FieldContent>
          </Field>
        )}
        {showDetail && cutPatternVisible && (
          <Field>
            <FieldLabel>Cut duct and pipe</FieldLabel>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={props.cutPattern ?? 'cross'}
              disabled={!canEditDetail}
              aria-label="How cut duct and pipe are filled"
              data-testid={isDefaultPrefix ? undefined : `${idPrefix}-cut-pattern`}
              onValueChange={(v) => {
                const picked = (['cross', 'solid', 'hatch'] as const).find((c) => c === v)
                if (picked) set({ cutPattern: picked }, 'change the cut fill')
              }}
            >
              {(['cross', 'solid', 'hatch'] as const).map((c) => (
                <ToggleGroupItem key={c} value={c}>
                  {CUT_PATTERN_LABEL[c]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        )}
        {showDetail && view.viewType === 'section' && (
          <Field orientation="horizontal">
            <Checkbox
              id={`${idPrefix}-embedded-beyond`}
              checked={props.embeddedBeyond === true}
              disabled={!canEditDetail}
              data-testid={`${idPrefix}-embedded-beyond`}
              onCheckedChange={(v) => setQuick({ embeddedBeyond: v === true }, v === true ? 'show embedded parts past the cut' : 'hide embedded parts past the cut')}
            />
            <FieldContent>
              <FieldLabel htmlFor={`${idPrefix}-embedded-beyond`} className="font-normal">
                Show embedded parts past the cut
              </FieldLabel>
              <FieldDescription className="text-xs">
                Outlines bars, rods and plates inside the concrete this section cuts. Draws at medium or fine detail and 3/8&quot; = 1&apos;-0&quot; (1:32) or larger.
              </FieldDescription>
            </FieldContent>
          </Field>
        )}
        {showDetail && cutFillVisible && (
          <Field>
            <FieldLabel>Cut walls, slabs and roofs</FieldLabel>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={props.cutFill ?? 'solid'}
              disabled={!canEditDetail}
              aria-label="How cut walls, slabs and roofs are filled"
              data-testid={`${idPrefix}-cut-fill`}
              onValueChange={(v) => {
                const picked = CUT_FILLS.find((c) => c === v)
                if (picked) set({ cutFill: picked }, 'change the cut fill')
              }}
            >
              {CUT_FILLS.map((c) => (
                <ToggleGroupItem key={c} value={c}>
                  {CUT_FILL_LABEL[c]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {props.cutFill === 'material' && (detail !== 'fine' || (props.scale ?? 0) > LAYER_JOINT_MAX_SCALE) && (
              <FieldDescription className="text-xs">Materials draw at fine detail and 1:50 (1/4&quot; = 1&apos;-0&quot;) or larger. This view prints one grey.</FieldDescription>
            )}
          </Field>
        )}
        {children}
      </FieldGroup>
    </FieldSet>
  )
}

function autoTopHint(view: ViewElement, levels: readonly Level[]): { readonly short: string; readonly full: string } {
  const levelName = view.props?.level
  if (!levelName) return { short: 'Auto', full: 'Auto' }
  const own = levels.find((l) => l.name === levelName)
  const floorMm = own?.elevationMm ?? view.props?.levelElevationMm ?? 0
  let nextStory: Level | null = null
  let highestRoof: Level | null = null
  for (const l of levels) {
    if (l.elevationMm <= floorMm + 1) continue
    if (isBuildingStoryLevel(l)) {
      if (!nextStory || l.elevationMm < nextStory.elevationMm) nextStory = l
    } else if (isRoofDatumLevel(l)) {
      if (!highestRoof || l.elevationMm > highestRoof.elevationMm) highestRoof = l
    }
  }
  const target = nextStory ?? highestRoof
  if (!target) return { short: 'Auto', full: 'Auto (story reach)' }
  const ft = Math.round(((target.elevationMm - floorMm) / FT) * 10) / 10
  return { short: `Auto (${ft} ft)`, full: `Auto to ${target.name} (${ft} ft)` }
}

/**
 * What a plan shows, top to bottom: the top of the view, where walls are cut,
 * the bottom, and how far below the bottom it still sees. Applies to our model
 * and to the linked models alike. Top and bottom are blank until set (no limit).
 */
export function HeightRangeFields({
  view,
  levels,
  canEdit,
  set,
  showFloorUnderlayOption,
  idPrefix = 'vp',
}: {
  view: ViewElement
  levels: readonly Level[]
  canEdit: boolean
  set: (patch: ViewPropsPatch, label: string) => void
  showFloorUnderlayOption?: boolean
  idPrefix?: string
}) {
  const props = view.props ?? {}
  const isRcp = view.viewType === 'ceiling_plan'
  const showUnderlay = showFloorUnderlayOption ?? isRcp
  const isDefaultPrefix = idPrefix === 'vp'
  const cut = props.cutHeightMm ?? DEFAULT_CUT_HEIGHT_MM
  const autoTop = autoTopHint(view, levels)
  const topMode: 'auto' | 'level_above' | 'associated_level' | 'unlimited' =
    props.viewTopRef === 'unlimited'
      ? 'unlimited'
      : props.viewTopRef === 'level_above'
        ? 'level_above'
        : props.viewTopRef === 'associated_level' || props.viewTopMm !== undefined
          ? 'associated_level'
          : 'auto'
  return (
    <FieldSet
      id={isDefaultPrefix ? 'view-range' : `${idPrefix}-view-range`}
      data-testid={isDefaultPrefix ? 'view-range' : `${idPrefix}-view-range`}
      className="scroll-mt-4"
    >
      <FieldLegend variant="label">{isRcp ? 'Reflected ceiling view range' : 'What this view shows'}</FieldLegend>
      <FieldDescription className="text-xs">
        {isRcp
          ? 'Looks up from the cut plane toward the ceiling and plenum above. Our model and linked models both follow it.'
          : 'Heights relative to this level or the level above (Revit standard). Our model and linked models both follow them.'}
      </FieldDescription>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-top-ref`}>Top plane</FieldLabel>
        <Select
          value={topMode}
          disabled={!canEdit}
          onValueChange={(v) => {
            if (v === 'auto') set({ viewTopRef: null, viewTopMm: null }, 'reset view top to automatic (level above)')
            else if (v === 'level_above') set({ viewTopRef: 'level_above', viewTopMm: 0 }, 'set view top to level above')
            else if (v === 'associated_level') set({ viewTopRef: 'associated_level', viewTopMm: Math.max(cut, Math.round(12 * FT)) }, 'set view top relative to associated level')
            else if (v === 'unlimited') set({ viewTopRef: 'unlimited', viewTopMm: null }, 'set view top to unlimited')
          }}
        >
          <SelectTrigger id={`${idPrefix}-top-ref`} size="sm" data-testid={`${idPrefix}-top-ref`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="auto">Auto ({autoTop.short})</SelectItem>
              <SelectItem value="level_above">Level above + offset</SelectItem>
              <SelectItem value="associated_level">Associated level + offset</SelectItem>
              <SelectItem value="unlimited">Unlimited (no upper clip)</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        {topMode === 'level_above' ? (
          <NumberField
            key={`${idPrefix}-top-above:${props.viewTopMm ?? 0}`}
            id={`${idPrefix}-top`}
            testId={isDefaultPrefix ? undefined : `${idPrefix}-top`}
            label="Offset from level above (ft)"
            value={(props.viewTopMm ?? 0) / FT}
            disabled={!canEdit}
            allowNegative
            description="0 = flush with next level; negative dips below slab."
            onCommit={(ft) => set({ viewTopRef: 'level_above', viewTopMm: ft * FT }, 'change top offset from level above')}
          />
        ) : topMode === 'unlimited' ? (
          <Field>
            <FieldLabel>Top (ft)</FieldLabel>
            <FieldDescription className="text-xs pt-1">Unlimited — overhead ductwork, piping, and roof gear always show.</FieldDescription>
          </Field>
        ) : (
          <NumberField
            key={`${idPrefix}-top:${props.viewTopMm ?? 'none'}`}
            id={`${idPrefix}-top`}
            testId={isDefaultPrefix ? undefined : `${idPrefix}-top`}
            label="Top (ft)"
            value={props.viewTopMm === undefined ? null : props.viewTopMm / FT}
            disabled={!canEdit}
            optional
            placeholder={autoTop.short}
            description={props.viewTopMm === undefined ? `${autoTop.full}.` : 'Above this, nothing shows.'}
            onCommit={(ft) => set({ viewTopRef: 'associated_level', viewTopMm: ft * FT }, 'change the top of the view')}
            onClear={() => set({ viewTopRef: null, viewTopMm: null }, 'reset top of the view to automatic')}
          />
        )}
        <NumberField
          key={`${idPrefix}-cut:${cut}`}
          id={`${idPrefix}-cut`}
          testId={isDefaultPrefix ? undefined : `${idPrefix}-cut`}
          label="Cut height (ft)"
          value={cut / FT}
          disabled={!canEdit}
          description={isRcp ? 'RCP looks upward from here.' : 'Walls are cut here.'}
          onCommit={(ft) => set({ cutHeightMm: ft * FT }, 'change the cut height')}
        />
        <NumberField
          key={`${idPrefix}-bottom:${props.viewBottomMm ?? 'none'}`}
          id={`${idPrefix}-bottom`}
          testId={isDefaultPrefix ? undefined : `${idPrefix}-bottom`}
          label="Bottom (ft)"
          value={props.viewBottomMm === undefined ? null : props.viewBottomMm / FT}
          disabled={!canEdit}
          optional
          allowNegative
          placeholder="No limit"
          description="Below this, only what the depth reaches."
          onCommit={(ft) => set({ viewBottomMm: ft * FT }, 'change the bottom of the view')}
          onClear={() => set({ viewBottomMm: null }, 'show everything below the cut')}
        />
        <NumberField
          key={`${idPrefix}-depth:${props.viewDepthMm ?? 0}`}
          id={`${idPrefix}-view-depth`}
          testId={isDefaultPrefix ? undefined : `${idPrefix}-view-depth`}
          label="Depth below bottom (ft)"
          value={(props.viewDepthMm ?? 0) / FT}
          disabled={!canEdit}
          description={props.viewBottomMm === undefined ? 'Sets the bottom at the level too.' : `Seen past the bottom: down to ${lowestFt(props.viewBottomMm - (props.viewDepthMm ?? 0))} from the level.`}
          onCommit={(ft) => set({ viewDepthMm: ft * FT, ...(props.viewBottomMm === undefined ? { viewBottomMm: 0 } : {}) }, 'change how far below the bottom the view sees')}
        />
      </div>
      {view.viewType === 'floor_plan' && (props.viewBottomMm !== undefined || props.equipmentBelowBottom === true) && (
        <Field orientation="horizontal">
          <Checkbox
            id={`${idPrefix}-equipment-below`}
            data-testid={`${idPrefix}-equipment-below`}
            checked={props.equipmentBelowBottom === true}
            disabled={!canEdit}
            onCheckedChange={(v) => set({ equipmentBelowBottom: v === true }, v === true ? 'show equipment below the bottom of the view' : 'stop equipment at the bottom of the view')}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${idPrefix}-equipment-below`}>Show this level's equipment below the bottom</FieldLabel>
            <FieldDescription className="text-xs">A sump under the slab, say. Nothing from the floors below comes with it.</FieldDescription>
          </FieldContent>
        </Field>
      )}
      {showUnderlay && (
        <Field orientation="horizontal">
          <Checkbox
            id={`${idPrefix}-floor-underlay`}
            data-testid={`${idPrefix}-floor-underlay`}
            checked={props.showFloorUnderlay === true}
            disabled={!canEdit}
            onCheckedChange={(v) => set({ showFloorUnderlay: v === true }, v === true ? 'show floor underlay on ceiling plan' : 'hide floor underlay on ceiling plan')}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${idPrefix}-floor-underlay`}>Show floor underlay</FieldLabel>
            <FieldDescription className="text-xs">Draws doors, swings, furnishings, and casework below the cut plane screened for coordination.</FieldDescription>
          </FieldContent>
        </Field>
      )}
    </FieldSet>
  )
}

const lowestFt = (mm: number) => `${Math.round((mm / FT) * 100) / 100} ft`

/** The parts a view's mark filter names, in words: "Plumbing parts", or the view's own discipline before one is set. */
function partMarkFilterText(props: ViewProps): string {
  const { disciplines = props.partMarkFilter == null && props.discipline ? [props.discipline] : [], categories = [] } = props.partMarkFilter ?? {}
  const trades = disciplines.map((d) => disciplineLabel(d)).join(' and ')
  const kinds = categories.map((id) => activeCategoryRegistry().get(id)?.label ?? id).join(', ')
  return [trades && `${trades} parts`, kinds && (trades ? `in ${kinds}` : kinds)].filter(Boolean).join(' ')
}

/** Shared annotation toggles (clearance labels and repetitive device marks) used by ViewPropertiesPanel and ViewTemplateSection. */
export function AnnotationsFields({
  showDeviceMarks = true,
  props,
  canEdit,
  setQuick,
  idPrefix = 'vp',
}: {
  showDeviceMarks?: boolean
  props: ViewProps
  canEdit: boolean
  setQuick: (patch: QuickProps, label: string) => void
  idPrefix?: string
}) {
  const outlines = props.showClearanceOutlines !== false
  return (
    <FieldGroup className="gap-1.5">
      <Field orientation="horizontal">
        <Checkbox
          id={`${idPrefix}-clearance-outlines`}
          checked={outlines}
          disabled={!canEdit}
          data-testid={`${idPrefix}-clearance-outlines`}
          onCheckedChange={(v) => setQuick({ showClearanceOutlines: v === true }, v === true ? 'show clearance outlines' : 'hide clearance outlines')}
        />
        <FieldContent>
          <FieldLabel htmlFor={`${idPrefix}-clearance-outlines`} className="font-normal">
            Show clearance outlines
          </FieldLabel>
          <FieldDescription className="text-xs">Draw working and service zones in this view and on its sheets. Equipment and clearance checks stay active.</FieldDescription>
        </FieldContent>
      </Field>
      <Field orientation="horizontal">
        <Checkbox
          id={`${idPrefix}-clearance-labels`}
          checked={outlines && props.showClearanceLabels !== false}
          disabled={!canEdit || !outlines}
          data-testid={`${idPrefix}-clearance-labels`}
          onCheckedChange={(v) => setQuick({ showClearanceLabels: v === true }, v === true ? 'show clearance labels' : 'hide clearance labels')}
        />
        <FieldContent>
          <FieldLabel htmlFor={`${idPrefix}-clearance-labels`} className="font-normal">
            Show clearance labels
          </FieldLabel>
          <FieldDescription className="text-xs">Show text inside visible clearance outlines.</FieldDescription>
        </FieldContent>
      </Field>
      {showDeviceMarks && (
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-room-labels`} className="font-normal">
            Room labels
          </FieldLabel>
          <Select
            value={props.roomLabelFormat ?? 'two_lines'}
            disabled={!canEdit}
            onValueChange={(v) => {
              const roomLabelFormat = ROOM_LABEL_FORMATS.find((f) => f === v)
              if (roomLabelFormat) setQuick({ roomLabelFormat }, `set room labels to ${ROOM_LABEL_FORMAT_LABELS[roomLabelFormat].toLowerCase()}`)
            }}
          >
            <SelectTrigger id={`${idPrefix}-room-labels`} size="sm" data-testid={`${idPrefix}-room-labels`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {ROOM_LABEL_FORMATS.map((f) => (
                  <SelectItem key={f} value={f}>
                    {ROOM_LABEL_FORMAT_LABELS[f]}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <FieldDescription className="text-xs">How this plan prints each room&apos;s own name and number. Placed tags keep their own format.</FieldDescription>
        </Field>
      )}
      {showDeviceMarks && (
        <Field orientation="horizontal">
          <Checkbox
            id={`${idPrefix}-hide-device-marks`}
            checked={props.hideDeviceMarks === true}
            disabled={!canEdit}
            data-testid={`${idPrefix}-hide-device-marks`}
            onCheckedChange={(v) => setQuick({ hideDeviceMarks: v === true }, v === true ? 'hide repetitive device marks' : 'show device marks')}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${idPrefix}-hide-device-marks`} className="font-normal">
              Hide repetitive device marks
            </FieldLabel>
            <FieldDescription className="text-xs">Suppresses auto marks on repetitive wall/ceiling devices while keeping major equipment tags.</FieldDescription>
          </FieldContent>
        </Field>
      )}
      {showDeviceMarks && (props.partMarkFilter != null || props.discipline !== undefined) && (
        <Field orientation="horizontal">
          <Checkbox
            id={`${idPrefix}-part-mark-filter`}
            checked={props.partMarkFilter != null}
            disabled={!canEdit}
            data-testid={`${idPrefix}-part-mark-filter`}
            onCheckedChange={(v) => setQuick({ partMarkFilter: v === true && props.discipline !== undefined ? { disciplines: [props.discipline] } : null }, v === true ? 'mark only this discipline' : 'mark every part')}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${idPrefix}-part-mark-filter`} className="font-normal">
              Mark only {partMarkFilterText(props)}
            </FieldLabel>
            <FieldDescription className="text-xs">Other parts still draw, without their automatic marks. Placed tags stay.</FieldDescription>
          </FieldContent>
        </Field>
      )}
      {showDeviceMarks && (
        <Field orientation="horizontal">
          <Checkbox
            id={`${idPrefix}-blank-marks`}
            checked={props.typeMarkFallback === false}
            disabled={!canEdit}
            data-testid={`${idPrefix}-blank-marks`}
            onCheckedChange={(v) => setQuick({ typeMarkFallback: v !== true }, v === true ? 'leave blank marks blank' : 'print type marks for blank marks')}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${idPrefix}-blank-marks`} className="font-normal">
              Leave blank marks blank
            </FieldLabel>
            <FieldDescription className="text-xs">A part with no mark of its own prints none, instead of its type mark.</FieldDescription>
          </FieldContent>
        </Field>
      )}
      {showDeviceMarks && (
        <Field orientation="horizontal">
          <Checkbox
            id={`${idPrefix}-hide-unplaced-marks`}
            checked={props.hideUnplacedMarks === true}
            disabled={!canEdit}
            data-testid={`${idPrefix}-hide-unplaced-marks`}
            onCheckedChange={(v) => setQuick({ hideUnplacedMarks: v === true }, v === true ? 'hide unplaced section and elevation marks' : 'show unplaced section and elevation marks')}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${idPrefix}-hide-unplaced-marks`} className="font-normal">
              Hide unplaced section &amp; elevation marks
            </FieldLabel>
            <FieldDescription className="text-xs">Hides section and elevation marks on this plan for views that are not placed on a sheet.</FieldDescription>
          </FieldContent>
        </Field>
      )}
    </FieldGroup>
  )
}

/** Shared drafting-category visibility checkboxes used by ViewPropertiesPanel and ViewTemplateSection. */
export function DraftingCategoriesFields({
  props,
  canEdit,
  setQuick,
  idPrefix = 'vp',
}: {
  props: ViewProps
  canEdit: boolean
  setQuick: (patch: QuickProps, label: string) => void
  idPrefix?: string
}) {
  const hiddenDrafting = new Set<DraftingCategory>(props.hiddenDraftingCategories ?? [])
  return (
    <>
      <FieldGroup className="gap-1.5">
        {DRAFTING_CATEGORIES.map((c) => (
          <Field key={c} orientation="horizontal">
            <Checkbox
              id={`${idPrefix}-draft-${c}`}
              checked={!hiddenDrafting.has(c)}
              disabled={!canEdit}
              data-testid={`${idPrefix}-draft-${c}`}
              onCheckedChange={(v) => {
                const next = new Set(hiddenDrafting)
                if (v === true) next.delete(c)
                else next.add(c)
                setQuick({ hiddenDraftingCategories: [...next] }, `${v === true ? 'show' : 'hide'} ${DRAFTING_LABEL[c].toLowerCase()}`)
              }}
            />
            {c === 'insulation' ? (
              <FieldContent>
                <FieldLabel htmlFor={`${idPrefix}-draft-${c}`} className="font-normal">
                  {DRAFTING_LABEL[c]}
                </FieldLabel>
                <FieldDescription className="text-xs">2D drafted batt lines only. Graphic run insulation is under Visibility / Graphics › Run insulation.</FieldDescription>
              </FieldContent>
            ) : (
              <FieldLabel htmlFor={`${idPrefix}-draft-${c}`} className="font-normal">
                {DRAFTING_LABEL[c]}
              </FieldLabel>
            )}
          </Field>
        ))}
      </FieldGroup>
      <FieldDescription>
        Hidden drafting stays in the view; it just doesn&apos;t show or print here. Hiding Tags turns off placed tags and automatic labels together; to hide only Placed tags, Run labels, Equipment &amp; device marks, or Room &amp; space labels, use Visibility / Graphics. Enlarged-plan callouts stay visible until Callouts is hidden.
      </FieldDescription>
    </>
  )
}

export function NumberField({
  id,
  testId,
  label,
  value,
  disabled,
  description,
  allowNegative = false,
  optional = false,
  placeholder,
  onCommit,
  onClear,
}: {
  id: string
  testId?: string
  label: string
  /** Null shows the field blank (optional fields: no value set). */
  value: number | null
  disabled: boolean
  description: string
  allowNegative?: boolean
  /** Blank is allowed and means "no value": `onClear` runs. */
  optional?: boolean
  placeholder?: string
  onCommit: (value: number) => void
  onClear?: () => void
}) {
  const [text, setText] = useState(value === null ? '' : value.toFixed(2).replace(/\.?0+$/, ''))
  const [error, setError] = useState<string | null>(null)
  const commit = () => {
    if (text.trim() === '' && optional) {
      setError(null)
      if (value !== null) onClear?.()
      return
    }
    const n = Number(text)
    if (text.trim() === '' || !Number.isFinite(n) || (!allowNegative && n < 0)) {
      setError(optional ? 'Enter a number of feet, like 4 or 4.5, or leave it blank for no limit.' : 'Enter a number of feet, like 4 or 4.5.')
      return
    }
    setError(null)
    if (value === null || Math.abs(n - value) > 1e-6) onCommit(n)
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        data-testid={testId}
        inputMode="decimal"
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          }
        }}
        className="h-8"
      />
      {(error || description) && <FieldDescription className={error ? 'text-danger-600' : undefined}>{error ?? description}</FieldDescription>}
    </Field>
  )
}
