'use client'

import { type ViewElement, type ViewPropsPatch } from '@permitzip/bim-kernel'
import { componentFootprintsOf, type ComponentFootprints } from '@permitzip/bim-pack-architecture'
import { Checkbox } from '../../ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'

const SWITCHES: ReadonlyArray<{ readonly key: keyof ComponentFootprints; readonly label: string }> = [
  { key: 'furniture', label: 'Furniture' },
  { key: 'casework', label: 'Casework' },
]

/** Which furniture and casework outlines this floor plan draws. A plan made before the setting draws none until asked. */
export function ComponentFootprintFields({ view, canEdit, disabledHint, set }: {
  readonly view: ViewElement
  readonly canEdit: boolean
  readonly disabledHint: string | undefined
  readonly set: (patch: ViewPropsPatch, label: string) => void
}) {
  const shown = componentFootprintsOf(view.props)
  return (
    <FieldSet data-testid="view-component-footprints">
      <FieldLegend variant="label">Furniture and casework</FieldLegend>
      <FieldDescription className="text-xs">Draws outlines on this plan. Pieces above the cut plane are dashed.</FieldDescription>
      <FieldGroup className="gap-3">
        {SWITCHES.map(({ key, label }) => (
          <Field key={key} orientation="horizontal" title={disabledHint}>
            <Checkbox
              id={`vp-footprints-${key}`}
              data-testid={`vp-footprints-${key}`}
              checked={shown[key]}
              disabled={!canEdit}
              // Only the switch that changed: storing the other as off would say someone chose that.
              onCheckedChange={(v) => set({ componentFootprints: { ...view.props?.componentFootprints, [key]: v === true } }, `${v === true ? 'show' : 'hide'} ${key} on this plan`)}
            />
            <FieldLabel htmlFor={`vp-footprints-${key}`}>{label}</FieldLabel>
          </Field>
        ))}
      </FieldGroup>
    </FieldSet>
  )
}
