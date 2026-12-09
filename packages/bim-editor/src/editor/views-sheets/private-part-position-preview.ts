import { carryRevision, draftElements, freezeElements, type ModelState, type PartInstance } from '@permitzip/bim-kernel'
import type { PartPositionPreview } from '../inspector/PartPositionControls'

export interface PrivatePartPositionPreview {
  readonly partId: string
  readonly preview: PartPositionPreview
  /** The open sheet or drawing and active viewport that own this local pose. */
  readonly targetKey: string
}

/** Only use a scrub while its original drawing target and active viewport remain open. */
export function privatePartPositionPreviewFor(
  preview: PrivatePartPositionPreview | null,
  targetKey: string,
): PrivatePartPositionPreview | null {
  return preview?.targetKey === targetKey ? preview : null
}

/**
 * A read-only, structurally shared model for the current drawing scene. The
 * authoritative store keeps the saved part; the persistent element record
 * overrides only that part so sheet indexes can carry the changed key.
 */
export function withPrivatePartPositionPreview(
  model: ModelState,
  partId: string,
  preview: PartPositionPreview | null,
): ModelState {
  if (!preview) return model
  const part = model.elements[partId]
  if (part?.kind !== 'part' || part.planned !== undefined) return model

  const elements = draftElements(model.elements)
  const posed: PartInstance = {
    ...part,
    ...(preview.positionId !== undefined ? { positionId: preview.positionId } : {}),
    values: { ...part.values, ...preview.values },
  }
  elements[partId] = posed
  const frozen = freezeElements(elements)
  carryRevision(model.elements, frozen, [partId])
  return { ...model, elements: frozen }
}
