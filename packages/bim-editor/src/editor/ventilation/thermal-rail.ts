// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, type ViewElement } from '@permitzip/bim-kernel'

// Only inspect metadata here. Decode and check the input watches when the user opens a run.
export function playbackForView(view: ViewElement) {
  const slice = view.props?.velocitySlice
  return view.viewType === 'floor_plan' && isLiveElement(view) && !view.props?.velocityPlayback &&
    slice?.unit === 'C/Cref' && slice.playback?.volume ? { label: '3D CFD', railId: 'tracer-3d' } : null
}

export const THERMAL_LOADS_RAIL_ID = 'thermal-loads-panel'
