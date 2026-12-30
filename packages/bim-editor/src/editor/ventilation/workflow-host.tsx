'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { buildHvacHeatmap, type HvacHeatmapMode } from './hvac-heatmap'
import { diagramKindStoreRefusal, isLiveElement, type ViewElement } from '@permitzip/bim-kernel'
import { AIR_SCHEMATIC_KIND } from '@permitzip/bim-pack-mechanical/ui'
import { usePublishWorkflow } from '../contributions/host-slots'
import type { WorkflowHostProps, WorkflowServices } from '../contributions/types'
import type { MechanicalAction, MechanicalRibbon } from './mechanical-tab'
import { useHeatGainColumns } from './heat-gain-column'
import { useAirPlans } from './use-air-plans'
import { Button } from '../../ui/button'
import { playbackForView, THERMAL_LOADS_RAIL_ID } from './thermal-rail'

const LOADING = 'The model is still loading.'

/** The Mechanical tab's actions from what the surface offers every add-on (Connect › To duct and Analyze › Size ducts come from `useAirPlans`). */
export function mechanicalRibbonFrom(s: Pick<WorkflowServices, 'model' | 'editBlocked' | 'modelToolsOff' | 'routeAs' | 'choosePlace' | 'openDiagram' | 'notify' | 'serverFeatures'>, plans: { readonly connectToDuct: MechanicalAction; readonly sizeDucts: MechanicalAction } = { connectToDuct: { run: () => undefined, blocked: LOADING }, sizeDucts: { run: () => undefined, blocked: LOADING } }): MechanicalRibbon {
  const toolsBlocked = s.model ? (s.modelToolsOff ? 'Route duct and place equipment in a plan or the 3D model: open one from the Views and sheets panel.' : s.editBlocked) : LOADING
  const features = s.serverFeatures
  const diagramAction = (kind: string): MechanicalAction => ({
    run: () => {
      const refusal = s.openDiagram(kind)
      if (refusal) s.notify(refusal, 'error')
    },
    blocked: s.model ? diagramKindStoreRefusal(kind, (feature) => features === undefined || features.includes(feature)) : LOADING,
  })
  return {
    routeDuct: { run: () => s.routeAs('duct'), blocked: toolsBlocked },
    placeEquipment: { run: s.choosePlace, blocked: toolsBlocked },
    connectToDuct: plans.connectToDuct,
    sizeDucts: plans.sizeDucts,
    airSchematic: diagramAction(AIR_SCHEMATIC_KIND),
    hydronicSchematic: diagramAction('hydronic_schematic'),
    hvacSystemSchematic: diagramAction('hvac_system_schematic'),
  }
}

/** Mechanical's workflow, mounted by the surface: its tab's input, its preview windows, and the Equipment list's Heat gain column for the shared list. */
export function WorkflowHost({ services, outlet }: WorkflowHostProps): ReactNode {
  const { model, editBlocked, modelToolsOff, routeAs, choosePlace, openDiagram, notify, selectedIds, submit, select, serverFeatures, setScalarHeatmap } = services
  const plans = useAirPlans({ model, selectedIds, editBlocked, submit, select, notify, ...(serverFeatures ? { serverFeatures } : {}) })
  const { connectToDuct, sizeDucts } = plans
  const [hvacHeatmapMode, setHvacHeatmapModeState] = useState<HvacHeatmapMode>('off')

  const hvacHeatmapActiveRef = useRef(false)
  useEffect(() => {
    if (!setScalarHeatmap) return
    if (!model || hvacHeatmapMode === 'off') {
      if (hvacHeatmapActiveRef.current) {
        hvacHeatmapActiveRef.current = false
        setScalarHeatmap(null)
      }
      return
    }
    hvacHeatmapActiveRef.current = true
    const built = buildHvacHeatmap(model, hvacHeatmapMode, null)
    setScalarHeatmap(built.overlay)
    return () => {
      if (hvacHeatmapActiveRef.current) {
        hvacHeatmapActiveRef.current = false
        setScalarHeatmap(null)
      }
    }
  }, [setScalarHeatmap, model, hvacHeatmapMode])

  const setHvacHeatmapMode = useCallback(
    (next: HvacHeatmapMode) => {
      setHvacHeatmapModeState(next)
      if (!model) return
      if (next === 'off') {
        setScalarHeatmap?.(null)
        notify('3D HVAC color overlay hidden.', 'info')
        return
      }
      const built = buildHvacHeatmap(model, next, null)
      setScalarHeatmap?.(built.overlay)
      notify(built.summary, 'info')
    },
    [model, notify, setScalarHeatmap],
  )

  const hvacOverlay3d = useMemo(
    () =>
      setScalarHeatmap
        ? {
            mode: hvacHeatmapMode,
            setMode: setHvacHeatmapMode,
            blocked: model ? null : LOADING,
          }
        : undefined,
    [setScalarHeatmap, hvacHeatmapMode, setHvacHeatmapMode, model],
  )

  const ribbon = useMemo(
    () => ({
      ...mechanicalRibbonFrom({ model, editBlocked, modelToolsOff, routeAs, choosePlace, openDiagram, notify, serverFeatures }, { connectToDuct, sizeDucts }),
      ...(hvacOverlay3d ? { hvacOverlay3d } : {}),
    }),
    [model, editBlocked, modelToolsOff, routeAs, choosePlace, openDiagram, notify, serverFeatures, connectToDuct, sizeDucts, hvacOverlay3d],
  )
  const equipmentListColumns = useHeatGainColumns(services.projectId)
  const { openViewRail } = services
  usePublishWorkflow(outlet, {
    data: { ribbon, autoTab: null, shared: { equipmentListColumns, playbackForView } },
    viewProperties: (view: ViewElement) => openViewRail && isLiveElement(view) && view.props?.velocityPlayback ? (
      <Button type="button" size="sm" variant="outline" className="w-full whitespace-normal"
        onClick={() => openViewRail(THERMAL_LOADS_RAIL_ID, view.id)}>
        Open airflow playback
      </Button>
    ) : null,
  })
  return plans.overlay
}
