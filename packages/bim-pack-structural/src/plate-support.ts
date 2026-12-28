import { clipPolygonToConvex, convexHullCcw, signedPolygonArea, type Vec2 } from "@permitzip/bim-kernel";
import type { BimElement, ModelState } from "@permitzip/bim-kernel/types";
import { growAabb, type BodyRecord, type Convex, type RuleContext } from "@permitzip/bim-pack/runtime";
import { memberMaterial } from "./member-material";
import { chainsCoexist, CONTACT_MM, extendChain, momentsOf, NEAR_MISS_MM, PLATE_REACH_MM, PLATE_THICKEST_MM, type Moment, type SupportChain } from "./support-chain";

/**
 * What carries a wall plate where a beam end rests on it: the stud under the end, or the supports on both sides of it.
 * Position only. Whether the plate can span between them isn't checked.
 */

/** A beam or wall further than this under a plate (a header below cripple studs) isn't what the plate was meant to rest on, mm. */
const OTHER_NEAR_MISS_MM = 50;
/** Studs further apart than this, centre to centre, get a note, mm: 16 in. and what rounding adds. Not a code limit. */
export const WIDE_SPACING_MM = 16 * 25.4 + CONTACT_MM;
const OVERLAP_MM = 1;

export type PlateSupport = {
  /** The phase this is the answer for, when it is worse than the answer over the end's whole life. */
  readonly phase?: string;
} & (
  /** Something touches the plate right under the end. */
  | { readonly kind: "under" }
  /** The first thing under the end stops short of the plate. */
  | { readonly kind: "gap"; readonly plateId: string; readonly belowId: string; readonly gapMm: number }
  /** Carried on both sides of the end, this far apart, through this many plates. */
  | { readonly kind: "between"; readonly spacingMm: number; readonly plates: number }
  /** Both sides have candidates but no pair stands together in one structure. */
  | { readonly kind: "incompatible"; readonly left: string; readonly right: string }
  /** Nothing carries it on one side, or on either (`carriedBy` null). */
  | { readonly kind: "loose"; readonly carriedBy: string | null }
  /** The plate doesn't stand in this phase, and nothing else holds the end then. */
  | { readonly kind: "absent" }
  /** It rests on a structural part, which never counts as a support, or its body can't be read. */
  | { readonly kind: "unknown" }
);

export interface PlateBody {
  readonly id: string;
  readonly body: BodyRecord;
  readonly bottomMm: number;
  readonly along: Vec2;
}

const range = (pieces: readonly Convex[], of: (p: { readonly x: number; readonly y: number; readonly z: number }) => number): readonly [number, number] => {
  let lo = Infinity, hi = -Infinity;
  for (const piece of pieces) for (const p of piece.points) {
    const v = of(p);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return [lo, hi];
};
const overlaps = (a: readonly [number, number], b: readonly [number, number], byMm = OVERLAP_MM) => Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > byMm;

/** A level wood plate laid flat, or one that states no material; null for any other member. */
export function plateOf(model: Pick<ModelState, "elements">, el: BimElement | undefined, body: BodyRecord | undefined): PlateBody | null {
  if (el?.kind !== "beam" || !body) return null;
  const length = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
  if (!(length > 0)) return null;
  const { material, family } = memberMaterial(model, el);
  if (family !== "timber" && material !== "unstated") return null;
  const along = { x: (el.end.x - el.start.x) / length, y: (el.end.y - el.start.y) / length };
  const pieces = body.pieces();
  const [bottomMm, topMm] = range(pieces, (p) => p.z);
  const [left, right] = range(pieces, (p) => p.y * along.x - p.x * along.y);
  // A sloped plate is as tall as its rise, so it isn't read here.
  return topMm - bottomMm <= PLATE_THICKEST_MM && topMm - bottomMm < right - left ? { id: el.id, body, bottomMm, along } : null;
}

interface Below {
  readonly chain: SupportChain;
  readonly id: string;
  readonly kind: BimElement["kind"];
  readonly topMm: number;
  readonly centre: number;
  /** Where its footprint bears along the plate. */
  readonly at: readonly [number, number];
}

interface Layer {
  readonly chain: SupportChain;
  readonly plateId: string;
  readonly bottomMm: number;
  readonly at: readonly [number, number];
  readonly below: readonly Below[];
}

/** One plate and those it rests on: each layer with what is under it, and all that carries them from below. */
interface Stack {
  readonly layers: readonly Layer[];
  readonly carriers: readonly Below[];
  readonly unknown: boolean;
  /** Every chain in it, for the phases they stand in: which of those count is the beam's to say. */
  readonly chains: readonly SupportChain[];
}

function readStack(ctx: RuleContext, top: PlateBody, root: SupportChain): Stack {
  const { along } = top;
  const station = (p: Vec2) => p.x * along.x + p.y * along.y;
  const offset = (p: Vec2) => p.y * along.x - p.x * along.y;
  const layers: Layer[] = [];
  const carriers: Below[] = [];
  let unknown = false;
  const seen = new Set<string>();
  const read = (plate: PlateBody, chain: SupportChain): void => {
    const key = `${plate.id}|${chain.key}`;
    if (seen.has(key)) return;
    seen.add(key);
    const pieces = plate.body.pieces();
    const width = range(pieces, offset);
    const faces = pieces.map((piece) => convexHullCcw(piece.points));
    const below: Below[] = [];
    for (const near of ctx.obstaclesNear(growAabb(plate.body.box, NEAR_MISS_MM))) {
      const el = near.elementId ? ctx.model.elements[near.elementId] : undefined;
      if (!el || el.id === plate.id || (near.layer !== null && plate.body.layer !== null && near.layer !== plate.body.layer)) continue;
      // Each piece by itself: a stepped wall is only as high as it is there.
      for (const piece of near.pieces()) {
        const [bottomMm, topMm] = range([piece], (p) => p.z);
        const at = range([piece], station);
        if (bottomMm >= plate.bottomMm - OVERLAP_MM || topMm < plate.bottomMm - NEAR_MISS_MM || !overlaps(range([piece], offset), width)) continue;
        // A beam that comes up past the underside lies on the plate or beside it: a rafter sloping down into the room.
        if (el.kind === "beam" && topMm > plate.bottomMm + CONTACT_MM) continue;
        // A nearby stud can line up across the plate yet stand completely past
        // its end. Only the actual shared footprint can carry the plate.
        const footprint = convexHullCcw(piece.points);
        let lo = Infinity, hi = -Infinity;
        for (const face of faces) {
          const contact = clipPolygonToConvex(footprint, face);
          if (Math.abs(signedPolygonArea(contact)) <= OVERLAP_MM * OVERLAP_MM) continue;
          for (const p of contact) {
            const alongMm = station(p);
            lo = Math.min(lo, alongMm);
            hi = Math.max(hi, alongMm);
          }
        }
        if (hi - lo <= OVERLAP_MM) continue;
        const touches = topMm >= plate.bottomMm - CONTACT_MM;
        if (el.kind !== "beam" && el.kind !== "column" && el.kind !== "wall" && el.kind !== "slab") {
          if (touches && near.kind === "structure") unknown = true;
          continue;
        }
        const next = extendChain(ctx.model, el.id, chain);
        if (!next) continue;
        const item: Below = { chain: next, id: el.id, kind: el.kind, topMm, at: [lo, hi], centre: (at[0] + at[1]) / 2 };
        below.push(item);
        if (!touches) continue;
        const lower = plateOf(ctx.model, el, near);
        if (lower && Math.abs(lower.along.x * along.y - lower.along.y * along.x) < 0.02) read(lower, next);
        else carriers.push(item);
      }
    }
    layers.push({ chain, plateId: plate.id, bottomMm: plate.bottomMm, at: range(pieces, station), below });
  };
  read(top, root);
  return { layers, carriers, unknown, chains: layers.flatMap((l) => [l, ...l.below]).map((x) => x.chain) };
}

/** Answers that leave the end open, the one to say first where phases differ. */
const OPEN = ["gap", "loose", "incompatible", "absent"] as const;
const isOpen = (s: PlateSupport) => OPEN.some((kind) => kind === s.kind);
const isCarried = (s: PlateSupport) => s.kind === "under" || s.kind === "between";

/** A beam end as it meets what is under it. */
export interface PlatedEnd {
  readonly beamId: string;
  readonly at: Vec2;
  /** The beam's way from its start, a unit vector, and its width. */
  readonly run: Vec2;
  readonly widthMm: number;
  /** A stud beside the end that takes it while it stands: through a plate, or `direct` where it meets the beam itself. */
  readonly beside?: { readonly id: string; readonly direct: boolean; readonly lasts: boolean };
  /** What else the end meets, for the phases `plate` leaves open: other plates, and beams that hold it while they stand. */
  readonly others: () => { readonly plates: readonly PlateBody[]; readonly beams: readonly string[] };
}

/**
 * What carries `plate` where a beam end rests on it, and which plate the answer is for. A stud or a pair that carries it
 * in one phase says nothing of the next, so each phase the beam stands in is read as well, those without the plate too.
 * One that leaves the end open is the answer, with its name, unless another plate or beam holds the end then.
 */
export function plateSupportAt(ctx: RuleContext, end: PlatedEnd, plate: PlateBody): { readonly id: string; readonly support: PlateSupport } {
  const { model } = ctx;
  const beam = extendChain(model, end.beamId);
  const stacks = ctx.once("struct.plate_stacks", () => new Map<string, Stack>());
  const read = (p: PlateBody) => {
    const across = Math.abs(end.run.x * p.along.y - end.run.y * p.along.x);
    const root = beam && extendChain(model, p.id, beam);
    // A beam lying along the plate rests on more than its end.
    if (!root || across < 0.5) return null;
    const key = `${p.id}|${root.key}`;
    let stack = stacks.get(key);
    if (!stack) stacks.set(key, (stack = readStack(ctx, p, root)));
    const own = range(p.body.pieces(), (q) => q.x * p.along.x + q.y * p.along.y);
    const mid = Math.min(own[1], Math.max(own[0], end.at.x * p.along.x + end.at.y * p.along.y));
    const band = [mid - (end.widthMm * across) / 2, mid + (end.widthMm * across) / 2] as const;
    const from = stack;
    return { id: p.id, root, stack, now: (stands: Moment["stands"]) => supportIn(ctx, from, band, stands) };
  };
  const first = read(plate);
  if (!beam || !first) return { id: plate.id, support: { kind: "unknown" } };
  const whole = { id: plate.id, support: first.now(() => true) };
  if (whole.support.kind === "gap" || whole.support.kind === "unknown") return whole;

  const { beside } = end;
  const chainsBeside = (among: readonly (typeof first)[]): readonly SupportChain[] => {
    if (!beside) return [];
    const through = among.flatMap((p) => p.stack.carriers.filter((c) => c.id === beside.id).map((c) => c.chain));
    const own = through.length > 0 ? null : extendChain(model, beside.id, beside.direct ? beam : first.root);
    return own ? [own] : through;
  };
  /** The worst answer of the phases that leave the end open, null when none does. */
  const openIn = (plates: readonly (typeof first)[], beams: readonly SupportChain[]) => {
    const holding = [...beams, ...chainsBeside(plates)];
    const open = momentsOf(model, beam, [...plates.flatMap((p) => [p.root, ...p.stack.chains]), ...holding]).flatMap(({ phase, stands }) => {
      if (phase === null || holding.some(stands)) return [];
      const here = plates.filter((p) => stands(p.root)).map((p) => ({ id: p.id, support: { ...p.now(stands), phase } }));
      if (here.length === 0) return [{ id: plate.id, support: { kind: "absent" as const, phase } }];
      const short = here[0]?.id === plate.id && here[0].support.kind === "gap";
      return short || here.every((p) => isOpen(p.support)) ? here : [];
    });
    return OPEN.flatMap((kind) => open.filter((o) => o.support.kind === kind))[0] ?? null;
  };

  // A stud beside the end carries it whatever the plate does elsewhere, for as long as it and what is between stand.
  if (!isCarried(whole.support) && !beside?.lasts) {
    const plates = end.others().plates.flatMap((p) => read(p) ?? []);
    const carried = plates.map((p) => ({ id: p.id, support: p.now(() => true) })).find((p) => isCarried(p.support));
    return carried ? openIn([first, ...plates], []) ?? carried : whole;
  }
  if (!openIn([first], [])) return whole;
  const { plates, beams } = end.others();
  return openIn([first, ...plates.flatMap((p) => read(p) ?? [])], beams.flatMap((id) => extendChain(model, id, beam) ?? [])) ?? whole;
}

/** What carries the plate across `band`, counting only what `stands`. */
function supportIn(ctx: RuleContext, stack: Stack, band: readonly [number, number], stands: Moment["stands"]): PlateSupport {
  const carriers = stack.carriers.filter((c) => stands(c.chain));
  if (carriers.some((c) => overlaps(c.at, band, 0))) return { kind: "under" };
  if (stack.unknown) return { kind: "unknown" };

  let gap: Extract<PlateSupport, { kind: "gap" }> | null = null;
  let plates = 0;
  for (const layer of stack.layers) {
    if (!stands(layer.chain) || !overlaps(layer.at, band)) continue;
    plates++;
    const under = layer.below.filter((b) => stands(b.chain) && overlaps(b.at, band)).sort((a, b) => b.topMm - a.topMm)[0];
    const gapMm = under ? layer.bottomMm - under.topMm : 0;
    if (!under || gapMm <= CONTACT_MM || gapMm > (under.kind === "column" ? NEAR_MISS_MM : OTHER_NEAR_MISS_MM)) continue;
    if (!gap || gapMm < gap.gapMm) gap = { kind: "gap", plateId: layer.plateId, belowId: under.id, gapMm };
  }
  if (gap) return gap;

  // Keep the nearest bearing per distinct chain on each side. A closer
  // stud in a different phase or structure must not mask a viable pair.
  const left = new Map<string, Below>();
  const right = new Map<string, Below>();
  for (const c of carriers) {
    const key = c.chain.key;
    if (c.at[1] <= band[0] && c.at[1] > band[0] - PLATE_REACH_MM && c.at[1] > (left.get(key)?.at[1] ?? -Infinity)) left.set(key, c);
    if (c.at[0] >= band[1] && c.at[0] < band[1] + PLATE_REACH_MM && c.at[0] < (right.get(key)?.at[0] ?? Infinity)) right.set(key, c);
  }
  const nearestLeft = [...left.values()].sort((a, b) => b.at[1] - a.at[1]);
  const nearestRight = [...right.values()].sort((a, b) => a.at[0] - b.at[0]);
  let span = Infinity;
  let spacingMm = 0;
  for (const a of nearestLeft) for (const b of nearestRight) {
    const distance = b.at[0] - a.at[1];
    if (distance >= span) break;
    if (!chainsCoexist(ctx.model, a.chain, b.chain)) continue;
    span = distance;
    // A long wall or header has its near edge as its place, a stud its middle.
    spacingMm = (b.kind === "column" ? b.centre : b.at[0]) - (a.kind === "column" ? a.centre : a.at[1]);
    break;
  }
  if (Number.isFinite(span)) return { kind: "between", plates, spacingMm };
  const a = nearestLeft[0], b = nearestRight[0];
  if (a && b) return { kind: "incompatible", left: a.id, right: b.id };
  return { kind: "loose", carriedBy: (a ?? b)?.id ?? null };
}
