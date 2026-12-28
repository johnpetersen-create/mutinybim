import { activePackSet, withModelStatePacks } from '@permitzip/bim-kernel/packs'
import { applyMat4, PART_BEHAVIOR_POINT, type ModelState, type PartTypeDefinition, type ResolvedBody } from '@permitzip/bim-kernel'
import { ARM_BEHAVIOR, ARM_SAMPLE_MM, ARM_STRESS_CAVEAT, armOf, solveArm, type ArmAnswer, type ArmLink, type ArmLinkAnswer, type ArmPoint, type ArmSide, type ArmSpec } from '@permitzip/bim-pack-structural'
import { ratioOf, qty, to } from '@permitzip/bim-units'
import { heatmapCssColor, sampleHeatmapColor, type BodyPaint, type DrivePaint } from '@permitzip/bim-viewer-3d'

/** What the panel says of the arm someone drives, in the words it shows. */
export interface ArmReading {
  readonly key: { readonly gradient: string; readonly ticks: readonly string[]; readonly steel: string }
  readonly caveat: string
  /** Why there is no color and no numbers. Null while there are. */
  readonly none: string | null
  readonly links: readonly { readonly name: string; readonly peak: string; readonly share: string; readonly where: string; readonly color: string }[]
  readonly rams: readonly { readonly name: string; readonly force: string; readonly oil: string }[]
}

const colorScale = (fullMpa: number) => [0, fullMpa, 'thermal'] as const
/** A peak this close to where something joins the link is named by it. */
const BESIDE_MM = 1
/** Its lowest corner this close to the floor is on it. */
const DOWN_MM = 0.5
const whole = (n: number) => Math.round(n).toLocaleString('en-US')

/** The middle line of one straight run of a box, clipped to where the box is, with where it starts along the whole path. */
interface Run extends Pick<BodyPaint, 'bodyId' | 'from' | 'along' | 'up' | 'lengthMm'> {
  readonly startMm: number
}

/** `ArmLink.bodies` has the box's own bodies first, one for each straight run of its path. */
function runsOf({ bodies, path = [], box }: ArmLink): Run[] {
  if (!box || bodies.length < path.length - 1) return []
  const runs: Run[] = []
  let at = 0
  path.slice(1).forEach(([y1, z1]: ArmPoint, i) => {
    const [y0, z0] = path[i] ?? [y1, z1]
    const long = Math.hypot(y1 - y0, z1 - z0)
    const [ahead, rise] = [(y1 - y0) / long, (z1 - z0) / long]
    const startMm = Math.max(at, box.fromMm ?? 0)
    const lengthMm = Math.min(at + long, box.toMm ?? Infinity) - startMm
    const bodyId = bodies[i]
    if (bodyId !== undefined && lengthMm > 0) {
      runs.push({ bodyId, startMm, lengthMm, from: [0, y0 + ahead * (startMm - at), z0 + rise * (startMm - at)], along: [0, ahead, rise], up: [0, -rise, ahead] })
    }
    at += long
  })
  return runs
}

const ROWS = 9
const BOTH_SIDES: readonly ArmSide[] = ['foot', 'tip']
const TIP_SIDE: readonly ArmSide[] = ['tip']
interface Picture extends BodyPaint {
  readonly link: string
  readonly startMm: number
  readonly depthsByRow: readonly (readonly number[])[]
}

function picturesOf({ links }: ArmSpec): Picture[] {
  return links.flatMap((link) => runsOf(link).map((run) => {
    const columns = Math.ceil(run.lengthMm / ARM_SAMPLE_MM) + 1
    const depthMm = link.box?.depthMm ?? 0, flangeMm = link.box?.flangeMm ?? 0
    const depthsByRow = Array.from({ length: ROWS }, (_, row) => [depthMm * (row / (ROWS - 1) - 0.5)])
    // A web meets its flange between evenly spaced texture rows. Preserve the exact
    // section sampling in the nearest texel, as a conservative picture of that cell.
    const joint = depthMm / 2 - flangeMm
    for (const depth of [-joint, joint]) {
      const row = Math.round((depth / depthMm + 0.5) * (ROWS - 1))
      depthsByRow[row]?.push(depth)
    }
    return { ...run, link: link.name, depthMm, depthsByRow, columns, rows: ROWS, rgba: new Uint8Array(columns * ROWS * 4).fill(255) }
  }))
}

/** Stress jumps where a force enters and at a knee. There the larger side is painted, so the hottest spot is the peak the panel gives. */
function fill({ startMm, lengthMm, columns, rows, rgba, depthsByRow }: Picture, { stress, enters, peakAtMm }: ArmLinkAnswer, fullMpa: number): void {
  const stepMm = lengthMm / (columns - 1)
  const critical = [...new Set([...enters.map(({ atMm }) => atMm), peakAtMm])].filter((at) => at >= startMm && at <= startMm + lengthMm)
  for (let column = 0; column < columns; column++) {
    const placeMm = startMm + stepMm * column
    // Keep all jumps in the cell, not just the first, and the regular sample.
    // Assign the nearest column directly so a half-step tie cannot round out of both cells.
    const jumps = critical.filter((at) => Math.round((at - startMm) / stepMm) === column)
    const places = [...new Set([placeMm, ...jumps])]
    for (let row = 0; row < rows; row++) {
      let mpa = 0
      for (const at of places) {
        const sides = jumps.includes(at) || column === 0 || column === columns - 1 ? BOTH_SIDES : TIP_SIDE
        for (const depth of depthsByRow[row] ?? []) for (const side of sides) mpa = Math.max(mpa, to(stress(at, depth, side), 'MPa'))
      }
      sampleHeatmapColor(mpa, ...colorScale(fullMpa)).forEach((part, i) => { rgba[(row * columns + column) * 4 + i] = Math.round(part * 255) })
    }
  }
}

/** How high the lowest corner of a body is above what the part stands on, mm. */
function undersideMm(body: ResolvedBody | undefined): number {
  const corners = body?.drawnBounds.flatMap(({ min, max }) => [min[0], max[0]].flatMap((x) => [min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z) => applyMat4(body.transform, [x, y, z])[2])))) ?? []
  return Math.min(...corners)
}

function read(spec: ArmSpec, { links, rams }: ArmAnswer): Pick<ArmReading, 'links' | 'rams'> {
  const yields = qty('stress', spec.yieldMpa, 'MPa')
  return {
    links: links.map(({ name, peak, peakAtMm, enters }) => {
      const mpa = to(peak, 'MPa')
      const beside = enters.find(({ atMm }) => Math.abs(atMm - peakAtMm) <= BESIDE_MM)?.name.toLowerCase()
      return {
        name, peak: `${whole(mpa)} MPa`, share: `${whole(ratioOf(peak, yields) * 100)}% of yield`, color: heatmapCssColor(mpa, ...colorScale(spec.fullColorMpa)),
        where: beside ? `${beside.endsWith('pin') ? 'at' : 'by'} the ${beside}` : `${whole(peakAtMm)} mm from its foot`,
      }
    }),
    rams: rams.map(({ name, push, oil }) => {
      const kn = to(push, 'kN')
      return { name, force: `${whole(Math.abs(kn))} kN ${kn < 0 ? 'pull' : 'push'}`, oil: oil === undefined ? '' : `oil ${whole(to(oil, 'MPa'))} MPa` }
    }),
  }
}

function keyOf({ fullColorMpa: full, yieldMpa, yieldSource }: ArmSpec): ArmReading['key'] {
  const stops = [0, 0.25, 0.5, 0.75, 1].map((share) => heatmapCssColor(share * full, ...colorScale(full)))
  return { gradient: `linear-gradient(to right, ${stops.join(', ')})`, ticks: [...[0, 1 / 3, 2 / 3].map((share) => whole(full * share)), `${whole(full)} and over`], steel: `Yield ${whole(yieldMpa)} MPa. ${yieldSource}.` }
}

/** The arm on this part type, while the add-on that knows about arms is on in the model. */
const armIn = (model: ModelState, definition: PartTypeDefinition): ArmSpec | null =>
  withModelStatePacks(model, () => (activePackSet().items(PART_BEHAVIOR_POINT).some(({ kind }) => kind === ARM_BEHAVIOR.kind) ? armOf(definition) : null))

/**
 * Colors the arm of what someone drives by the stress in its steel, and hands
 * the same numbers to `say` for the panel: null once there is no arm to read.
 * Both come from the bodies as they are drawn, so they can't disagree. Only
 * the boxes are colored. A part with no arm is left as it is.
 */
export function paintStress(say: (reading: ArmReading | null) => void): DrivePaint {
  return (model, partId) => {
    const part = model.elements[partId]
    const type = part?.kind === 'part' ? model.elements[part.typeId] : undefined
    const spec = type?.kind === 'part_type' ? armIn(model, type.definition) : null
    if (!spec) return null
    const pictures = picturesOf(spec)
    const key = keyOf(spec)
    const tell = (none: string | null, numbers: Pick<ArmReading, 'links' | 'rams'> = { links: [], rams: [] }) => {
      say({ key, caveat: ARM_STRESS_CAVEAT, none, ...numbers })
      return none === null
    }
    return {
      bodies: pictures,
      update(posed, level) {
        if (!level) return tell('On a slope: no reading')
        const bottomMm = undersideMm(posed.find(({ id }) => id === spec.load.body))
        if (!Number.isFinite(bottomMm)) return tell('Weight geometry is unavailable: no reading')
        if (bottomMm <= DOWN_MM) return tell('Weight is down: no reading')
        const answer = solveArm(spec, posed)
        if ('noAnswer' in answer) return tell(`${answer.noAnswer}. No reading`)
        for (const picture of pictures) {
          const link = answer.links.find(({ name }) => name === picture.link)
          if (link) fill(picture, link, spec.fullColorMpa)
        }
        return tell(null, read(spec, answer))
      },
      end: () => say(null),
    }
  }
}
