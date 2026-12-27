import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import type { ViewElement } from '@permitzip/bim-kernel'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import { useMeet, type Meet, type MeetInput } from '../meet/use-meet'

/** The saved view people walk: how they move and what there is to play. */
export type WalkView = Pick<ViewElement, 'id' | 'viewType' | 'props'>

export interface WalkInput extends Omit<MeetInput, 'walking' | 'goWalk' | 'onChange'> {
  readonly viewer: ModelViewer3D | null
  readonly me: { readonly id: string; readonly name: string }
  /** The open 3D view. Null while something else is open: the free model walks as itself. */
  readonly view: WalkView | null
  /** The 3D model is what this page shows, with its building in it. */
  readonly ready: boolean
  /** Show the 3D model, for someone who joins a meeting from a sheet. */
  readonly showModel: () => void
}

export interface Walk {
  readonly viewer: ModelViewer3D | null
  readonly me: WalkInput['me']
  readonly view: WalkView | null
  readonly walking: boolean
  readonly meet: Meet
  /** Whose walk others can see when no meeting shares it. Null in a meeting, which does, and offline. */
  readonly together: MeetInput['session']
  /** Start walking here, or stop. */
  readonly toggle: () => void
  readonly panelOpen: boolean
  readonly openPanel: () => void
  readonly closePanel: () => void
}

export function useWalking(viewer: ModelViewer3D | null): boolean {
  return useSyncExternalStore(
    useCallback((listen) => viewer?.onGameWalkChange?.(listen) ?? (() => undefined), [viewer]),
    () => viewer?.gameWalking?.() ?? false,
    () => false,
  )
}

/**
 * Everything a walk needs that isn't drawn: the open view's body, the meeting, and getting on your feet.
 * `WalkShell` draws the rest. The editor and the guest page both use these two, so what is added to walks
 * here reaches guests too.
 */
export function useWalk({ viewer, me, view, ready, showModel, ...meeting }: WalkInput): Walk {
  const { session, online } = meeting
  const walking = useWalking(viewer)
  const profile = view?.props?.walkProfile
  useEffect(() => {
    if (!viewer || !profile) return
    viewer.setGameWalkProfile(profile)
    return () => viewer.setGameWalkProfile()
  }, [viewer, profile])

  // Moves is optional: without it a walk drives by its own look around. Fetched once someone is on their feet.
  useEffect(() => {
    if (!viewer?.setDriveGuard || !walking) return
    let current = true
    void import('@permitzip/bim-moves').then(({ openDrive }) => {
      if (!current) return
      viewer.setDriveGuard((model, partId) => withModelStatePacks(model, () => {
        const drive = openDrive(model, partId)
        const forks = drive?.forks
        return drive && {
          step: (...asked) => withModelStatePacks(model, () => drive.step(...asked)),
          forks: forks && {
            reads: (loadId) => withModelStatePacks(model, () => forks.reads(loadId)),
            under: (scene) => withModelStatePacks(model, () => forks.under(scene)),
            shift: (scene, loadId) => withModelStatePacks(model, () => forks.shift(scene, loadId)),
            vouches: (scene, loadId) => withModelStatePacks(model, () => forks.vouches(scene, loadId)),
          },
        }
      }))
    }).catch(() => undefined)
    return () => {
      current = false
      viewer.setDriveGuard(null)
    }
  }, [viewer, walking])

  // A meeting puts people in Walk wherever they were: the 3D model first, then on their feet once it shows.
  const [wanted, setWanted] = useState<number | null>(null)
  useEffect(() => {
    if (wanted === null || !viewer) return
    if (!ready) return showModel()
    setWanted(null)
    viewer.enterWalk(wanted)
  }, [wanted, viewer, ready, showModel])

  const [panelOpen, setPanelOpen] = useState(true)
  const openPanel = useCallback(() => setPanelOpen(true), [])
  const meet = useMeet({ ...meeting, walking, goWalk: setWanted, onChange: openPanel })
  const closePanel = useCallback(() => setPanelOpen(false), [])
  const toggle = useCallback(() => {
    if (!viewer) return
    if (viewer.gameWalking?.()) viewer.setGameWalk(false)
    else if (viewer.walking()) viewer.setWalk(false)
    else viewer.enterWalk()
  }, [viewer])
  const together = online && !meet.room ? session : null
  return useMemo(() => ({ viewer, me, view, walking, meet, together, toggle, panelOpen, openPanel, closePanel }),
    [viewer, me, view, walking, meet, together, toggle, panelOpen, openPanel, closePanel])
}
