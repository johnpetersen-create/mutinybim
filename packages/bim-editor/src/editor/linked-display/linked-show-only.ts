// SPDX-License-Identifier: Apache-2.0
import { useSyncExternalStore } from 'react'
import type { StatedItem } from '@permitzip/bim-ifc/linked/items'
import { readOwnersLater } from '@permitzip/bim-ifc/linked/owner-facts'
import { withRevitSystems } from '@permitzip/bim-ifc/linked/revit-systems'
import { linkedLeftOutByShowOnly, linkedUnidentified, type LinkedSurfaceElement, type ViewProps } from '@permitzip/bim-kernel'
import { withPackSet, type PackSet } from '@permitzip/bim-kernel/packs'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import type { ReferenceLeavesOut } from '@permitzip/bim-viewer-3d/startup'

type LinkedModel = Parameters<ReferenceLeavesOut>[0]
/** The objects a file says the same of, together: thousands share a few answers, so each is worked out once. */
type Drawn = readonly { readonly ids: number[]; readonly said: Pick<LinkedSurfaceElement, 'ifcClass' | 'typeClass' | 'predefinedType' | 'systems' | 'revitSystems'> }[]
/** What a view says of what it shows only. */
export type ShowOnlyProps = Pick<ViewProps, 'showOnlyDisciplines' | 'showOnlyUnidentified'>

/** What each loaded file says of whose work its objects are. A file doesn't change, so it is read on the first ask and kept with it. */
const read = new WeakMap<LinkedModel, Promise<Drawn>>()

async function drawnIn(model: LinkedModel): Promise<Drawn> {
  const [classes, withGeometry] = await Promise.all([model.getItemsOfCategories([/^IFC/i]), model.getItemsIdsWithGeometry()])
  const drawn = new Set(withGeometry)
  const items = Object.entries(classes).flatMap(([name, ids]): StatedItem[] => ids.filter((id) => drawn.has(id)).map((id) => ({ id, ifcClass: name.toUpperCase() })))
  const { facts, of } = await readOwnersLater((ids, config) => model.getItemsData(ids, config), items)
  const owners = facts.map(withRevitSystems), alike = new Map<string, Drawn[number]>()
  for (const { id, ifcClass } of items) {
    const at = of.get(id) ?? -1, key = `${ifcClass} ${at}`, found = alike.get(key)
    if (found) found.ids.push(id)
    else alike.set(key, { ids: [id], said: { ifcClass, ...owners[at] } })
  }
  return [...alike.values()]
}

/** A linked file that a model's 3D view has open. */
interface OpenFile {
  readonly model: LinkedModel
  /** The items hidden for the model's own copies of them, which count there. */
  readonly converted: readonly number[]
  /** The items nothing says whose they are; null until the file has been read for a view that shows some disciplines only. */
  readonly unclear: readonly number[] | null
  readonly count: number | null
}
/** By model, then by link. */
const openIn = new Map<string, Map<string, OpenFile>>()
const watching = new Set<() => void>()
const watch = (changed: () => void) => {
  watching.add(changed)
  return () => void watching.delete(changed)
}

function setOpen(files: Map<string, OpenFile>, id: string, { model, converted, unclear }: Omit<OpenFile, 'count'>): void {
  const ours = new Set(converted), before = files.get(id)?.count ?? null
  const count = unclear && unclear.reduce((sum, item) => sum + (ours.has(item) ? 0 : 1), 0)
  files.set(id, { model, converted, unclear, count })
  if (count !== before) for (const changed of watching) changed()
}

/** Follows the linked files a model's 3D view opens, so that what is counted in one goes with it. Ends with the view. */
export function followLinkedFiles(modelId: string, viewer: Pick<ModelViewer3D, 'onReferencesChanged'>): () => void {
  const files = new Map<string, OpenFile>()
  openIn.set(modelId, files)
  const stop = viewer.onReferencesChanged((id, model, converted) => {
    const before = files.get(id)
    if (model) return setOpen(files, id, { model, converted, unclear: before?.model === model ? before.unclear : null })
    files.delete(id)
    for (const changed of watching) changed()
  })
  return () => {
    stop()
    if (openIn.get(modelId) !== files) return
    openIn.delete(modelId)
    for (const changed of watching) changed()
  }
}

/** How many objects of a model's links nothing says whose they are; null while one of them isn't open or hasn't been read. */
export function useLinkedUnidentified(modelId: string | undefined, referenceIds: readonly string[]): number | null {
  const count = () => referenceIds.reduce<number | null>((sum, id) => {
    const own = modelId === undefined ? null : openIn.get(modelId)?.get(id)?.count ?? null
    return sum === null || own === null ? null : sum + own
  }, 0)
  return useSyncExternalStore(watch, count, count)
}

/**
 * The items of a linked file that a view leaves out by what it shows only: the same question printed drawings ask of the
 * same facts. With the model and the link it is asked for, it also counts those nothing says whose they are.
 */
export function linkedLeavesOut(props: ShowOnlyProps, packs?: PackSet, of?: { readonly modelId: string; readonly referenceId: string }): ReferenceLeavesOut {
  return async (model) => {
    let drawn = read.get(model)
    if (!drawn) {
      drawn = drawnIn(model)
      read.set(model, drawn)
      // A read that failed is asked again the next time.
      drawn.catch(() => read.delete(model))
    }
    const groups = await drawn
    return withPackSet(packs, () => {
      const files = of && openIn.get(of.modelId), file = of && files?.get(of.referenceId)
      // Not one that was closed or replaced while it was read.
      if (files && file?.model === model) setOpen(files, of.referenceId, { ...file, unclear: groups.filter(({ said }) => linkedUnidentified(said)).flatMap(({ ids }) => ids) })
      return groups.filter(({ said }) => linkedLeftOutByShowOnly(props, said)).flatMap(({ ids }) => ids)
    })
  }
}
