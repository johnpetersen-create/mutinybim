import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ViewElement } from '@permitzip/bim-kernel'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { useMeet, type Meet, type MeetInput } from '../meet/use-meet'
import { useWalkGames, type WalkGames, type WalkView } from './use-walk-games'

export type { WalkView } from './use-walk-games'

const NO_VIEWS: readonly ViewElement[] = []

export interface WalkInput extends Omit<MeetInput, 'walking' | 'goWalk' | 'onChange'> {
  readonly viewer: ModelViewer3D | null
  readonly me: { readonly id: string; readonly name: string }
  /** The open 3D view. Null while something else is open: the free model walks as itself. */
  readonly view: ViewElement | null
  /** Every saved view, for the games people can play wherever they walk. */
  readonly views?: readonly ViewElement[] | undefined
  /** The 3D model is what this page shows, with its building in it. */
  readonly ready: boolean
  /** Show the 3D model, for someone who joins a meeting from a sheet. */
  readonly showModel: () => void
  /** The editor may still be moving the camera into the view it just opened. */
  readonly whenPlaced?: (enter: () => void) => () => void
}

export interface Walk {
  readonly viewer: ModelViewer3D | null
  readonly me: WalkInput['me']
  /** The view this walk shows: the open one, or that of a game played from another. */
  readonly view: WalkView | null
  readonly games: WalkGames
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
export function useWalk({ viewer, me, view: open, views = NO_VIEWS, ready, showModel, whenPlaced, ...meeting }: WalkInput): Walk {
  const { session, online } = meeting
  const walking = useWalking(viewer)
  const profile = open?.props?.walkProfile
  useEffect(() => {
    if (!viewer || !profile) return
    viewer.setGameWalkProfile(profile)
    return () => viewer.setGameWalkProfile()
  }, [viewer, profile])

  const games = useWalkGames(viewer, walking, open, views)
  const { worn } = games
  // On before its game starts, which can move them at once, and off after it ends: the viewer notes where they stood.
  useLayoutEffect(() => { if (worn) viewer?.wearView?.(worn) }, [viewer, worn])
  useEffect(() => { if (!worn) viewer?.wearView?.(null) }, [viewer, worn])
  const view = worn ?? open

  // Moves is optional: without it a walk drives by its own look around. Fetched once someone is on their feet.
  useEffect(() => {
    if (!viewer?.setDriveGuard || !walking) return
    let current = true
    void import('@permitzip/bim-moves').then(({ openDrive, openJoints }) => {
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
      }), model => {
        const check = withModelStatePacks(model, () => openJoints(model))
        return step => withModelStatePacks(model, () => check(step))
      })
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
    const enter = () => {
      setWanted(null)
      viewer.enterWalk(wanted)
    }
    if (whenPlaced) return whenPlaced(enter)
    enter()
  }, [wanted, viewer, ready, showModel, whenPlaced])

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
  return useMemo(() => ({ viewer, me, view, games, walking, meet, together, toggle, panelOpen, openPanel, closePanel }),
    [viewer, me, view, games, walking, meet, together, toggle, panelOpen, openPanel, closePanel])
}
