import { useEffect, useState } from 'react'
import { LampIndex, type Lamp, type ModelState } from '@permitzip/bim-kernel'
import { withModelPacks } from '@permitzip/bim-kernel/packs'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'

type Viewer = Pick<ModelViewer3D, 'setLightEmitters'>

const NONE: readonly Lamp[] = []

/**
 * Lights the 3D view with the lamps its add-ons read in the model. The editor
 * and a guest's walk both call this. An edit that changes no lamp gives the
 * viewer nothing to do, and while `lit` is false the lamps aren't read.
 */
export function useModelLamps(viewer: Viewer | null, model: ModelState | null | undefined, lit = true): void {
  const [index] = useState(() => new LampIndex((row, id, err) => console.error(`[lamps] ${row.label} could not read ${id}`, err)))
  const [given] = useState(() => new WeakMap<Viewer, readonly Lamp[]>())
  useEffect(() => {
    if (!viewer || (model && !lit)) return
    const lamps = model ? withModelPacks(model.modelId, () => index.read(model.elements)) : NONE
    if ((given.get(viewer) ?? NONE) === lamps) return
    given.set(viewer, lamps)
    viewer.setLightEmitters(lamps)
  }, [viewer, model, lit, index, given])
}
