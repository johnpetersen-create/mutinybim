'use client'

import { useState } from 'react'
import {
  areaText,
  BOUNDARY_CONDITION_OVERRIDES,
  BOUNDARY_QUANTITY_KEYS,
  SPACE_EDGE_BOUNDARIES_KEY,
  SPACE_ROLE_KEY,
  SPACE_ROLES,
  boundingElementWords,
  encodeEdgeBoundaryOverrides,
  lengthText,
  measuredValue,
  parseEdgeBoundaryOverrides,
  resolveEdgeBoundaryOverride,
  spaceBoundaryFacts,
  spaceRoleOf,
  unitSystemOf,
  type BoundaryConditionOverride,
  type BoundaryFact,
  type Command,
  type ElementId,
  type ModelState,
  type Space,
  type SpaceRole,
  type UnitSystem,
} from '@permitzip/bim-kernel'
import { isPackRefusal } from '@permitzip/bim-kernel/packs'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '../../ui/item'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Table, TableBody, TableCaption, TableCell, TableRow } from '../../ui/table'

const FT2_PER_M2 = 10.7639104
const AUTO_OVERRIDE = 'auto' as const

export const SPACE_ROLE_LABELS: Readonly<Record<SpaceRole, string>> = {
  occupied: 'Occupied room',
  void_open_to_below: 'Void (open to below)',
  plenum: 'Plenum',
  shaft: 'Shaft',
  unconditioned: 'Unconditioned',
}

export const BOUNDARY_OVERRIDE_LABELS: Readonly<Record<BoundaryConditionOverride | typeof AUTO_OVERRIDE, string>> = {
  auto: 'Auto (inferred)',
  exterior: 'Exterior',
  adiabatic: 'Adiabatic',
  air_boundary: 'Air boundary',
  interior_virtual: 'Interior virtual',
}

/** Build the kernel command that updates `space.role` on a space element. */
export function buildSpaceRoleCommand(spaceId: ElementId, role: SpaceRole): Command {
  return {
    type: 'set_element_values',
    elementIds: [spaceId],
    values: { [SPACE_ROLE_KEY]: role },
  }
}

/**
 * Build the kernel command that sets or clears a single edge's explicit
 * `BoundaryConditionOverride` in `space.values[SPACE_EDGE_BOUNDARIES_KEY]`.
 */
export function buildEdgeBoundaryOverrideCommand(
  space: Pick<Space, 'id' | 'values'>,
  edgeKey: string,
  override: BoundaryConditionOverride | typeof AUTO_OVERRIDE,
  altKeysToClear: readonly string[] = [],
): Command {
  const next = new Map(parseEdgeBoundaryOverrides(space))
  for (const k of altKeysToClear) next.delete(k)
  if (override === AUTO_OVERRIDE) {
    next.delete(edgeKey)
  } else {
    next.set(edgeKey, override)
  }
  return {
    type: 'set_element_values',
    elementIds: [space.id],
    values: { [SPACE_EDGE_BOUNDARIES_KEY]: encodeEdgeBoundaryOverrides(next) },
  }
}

/** A length given in m, in the model's units: feet and inches, or millimetres in a metric model. */
export const boundaryLengthText = (m: number, units: UnitSystem = 'imperial'): string => lengthText(m * 1000, units)
/** An area given in m²: whole square feet, or m² in a metric model. */
export const boundaryAreaText = (m2: number, units: UnitSystem = 'imperial'): string => (units === 'metric' ? areaText(m2 * 1e6, units) : `${Math.round(m2 * FT2_PER_M2).toLocaleString('en-US')} sq ft`)

/** The boundary quantities in the order a person reads them, with their units. */
const QUANTITIES: ReadonlyArray<{ readonly key: string; readonly label: string; readonly show: (v: number, units: UnitSystem) => string }> = [
  { key: BOUNDARY_QUANTITY_KEYS.exteriorLength, label: 'Exterior wall length', show: boundaryLengthText },
  { key: BOUNDARY_QUANTITY_KEYS.exteriorWallArea, label: 'Exterior wall area (less doors and windows)', show: boundaryAreaText },
  { key: BOUNDARY_QUANTITY_KEYS.interiorWallArea, label: 'Interior wall area (less doors)', show: boundaryAreaText },
  { key: BOUNDARY_QUANTITY_KEYS.windowArea, label: 'Window area', show: boundaryAreaText },
  { key: BOUNDARY_QUANTITY_KEYS.doorCount, label: 'Doors', show: (v) => String(Math.round(v)) },
  { key: BOUNDARY_QUANTITY_KEYS.ratedLength, label: 'Rated wall length', show: boundaryLengthText },
]

function beyondWords(model: ModelState, f: BoundaryFact): string {
  if (f.otherSide.kind === 'outside') return 'outside'
  if (f.otherSide.kind === 'unknown') return 'not known'
  if (f.otherSide.kind === 'adiabatic') return 'adiabatic (no heat transfer)'
  if (f.otherSide.kind === 'air_boundary') return 'air boundary'
  const s = model.elements[f.otherSide.spaceId]
  return s?.kind === 'space' ? [s.name, s.number].filter((t) => t.trim() !== '').join(' ') || 'another space' : 'another space'
}

export interface SpaceBoundaryPropertiesProps {
  readonly model: ModelState
  readonly spaceId: ElementId
  readonly onSelectElement?: (id: ElementId) => void
  /** Optional command dispatcher; when provided, space role and per-edge boundary overrides become editable. */
  readonly onDispatch?: (command: Command, label?: string) => string | null | void
  readonly canEdit?: boolean
  readonly blockedReason?: string
}

/**
 * A space's spatial role and "Bounded by walls" section: space role selector,
 * each edge with what bounds it, how long it is, what is beyond it, optional
 * per-edge boundary-condition override (`auto` / `exterior` / `adiabatic` /
 * `air_boundary` / `interior_virtual`), doors/windows in it (each row selects
 * its wall), and the boundary quantities. Stays cleanly read-only when
 * `onDispatch` is omitted.
 */
export function SpaceBoundaryProperties({
  model,
  spaceId,
  onSelectElement,
  onDispatch,
  canEdit,
  blockedReason,
}: SpaceBoundaryPropertiesProps) {
  const [error, setError] = useState<string | null>(null)
  const space = model.elements[spaceId]
  if (space?.kind !== 'space') return null

  const units = unitSystemOf(model)
  const role = spaceRoleOf(space)
  const editable = Boolean(onDispatch) && canEdit !== false
  const disabledReason = !editable ? (blockedReason ?? (onDispatch ? 'Editing is not available.' : undefined)) : undefined

  const dispatch = (command: Command, label: string) => {
    if (!onDispatch || !editable) return
    const refusal = onDispatch(command, label)
    setError(typeof refusal === 'string' && refusal.length > 0 ? refusal : null)
  }

  const roleSection = (
    <div className="flex flex-col gap-1" data-testid="space-role-section">
      {onDispatch ? (
        <Field>
          <FieldLabel htmlFor={`space-role-${spaceId}`}>Space role</FieldLabel>
          <Select
            value={role}
            disabled={!editable}
            onValueChange={(next) => {
              const matched = SPACE_ROLES.find((r) => r === next)
              if (matched && matched !== role) {
                dispatch(buildSpaceRoleCommand(spaceId, matched), `set space role to ${SPACE_ROLE_LABELS[matched]}`)
              }
            }}
          >
            <SelectTrigger
              id={`space-role-${spaceId}`}
              size="sm"
              title={disabledReason}
              data-testid="space-role-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {SPACE_ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {SPACE_ROLE_LABELS[r]}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {role === 'void_open_to_below' ? (
            <FieldDescription>
              Excluded from occupied floor area; links vertically to the space below as an air boundary.
            </FieldDescription>
          ) : null}
        </Field>
      ) : (
        <div className="flex items-center justify-between gap-2 text-xs" data-testid="space-role-readout">
          <span className="text-muted-foreground">Space role</span>
          <Badge variant="outline" className="text-[11px] font-normal">
            {SPACE_ROLE_LABELS[role]}
          </Badge>
        </div>
      )}
    </div>
  )

  if (space.bounds.kind !== 'bounded') {
    const how = space.bounds.kind === 'none' ? 'Not drawn yet' : space.origin.kind === 'traced' ? 'Traced over a drawing' : space.origin.kind === 'from_room' ? 'From the room' : 'Drawn'
    return (
      <section className="flex flex-col gap-2" aria-label="Space role and boundary">
        {roleSection}
        <p className="text-xs text-muted-foreground" data-testid="space-made-how">
          {how}. Its outline doesn’t follow walls; make it with Room from walls to list what bounds it.
        </p>
        {error ? (
          <p className="text-xs text-danger-600" role="alert" data-testid="space-boundary-error">
            {error}
          </p>
        ) : null}
      </section>
    )
  }

  const facts = spaceBoundaryFacts(model, spaceId)
  const list = isPackRefusal(facts) ? [] : facts
  const parsedOverrides = parseEdgeBoundaryOverrides(space)
  const elementCounts = new Map<string, number>()
  for (const f of list) {
    elementCounts.set(f.elementId, (elementCounts.get(f.elementId) ?? 0) + 1)
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Bounded by walls" data-testid="space-bounded-by">
      {roleSection}
      <h4 className="text-xs font-medium">Bounded by walls{space.bounds.open ? ' (no longer closed: check its walls)' : ''}</h4>
      <ItemGroup>
        {list.map((f, i) => {
          const duplicateHost = (elementCounts.get(f.elementId) ?? 0) > 1
          const primaryKey = duplicateHost ? String(i) : f.elementId
          const altKeys = duplicateHost ? [f.elementId] : [String(i)]
          const explicitOverride = resolveEdgeBoundaryOverride(space, i, {
            segmentId: f.elementId,
            host: model.elements[f.elementId],
            parsedOverrides,
          })
          const currentValue: BoundaryConditionOverride | typeof AUTO_OVERRIDE = explicitOverride ?? AUTO_OVERRIDE
          return (
            <Item key={`${f.elementId}:${i}`} size="sm" variant="outline" data-testid="space-bounded-by-row" data-element={f.elementId}>
              <ItemContent className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <ItemTitle>{f.virtual ? `Separation line ${f.elementId}` : boundingElementWords(model.elements, f.elementId)}</ItemTitle>
                  {explicitOverride ? (
                    <Badge variant="secondary" className="h-4 px-1 text-[10px]" data-testid={`space-edge-override-badge-${i}`}>
                      {BOUNDARY_OVERRIDE_LABELS[explicitOverride]}
                    </Badge>
                  ) : null}
                </div>
                <ItemDescription>
                  {lengthText(f.lengthMm, units)} · beyond: {beyondWords(model, f)}
                  {f.openings.length > 0 ? ` · ${f.openings.map((o) => o.label.toLowerCase()).join(', ')}` : ''}
                </ItemDescription>
                {onDispatch ? (
                  <div className="pt-1">
                    <Select
                      value={currentValue}
                      disabled={!editable}
                      onValueChange={(next) => {
                        const nextOverride: BoundaryConditionOverride | typeof AUTO_OVERRIDE =
                          next === AUTO_OVERRIDE
                            ? AUTO_OVERRIDE
                            : (BOUNDARY_CONDITION_OVERRIDES.find((o) => o === next) ?? AUTO_OVERRIDE)
                        if (nextOverride === currentValue) return
                        dispatch(
                          buildEdgeBoundaryOverrideCommand(space, primaryKey, nextOverride, altKeys),
                          `set boundary override on ${f.elementId} to ${BOUNDARY_OVERRIDE_LABELS[nextOverride]}`,
                        )
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="h-7 w-full text-xs"
                        aria-label={`Boundary override for edge ${i + 1}`}
                        title={disabledReason}
                        data-testid={`space-edge-override-${i}`}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value={AUTO_OVERRIDE}>{BOUNDARY_OVERRIDE_LABELS.auto}</SelectItem>
                          {BOUNDARY_CONDITION_OVERRIDES.map((ov) => (
                            <SelectItem key={ov} value={ov}>
                              {BOUNDARY_OVERRIDE_LABELS[ov]}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </ItemContent>
              {onSelectElement ? (
                <ItemActions>
                  <Button size="sm" variant="ghost" onClick={() => onSelectElement(f.elementId)} aria-label={`Select ${boundingElementWords(model.elements, f.elementId)}`}>
                    Select
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
          )
        })}
      </ItemGroup>
      {error ? (
        <p className="text-xs text-danger-600" role="alert" data-testid="space-boundary-error">
          {error}
        </p>
      ) : null}
      <Table data-testid="space-boundary-quantities">
        <TableCaption className="sr-only">What is around the space, from its walls</TableCaption>
        <TableBody>
          {QUANTITIES.map((q) => {
            const v = measuredValue(model.elements, spaceId, q.key)
            return (
              <TableRow key={q.key}>
                <TableCell className="text-xs">{q.label}</TableCell>
                <TableCell className="text-right text-xs tabular-nums">{v === null ? '—' : q.show(v, units)}</TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </section>
  )
}
