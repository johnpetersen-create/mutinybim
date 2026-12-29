'use client'

import { type ViewElement, type ViewPropsPatch } from '@permitzip/bim-kernel'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'

type PhotometricsOverlayMode = 'off' | 'normal' | 'egress' | 'site'
type PhotometricsViewProps = NonNullable<NonNullable<ViewElement['props']>['photometrics']>

const MODES: ReadonlyArray<{ readonly value: PhotometricsOverlayMode; readonly label: string; readonly hint: string }> = [
  { value: 'off', label: 'Off', hint: 'No photometric grid or contours on this plan.' },
  { value: 'normal', label: 'Normal', hint: 'Interior workplane illuminance (30" AFF) and space LPD.' },
  { value: 'egress', label: 'Egress', hint: 'NFPA 101 / IBC emergency egress path illuminance (0" AFF).' },
  { value: 'site', label: 'Site', hint: 'Exterior parking/drive illuminance, isolux contours, and property-line spill light.' },
]

const GRID_SPACINGS_FT: readonly number[] = [2, 4, 5, 6, 8, 10, 12, 15, 20]

interface Props {
  readonly view: ViewElement
  readonly canEdit: boolean
  readonly disabledHint: string | undefined
  readonly set: (patch: ViewPropsPatch, label: string) => void
}

/**
 * View-level controls for photometric point-by-point grids, iso-contours, and
 * user-configurable grid point density (interior normal, egress, and exterior site).
 */
export function PhotometricsFields({ view, canEdit, disabledHint, set }: Props) {
  const current: PhotometricsViewProps = view.props?.photometrics ?? {}
  const mode: PhotometricsOverlayMode = current.photometricsMode ?? 'off'
  const off = mode === 'off'
  const spacingFt = current.gridSpacingFt ?? (mode === 'site' ? 6 : 2)
  const hint = MODES.find((m) => m.value === mode)?.hint ?? ''

  const change = (patch: Partial<PhotometricsViewProps>, label: string) =>
    set({ photometrics: { ...current, ...patch } }, label)

  return (
    <FieldSet data-testid="view-photometrics-graphics">
      <FieldLegend variant="label">Photometric overlay</FieldLegend>
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel>Calculation mode</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={mode}
            disabled={!canEdit}
            aria-label="Photometric overlay mode"
            onValueChange={(v) => {
              if (v === 'off' || v === 'normal' || v === 'egress' || v === 'site') {
                const defaultGrid = v === 'site' ? 6 : 2
                change(
                  {
                    photometricsMode: v,
                    ...(current.gridSpacingFt === undefined ? { gridSpacingFt: defaultGrid } : {}),
                  },
                  `set photometrics mode to ${v}`,
                )
              }
            }}
          >
            {MODES.map((m) => (
              <ToggleGroupItem key={m.value} value={m.value} title={disabledHint ?? m.hint}>
                {m.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldDescription className="text-xs">{hint}</FieldDescription>
        </Field>

        {!off && (
          <>
            <Field>
              <FieldLabel htmlFor="vp-photometrics-grid">Calculation grid density</FieldLabel>
              <Select
                value={String(spacingFt)}
                disabled={!canEdit}
                onValueChange={(v) => {
                  const n = Number(v)
                  if (Number.isFinite(n) && n >= 0.5 && n <= 25) {
                    change({ gridSpacingFt: n }, `set photometric grid spacing to ${n} ft`)
                  }
                }}
              >
                <SelectTrigger id="vp-photometrics-grid" size="sm" data-testid="vp-photometrics-grid">
                  <SelectValue placeholder="Grid spacing" />
                </SelectTrigger>
                <SelectContent>
                  {GRID_SPACINGS_FT.map((ft) => (
                    <SelectItem key={ft} value={String(ft)}>
                      {ft}&apos;-0&quot; × {ft}&apos;-0&quot; grid{ft === 6 && mode === 'site' ? ' (default)' : ft === 2 && mode !== 'site' ? ' (default)' : ''}
                    </SelectItem>
                  ))}
                  {!GRID_SPACINGS_FT.includes(spacingFt) && (
                    <SelectItem value={String(spacingFt)}>
                      {spacingFt}&apos; × {spacingFt}&apos; (custom)
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
              <FieldDescription className="text-xs">Smaller spacing increases footcandle point density and contour resolution.</FieldDescription>
            </Field>

            {mode === 'normal' && (
              <Field orientation="horizontal">
                <Checkbox
                  id="vp-photometrics-heatmap"
                  checked={current.showHeatmap === true}
                  disabled={!canEdit}
                  onCheckedChange={(v) => change({ showHeatmap: v === true }, v === true ? 'show lighting heatmap' : 'hide lighting heatmap')}
                />
                <FieldContent>
                  <FieldLabel htmlFor="vp-photometrics-heatmap" className="font-normal">
                    Show footcandle heatmap and color key
                  </FieldLabel>
                </FieldContent>
              </Field>
            )}

            <Field orientation="horizontal">
              <Checkbox
                id="vp-photometrics-values"
                checked={current.showGridValues !== false}
                disabled={!canEdit}
                onCheckedChange={(v) => change({ showGridValues: v === true }, v === true ? 'show footcandle values' : 'hide footcandle values')}
              />
              <FieldContent>
                <FieldLabel htmlFor="vp-photometrics-values" className="font-normal">
                  Show footcandle values
                </FieldLabel>
              </FieldContent>
            </Field>

            <Field orientation="horizontal">
              <Checkbox
                id="vp-photometrics-contours"
                checked={current.showContours !== false}
                disabled={!canEdit}
                onCheckedChange={(v) => change({ showContours: v === true }, v === true ? 'show isolux contours' : 'hide isolux contours')}
              />
              <FieldContent>
                <FieldLabel htmlFor="vp-photometrics-contours" className="font-normal">
                  Show isolux contours
                </FieldLabel>
              </FieldContent>
            </Field>

            <Field orientation="horizontal">
              <Checkbox
                id="vp-photometrics-fails"
                checked={current.showFailingHighlights !== false}
                disabled={!canEdit}
                onCheckedChange={(v) => change({ showFailingHighlights: v === true }, v === true ? 'highlight failing points' : 'hide failing highlights')}
              />
              <FieldContent>
                <FieldLabel htmlFor="vp-photometrics-fails" className="font-normal">
                  Highlight failing points
                </FieldLabel>
              </FieldContent>
            </Field>
          </>
        )}
      </FieldGroup>
    </FieldSet>
  )
}
