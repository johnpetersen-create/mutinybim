'use client'

import { useEffect, useMemo } from 'react'
import type { ModelState } from '@permitzip/bim-kernel'
import type { PackSet } from '@permitzip/bim-kernel/packs'
import { addOns, requireAddOns } from '../../contracts/building-model/add-ons'

/**
 * Binds the open model to the add-ons it pins that this deployment has
 * (`INSTALLED_PACKS`, empty on live servers), so lint, schedules, calcs and
 * space uses read in the browser see the same rows the model server does.
 * Mounted once by the Building Model surface; reads also bind on first use
 * (`withPinnedPacks`), so the order of effects never matters. Returns the set
 * in the same render: the same one until the model's pins, add-on switches or
 * pinned firm disciplines change, which are records of the model.
 */
export function useModelPacks(model: ModelState | null): PackSet | undefined {
  const modelId = model?.modelId ?? null
  useEffect(() => {
    // Idempotent: an edit that keeps the model's id and pins keeps its set.
    if (model) requireAddOns().host.bindPinnedPacks(model)
  }, [model])
  useEffect(() => {
    if (modelId === null) return
    return () => addOns()?.host.releasePinnedPacks(modelId)
  }, [modelId])
  // A render that needs the set doesn't wait for the effect. The whole model says what it is: without its records this would bind another.
  return useMemo(() => (model ? addOns()?.host.bindPinnedPacks(model) : undefined), [model])
}
