// SPDX-License-Identifier: Apache-2.0
import {
  SURFACE_COVERAGE_SLAB_CLASS_POINT,
  elementsOfKind,
  evaluateSurfaceCoverage,
  executeCommand,
  organizationOf,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type SurfaceCoverageConfirmation,
  type SurfaceCoverageResult,
  type SurfaceCoverageTarget,
  type UnitSystem,
  type Vec2,
} from '@permitzip/bim-kernel'
import { activePackSet, withModelStatePacks } from '@permitzip/bim-kernel/packs'
import { measureIn, type Measure } from '@permitzip/bim-units'

export interface CoverageRoomOption {
  readonly id: string
  readonly label: string
  readonly kind: 'room' | 'space'
  readonly outline: readonly Vec2[]
}

export interface CoverageFinishOption {
  readonly id: string
  readonly label: string
  readonly kind: 'slab' | 'component'
  readonly outline: readonly Vec2[]
}

export interface CoverageGapHighlight {
  readonly outline: readonly Vec2[]
  readonly centroid: Vec2
  readonly area: Measure
  readonly areaLabel: string
}

export interface FinishCoveragePreviewInput {
  readonly targetId?: string | null
  readonly roomId?: string | null
  readonly phaseId: string
  readonly finishIds: readonly string[]
  readonly moveFinishIds?: readonly string[]
  readonly deltaMm?: Vec2
  /** Advertised server features for preview staging; absent assumes all current features. */
  readonly serverFeatures?: readonly string[]
}

export interface FinishCoveragePreview {
  readonly result: SurfaceCoverageResult
  readonly targetOutline: readonly Vec2[] | null
  readonly finishOutlines: readonly { readonly id: string; readonly outline: readonly Vec2[] }[]
  readonly gaps: readonly CoverageGapHighlight[]
  readonly configuredTarget: SurfaceCoverageTarget | null
  readonly moveError: string | null
}

/** Format an area measure cleanly in the model's display unit system. */
export function formatCoverageArea(area: Measure, units: UnitSystem = 'metric'): string {
  const m2 = measureIn(area, 'm2')
  if (units === 'imperial') {
    const ft2 = m2 * 10.763910416709722
    if (ft2 >= 0.05) return `${ft2.toFixed(2)} sq ft (${m2.toFixed(2)} m²)`
    return `${m2.toFixed(4)} m²`
  }
  if (m2 >= 0.005) return `${m2.toFixed(2)} m²`
  const mm2 = measureIn(area, 'mm2')
  return `${Math.round(mm2 * 100) / 100} mm²`
}

function polygonCentroid(ring: readonly Vec2[]): Vec2 {
  if (ring.length === 0) return { x: 0, y: 0 }
  let sx = 0
  let sy = 0
  for (const p of ring) {
    sx += p.x
    sy += p.y
  }
  return { x: sx / ring.length, y: sy / ring.length }
}

/** Explicit rooms and closed spaces on `levelId` that can be confirmed as coverage targets. Never infers from fixtures. */
export function finishCoverageRoomsOnLevel(model: ModelState, levelId: string): readonly CoverageRoomOption[] {
  const level = model.elements[levelId]
  const levelName = level?.kind === 'level' ? level.name : null
  const out: CoverageRoomOption[] = []

  for (const room of elementsOfKind(model.elements, 'room')) {
    const roomLevelId = room.placement?.kind === 'area' ? room.placement.levelId : null
    const matchesLevel = roomLevelId ? roomLevelId === levelId : levelName !== null && room.partition?.level === levelName
    if (!matchesLevel || room.outline.length < 3) continue
    const label = [room.number, room.name].filter(Boolean).join(' · ') || room.id
    out.push({ id: room.id, label, kind: 'room', outline: room.outline })
  }

  for (const space of elementsOfKind(model.elements, 'space')) {
    if (space.levelId !== levelId) continue
    const b = space.bounds
    if (!b || (b.kind !== 'outline' && b.kind !== 'bounded')) continue
    if (b.kind === 'bounded' && b.open) continue
    if (b.outline.length < 3) continue
    const label = [space.number, space.name].filter(Boolean).join(' · ') || space.id
    out.push({ id: space.id, label, kind: 'space', outline: b.outline })
  }

  return out.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
}

/** Valid flat finish slabs and `floor_finish` area components on `levelId` (excludes structural decks). */
export function finishCoverageFinishesOnLevel(model: ModelState, levelId: string): readonly CoverageFinishOption[] {
  return withModelStatePacks(model, () => {
    const slabClasses = new Set<string>(activePackSet().items(SURFACE_COVERAGE_SLAB_CLASS_POINT).map((r) => r.classId))
    const out: CoverageFinishOption[] = []
    for (const slab of elementsOfKind(model.elements, 'slab')) {
      if (!slab.classId || !slabClasses.has(slab.classId)) continue
      if (slab.placement?.kind !== 'area' || slab.placement.levelId !== levelId || slab.placement.slope !== undefined) continue
      const label = (typeof slab.values?.mark === 'string' && slab.values.mark) || slab.id
      out.push({ id: slab.id, label: `${label} (${slab.id})`, kind: 'slab', outline: slab.outline })
    }
    for (const comp of elementsOfKind(model.elements, 'component')) {
      if (comp.category !== 'floor_finish') continue
      if (comp.placement?.kind !== 'area' || comp.placement.levelId !== levelId || comp.placement.slope !== undefined || comp.placement.vertical !== 'top') continue
      const label = comp.typeName || comp.id
      out.push({ id: comp.id, label: `${label} (${comp.id})`, kind: 'component', outline: comp.placement.outline })
    }
    return out.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
  })
}

function outlineOfElement(model: ModelState, id: string): readonly Vec2[] | null {
  const el = model.elements[id]
  if (!el) return null
  if (el.kind === 'room') return el.outline
  if (el.kind === 'space') {
    const b = el.bounds
    return b && (b.kind === 'outline' || b.kind === 'bounded') ? b.outline : null
  }
  if (el.kind === 'slab') return el.outline
  if (el.kind === 'component' && el.placement?.kind === 'area') return el.placement.outline
  return null
}

/**
 * Preview floor-finish coverage on the proposed final geometry (evaluating the
 * union of selected finish pieces in the chosen phase) without modifying `model`.
 */
export function previewFinishCoverageEdit(
  model: ModelState,
  input: FinishCoveragePreviewInput,
  units: UnitSystem = 'metric',
): FinishCoveragePreview {
  return withModelStatePacks(model, () => {
    const org = organizationOf(model)
    const configured = input.targetId ? (org.surfaceCoverageTargetById.get(input.targetId)?.entry.target ?? null) : null
    const areaTarget = configured ? configured.target : input.roomId ? { roomId: input.roomId } : null
    const phaseId = configured ? configured.phaseId : input.phaseId
    const finishIds = configured ? configured.finishIds : input.finishIds

    if (!areaTarget) {
      return {
        result: {
          status: 'needs_target',
          reason: 'Confirm an explicit room, closed space, or configured finish zone target before validating coverage.',
        },
        targetOutline: null,
        finishOutlines: [],
        gaps: [],
        configuredTarget: null,
        moveError: null,
      }
    }

    let proposedModel = model
    let moveError: string | null = null
    const dx = input.deltaMm?.x ?? 0
    const dy = input.deltaMm?.y ?? 0
    const moveIds = [...(input.moveFinishIds ?? [])]
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      moveError = 'Enter finite shifts for both axes.'
    } else if ((dx !== 0 || dy !== 0) && (!moveIds.length || moveIds.some((id) => !finishIds.includes(id)))) {
      moveError = 'Select finish pieces belonging to the current coverage target.'
    } else if (dx !== 0 || dy !== 0) {
      const featureSet = input.serverFeatures ? new Set(input.serverFeatures) : null
      const staged = withUpgradePolicy(
        (f) => (featureSet ? featureSet.has(f) : true),
        () =>
          executeCommand(
            model,
            { type: 'move_elements', ids: moveIds, delta: { x: dx, y: dy } },
            { skipCoverageGuard: true },
          ),
      )
      if (staged.ok) {
        proposedModel = staged.model
      } else {
        moveError = staged.error.message
      }
    }

    // A failed move has no proposed geometry to verify. Never report the
    // unchanged floor as evidence that a rejected move would be covered.
    const result: SurfaceCoverageResult = moveError ? { status: 'not_verified', reason: moveError } : evaluateSurfaceCoverage(
      proposedModel,
      {
        target: areaTarget,
        phaseId,
        finishIds,
        ...(configured?.exclusions ? { exclusions: configured.exclusions } : {}),
        ...(configured?.toleranceMm2 !== undefined ? { toleranceMm2: configured.toleranceMm2 } : {}),
      },
      {
        ...(configured ? { targetId: configured.id } : {}),
        allowDeletedFinishIds: Boolean(configured),
      },
    )

    const targetOutline = 'roomId' in areaTarget ? outlineOfElement(proposedModel, areaTarget.roomId) : areaTarget.zone.outline
    const finishOutlines = finishIds.flatMap((id) => {
      const outline = outlineOfElement(proposedModel, id)
      return outline ? [{ id, outline }] : []
    })

    const gaps: CoverageGapHighlight[] =
      result.status === 'pass' || result.status === 'fail'
        ? result.regions.map((region) => {
            const outline = region.outline.map((p) => ({ x: measureIn(p.x, 'mm'), y: measureIn(p.y, 'mm') }))
            return {
              outline,
              centroid: polygonCentroid(outline),
              area: region.area,
              areaLabel: `${formatCoverageArea(region.area, units)} uncovered`,
            }
          })
        : []

    return {
      result,
      targetOutline,
      finishOutlines,
      gaps,
      configuredTarget: configured,
      moveError,
    }
  })
}

/** Build the atomic command to apply a previewed move, optionally carrying an explicit exclusion confirmation. */
export function buildFinishCoverageApplyCommand(input: {
  readonly moveFinishIds: readonly string[]
  readonly deltaMm: Vec2
  readonly label?: string
  readonly expectedRevision?: number
  readonly confirmation?: SurfaceCoverageConfirmation
}): Command {
  const moveStep = {
    type: 'move_elements' as const,
    ids: [...input.moveFinishIds],
    delta: { x: input.deltaMm.x, y: input.deltaMm.y },
  }
  return {
    type: 'batch_edits',
    label: input.label ?? 'Move floor finish',
    commands: [moveStep],
    ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
    ...(input.confirmation ? { coverageConfirmations: [input.confirmation] } : {}),
  }
}
