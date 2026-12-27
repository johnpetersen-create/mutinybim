import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ViewElement } from '@permitzip/bim-kernel'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'

/** A saved view, as far as walking and playing in it goes. */
export type WalkView = Pick<ViewElement, 'id' | 'viewType' | 'props'>

export interface WalkGames<V extends WalkView = WalkView> {
  /** The view whose game is on this screen. */
  readonly on: V | null
  /** That view when it isn't the open one: the walk looks the way it does. */
  readonly worn: V | null
  /** The other games of this model, one others play first. Empty once this person has put the offer away. */
  readonly offer: readonly V[]
  /** Play this view's game, or stay in its round now that one began here. */
  readonly pick: (viewId: string) => void
  /** Back to the open view. Set only when the game isn't its own. */
  readonly leave: (() => void) | null
  /** No more offers in this walk. */
  readonly dismiss: () => void
}

interface Choices {
  readonly picked: string | null
  /** What others in the walk play. */
  readonly heard: string | null
  /** The round this person walked out of, which goes on without asking them again. */
  readonly left: string | null
  readonly put: boolean
}
const NOTHING: Choices = { picked: null, heard: null, left: null, put: false }

/**
 * Every game in the model, for whoever walks in it, whichever view they walked
 * in from. The open view's game is there at once, a round others are playing
 * comes before it, and what this person picks or has begun comes before both.
 * `views` is read again only when it is another list.
 */
export function useWalkGames<V extends WalkView>(viewer: ModelViewer3D | null, walking: boolean, view: V | null, views: readonly V[]): WalkGames<V> {
  const [{ picked, heard, left, put }, set] = useState(NOTHING)
  useEffect(() => {
    if (!viewer || !walking) return
    const stop = viewer.onWalkRound?.((id) => set((was) => (id === was.left || id === was.heard ? was : { ...was, heard: id })))
    return () => {
      stop?.()
      set(NOTHING)
    }
  }, [viewer, walking])

  // Somebody's own working view is theirs, so its game is played only from there.
  const games = useMemo(() => views.filter((v) => v.viewType === 'three_d' && v.props?.walkGame && !v.props.workingFor), [views])
  const pick = useCallback((id: string) => set((was) => ({ ...was, picked: id, left: null })), [])
  const dismiss = useCallback(() => set((was) => ({ ...was, put: true })), [])

  return useMemo(() => {
    const own = view?.viewType === 'three_d' && view.props?.walkGame ? view : null
    const find = (id: string | null) => (id === null ? null : id === own?.id ? own : games.find((v) => v.id === id) ?? null)
    const on = walking ? find(picked) ?? find(heard) ?? own : null
    const worn = on && on.id !== view?.id ? on : null
    const others = walking && !put ? games.filter((v) => v.id !== on?.id) : []
    const first = others.find((v) => v.id === heard || v.id === left)
    return {
      on, worn, pick, dismiss,
      offer: first ? [first, ...others.filter((v) => v !== first)] : others,
      leave: worn && (() => set((was) => ({ ...was, picked: null, heard: null, left: worn.id }))),
    }
  }, [walking, view, games, picked, heard, left, put, pick, dismiss])
}
