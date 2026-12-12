'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, Box, ChevronsDownUp, ChevronsUpDown, Eye, FileText, Pencil, Scan, Undo2 } from 'lucide-react'
import {
  DEFAULT_CUT_HEIGHT_MM,
  elementsOfKind,
  STANDARD_SCALES,
  firstPartyServiceRegistry,
  VISUAL_STYLES,
  VIEW_PROJECTIONS,
  isBuildingStoryLevel,
  isRoofDatumLevel,
  type BimElement,
  type Command,
  type CutPattern,
  type DetailLevel,
  type Level,
  type ModelState,
  type Rect,
  type ViewElement,
  type ViewPropsPatch,
  type ViewTemplateLockKey,
  resolveViewProps,
  DRAFTING_CATEGORIES,
  type DraftingCategory,
  type VisualStyle,
  referenceSurfaceOf,
  withReferenceDisplay,
  type LinkedModelDiscipline,
  disciplineLabel,
  listDisciplines,
} from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Separator } from '../../ui/separator'
import { Spinner } from '../../ui/spinner'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import { Tooltip, TooltipContent, TooltipHint, TooltipTrigger } from '../../ui/tooltip'
import { VIEW_TYPE_LABEL, type SubmitCommand } from './types'
import type { BackgroundNote, BackgroundState } from './view-backgrounds'
import { Crop3dFields, type Crop3dControls } from './Crop3dFields'
import { CircuitGraphicsFields } from './CircuitGraphicsFields'
import { SheetTableGraphicsSection } from './SheetTableGraphicsSection'
import { PhotometricsFields } from './PhotometricsFields'
import { TemplateLockNotice, ViewTemplateSection, type ManageTemplateRequest } from './ViewTemplateSection'
import { LinkedModelDisplayFields } from '../linked-display/LinkedModelDisplayControls'
import { makeLinkedDisplay } from '../linked-display/use-linked-display'
import { CategoryGraphicsTable } from '../graphics/CategoryGraphicsTable'
import { LayoutSection } from '../layout/LayoutSection'
import { useLayoutPrefs } from '../layout/LayoutPrefsProvider'
import { PROPERTIES_SURFACE } from '../layout/ResizableSideRail'
import { DetailLinkedElements } from '../LinkedDetailsSection'

const FT = 304.8
const DISPLAY_OPTION = 'h-7 gap-1 rounded-sm px-1 text-xs text-muted-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm [&_svg]:size-3.5'
const PROPERTY_ROW = 'gap-1.5 @[240px]/properties:grid @[240px]/properties:grid-cols-[5.25rem_minmax(0,1fr)] @[240px]/properties:items-center'

/**
 * Disciplines a view can be drawn for, from the registry (the model's add-ons and firm rows included); documentation and general draw nothing of their own.
 * A discipline the view already carries that this registry doesn't know (an add-on turned off since) stays listed, in its own words, so the field never reads blank.
 */
function viewDisciplineChoices(current?: string | null): ReadonlyArray<{ readonly value: string; readonly label: string }> {
  const rows = [{ value: 'all', label: 'All in ink' }, ...listDisciplines().filter((d) => d.id !== 'documentation' && d.id !== 'general').map((d) => ({ value: d.id, label: d.parent ? `${disciplineLabel(d.parent)} › ${d.label}` : d.label }))]
  return current && !rows.some((r) => r.value === current) ? [...rows, { value: current, label: `${disciplineLabel(current)} (not in this model's add-ons)` }] : rows
}

const DETAIL_LEVELS: readonly DetailLevel[] = ['coarse', 'medium', 'fine']

const VISUAL_STYLE_LABEL: Record<VisualStyle, { label: string; hint: string }> = {
  wireframe: { label: 'Wireframe', hint: 'Every edge, nothing hides anything.' },
  hidden_line: { label: 'Hidden line', hint: 'Edges behind nearer elements are hidden.' },
  shaded: { label: 'Shaded', hint: 'Surfaces filled grey, no edges.' },
  shaded_edges: { label: 'Shaded with edges', hint: 'Surfaces filled grey with their edges.' },
  realistic: { label: 'Realistic', hint: 'Physically based materials, procedural/external PBR textures, physical sky, ambient occlusion, and bloom.' },
}

const DETAIL_HINT: Record<DetailLevel, string> = {
  coarse: 'All runs single-line with schematic fitting, rise/drop symbols and inline service codes.',
  medium: 'Double-line ducts. Single-line pipes and raceways with fitting and rise/drop symbols.',
  fine: 'All runs double-line with fitting bodies and turning vanes.',
}

const CUT_PATTERN_LABEL: Record<CutPattern, string> = { cross: 'Cross', solid: 'Solid', hatch: 'Hatch' }

/** Size below which linked objects can be left out of drawings, inches across in plan. */
const SMALL_OBJECT_CHOICES_IN = [0, 3, 6, 12, 18] as const

export type ViewDisplay = 'model' | 'drawing'

interface Props {
  readonly view: ViewElement
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
  readonly references: ReadonlyArray<{ readonly id: string; readonly label: string; readonly discipline?: LinkedModelDiscipline }>
  readonly display: ViewDisplay
  readonly onDisplay: (display: ViewDisplay) => void
  readonly onRename: () => void
  /** The linked models cut for this view's drawing, when it has been drawn. */
  readonly background?: BackgroundState
  /** The model level this view stands on, where a linked level choice is kept; null when its level is only a name. */
  readonly hostLevelId?: string | null
  /** The level's name, also for a view that stored its level's id; absent: the view's level as stored. */
  readonly levelName?: string | null
  /** The view's Phase and Phase filter (organization/ViewPhaseFields). */
  readonly phaseFields?: ReactNode
  /** 3D views: their 3D crop box and camera. */
  readonly crop3d?: Crop3dControls
  /** Form schedules (panel, feeder…): their panel, code rules and template (electrical/schedules/ScheduleProperties). */
  readonly schedule?: ReactNode
  /** Live diagrams: their own properties (diagrams/DiagramProperties). */
  readonly diagram?: ReactNode
  /** Open the model's Text Types dialog (font, paper height, opaque/transparent background). */
  readonly onOpenTextStyles?: () => void
  /** Model elements (used to label individually hidden elements and linked detail elements). */
  readonly elements?: ModelState['elements']
  /** Jump to / select a linked model element from a detail view's Linked model elements list. */
  readonly onSelectElement?: (elementId: string) => void
}

/** The open view's own properties. Each change saves on its own and can be undone. */
const DRAFTING_LABEL: Record<DraftingCategory, string> = { detail_lines: 'Detail lines', hatching: 'Hatching and fills', masking: 'Masking regions', components: 'Detail components', insulation: 'Batt insulation (drafted)', text: 'Text and notes', dimensions: 'Dimensions', tags: 'Tags', callouts: 'Callouts', clouds: 'Revision clouds' }

/** The on/off settings that tick at once: they show the new value before the view redraws. */
export type QuickProps = Partial<Pick<ViewPropsPatch, 'hiddenCategories' | 'hiddenElementIds' | 'showClearanceLabels' | 'hideDeviceMarks' | 'hiddenDraftingCategories' | 'showHiddenLines' | 'hiddenLineCategories' | 'linkedHiddenLines' | 'showLineCodes' | 'cropView' | 'showCropBox' | 'annotationCrop'>>
type QuickKey = keyof QuickProps
type QuickSet = (patch: QuickProps, send: () => string | null) => void

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && [...a].map(String).sort().join('\u0000') === [...b].map(String).sort().join('\u0000')
  return (a ?? null) === (b ?? null)
}

/**
 * A checkbox ticks the moment it is clicked; the edit is sent on the next
 * task, after the tick has painted (a tick used to wait for the kernel's
 * prediction and the whole drawing's redraw, Electrical Demo 2 4:58). The
 * shown value is the view's own as soon as the view has caught up; a refusal
 * puts the box back and says why.
 */
export function useQuickViewProps(view: ViewElement, onRefused: (message: string) => void): { readonly view: ViewElement; readonly updating: boolean; readonly setQuick: QuickSet } {
  const [pending, setPending] = useState<QuickProps>({})
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const live = timers.current
    return () => {
      for (const t of live) clearTimeout(t)
    }
  }, [])
  // Drop a pending value once the view shows it (or another edit replaced it).
  useEffect(() => {
    setPending((prev) => {
      const keys = Object.keys(prev) as QuickKey[]
      const left = keys.filter((k) => !sameValue(view.props?.[k], prev[k]))
      if (left.length === keys.length) return prev
      const next: QuickProps = {}
      for (const k of left) Object.assign(next, { [k]: prev[k] })
      return next
    })
  }, [view])
  const setQuick = useCallback<QuickSet>(
    (patch, send) => {
      setPending((prev) => ({ ...prev, ...patch }))
      const timer = setTimeout(() => {
        timers.current.delete(timer)
        const refusal = send()
        if (!refusal) return
        setPending((prev) => {
          const next: QuickProps = { ...prev }
          for (const k of Object.keys(patch) as QuickKey[]) delete next[k]
          return next
        })
        onRefused(refusal)
      }, 0)
      timers.current.add(timer)
    },
    [onRefused],
  )
  const shown = useMemo<ViewElement>(() => (Object.keys(pending).length === 0 ? view : { ...view, props: { ...(view.props ?? {}), ...pending } }), [view, pending])
  return { view: shown, updating: Object.keys(pending).length > 0, setQuick }
}

function hiddenElementLabel(elements: ModelState['elements'] | undefined, id: string): string {
  const el: BimElement | undefined = elements?.[id]
  if (!el) return id
  if ('mark' in el && typeof el.mark === 'string' && el.mark) return el.mark
  if (el.kind === 'part') {
    const type = elements?.[el.typeId]
    if (type?.kind === 'part_type') return type.definition.typeName
  }
  return id
}

export function ViewPropertiesPanel({ view: saved, canEdit, blockedReason, submit, references, display, onDisplay, onRename, background, hostLevelId = null, levelName = null, phaseFields, crop3d, schedule, diagram, onOpenTextStyles, elements, onSelectElement }: Props) {
  const [error, setError] = useState<string | null>(null)
  const [manageTemplateReq, setManageTemplateReq] = useState<ManageTemplateRequest | null>(null)
  const quick = useQuickViewProps(saved, setError)
  const rawView = quick.view
  const resolvedTemplate = useMemo(
    () => (elements ? resolveViewProps(elements, rawView) : { props: rawView.props ?? {}, template: null, lockedGroups: new Set<ViewTemplateLockKey>() }),
    [elements, rawView],
  )
  const view = useMemo<ViewElement>(
    () => (resolvedTemplate.template ? { ...rawView, props: resolvedTemplate.props } : rawView),
    [rawView, resolvedTemplate],
  )
  const props = resolvedTemplate.props
  const boundTemplate = resolvedTemplate.template
  const locked = resolvedTemplate.lockedGroups
  const disabledHint = canEdit ? undefined : blockedReason
  const lockHint = (group: ViewTemplateLockKey) =>
    locked.has(group) && boundTemplate ? `Controlled by view template "${boundTemplate.name}". Edit locks or detach template to change here.` : disabledHint
  const send = (patch: ViewPropsPatch, label: string): string | null => submit({ type: 'set_view_properties', viewId: view.id, props: patch }, label)
  const set = (patch: ViewPropsPatch, label: string) => setError(send(patch, label))
  const applyTemplate = (templateId: string | null) =>
    set({ viewTemplateId: templateId }, templateId === null ? 'detach view template' : 'apply view template')
  const openManageTemplate = () =>
    setManageTemplateReq((prev) => ({ templateId: boundTemplate?.id ?? null, nonce: (prev?.nonce ?? 0) + 1 }))
  const disciplineChoices = useMemo(() => viewDisciplineChoices(props.discipline), [props.discipline])
  const setQuick = (patch: QuickProps, label: string) => {
    setError(null)
    quick.setQuick(patch, () => send(patch, label))
  }
  const setCrop = (change: Omit<Extract<Command, { type: 'set_view_crop' }>, 'type' | 'viewId'>, label: string) => {
    setError(submit({ type: 'set_view_crop', viewId: view.id, ...change }, label))
  }
  const setQuickCrop = (patch: QuickProps, change: Omit<Extract<Command, { type: 'set_view_crop' }>, 'type' | 'viewId'>, label: string) => {
    setError(null)
    quick.setQuick(patch, () => submit({ type: 'set_view_crop', viewId: view.id, ...change }, label))
  }
  /** The linked-model simplification before the last change here, for Undo when it left nothing. */
  const [simplifyBefore, setSimplifyBefore] = useState<{ readonly linkedMinObjectMm: number } | null>(null)
  const hiddenDrafting = new Set<DraftingCategory>(props.hiddenDraftingCategories ?? [])
  const isPlan = view.viewType === 'floor_plan' || view.viewType === 'ceiling_plan'
  const levels = useMemo<readonly Level[]>(
    () => (isPlan && elements ? elementsOfKind(elements, 'level') : []),
    [isPlan, elements],
  )

  const showWiringSection = Boolean(props.discipline?.toLowerCase().startsWith('elec'))
  const showPhases = Boolean(phaseFields) && view.viewType !== 'detail'
  const showPhotometricsSection = Boolean(props.photometrics?.photometricsMode && props.photometrics.photometricsMode !== 'off')
  const layoutPrefs = useLayoutPrefs()
  const hiddenElementCount = props.hiddenElementIds?.length ?? 0
  const visibleSections = useMemo<readonly { readonly id: string; readonly defaultCollapsed: boolean }[]>(() => {
    if (view.viewType === 'schedule') return []
    const sections: { readonly id: string; readonly defaultCollapsed: boolean }[] = [
      { id: 'vp-general', defaultCollapsed: false },
    ]
    if (showPhases) sections.push({ id: 'vp-phases', defaultCollapsed: true })
    if (isPlan) {
      sections.push(
        { id: 'vp-view-range', defaultCollapsed: false },
        { id: 'vp-annotations', defaultCollapsed: true },
        { id: 'vp-wiring', defaultCollapsed: !showWiringSection },
        { id: 'vp-photometrics', defaultCollapsed: !showPhotometricsSection },
      )
    }
    if (view.viewType !== 'detail') {
      sections.push(
        { id: 'vp-lines', defaultCollapsed: false },
        { id: 'vp-visibility-graphics', defaultCollapsed: true },
      )
    }
    if (view.viewType !== 'three_d') {
      sections.push({ id: 'vp-drafting', defaultCollapsed: true })
    }
    if (view.viewType !== 'detail' && references.length > 0) {
      sections.push({ id: 'vp-linked-models', defaultCollapsed: false })
    }
    if (view.viewType !== 'detail' && hiddenElementCount > 0) {
      sections.push({ id: 'vp-hidden-elements', defaultCollapsed: false })
    }
    sections.push({ id: 'vp-crop', defaultCollapsed: false })
    return sections
  }, [view.viewType, isPlan, showPhases, showWiringSection, showPhotometricsSection, references.length, hiddenElementCount])
  const allCollapsed =
    visibleSections.length > 0 &&
    visibleSections.every((s) => layoutPrefs.isCollapsed(PROPERTIES_SURFACE, s.id, s.defaultCollapsed))
  const SectionsIcon = allCollapsed ? ChevronsUpDown : ChevronsDownUp
  const sectionsAction = allCollapsed ? 'Expand all' : 'Collapse all'
  return (
    <div className="@container/properties flex min-w-0 flex-col gap-1.5" data-testid="view-properties">
      <div className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
        <span className="mr-auto min-w-0 break-words whitespace-normal font-medium">
          {view.viewType === 'profile' ? 'Profile' : VIEW_TYPE_LABEL[view.viewType]}
          {props.level && view.viewType !== 'detail' && <span data-testid="view-properties-level"> · {levelName ?? props.level}</span>}
        </span>
        <TooltipHint text={disabledHint ?? 'Rename view'}>
          <span className="inline-flex">
            <Button variant="ghost" size="icon-sm" onClick={onRename} disabled={!canEdit} aria-label="Rename">
              <Pencil className="size-3.5" aria-hidden />
            </Button>
          </span>
        </TooltipHint>
        {visibleSections.length > 0 && (
          <TooltipHint text={sectionsAction}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-testid="vp-toggle-all-sections"
              onClick={() => layoutPrefs.setManyCollapsed(PROPERTIES_SURFACE, visibleSections.map((s) => s.id), !allCollapsed)}
            >
              <SectionsIcon aria-hidden />
              <span className="sr-only">{sectionsAction}</span>
            </Button>
          </TooltipHint>
        )}
      </div>
      <h3 className="min-w-0 break-words whitespace-normal text-[15px] leading-snug font-semibold">{view.name}</h3>
      {quick.updating && (
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" role="status" aria-live="polite" data-testid="view-updating">
          <Spinner className="size-3 shrink-0" />
          <span className="min-w-0 break-words whitespace-normal">Updating the view…</span>
        </p>
      )}
      {error && (
        <p className="min-w-0 break-words whitespace-normal text-xs text-danger-600" role="alert" data-testid="view-properties-error">
          {error}
        </p>
      )}

      {schedule}
      {diagram}
      {view.viewType === 'detail' && !diagram && elements && (
        <DetailLinkedElements model={{ elements }} viewId={view.id} onSelectElement={onSelectElement} />
      )}
      {view.viewType === 'section' && <p className="min-w-0 break-words whitespace-normal text-xs text-muted-foreground">A section opens as its drawing: the cut at the line, what is beyond it, and its levels. Show the live model to edit in it.</p>}
      {view.viewType !== 'detail' && (
        <ToggleGroup
          type="single"
          size="sm"
          className="my-1 grid grid-cols-1 gap-0.5 rounded-md bg-muted p-0.5 @[240px]/properties:grid-cols-2"
          value={display}
          onValueChange={(v) => (v === 'model' || v === 'drawing') && onDisplay(v)}
          aria-label="Show the live model or the printed drawing"
          data-testid="view-display"
        >
          <ToggleGroupItem value="model" className={DISPLAY_OPTION}>
            <Box aria-hidden />{view.viewType === 'schedule' ? 'Spreadsheet' : 'Live model'}
          </ToggleGroupItem>
          <ToggleGroupItem value="drawing" className={DISPLAY_OPTION}>
            <FileText aria-hidden />Printed drawing
          </ToggleGroupItem>
        </ToggleGroup>
      )}

      {/* A schedule is a table: it has no scale, crop, discipline, linked models or lines to set. */}
      {view.viewType === 'schedule' ? (
        <>
          {!props.formSchedule && props.scheduleV2 && (
            <SheetTableGraphicsSection
              graphics={props.scheduleV2.display.graphics}
              canEdit={canEdit}
              defaults={{
                border: 'box',
                rowDivider: 'hairline',
                columnDivider: 'hairline',
                headerFill: 'none',
                zebraStripe: false,
                titleAlign: 'center',
                textSizeMm: props.scheduleV2.display.textSizeMm,
                cellPaddingMm: 1.5,
              }}
              onChange={(next, label) => {
                const v2 = props.scheduleV2!
                const { graphics: _prev, ...restDisplay } = v2.display
                const display = next ? { ...restDisplay, graphics: next } : restDisplay
                set({ scheduleV2: { ...v2, display } }, `${view.name}: ${label}`)
              }}
            />
          )}
          {!props.formSchedule && !props.scheduleV2 && props.schedule && (
            <SheetTableGraphicsSection
              graphics={props.schedule.graphics}
              canEdit={canEdit}
              defaults={{
                border: 'box',
                rowDivider: 'hairline',
                columnDivider: 'hairline',
                headerFill: 'none',
                zebraStripe: false,
                titleAlign: 'center',
                textSizeMm: props.schedule.textSizeMm ?? 2.5,
                cellPaddingMm: 1.5,
              }}
              onChange={(next, label) => {
                const v1 = props.schedule!
                const { graphics: _prev, ...rest } = v1
                set({ schedule: next ? { ...rest, graphics: next } : rest }, `${view.name}: ${label}`)
              }}
            />
          )}
          {error && (
            <p className="text-xs text-danger-600" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
      <>
      <Separator />
      <LayoutSection surface={PROPERTIES_SURFACE} id="vp-general" title="General & scale">
        {!props.diagram && (
          <ViewTemplateSection
            view={view}
            resolvedProps={props}
            boundTemplate={boundTemplate}
            elements={elements}
            canEdit={canEdit}
            disabledHint={disabledHint}
            submit={submit}
            onApplyTemplate={applyTemplate}
            manageRequest={manageTemplateReq}
          />
        )}
        {props.diagram && <p className="text-xs text-muted-foreground">Scale: none. A live diagram prints at its own size on any sheet, like a schedule.</p>}
        {view.viewType !== 'three_d' && !props.diagram && (
          <Field className={PROPERTY_ROW}>
            <FieldLabel className="text-xs" htmlFor="vp-view-scale">Scale</FieldLabel>
            <Select value={String(props.scale ?? 48)} onValueChange={(v) => set({ scale: Number(v) }, 'change the scale')} disabled={!canEdit || locked.has('detail_level')}>
              <SelectTrigger id="vp-view-scale" size="sm" data-testid="vp-view-scale">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {STANDARD_SCALES.map((s) => (
                    <SelectItem key={s.scale} value={String(s.scale)}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {lockHint('detail_level') && <FieldDescription className="col-span-full text-xs">{lockHint('detail_level')}</FieldDescription>}
          </Field>
        )}

        {view.viewType !== 'detail' && (
          <Field className={PROPERTY_ROW}>
            <FieldLabel className="text-xs" htmlFor="vp-disc">Discipline</FieldLabel>
            <Select value={props.discipline ?? 'all'} onValueChange={(v) => {
                const picked = disciplineChoices.find((d) => d.value === v)
                if (picked) set({ discipline: picked.value === 'all' ? null : picked.value }, 'change the discipline')
              }} disabled={!canEdit || locked.has('discipline')}>
              <SelectTrigger id="vp-disc" size="sm" data-testid="vp-disc">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {disciplineChoices.map((d) => (
                    <SelectItem key={d.value} value={d.value}>
                      {d.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {(lockHint('discipline') || props.discipline) && (
              <FieldDescription className="col-span-full text-xs">{lockHint('discipline') ?? 'Other disciplines print in halftone. Plans omit their runs.'}</FieldDescription>
            )}
          </Field>
        )}

        {view.viewType === 'three_d' && (
          <Field>
            <FieldLabel>Projection</FieldLabel>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={props.projection ?? 'perspective'}
              disabled={!canEdit}
              aria-label="Projection"
              data-testid="view-projection"
              onValueChange={(v) => {
                const picked = VIEW_PROJECTIONS.find((p) => p === v)
                if (picked) set({ projection: picked }, picked === 'orthographic' ? 'switch to orthographic' : 'switch to perspective')
              }}
            >
              <ToggleGroupItem value="perspective">Perspective</ToggleGroupItem>
              <ToggleGroupItem value="orthographic">Orthographic</ToggleGroupItem>
            </ToggleGroup>
            <FieldDescription className="text-xs">
              {disabledHint ??
                ((props.projection ?? 'perspective') === 'orthographic'
                  ? 'Parallel lines stay parallel on screen and on paper.'
                  : 'Sheets always use orthographic projection.')}
            </FieldDescription>
          </Field>
        )}

        {view.viewType === 'section' && props.section && (
          <>
            <NumberField
              key={`vp-depth:${props.section.depthMm}`}
              id="vp-depth"
              label="Far clip depth (ft)"
              value={props.section.depthMm / FT}
              disabled={!canEdit}
              description="How far past the cut line the section sees. Drag the depth grip on the plan, too."
              onCommit={(ft) => setCrop({ farClipMm: Math.max(1, ft) * FT }, 'change how far the section sees')}
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={!canEdit}
                    onClick={() => props.section && set({ section: { ...props.section, direction: props.section.direction === 1 ? -1 : 1 } }, 'flip the section')}
                  >
                    <ArrowLeftRight data-icon="inline-start" />
                    Look the other way
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{disabledHint ?? 'Flip which side of the cut line the section shows'}</TooltipContent>
            </Tooltip>
          </>
        )}
      </LayoutSection>

      {showPhases && (
        <>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-phases" title="Phase & filter" defaultCollapsed>
            {phaseFields}
          </LayoutSection>
        </>
      )}

      {isPlan && (
        <>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-view-range" title="View range" meta={locked.has('view_range') ? 'Template' : undefined}>
            {locked.has('view_range') && boundTemplate && (
              <TemplateLockNotice template={boundTemplate} group="view_range" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            <HeightRangeFields view={view} levels={levels} canEdit={canEdit && !locked.has('view_range')} set={set} />
          </LayoutSection>
        </>
      )}

      {isPlan && (
        <>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-annotations" defaultCollapsed title="Annotations & clearances" meta={locked.has('annotations') ? 'Template' : undefined}>
            {locked.has('annotations') && boundTemplate && (
              <TemplateLockNotice template={boundTemplate} group="annotations" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            <FieldGroup className="gap-1.5">
              <Field orientation="horizontal">
                <Checkbox
                  id="vp-clearance-labels"
                  checked={props.showClearanceLabels !== false}
                  disabled={!canEdit || locked.has('annotations')}
                  data-testid="vp-clearance-labels"
                  onCheckedChange={(v) => setQuick({ showClearanceLabels: v === true }, v === true ? 'show clearance labels' : 'hide clearance labels')}
                />
                <FieldContent>
                  <FieldLabel htmlFor="vp-clearance-labels" className="font-normal">
                    Show clearance labels
                  </FieldLabel>
                  <FieldDescription className="text-xs">Applies to all trades (working clearances, service access zones, etc.). Uncheck to keep dashed outlines without text.</FieldDescription>
                </FieldContent>
              </Field>
              <Field orientation="horizontal">
                <Checkbox
                  id="vp-hide-device-marks"
                  checked={props.hideDeviceMarks === true}
                  disabled={!canEdit || locked.has('annotations')}
                  data-testid="vp-hide-device-marks"
                  onCheckedChange={(v) => setQuick({ hideDeviceMarks: v === true }, v === true ? 'hide repetitive device marks' : 'show device marks')}
                />
                <FieldContent>
                  <FieldLabel htmlFor="vp-hide-device-marks" className="font-normal">
                    Hide repetitive device marks
                  </FieldLabel>
                  <FieldDescription className="text-xs">Suppresses auto marks on repetitive wall/ceiling devices while keeping major equipment tags.</FieldDescription>
                </FieldContent>
              </Field>
            </FieldGroup>
          </LayoutSection>
        </>
      )}

      {isPlan && (
        <>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-wiring" title="Wiring graphics" meta={locked.has('pack_props') ? 'Template' : undefined} defaultCollapsed={!showWiringSection}>
            {locked.has('pack_props') && boundTemplate && (
              <TemplateLockNotice template={boundTemplate} group="pack_props" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            <CircuitGraphicsFields view={view} canEdit={canEdit && !locked.has('pack_props')} disabledHint={lockHint('pack_props')} set={set} />
          </LayoutSection>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-photometrics" title="Photometrics" meta={locked.has('pack_props') ? 'Template' : undefined} defaultCollapsed={!showPhotometricsSection}>
            {locked.has('pack_props') && boundTemplate && (
              <TemplateLockNotice template={boundTemplate} group="pack_props" testIdSuffix="photometrics" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            <PhotometricsFields view={view} canEdit={canEdit && !locked.has('pack_props')} disabledHint={lockHint('pack_props')} set={set} />
          </LayoutSection>
        </>
      )}

      {view.viewType !== 'detail' && (
        <>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-lines" title="Lines & appearance" meta={locked.has('detail_level') || locked.has('visual_style') ? 'Template' : undefined}>
            {boundTemplate && locked.has('visual_style') && (
              <TemplateLockNotice template={boundTemplate} group="visual_style" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            {boundTemplate && locked.has('detail_level') && (
              <TemplateLockNotice template={boundTemplate} group="detail_level" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            <LinesFields
              view={view}
              canEditDetail={canEdit && !locked.has('detail_level')}
              canEditVisual={canEdit && !locked.has('visual_style')}
              set={set}
              setQuick={setQuick}
              onOpenTextStyles={onOpenTextStyles}
            />
          </LayoutSection>

          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-visibility-graphics" title="Visibility / Graphics" meta={locked.has('category_overrides') ? 'Template' : undefined} defaultCollapsed>
            {locked.has('category_overrides') && boundTemplate && (
              <TemplateLockNotice template={boundTemplate} group="category_overrides" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            <CategoryGraphicsTable
              view={view}
              services={firstPartyServiceRegistry().rows}
              canEdit={canEdit && !locked.has('category_overrides')}
              {...(lockHint('category_overrides') ? { disabledHint: lockHint('category_overrides') } : {})}
              onPatch={(patch, label) => {
                const keys = Object.keys(patch)
                if (patch.hiddenCategories && keys.length === 1) {
                  setQuick({ hiddenCategories: patch.hiddenCategories }, label)
                  return null
                }
                if (patch.hiddenLineCategories && (keys.length === 1 || (keys.length === 2 && patch.showHiddenLines !== undefined))) {
                  setQuick(
                    {
                      hiddenLineCategories: patch.hiddenLineCategories,
                      ...(patch.showHiddenLines !== undefined ? { showHiddenLines: patch.showHiddenLines } : {}),
                    },
                    label,
                  )
                  return null
                }
                return send(patch, label)
              }}
            />
          </LayoutSection>
        </>
      )}

      {view.viewType !== 'three_d' && (
        <>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-drafting" defaultCollapsed title="Drafting categories" meta={locked.has('category_overrides') ? 'Template' : undefined}>
            {locked.has('category_overrides') && boundTemplate && (
              <TemplateLockNotice template={boundTemplate} group="category_overrides" testIdSuffix="drafting" canEdit={canEdit} onEditLocks={openManageTemplate} onDetach={() => applyTemplate(null)} />
            )}
            <FieldGroup className="gap-1.5">
              {DRAFTING_CATEGORIES.map((c) => (
                <Field key={c} orientation="horizontal">
                  <Checkbox
                    id={`vp-draft-${c}`}
                    checked={!hiddenDrafting.has(c)}
                    disabled={!canEdit || locked.has('category_overrides')}
                    data-testid={`vp-draft-${c}`}
                    onCheckedChange={(v) => {
                      const next = new Set(hiddenDrafting)
                      if (v === true) next.delete(c)
                      else next.add(c)
                      setQuick({ hiddenDraftingCategories: [...next] }, `${v === true ? 'show' : 'hide'} ${DRAFTING_LABEL[c].toLowerCase()}`)
                    }}
                  />
                  {c === 'insulation' ? (
                    <FieldContent>
                      <FieldLabel htmlFor={`vp-draft-${c}`} className="font-normal">
                        {DRAFTING_LABEL[c]}
                      </FieldLabel>
                      <FieldDescription className="text-xs">2D drafted batt lines only. Graphic run insulation is under Visibility / Graphics › Run insulation.</FieldDescription>
                    </FieldContent>
                  ) : (
                    <FieldLabel htmlFor={`vp-draft-${c}`} className="font-normal">
                      {DRAFTING_LABEL[c]}
                    </FieldLabel>
                  )}
                </Field>
              ))}
            </FieldGroup>
            <FieldDescription>Hidden drafting stays in the view; it just doesn&apos;t show or print here. Hiding Tags turns off placed tags and automatic labels together; to hide only Placed tags, Run labels, Equipment &amp; device marks, or Room &amp; space labels, use Visibility / Graphics. Enlarged-plan callouts stay visible until Callouts is hidden.</FieldDescription>
          </LayoutSection>
        </>
      )}

      {view.viewType !== 'detail' && references.length > 0 && (
        <>
          <Separator />
          <LayoutSection surface={PROPERTIES_SURFACE} id="vp-linked-models" title="Linked models" meta={references.length}>
            <FieldSet id="view-linked-models" data-testid="view-linked-models">
              <BackgroundStatus
                background={background}
                choice={{ canEdit, blockedReason, hostLevelId, submit }}
                onUndo={
                  simplifyBefore && (props.linkedMinObjectMm ?? 0) !== simplifyBefore.linkedMinObjectMm
                    ? () => {
                        set({ linkedMinObjectMm: simplifyBefore.linkedMinObjectMm }, simplifyBefore.linkedMinObjectMm === 0 ? 'draw every linked object' : `leave out linked objects under ${Math.round(simplifyBefore.linkedMinObjectMm / 25.4)}"`)
                        setSimplifyBefore(null)
                      }
                    : null
                }
              />
              {view.viewType !== 'three_d' && <LinkedSimplifyFields view={view} canEdit={canEdit} set={set} setQuick={setQuick} onChangeSmall={(previousMm) => setSimplifyBefore({ linkedMinObjectMm: previousMm })} />}
              <LinkedModelDisplayFields
                display={makeLinkedDisplay({
                  targetLabel: view.props?.workingFor ? 'your 3D view' : 'this view',
                  surface: referenceSurfaceOf(view),
                  stored: (id) => props.references?.[id],
                  discipline: (id) => references.find((r) => r.id === id)?.discipline ?? 'architecture',
                  save: (id, next, label) => set({ references: withReferenceDisplay(props.references, id, next) }, label),
                })}
                references={references}
                canEdit={canEdit}
                disabledHint={disabledHint ?? null}
              />
            </FieldSet>
          </LayoutSection>
        </>
      )}

      {view.viewType !== 'detail' && (props.hiddenElementIds?.length ?? 0) > 0 && (
        <>
          <Separator />
          <LayoutSection
            surface={PROPERTIES_SURFACE}
            id="vp-hidden-elements"
            title="Hidden elements"
            meta={props.hiddenElementIds?.length ?? 0}
            action={
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                disabled={!canEdit}
                onClick={() => setQuick({ hiddenElementIds: [] }, 'show all hidden elements in this view')}
              >
                <Eye data-icon="inline-start" className="size-3" />
                Show all
              </Button>
            }
            testId="view-hidden-elements"
          >
            <FieldDescription className="text-xs">Elements hidden individually in this view (right-click › Hide element in view).</FieldDescription>
            <div className="flex max-h-36 flex-col gap-1 overflow-y-auto pt-1">
              {(props.hiddenElementIds ?? []).map((id) => {
                const label = hiddenElementLabel(elements, id)
                return (
                  <div key={id} className="flex items-center justify-between gap-2 rounded border px-2 py-1 text-xs">
                    <span className="truncate font-medium" title={label === id ? id : `${label} (${id})`}>
                      {label}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-5 px-1.5 text-xs"
                      disabled={!canEdit}
                      onClick={() =>
                        setQuick(
                          { hiddenElementIds: (props.hiddenElementIds ?? []).filter((x) => x !== id) },
                          `show ${label} in this view`,
                        )
                      }
                    >
                      Show
                    </Button>
                  </div>
                )
              })}
            </div>
          </LayoutSection>
        </>
      )}

      <Separator />
      <LayoutSection surface={PROPERTIES_SURFACE} id="vp-crop" title="Crop region">
        {view.viewType === 'three_d' && crop3d ? <Crop3dFields controls={crop3d} canEdit={canEdit} disabledHint={disabledHint} /> : <CropFields view={view} canEdit={canEdit} disabledHint={disabledHint} onCrop={setCrop} onQuickCrop={setQuickCrop} />}
      </LayoutSection>
      </>
      )}
    </div>
  )
}

interface LinkedLevelChoiceContext {
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly hostLevelId: string | null
  readonly submit: SubmitCommand
}

type ChoiceNote = BackgroundNote & { readonly levelChoice: NonNullable<BackgroundNote['levelChoice']> }

/** At most this many storeys as buttons; a linked model rarely has more near one level. */
const MAX_LEVEL_BUTTONS = 8

/**
 * "Which level of the architect's model is ROOF?": one button per linked
 * level, nearest first. The choice is kept on our level for that linked model,
 * so every plan of the level draws it; undo takes it back.
 */
function LinkedLevelChoice({ note, ctx }: { note: ChoiceNote; ctx: LinkedLevelChoiceContext }) {
  const [error, setError] = useState<string | null>(null)
  const why = !ctx.canEdit
    ? ctx.blockedReason
    : ctx.hostLevelId === null
      ? `${note.levelChoice.level} isn't one of this model's levels yet, so the choice has nowhere to be kept. Add it as a level first (Model › Add level), at its height.`
      : null
  const options = note.levelChoice.options.slice(0, MAX_LEVEL_BUTTONS)
  return (
    <div className="flex flex-col gap-1" data-testid="linked-level-choice" role="group" aria-label={`Which level of ${note.label} is ${note.levelChoice.level}`}>
      <FieldDescription className="text-xs text-warning-700">
        {note.label}: {note.reason}
      </FieldDescription>
      {options.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {options.map((o) => (
            <Button
              key={o}
              size="sm"
              variant="outline"
              disabled={why !== null}
              title={why ?? `Draw ${note.label}'s ${o} on ${note.levelChoice.level}`}
              onClick={() => {
                if (ctx.hostLevelId === null) return
                setError(ctx.submit({ type: 'set_level_linked_storey', levelId: ctx.hostLevelId, linkId: note.levelChoice.linkId, storeyName: o }, `${note.levelChoice.level} draws ${note.label}'s ${o}`))
              }}
            >
              {o}
            </Button>
          ))}
        </div>
      )}
      {why !== null && <FieldDescription className="text-xs">{why}</FieldDescription>}
      {error && (
        <p className="text-xs text-danger-600" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

/** What the linked models drew in this view's printed drawing, or why one drew nothing. */
function BackgroundStatus({ background, onUndo, choice }: { background: BackgroundState | undefined; onUndo: (() => void) | null; choice: LinkedLevelChoiceContext }) {
  if (!background) return null
  if (background.state === 'loading') {
    return <FieldDescription className="text-xs" data-testid="view-background-status">Cutting the linked models for this view…</FieldDescription>
  }
  if (background.state === 'updating') {
    return (
      <FieldDescription className="flex items-center gap-1.5 text-xs" data-testid="view-background-status" data-state="updating">
        <Spinner className="size-3" />
        Redrawing the linked models with the new settings. The old drawing stays until it&apos;s ready.
      </FieldDescription>
    )
  }
  if (background.state === 'ready' && background.leftNothing) {
    return (
      <Alert data-testid="view-background-left-nothing">
        <AlertTitle>Nothing of the linked models is left in this view</AlertTitle>
        <AlertDescription>
          <p>The last change leaves out every line they drew here. Undo it to bring them back.</p>
          {onUndo && (
            <Button size="sm" variant="outline" className="mt-2" onClick={onUndo} data-testid="view-background-undo">
              <Undo2 data-icon="inline-start" />
              Undo
            </Button>
          )}
        </AlertDescription>
      </Alert>
    )
  }
  if (background.state === 'error') {
    return (
      <FieldDescription className="text-xs text-danger-600" data-testid="view-background-status" role="alert">
        The linked models couldn&apos;t be cut for this drawing ({background.message}). It prints without them; reopen the view to try again.
      </FieldDescription>
    )
  }
  return (
    <div className="flex flex-col gap-0.5" data-testid="view-background-status">
      {background.drawn.length > 0 && <FieldDescription className="text-xs">Drawn under this view: {background.drawn.join(', ')}.</FieldDescription>}
      {background.notes.map((n) =>
        n.levelChoice ? (
          <LinkedLevelChoice key={n.referenceId} note={{ ...n, levelChoice: n.levelChoice }} ctx={choice} />
        ) : (
          <FieldDescription key={n.referenceId} className="text-xs text-warning-700">
            {n.label}: {n.reason}
          </FieldDescription>
        ),
      )}
    </div>
  )
}

/**
 * Lines and colours: how the view draws (visual style, detail, hidden lines,
 * cut fill), the pen for each category where it is cut and where it is seen
 * beyond, and the linked models' look. Always open: it is where a person
 * looks for line weights.
 */
function LinesFields({ view, canEditDetail, canEditVisual, set, setQuick, onOpenTextStyles, children }: { view: ViewElement; canEditDetail: boolean; canEditVisual: boolean; set: (patch: ViewPropsPatch, label: string) => void; setQuick: (patch: QuickProps, label: string) => void; onOpenTextStyles?: () => void; children?: ReactNode }) {
  const props = view.props ?? {}
  const style = props.visualStyle ?? 'hidden_line'
  const detail = props.detailLevel ?? 'medium'
  const hiddenLinesUnavailable = !canEditVisual || style === 'wireframe' || style === 'shaded'
  const globalHidden = props.showHiddenLines === true
  const hiddenOverrideCount = (props.hiddenLineCategories ?? []).length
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
    <FieldSet id="view-lines" data-testid="view-graphics" className="scroll-mt-4">
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="vp-style">Visual style</FieldLabel>
          <Select value={style} onValueChange={(v) => {
              const picked = VISUAL_STYLES.find((s) => s === v)
              if (picked) set({ visualStyle: picked }, 'change the visual style')
            }} disabled={!canEditVisual}>
            <SelectTrigger id="vp-style" size="sm" data-testid="view-visual-style">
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
        <Field>
          <FieldLabel>Detail level</FieldLabel>
          <ToggleGroup type="single" size="sm" variant="outline" value={detail} disabled={!canEditDetail} aria-label="Detail level" data-testid="view-detail-level" onValueChange={(v) => {
              const level = DETAIL_LEVELS.find((d) => d === v)
              if (level) set({ detailLevel: level }, 'change the detail level')
            }}>
            <ToggleGroupItem value="coarse">Coarse</ToggleGroupItem>
            <ToggleGroupItem value="medium">Medium</ToggleGroupItem>
            <ToggleGroupItem value="fine">Fine</ToggleGroupItem>
          </ToggleGroup>
          <FieldDescription className="text-xs">{DETAIL_HINT[detail]}</FieldDescription>
        </Field>
        {(view.viewType === 'floor_plan' || view.viewType === 'ceiling_plan') && (
          <>
            <Field>
              <FieldLabel htmlFor="vp-symbol-scale">Symbol size</FieldLabel>
              <Select
                value={String(props.symbolScale ?? 1)}
                disabled={!canEditDetail}
                onValueChange={(v) => {
                  const n = Number(v)
                  if (Number.isFinite(n) && n >= 0.5 && n <= 3) set({ symbolScale: n }, 'change the symbol size')
                }}
              >
                <SelectTrigger id="vp-symbol-scale" data-testid="view-symbol-scale" className="h-8 text-xs">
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
                <FieldLabel>Text types</FieldLabel>
                <Button variant="outline" size="sm" className="w-full" onClick={onOpenTextStyles} data-testid="view-open-text-styles">
                  Edit text types &amp; opaque masks…
                </Button>
                <FieldDescription className="text-xs">Unified fonts, paper sizes and white backgrounds for device marks, circuit labels and tags.</FieldDescription>
              </Field>
            )}
            <Field orientation="horizontal">
              <Checkbox id="vp-line-codes" checked={props.showLineCodes !== false} disabled={!canEditDetail} onCheckedChange={(v) => setQuick({ showLineCodes: v === true }, v === true ? 'show inline service codes' : 'hide inline service codes')} />
              <FieldContent>
                <FieldLabel htmlFor="vp-line-codes" className="font-normal">
                  Inline service codes
                </FieldLabel>
                <FieldDescription className="text-xs">Print repeating system codes (CW, SAN, G…) along single-line schematic runs.</FieldDescription>
              </FieldContent>
            </Field>
          </>
        )}
        <Field orientation="horizontal">
          <Checkbox id="vp-hidden-lines" checked={globalHidden} disabled={hiddenLinesUnavailable} onCheckedChange={(v) => setQuick({ showHiddenLines: v === true }, v === true ? 'show hidden lines' : 'remove hidden lines')} />
          <FieldContent>
            <FieldLabel htmlFor="vp-hidden-lines" className="font-normal">
              Show hidden lines (all categories)
            </FieldLabel>
            <FieldDescription className="text-xs">
              {style === 'wireframe'
                ? 'Wireframe already draws every edge.'
                : style === 'shaded'
                  ? 'Shaded draws no edges; pick Shaded with edges or Hidden line.'
                  : 'Draw obscured edges dashed. For overrides, use the Hidden column in '}
              {style !== 'wireframe' && style !== 'shaded' && (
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
              {style !== 'wireframe' && style !== 'shaded' && '.'}
            </FieldDescription>
          </FieldContent>
        </Field>
        {view.viewType === 'section' && (
          <Field>
            <FieldLabel>Cut duct and pipe</FieldLabel>
            <ToggleGroup type="single" size="sm" variant="outline" value={props.cutPattern ?? 'cross'} disabled={!canEditDetail} aria-label="How cut duct and pipe are filled" onValueChange={(v) => {
                const picked = (['cross', 'solid', 'hatch'] as const).find((c) => c === v)
                if (picked) set({ cutPattern: picked }, 'change the cut fill')
              }}>
              {(['cross', 'solid', 'hatch'] as const).map((c) => (
                <ToggleGroupItem key={c} value={c}>
                  {CUT_PATTERN_LABEL[c]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        )}
        {children}
      </FieldGroup>
    </FieldSet>
  )
}

/**
 * What a plan shows, top to bottom: the top of the view, where walls are cut,
 * the bottom, and how far below the bottom it still sees. Applies to our model
 * and to the linked models alike. Top and bottom are blank until set (no limit).
 */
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

function HeightRangeFields({ view, levels, canEdit, set }: { view: ViewElement; levels: readonly Level[]; canEdit: boolean; set: (patch: ViewPropsPatch, label: string) => void }) {
  const props = view.props ?? {}
  const isRcp = view.viewType === 'ceiling_plan'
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
    <FieldSet id="view-range" data-testid="view-range" className="scroll-mt-4">
      <FieldLegend variant="label">{isRcp ? 'Reflected ceiling view range' : 'What this view shows'}</FieldLegend>
      <FieldDescription className="text-xs">
        {isRcp
          ? 'Looks up from the cut plane toward the ceiling and plenum above. Our model and linked models both follow it.'
          : 'Heights relative to this level or the level above (Revit standard). Our model and linked models both follow them.'}
      </FieldDescription>
      <Field>
        <FieldLabel htmlFor="vp-top-ref">Top plane</FieldLabel>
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
          <SelectTrigger id="vp-top-ref" size="sm" data-testid="vp-top-ref">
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
            key={`vp-top-above:${props.viewTopMm ?? 0}`}
            id="vp-top"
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
            key={`vp-top:${props.viewTopMm ?? 'none'}`}
            id="vp-top"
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
          key={`vp-cut:${cut}`}
          id="vp-cut"
          label="Cut height (ft)"
          value={cut / FT}
          disabled={!canEdit}
          description={isRcp ? 'RCP looks upward from here.' : 'Walls are cut here.'}
          onCommit={(ft) => set({ cutHeightMm: ft * FT }, 'change the cut height')}
        />
        <NumberField
          key={`vp-bottom:${props.viewBottomMm ?? 'none'}`}
          id="vp-bottom"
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
          key={`vp-depth:${props.viewDepthMm ?? 0}`}
          id="vp-view-depth"
          label="Depth below bottom (ft)"
          value={(props.viewDepthMm ?? 0) / FT}
          disabled={!canEdit}
          description={props.viewBottomMm === undefined ? 'Sets the bottom at the level too.' : 'Seen past the bottom.'}
          onCommit={(ft) => set({ viewDepthMm: ft * FT, ...(props.viewBottomMm === undefined ? { viewBottomMm: 0 } : {}) }, 'change how far below the bottom the view sees')}
        />
      </div>
      {isRcp && (
        <Field orientation="horizontal">
          <Checkbox
            id="vp-floor-underlay"
            data-testid="vp-floor-underlay"
            checked={props.showFloorUnderlay === true}
            disabled={!canEdit}
            onCheckedChange={(v) => set({ showFloorUnderlay: v === true }, v === true ? 'show floor underlay on ceiling plan' : 'hide floor underlay on ceiling plan')}
          />
          <FieldContent>
            <FieldLabel htmlFor="vp-floor-underlay">Show floor underlay</FieldLabel>
            <FieldDescription className="text-xs">Draws doors, swings, furnishings, and casework below the cut plane screened for coordination.</FieldDescription>
          </FieldContent>
        </Field>
      )}
    </FieldSet>
  )
}

/** How a view simplifies its linked models on paper: hidden lines removed, and small things left out. */
function LinkedSimplifyFields({
  view,
  canEdit,
  set,
  setQuick,
  onChangeSmall,
}: {
  view: ViewElement
  canEdit: boolean
  set: (patch: ViewPropsPatch, label: string) => void
  setQuick: (patch: QuickProps, label: string) => void
  /** The size it was before this change, mm (for Undo if the change leaves nothing). */
  onChangeSmall: (previousMm: number) => void
}) {
  const props = view.props ?? {}
  const hidden = props.linkedHiddenLines !== false
  const minIn = (props.linkedMinObjectMm ?? 0) / 25.4
  return (
    <FieldGroup className="gap-2" data-testid="linked-simplify">
      <Field orientation="horizontal">
        <Checkbox id="vp-linked-hidden" checked={hidden} disabled={!canEdit} onCheckedChange={(v) => setQuick({ linkedHiddenLines: v === true }, v === true ? "hide linked lines under nearer things" : 'draw every linked line')} />
        <FieldContent>
          <FieldLabel htmlFor="vp-linked-hidden" className="font-normal">
            Hide what is underneath
          </FieldLabel>
          <FieldDescription className="text-xs">A chair under a table, a counter under a shelf: lines covered by something nearer are left out of the drawing.</FieldDescription>
        </FieldContent>
      </Field>
      <Field>
        <FieldLabel htmlFor="vp-linked-small">Leave out things smaller than</FieldLabel>
        <Select value={String(minIn)} disabled={!canEdit} onValueChange={(v) => {
            const inches = Number(v)
            if (!Number.isFinite(inches) || inches === minIn) return
            onChangeSmall(props.linkedMinObjectMm ?? 0)
            set({ linkedMinObjectMm: inches * 25.4 }, inches === 0 ? 'draw every linked object' : `leave out linked objects under ${inches}"`)
          }}>
          <SelectTrigger id="vp-linked-small" size="sm" data-testid="linked-min-object">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {SMALL_OBJECT_CHOICES_IN.map((inches) => (
                <SelectItem key={inches} value={String(inches)}>
                  {inches === 0 ? 'Draw everything' : `${inches}" across`}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <FieldDescription className="text-xs">Simplifies a busy architect&apos;s model: cups, outlets, small accessories. Walls and anything the cut passes through are always drawn, and your selection stays.</FieldDescription>
      </Field>
    </FieldGroup>
  )
}

/** Crop box: on/off, whether editors see it, annotation crop, its edges in feet, and fit to content. */
function CropFields({
  view,
  canEdit,
  disabledHint,
  onCrop,
  onQuickCrop,
}: {
  view: ViewElement
  canEdit: boolean
  disabledHint: string | undefined
  onCrop: (change: Omit<Extract<Command, { type: 'set_view_crop' }>, 'type' | 'viewId'>, label: string) => void
  /** An on/off crop setting: ticks at once, saved right after. */
  onQuickCrop: (patch: QuickProps, change: Omit<Extract<Command, { type: 'set_view_crop' }>, 'type' | 'viewId'>, label: string) => void
}) {
  const props = view.props ?? {}
  const cropOn = props.cropView !== false
  const crop: Rect = { min: view.cropMin, max: view.cropMax }
  const section = view.viewType === 'section'
  const edge = (key: 'minX' | 'maxX' | 'minY' | 'maxY', ft: number) => {
    const mm = Math.round(ft * FT)
    const next: Rect = {
      min: { x: key === 'minX' ? mm : crop.min.x, y: key === 'minY' ? mm : crop.min.y },
      max: { x: key === 'maxX' ? mm : crop.max.x, y: key === 'maxY' ? mm : crop.max.y },
    }
    onCrop({ crop: next }, 'change the crop box')
  }
  const labels = section
    ? { minX: 'Start along cut (ft)', maxX: 'End along cut (ft)', minY: 'Bottom elevation (ft)', maxY: 'Top elevation (ft)' }
    : { minX: 'Left edge (ft)', maxX: 'Right edge (ft)', minY: 'Bottom edge (ft)', maxY: 'Top edge (ft)' }
  const fields: ReadonlyArray<{ key: 'minX' | 'maxX' | 'minY' | 'maxY'; value: number }> = [
    { key: 'minX', value: crop.min.x },
    { key: 'maxX', value: crop.max.x },
    { key: 'minY', value: crop.min.y },
    { key: 'maxY', value: crop.max.y },
  ]
  return (
    <FieldSet data-testid="crop-properties">
      <FieldLegend variant="label">Crop box</FieldLegend>
      <FieldGroup className="gap-2">
        <Field orientation="horizontal">
          <Checkbox id="vp-crop-on" checked={cropOn} disabled={!canEdit} onCheckedChange={(v) => onQuickCrop({ cropView: v === true }, { cropView: v === true }, v === true ? 'crop the view' : 'stop cropping the view')} />
          <FieldContent>
            <FieldLabel htmlFor="vp-crop-on" className="font-normal">
              Crop view
            </FieldLabel>
            <FieldDescription className="text-xs">{cropOn ? 'Only what is inside the crop box draws and prints.' : 'Showing everything; the viewport on a sheet fits all of it.'}</FieldDescription>
          </FieldContent>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="vp-crop-show" checked={props.showCropBox !== false} disabled={!canEdit} onCheckedChange={(v) => onQuickCrop({ showCropBox: v === true }, { showCropBox: v === true }, v === true ? 'show the crop box' : 'hide the crop box')} />
          <FieldContent>
            <FieldLabel htmlFor="vp-crop-show" className="font-normal">
              Show crop box
            </FieldLabel>
            <FieldDescription className="text-xs">Its boundary and grips show while editing. It never prints.</FieldDescription>
          </FieldContent>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="vp-crop-notes" checked={props.annotationCrop === true} disabled={!canEdit} onCheckedChange={(v) => onQuickCrop({ annotationCrop: v === true }, { annotationCrop: v === true }, v === true ? 'let notes reach past the crop' : 'clip notes at the crop')} />
          <FieldContent>
            <FieldLabel htmlFor="vp-crop-notes" className="font-normal">
              Annotation crop
            </FieldLabel>
            <FieldDescription className="text-xs">Notes, tags and dimensions may reach 1/4&quot; past the crop box instead of being cut at it.</FieldDescription>
          </FieldContent>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          {fields.map((f) => (
            <NumberField
              key={`${f.key}:${f.value}`}
              id={`vp-crop-${f.key}`}
              label={labels[f.key]}
              value={f.value / FT}
              disabled={!canEdit}
              allowNegative
              description=""
              onCommit={(ft) => edge(f.key, ft)}
            />
          ))}
        </div>
        <FieldDescription className="text-xs">
          {disabledHint ?? `${((crop.max.x - crop.min.x) / FT).toFixed(1)} × ${((crop.max.y - crop.min.y) / FT).toFixed(1)} ft. Drag its edges or corners in the view, or the viewport's edges on a sheet.`}
        </FieldDescription>
        <Tooltip>
          <TooltipTrigger asChild>
            <span>
              <Button variant="outline" size="sm" className="w-full" disabled={!canEdit} onClick={() => onCrop({ fit: true }, 'fit the crop box')}>
                <Scan data-icon="inline-start" />
                {view.viewType === 'detail' ? 'Fit crop to the drawing' : 'Fit crop to content'}
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>{disabledHint ?? (view.viewType === 'detail' ? 'Size the crop box around the lines, text and dimensions drawn here' : 'Size the crop box around everything on this level')}</TooltipContent>
        </Tooltip>
      </FieldGroup>
    </FieldSet>
  )
}

function NumberField({
  id,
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
