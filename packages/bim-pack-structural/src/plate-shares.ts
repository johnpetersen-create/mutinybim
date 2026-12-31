import { beamPlanOutline, clipPolygonToConvex, convexHullCcw, signedPolygonArea, type Vec2 } from "@permitzip/bim-kernel";
import type { BeamBody, FrameSupportColumn } from "./frame";
import { memberMaterial } from "./member-material";
import { columnPlanPolygonsOf } from "./post-seat";
import { chainsCoexist, CONTACT_MM, extendChain, mergeChains, momentsOf, NEAR_MISS_MM, PLATE_REACH_MM, PLATE_THICKEST_MM, type StructureModel, type SupportChain } from "./support-chain";

/** One stud's part of a beam end's load; the parts of an end add up to 1. */
export interface ColumnShare {
  readonly id: string;
  readonly share: number;
}

/** What `plateShares` finds. */
export interface PlateShares {
  /**
   * The stud right under the end, or the two that share it. Null when neither is there, "differs" when one phase or
   * structure has one answer and another a different one, and "ambiguous" when studs overlap or stand at one station.
   */
  readonly columns: readonly ColumnShare[] | "differs" | "ambiguous" | null;
  /** Resolved support chains (including intermediate plates across coexisting or phased replacement paths) reaching each stud id in `columns`. */
  readonly chains?: ReadonlyMap<string, readonly SupportChain[]>;
  /** When "ambiguous", the studs there is no telling between. */
  readonly tied?: readonly string[];
  /** The phases of the beam in which neither a pair nor a stud in `taking` carries the end, by name. Empty where phases make no difference. */
  readonly open: readonly string[];
}

type LevelBody = BeamBody & { readonly widthMm: number; readonly depthMm: number; readonly dropMm: number };

/** A stud that carries the plate, `x` along it. */
interface Stud {
  readonly id: string;
  readonly x: number;
  readonly half: number;
  readonly chain: SupportChain;
}

/** Half a column's smaller plan size, mm: as far as it reaches along a plate however it is turned. */
function halfSizeMm(model: StructureModel, c: FrameSupportColumn): number {
  const el = model.elements[c.id];
  return el?.kind === "column" && el.size ? Math.min(el.size.x, el.size.y, 2 * c.radiusMm) / 2 : c.radiusMm;
}

/** Two ends this close in height are level, mm. */
const LEVEL_MM = 1;

const isLevel = (b: BeamBody): b is LevelBody => b.widthMm !== null && b.depthMm !== null && b.dropMm !== null && Math.abs(b.startZMm - b.endZMm) <= LEVEL_MM;

function isPlate(model: StructureModel, b: BeamBody): b is LevelBody {
  const el = model.elements[b.id];
  if (!el || !isLevel(b) || b.depthMm > PLATE_THICKEST_MM || b.depthMm >= b.widthMm) return false;
  const { material, family } = memberMaterial(model, el);
  return family === "timber" || material === "unstated";
}

/**
 * Who takes a beam end that rests on a wood plate. A stud right under it takes it all: the one whose body covers the
 * end's centre line, else the one under some of the end's width. Stored positions are rounded, so a stud must cover by
 * more than `CONTACT_MM`. Otherwise the nearest stud on each side shares it, as the plate would as a simple span: the
 * nearer one takes more. None when a stud is missing on either side within `PLATE_REACH_MM`, when another beam (a
 * header) carries the plate first, or when a stud right under the end stops short of the plate, which is a gap to close.
 * The end has one load to give, so answers that differ between phases or structures share nothing.
 *
 * `at` is the end in plan, `run` the way the beam goes, `halfMm` half its width, and `chain` the beam's own; `taking` are
 * the columns that take the whole end, of which `direct` meet the beam itself. It says nothing of whether the plate can
 * span there. Walls aren't read: the load path carries nothing into one. Null when `plate` isn't a wood plate across the beam's way.
 */
export function plateShares(
  model: StructureModel, plate: BeamBody, at: Vec2, run: Vec2, halfMm: number, chain: SupportChain,
  beams: readonly BeamBody[], columns: readonly FrameSupportColumn[], taking: ReadonlySet<string>, direct: ReadonlySet<string>,
): PlateShares | null {
  const length = Math.hypot(plate.end.x - plate.start.x, plate.end.y - plate.start.y);
  if (!(length > 0) || !isPlate(model, plate)) return null;
  const u = { x: (plate.end.x - plate.start.x) / length, y: (plate.end.y - plate.start.y) / length };
  // Measured from the plate's start: station along it, and off to its side.
  const station = (p: Vec2) => (p.x - plate.start.x) * u.x + (p.y - plate.start.y) * u.y;
  const offset = (p: Vec2) => (p.y - plate.start.y) * u.x - (p.x - plate.start.x) * u.y;
  // A beam lying along the plate rests on more than its end.
  const across = Math.abs(run.x * u.y - run.y * u.x);
  if (across < 0.5) return null;
  const s = Math.min(length, Math.max(0, station(at)));

  const studs: Stud[] = [];
  const others: { readonly span: readonly [number, number]; readonly chain: SupportChain }[] = [];
  const short: SupportChain[] = [];
  const seen = new Set<string>();
  const walk = (on: LevelBody, above: SupportChain): void => {
    const here = extendChain(model, on.id, above);
    if (!here || seen.has(`${on.id}|${here.key}`)) return;
    seen.add(`${on.id}|${here.key}`);
    const underside = on.startZMm - on.dropMm;
    const onEl = model.elements[on.id];
    const onRawPoly = onEl?.kind === "beam" ? beamPlanOutline(onEl, model.elements, on.widthMm) : null;
    const onPoly = onRawPoly && onRawPoly.length >= 3 ? convexHullCcw(onRawPoly) : null;
    const [a, b] = [station(on.start), station(on.end)];
    const [from, to, side] = [Math.min(a, b), Math.max(a, b), offset(on.start)];
    let platedBelow = false;
    for (const next of beams) {
      if (next.id === on.id || !isLevel(next)) continue;
      const joined = extendChain(model, next.id, here);
      if (!joined) continue;
      const top = next.startZMm - next.dropMm + next.depthMm;
      if (Math.abs(top - underside) > CONTACT_MM) continue;
      const nextEl = model.elements[next.id];
      const nextRawPoly = nextEl?.kind === "beam" ? beamPlanOutline(nextEl, model.elements, next.widthMm) : null;
      const nextPoly = nextRawPoly && nextRawPoly.length >= 3 ? convexHullCcw(nextRawPoly) : null;
      let span: readonly [number, number];
      if (onPoly && nextPoly) {
        const patch = clipPolygonToConvex(nextPoly, onPoly);
        if (patch.length < 3 || signedPolygonArea(patch) <= 0.05 * 0.05) continue;
        const xs = patch.map(station);
        span = [Math.min(...xs), Math.max(...xs)];
        if (span[1] <= span[0]) continue;
        const [c, d, e, f] = [station(next.start), station(next.end), offset(next.start), offset(next.end)];
        if (Math.abs(e - f) < 0.02 * Math.abs(d - c) && isPlate(model, next)) {
          if (span[0] <= s && span[1] >= s) platedBelow = true;
          walk(next, here);
          continue;
        }
      } else {
        const [c, d, e, f] = [station(next.start), station(next.end), offset(next.start), offset(next.end)];
        const reach = (on.widthMm + next.widthMm) / 2;
        if (Math.abs(e - f) < 0.02 * Math.abs(d - c)) {
          if (Math.abs((e + f) / 2 - side) >= reach) continue;
          span = [Math.max(from, Math.min(c, d)), Math.min(to, Math.max(c, d))];
          if (span[1] <= span[0]) continue;
          if (isPlate(model, next)) {
            if (span[0] <= s && span[1] >= s) platedBelow = true;
            walk(next, here);
            continue;
          }
        } else {
          // It crosses under: where its line meets the plate's, if it comes that far.
          const t = (side - e) / (f - e);
          const beyond = reach / Math.abs(f - e);
          const meets = c + (d - c) * Math.min(1, Math.max(0, t));
          if (t < -beyond || t > 1 + beyond || meets < from - next.widthMm / 2 || meets > to + next.widthMm / 2) continue;
          span = [meets - next.widthMm / 2, meets + next.widthMm / 2];
        }
      }
      others.push({ span, chain: joined });
    }
    for (const c of columns) {
      const x = station(c.position);
      const half = halfSizeMm(model, c);
      // It must stand under the plate's actual cut footprint, not just past its end or under a cut-away mitre corner.
      if (Math.abs(offset(c.position) - side) > on.widthMm / 2 || x + half <= from || x - half >= to) continue;
      if (onPoly) {
        const colPolys = columnPlanPolygonsOf(model.elements, c);
        if (!colPolys.some((cp) => {
          const patch = clipPolygonToConvex(cp, onPoly);
          return patch.length >= 3 && signedPolygonArea(patch) > 0.05 * 0.05;
        })) continue;
      }
      const joined = c.baseZMm < underside && c.topZMm >= underside - NEAR_MISS_MM ? extendChain(model, c.id, here) : null;
      if (!joined) continue;
      if (c.topZMm >= underside - CONTACT_MM) studs.push({ id: c.id, x, half, chain: joined });
      else if (!platedBelow && Math.abs(x - s) <= halfMm + c.radiusMm) short.push(joined);
    }
  };
  walk(plate, chain);

  const root = extendChain(model, plate.id, chain);
  if (!root) return null;
  // Station projections in mm can differ by roundoff on a rotated plate.
  const sameStation = (x: number, y: number) => Math.abs(x - y) <= 1e-6;
  const takers = [...taking].flatMap((id) => {
    const through = studs.filter((c) => c.id === id).map((c) => c.chain);
    // One that isn't under the plate meets the beam itself, so it carries the end without the plate too.
    const own = through.length > 0 || !direct.has(id) ? null : extendChain(model, id, chain);
    return own ? [own] : through;
  });
  const open: string[] = [];
  const differs: PlateShares = { columns: "differs", open: [] };
  const ambiguous = (among: readonly Stud[]): PlateShares => ({ columns: "ambiguous", tied: [...new Set(among.map((c) => c.id))], open: [] });
  const addStudChain = (map: Map<string, SupportChain[]>, studId: string, studChain: SupportChain) => {
    const list = map.get(studId);
    if (!list) map.set(studId, [studChain]);
    else if (!list.some((c) => c.key === studChain.key)) list.push(studChain);
  };
  let centred: Stud | null = null;
  const centredChains = new Map<string, SupportChain[]>();
  let pair: readonly [Stud, Stud] | null = null;
  const pairChains = new Map<string, SupportChain[]>();
  for (const { phase, stands } of momentsOf(model, chain, [root, ...[...studs, ...others].map((x) => x.chain), ...short, ...takers])) {
    const bare = phase !== null && !takers.some(stands) && !others.some((o) => stands(o.chain));
    if (short.some(stands)) {
      if (bare) open.push(phase);
      continue;
    }
    const here = studs.filter((c) => stands(c.chain));
    const covering = (byMm: number) => here.filter((c) => Math.abs(c.x - s) < c.half + byMm - CONTACT_MM);
    const onAxis = covering(0);
    const beneath = covering(halfMm * across);
    const direct = onAxis[0] ?? (beneath.every((c) => c.id === beneath[0]?.id) ? beneath[0] : undefined);
    if (direct) {
      if (others.some((o) => stands(o.chain) && o.span[0] <= s && o.span[1] >= s)) continue;
      if (onAxis.some((c) => c.id !== direct.id)) return ambiguous(onAxis);
      if (pair || (centred && centred.id !== direct.id)) return differs;
      centred = direct;
      for (const hit of onAxis.length > 0 ? onAxis : beneath) {
        if (hit.id === direct.id) addStudChain(centredChains, direct.id, hit.chain);
      }
      continue;
    }
    const left = here.filter((c) => c.x < s && c.x >= s - PLATE_REACH_MM);
    const right = here.filter((c) => c.x > s && c.x <= s + PLATE_REACH_MM);
    const pairs = left.flatMap((a) => right.filter((b) => chainsCoexist(model, a.chain, b.chain)).map((b) => [a, b] as const)).sort((p, q) => p[1].x - p[0].x - (q[1].x - q[0].x));
    const nearest = pairs[0];
    if (!nearest && bare) open.push(phase);
    if (!nearest || others.some((o) => stands(o.chain) && o.span[1] > nearest[0].x && o.span[0] < nearest[1].x)) continue;
    if (centred) return differs;
    const group = nearest[0].chain.group || nearest[1].chain.group;
    if (pairs.some((p) => p.some((c) => c.chain.group && group && c.chain.group !== group))) return differs;
    // Tied stations give no basis for picking one stud by insertion order.
    // Reaching the same two studs through two plates is still one pair.
    const span = nearest[1].x - nearest[0].x;
    const rivals = pairs.filter(([a, b]) => sameStation(b.x - a.x, span));
    const tied = ([0, 1] as const).map((side) => rivals.map((p) => p[side])).filter((c) => c.some((x) => x.id !== c[0]?.id)).flat();
    if (tied.length > 0) return ambiguous(tied);
    if (pair && (pair[0].id !== nearest[0].id || pair[1].id !== nearest[1].id)) return differs;
    pair = nearest;
    for (const [ra, rb] of rivals) {
      const pairChain = mergeChains(model, ra.chain, rb.chain);
      if (pairChain) {
        addStudChain(pairChains, ra.id, pairChain);
        addStudChain(pairChains, rb.id, pairChain);
      }
    }
  }
  if (centred) return { columns: [{ id: centred.id, share: 1 }], chains: centredChains, open };
  if (!pair) return { columns: null, open };
  const [a, b] = pair;
  const share = (s - a.x) / (b.x - a.x);
  return {
    columns: [{ id: a.id, share: 1 - share }, { id: b.id, share }],
    chains: pairChains,
    open,
  };
}
