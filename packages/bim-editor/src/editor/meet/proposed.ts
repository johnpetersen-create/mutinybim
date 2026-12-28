import type { BimElement, ModelState } from '@permitzip/bim-kernel'
import type { AskChange } from '@permitzip/bim-sync/meetings'
import { elementSolids, type Solid } from '@permitzip/bim-viewer-3d/light'
import { applyElementOverrides } from '../branches/diff-solids'

/** More than this is a crowd nobody can read, and it takes a while to work out. */
const MOST_SOLIDS = 600
/** How long one go at it may hold the page, so a walk goes on meanwhile. */
const SLICE_MS = 6
/** Less than this is rounding, not a move. */
const LEFT_M = 0.01

/** What of a change can be seen in the building. It can also change what isn't in 3D, such as a sheet or a note. */
export interface Shown {
  readonly things: number
  /** False when there is more of it than can be shown at once. */
  readonly all: boolean
}

export interface ProposedSolids {
  readonly goes: readonly Solid[]
  readonly comes: readonly Solid[]
  readonly shown: Readonly<Record<string, Shown>>
}

function solidsOf(model: ModelState, id: string): readonly Solid[] {
  const el = model.elements[id]
  if (!el || ('deleted' in el && el.deleted === true)) return []
  try {
    return elementSolids(el, undefined, model)
  } catch (err) {
    // The rest of the change can still be seen.
    console.warn('[meeting] part of a change could not be drawn', id, err)
    return []
  }
}

type Bounds = readonly [low: number[], high: number[]]

/** The box round some solids, in scene metres. */
function boundsOf(solids: readonly Solid[]): Bounds {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
  const add = (at: readonly number[], half: readonly number[]) => at.forEach((v, i) => {
    low[i] = Math.min(low[i] ?? v, v - (half[i] ?? 0))
    high[i] = Math.max(high[i] ?? v, v + (half[i] ?? 0))
  })
  for (const s of solids) {
    const [x, y, z] = s.center, cos = Math.cos(s.yaw), sin = Math.sin(s.yaw)
    if (s.shape === 'mesh' && s.mesh) {
      const { positions: p } = s.mesh
      for (let i = 0; i + 2 < p.length; i += 3) {
        const [px, py, pz] = [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0]
        add([x + px * cos + pz * sin, y + py, z - px * sin + pz * cos], [0, 0, 0])
      }
      continue
    }
    // A cylinder's second size is its diameter, and an upright one's length is its height.
    const [length, across, depth] = [s.size[0] / 2, s.size[1] / 2, (s.shape === 'box' ? s.size[2] : s.size[1]) / 2]
    if (s.shape !== 'box' && s.vertical) {
      add(s.center, [across, length, across])
      continue
    }
    const tilt = s.pitch ?? 0, run = length * Math.abs(Math.cos(tilt)) + across * Math.abs(Math.sin(tilt))
    add(s.center, [run * Math.abs(cos) + depth * Math.abs(sin), length * Math.abs(Math.sin(tilt)) + across * Math.abs(Math.cos(tilt)), run * Math.abs(sin) + depth * Math.abs(cos)])
  }
  return [low, high]
}

/** Something leaves the place it had: it moved, turned or got smaller. A wall that only gets a door doesn't. */
function leaves(was: readonly Solid[], is: readonly Solid[]): boolean {
  const [low, high] = boundsOf(was), [newLow, newHigh] = boundsOf(is)
  return low.some((v, i) => v < (newLow[i] ?? v) - LEFT_M) || high.some((v, i) => v > (newHigh[i] ?? v) + LEFT_M)
}

/**
 * The changes people have to approve, as solids: what would go as it is, and everything else as it would be. What moves
 * is both. The cost follows the changes, not the building, and a long list is worked out a little at a time. Null when
 * `wanted` says that nobody needs it any more.
 */
export async function proposedSolids(model: ModelState, changes: readonly AskChange[], wanted: () => boolean = () => true): Promise<ProposedSolids | null> {
  const goes: Solid[] = []
  const comes: Solid[] = []
  const shown: Record<string, Shown> = {}
  let until = performance.now() + SLICE_MS
  for (const { id, drawn } of changes) {
    if (!drawn) continue
    const gone = new Set(drawn.removed)
    const put: Record<string, BimElement> = {}
    // The model server made these from its own model, and what can't be drawn is left out below.
    for (const el of drawn.elements as readonly BimElement[]) if (!gone.has(el.id)) put[el.id] = el
    const ids = Object.keys(put)
    const after = applyElementOverrides(model, put, [...ids, ...gone])
    let [things, all] = [0, true]
    for (const one of [...gone, ...ids]) {
      if (performance.now() > until) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (!wanted()) return null
        until = performance.now() + SLICE_MS
      }
      const [was, is] = [solidsOf(model, one), gone.has(one) ? [] : solidsOf(after, one)]
      const going = is.length === 0 || (was.length > 0 && leaves(was, is)) ? was : []
      if (going.length + is.length === 0) continue
      things++
      if (goes.length + comes.length + going.length + is.length <= MOST_SOLIDS) {
        goes.push(...going)
        comes.push(...is)
      } else all = false
    }
    shown[id] = { things, all }
  }
  return { goes, comes, shown }
}
