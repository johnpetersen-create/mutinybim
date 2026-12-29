import { lookKeyOf, walkKeyOf, WALK_START_CODE } from '@permitzip/bim-viewer-3d/startup'

/** What a key press means for walking the 3D view: start a walk, feed the camera, leave the walk, or nothing. */
export type WalkKeyAction = 'start' | 'move' | 'stop' | null

/**
 * The rule for the walk keys on the Building Model surface (the keys themselves live in the viewer, three-free).
 *
 * - Walking: W A S D, E and Q go to the camera and nowhere else, so the tool shortcuts stand back. Esc leaves the walk before it does anything else.
 * - Not walking: W starts a walk and holds forward at once. D, S and A stay the tool shortcuts (Route, Split, continue a run) until the walk is on.
 * - With Ctrl, Cmd or Alt held, a key is the browser's or the editor's (Ctrl+S saves), never the camera's.
 */
export function walkKeyAction(key: { readonly code: string; readonly key: string; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean }, walking: boolean): WalkKeyAction {
  const plain = !key.metaKey && !key.ctrlKey && !key.altKey
  if (!walking) return plain && key.code === WALK_START_CODE ? 'start' : null
  if (walkKeyOf(key.code)) return plain ? 'move' : null
  return plain && key.key === 'Escape' ? 'stop' : null
}

/**
 * What a key that can nudge the selection does in the 3D view: `nudge` it,
 * `look` around, or `hold` (nothing, and nobody else gets it).
 *
 * - Walking, an arrow looks and nothing moves the model, whatever is selected.
 * - Otherwise a selection takes the keys, but only from a fresh press: one still down when a walk ends never starts to move it.
 * - With nothing selected the arrows look, walk or not.
 */
export function nudgeKeyAction(
  key: { readonly code: string; readonly repeat: boolean },
  now: { readonly walking: boolean; readonly selected: boolean; readonly nudging: boolean },
): 'look' | 'nudge' | 'hold' | null {
  const looks = lookKeyOf(key.code) !== null
  if (now.walking) return looks ? 'look' : 'hold'
  if (!now.selected) return looks ? 'look' : null
  return !key.repeat || now.nudging ? 'nudge' : 'hold'
}

export { arrowsBelongTo } from '@permitzip/bim-viewer-3d/startup'

/** The live hint while the walk holds. */
export const WALKING_HINT = 'Walking: W A S D move, E and Q go up and down, drag or hold an arrow key to look around, right-button + scroll for speed. Esc stops.'
