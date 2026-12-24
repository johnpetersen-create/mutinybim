import { viewCamera3d, type ModelState, type View3dCamera, type ViewElement } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'

type Placed = Pick<ModelViewer3D, 'setAuthoredLevels' | 'setVerticalSection' | 'setMode' | 'setPlanCrop' | 'isolateLevel' | 'setCamera3d' | 'framePlanRect'>

/**
 * Put the live model where a saved 3D view stands: its levels, then its camera. The editor and a guest's page
 * both open views with this, so they arrive in the same place. False when `cancelled` said to stop.
 */
export async function place3dView(viewer: Placed, model: ModelState, view: ViewElement, { levels, camera, cancelled }: {
  /** What `liveView` says the view draws. */
  readonly levels: ReadonlySet<string> | null
  /** Where this person left the view, instead of its own camera. */
  readonly camera?: View3dCamera | null | undefined
  readonly cancelled: () => boolean
}): Promise<boolean> {
  viewer.setAuthoredLevels(levels)
  await viewer.setVerticalSection(null)
  if (cancelled()) return false
  viewer.setMode('3d')
  viewer.setPlanCrop(null)
  await viewer.isolateLevel(view.props?.level ?? null)
  if (cancelled()) return false
  const at = camera ?? viewCamera3d(model, view)
  if (at) await viewer.setCamera3d(at)
  else await viewer.framePlanRect(view.cropMin, view.cropMax)
  return !cancelled()
}
