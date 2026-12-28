// SPDX-License-Identifier: Apache-2.0
import { beamTopZ, clipPolygonToConvex, elementsOfKind, lengthText, levelOf, signedPolygonArea, slabTop, surfaceFaceRow, wallBodyProfile, type BimElement, type Command, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { cfsDeckIndex } from "../cfs/cfs-deck-settings";
import { cfsDeckOf } from "../cfs/cfs-deck-from-model";
import { FLOOR_ZONE_MM } from "../gravity-transfer/transfer-from-model";
import { BEARING_TOLERANCE_MM, beamSectionBox, floorFramingOf, type FloorFramingRead } from "../wood-floor/floor-framing-from-model";
import { FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, FLOOR_KEYS, floorSetsByFloor, floorSettingValues, sawnStock, type FloorGirderSetting } from "../wood-floor/floor-framing-settings";
import { framingSetsByWall, otherWallMaterial } from "../wall-material";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { FRAMING_KEYS, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS } from "../wood-framing/wall-framing-settings";
import { roofFramingOf, type RoofFramingRead } from "../wood-roof/roof-framing-from-model";
import { isConvex } from "../wood-roof/roof-framing-members";
import { ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, roofSetsByRoof, roofSettingValues, type RoofRidgePosts } from "../wood-roof/roof-framing-settings";

/**
 * Wood framing proposed for a whole house: a pure function that changes nothing.
 *
 * The engineer states the stock (sizes, spacing, how far a joist may span, how far apart posts may stand). This reads
 * the model for what the framing could bear on, tries the arrangements it finds with the same readers that draw and
 * check the framing, and keeps the first that is complete:
 *
 * - A floor's joists run along whichever of its edge directions needs the fewest supports inside the floor. An interior
 *   wall or beam is used only where the stated span needs it, and a girder only where walls and beams are not enough.
 * - Roofs whose planes cross are framed together, with valley rafters or built over one another.
 * - A wall is bearing when proposed or existing framing stands on it. A wall nothing is found to stand on is left
 *   unclassified unless the engineer says how to take such walls: not finding a load is no proof that there is none.
 *
 * What is framed already is reported and never touched, so the same proposal can be run and applied again. Nothing is
 * sized: a span limit is the engineer's own number, and every reason is given so it can be argued with.
 */

type Component = Extract<BimElement, { kind: "component" }>;
type Elements = Readonly<Record<string, BimElement>>;

export interface HouseFloorStock {
  readonly joistSize: string;
  readonly spacingMm: number;
  /** The longest joist span to accept, as the engineer states it. */
  readonly maxSpanMm: number;
  readonly rimSize?: string;
  readonly headerPlies?: number;
  readonly trimmerPlies?: number;
  /** Used where walls and beams leave a joist too long. postBaseMm: how far the posts' feet are below the top of the joists. */
  readonly girder?: { readonly size: string; readonly postSize: string; readonly maxPostSpacingMm: number; readonly postBaseMm: number };
}
export interface HouseRoofStock {
  readonly rafterSize: string;
  readonly spacingMm: number;
  readonly ridge: "board" | "beam";
  readonly ridgeSize: string;
  /** A ridge beam's posts. baseZMm: the world height of their feet; the roof's own level when absent. */
  readonly ridgePosts?: { readonly size: string; readonly maxSpacingMm: number; readonly baseZMm?: number };
  readonly hipSize?: string;
  /** The valley rafter where roofs cross. */
  readonly valleySize?: string;
  /** The plate laid along the valleys where one roof is built over the other. */
  readonly valleyPlateSize?: string;
  readonly headerPlies?: number;
  readonly trimmerPlies?: number;
  readonly rafterTies?: { readonly size: string; readonly abovePlateMm: number; readonly every?: number };
  readonly collarTies?: { readonly size: string; readonly belowRidgeMm: number; readonly every?: number };
}
export interface HouseWallStock {
  readonly studSize: string;
  readonly spacingMm: number;
  readonly topPlates?: 1 | 2;
  readonly headerSize?: string;
  readonly jacksPerSide?: number;
  readonly kingsPerSide?: number;
  /** Walls the engineer says are bearing, whatever is found on them. */
  readonly bearing?: readonly string[];
  /** How the engineer classifies the walls nothing is found to stand on. Left for them to say when absent. */
  readonly others?: "bearing" | "non_bearing";
}
export interface HouseFramingSpec {
  readonly floors?: HouseFloorStock;
  readonly roofs?: HouseRoofStock;
  readonly walls?: HouseWallStock;
  /** Only these floors, roofs and walls. Everything on the levels in `levels` when absent. */
  readonly only?: readonly string[];
  readonly except?: readonly string[];
  readonly levels?: readonly string[];
}

/**
 * frame: a complete arrangement was found, ready to apply. keep: framed already, and left alone. manual: nothing tried
 * is complete, with the closest attempt and what it lacks. leave: not wood framing, or nothing to frame it with.
 */
export type HouseFramingAction = "frame" | "keep" | "manual" | "leave";

export interface HouseFramingItem {
  /** "floor:<id>", "roof:<main id>" or "wall:<id>": the same on every run. */
  readonly key: string;
  readonly kind: "floor" | "roof" | "wall";
  /** The floor or wall, or the main roof and the roofs framed with it. */
  readonly elementIds: readonly string[];
  readonly action: HouseFramingAction;
  /** The set that frames it already. */
  readonly framingId: string | null;
  readonly because: readonly string[];
  /** What the framing's own reader says is wrong or needs a look. */
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string }[];
  /** What the framing would bear on. */
  readonly supports: readonly string[];
  readonly members: number;
  /** The settings to store, for `houseFramingCommands`. Null when there is nothing to store. */
  readonly values: Readonly<Record<string, string | number>> | null;
}

const TRIAL = "house-framing-trial";
/** A support this close to a floor's edge is under the edge, not inside the floor. */
const EDGE_REACH_MM = 300;
const MAX_INTERIOR = 24;

const levelMm = (elements: Elements, el: BimElement): number => levelOf(elements, el)?.elevationMm ?? 0;
const levelIdOf = (elements: Elements, el: BimElement): string | null => levelOf(elements, el)?.id ?? null;
const nameOf = (el: BimElement | undefined, id: string): string => {
  const { mark, name } = { ...(el as { readonly mark?: unknown; readonly name?: unknown } | undefined) };
  return [mark, name].find((x): x is string => typeof x === "string" && x.length > 0) ?? id;
};
const drop = (values: Record<string, string | number | null>): Record<string, string | number> => Object.fromEntries(Object.entries(values).filter((e): e is [string, string | number] => e[1] !== null));

function nonWood(el: BimElement): string | null {
  const v = (el as { readonly values?: Readonly<Record<string, unknown>> }).values ?? {};
  const classId = (el as { readonly classId?: string }).classId ?? "";
  if (/^struct\.(wall|stem_wall|foundation)/.test(classId) || /curtain/.test(classId)) return "it is not a wood wall by its class";
  const material = v["material.id"];
  return typeof material === "string" && /concrete|masonry|cmu|brick|block|stone|steel/i.test(material) ? `its material is ${material}` : null;
}

type Read = FloorFramingRead | RoofFramingRead;
const findingsOf = (read: { readonly findings: Read["findings"] }): HouseFramingItem["findings"] => read.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message }));

/** The model elements this framing's members bear on. */
function bearersOf(elements: Elements, members: readonly { readonly bearsOn?: readonly [string, string]; readonly between?: readonly unknown[] }[]): string[] {
  const out = new Set<string>();
  const add = (x: unknown): void => {
    const id = typeof x === "string" ? x : typeof x === "object" && x !== null && "on" in x ? (x as { on: unknown }).on : null;
    if (typeof id === "string" && elements[id]) out.add(id);
  };
  for (const m of members) for (const x of [...(m.bearsOn ?? []), ...(m.between ?? [])]) add(x);
  return [...out].sort();
}

function trialElement(elements: Elements, of: BimElement, category: string, classId: string, values: Record<string, string | number>, rotationDeg = 0): BimElement {
  const level = levelOf(elements, of);
  const position = { x: 0, y: 0 };
  const el: Component = {
    id: TRIAL as Component["id"], version: of.version, authoredRev: of.authoredRev, kind: "component", category, classId, typeName: "", position, size: { x: 1, y: 1 }, rotationDeg, values,
    ...(level ? { placement: { kind: "point", levelId: level.id, position, rotationDeg, offsetMm: 0 } } : {}),
  };
  return el;
}

// ---------------------------------------------------------------- floors

interface Segment { readonly id: string; readonly a: Vec2; readonly b: Vec2; readonly interior: boolean; readonly lengthMm: number }

const distToSegment = (p: Vec2, a: Vec2, b: Vec2): number => {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
  return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
};
const insideRing = (p: Vec2, ring: readonly Vec2[]): boolean => {
  let on = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i] as Vec2, ring[j] as Vec2];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) on = !on;
  }
  return on;
};

/** Walls and beams under a ring whose top is at a height, split into those under its edge and those inside. */
function supportsUnder(elements: Elements, ring: readonly Vec2[], undersideMm: number, topMm: number): Segment[] {
  const edgeOff = (p: Vec2) => Math.min(...ring.map((a, i) => distToSegment(p, a, ring[(i + 1) % ring.length] as Vec2)));
  const out: Segment[] = [];
  for (const el of [...elementsOfKind(elements, "wall"), ...elementsOfKind(elements, "beam")]) {
    if (el.kind !== "wall" && el.kind !== "beam") continue;
    const mids = [0.02, 0.25, 0.5, 0.75, 0.98].map((k) => ({ x: el.start.x + k * (el.end.x - el.start.x), y: el.start.y + k * (el.end.y - el.start.y) }));
    if (!mids.some((p) => insideRing(p, ring) || edgeOff(p) < EDGE_REACH_MM)) continue;
    if (el.kind === "wall") {
      const tops = wallBodyProfile(el)?.map((p) => p.topMm) ?? [el.height];
      if (!tops.every((t) => Math.abs(levelMm(elements, el) + t - undersideMm) <= BEARING_TOLERANCE_MM)) continue;
    } else {
      const box = beamSectionBox(el);
      if (!box) continue;
      const z = beamTopZ(el, levelMm(elements, el), box.depth);
      if (![undersideMm, topMm].some((t) => Math.abs(z.start - t) <= BEARING_TOLERANCE_MM && Math.abs(z.end - t) <= BEARING_TOLERANCE_MM)) continue;
    }
    out.push({ id: el.id, a: el.start, b: el.end, interior: !mids.slice(1, 4).every((p) => edgeOff(p) < EDGE_REACH_MM), lengthMm: Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

interface FloorTry { readonly deg: number; readonly supports: readonly Segment[]; readonly girders: readonly FloorGirderSetting[]; readonly read: FloorFramingRead; readonly spanMm: number; readonly values: Record<string, string | number> }

function floorItem(elements: Elements, slab: Extract<BimElement, { kind: "slab" }>, stock: HouseFloorStock, units: UnitSystem | undefined): HouseFramingItem {
  const say = (mm: number) => lengthText(mm, units);
  const base = { key: `floor:${slab.id}`, kind: "floor" as const, elementIds: [slab.id], framingId: null };
  const none = (because: string): HouseFramingItem => ({ ...base, action: "leave", because: [because], findings: [], supports: [], members: 0, values: null });
  const joist = sawnStock(stock.joistSize);
  if (!joist) return { ...none(`Joist size "${stock.joistSize}" is not a sawn size this framing reads.`), action: "manual" };
  const wrong = nonWood(slab);
  if (wrong) return none(`Left alone: ${wrong}.`);
  const joistTop = levelMm(elements, slab) + slabTop(slab).topMm - slab.thickness;
  const found = supportsUnder(elements, slab.outline, joistTop - joist.depthMm, joistTop);
  if (!found.length) return none(`No wall or beam has its top at the underside of ${stock.joistSize} joists here (or flush with their top), so there is nothing for joists to bear on. A slab on grade needs none.`);

  const attempt = (deg: number, supports: readonly Segment[], girders: readonly FloorGirderSetting[]): FloorTry | null => {
    const encoded = floorSettingValues({
      floorId: slab.id, joistSize: stock.joistSize, rimSize: stock.rimSize ?? null, spacingMm: stock.spacingMm, directionDeg: deg, supports: supports.map((x) => x.id), girders,
      headerPlies: stock.headerPlies ?? null, trimmerPlies: stock.trimmerPlies ?? null,
    });
    if ("refused" in encoded) return null;
    const values = drop(encoded.values);
    const el = trialElement(elements, slab, FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, values, deg);
    const read = floorFramingOf({ ...elements, [TRIAL]: el }, el, units);
    if (!read) return null;
    const spans = read.members.filter((m) => m.role === "joist" || m.role === "tail_joist" || m.role === "trimmer").map((m) => m.spanMm ?? 0);
    return { deg, supports, girders, read, spanMm: spans.length ? Math.max(...spans) : Infinity, values };
  };
  const good = (t: FloorTry | null): boolean => !!t && t.read.complete && t.spanMm <= stock.maxSpanMm + 1;

  // One try per direction the floor's edges run, longest edges first.
  const edges = slab.outline.map((a, i) => { const b = slab.outline[(i + 1) % slab.outline.length] as Vec2; return { l: Math.hypot(b.x - a.x, b.y - a.y), deg: ((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 360) % 180 }; }).filter((e) => e.l > 1).sort((a, b) => b.l - a.l);
  const degs: number[] = [];
  for (const e of edges) if (!degs.some((d) => Math.min(Math.abs(d - e.deg), 180 - Math.abs(d - e.deg)) < 0.5)) degs.push(Math.round(e.deg * 1000) / 1000);
  const edge = found.filter((x) => !x.interior);
  const inner = found.filter((x) => x.interior).sort((a, b) => b.lengthMm - a.lengthMm).slice(0, MAX_INTERIOR);
  const tries: FloorTry[] = [];
  for (const deg of degs.slice(0, 4)) {
    let best = attempt(deg, edge, []);
    if (!good(best) && inner.length) {
      const all = attempt(deg, [...edge, ...inner], []);
      if (all && good(all)) {
        // Every interior support, less each one the floor stands without: shortest first.
        let kept = [...inner];
        let now = all;
        for (const x of [...inner].reverse()) {
          const next = attempt(deg, [...edge, ...kept.filter((k) => k !== x)], []);
          if (next && good(next)) { kept = kept.filter((k) => k !== x); now = next; }
        }
        best = now;
      } else if (all && (!best || (all.read.complete && !best.read.complete) || (all.read.complete === best.read.complete && all.spanMm < best.spanMm))) best = all;
    }
    if (best && !good(best) && stock.girder) best = withGirders(best) ?? best;
    if (best) tries.push(best);
  }

  /** Girders across the joists, evenly between the supports that leave them too long. */
  function withGirders(from: FloorTry): FloorTry | null {
    const g = stock.girder as NonNullable<HouseFloorStock["girder"]>;
    const rad = (from.deg * Math.PI) / 180;
    const [d, n] = [{ x: Math.cos(rad), y: Math.sin(rad) }, { x: -Math.sin(rad), y: Math.cos(rad) }];
    const us = slab.outline.map((p) => p.x * d.x + p.y * d.y);
    const vs = slab.outline.map((p) => p.x * n.x + p.y * n.y);
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    // Where the joists are carried now, along their own length.
    const lines = from.supports.filter((x) => Math.abs((x.b.x - x.a.x) * d.x + (x.b.y - x.a.y) * d.y) < 0.1 * x.lengthMm).map((x) => x.a.x * d.x + x.a.y * d.y);
    const at = [...new Set([u0, ...lines, u1].map((u) => Math.min(u1, Math.max(u0, u))))].sort((a, b) => a - b);
    const stations: number[] = [];
    for (let i = 0; i + 1 < at.length; i++) {
      const gap = (at[i + 1] as number) - (at[i] as number);
      const parts = Math.ceil(gap / stock.maxSpanMm);
      for (let k = 1; k < parts; k++) stations.push((at[i] as number) + (gap * k) / parts);
    }
    if (!stations.length || stations.length > 6) return null;
    const len = v1 - v0;
    const posts = (ends: number): number[] => {
      const bays = Math.max(1, Math.ceil((len - 2 * ends) / g.maxPostSpacingMm));
      const mids = Array.from({ length: bays - 1 }, (_, i) => ends + ((len - 2 * ends) * (i + 1)) / bays);
      return ends > 0 ? [ends, ...mids, len - ends] : mids;
    };
    const postHalf = (sawnStock(g.postSize)?.widthMm ?? 90) / 2;
    let last: FloorTry | null = null;
    // Ends on the walls it runs into; failing that, on posts of its own.
    for (const ends of [0, postHalf]) {
      last = attempt(from.deg, from.supports, stations.map((u, i) => ({ id: `G${i + 1}`, x: u * d.x + v0 * n.x, y: u * d.y + v0 * n.y, size: g.size, postsMm: posts(ends), postSize: g.postSize, postBaseMm: -Math.abs(g.postBaseMm) })));
      if (good(last)) return last;
    }
    return last?.read.complete ? last : null;
  }

  const rank = (t: FloorTry): number[] => [good(t) ? 0 : 1, t.read.complete ? 0 : 1, t.girders.length, t.supports.filter((x) => x.interior).length, t.spanMm];
  const cmp = (a: FloorTry, b: FloorTry): number => { const [x, y] = [rank(a), rank(b)]; for (let i = 0; i < x.length; i++) { const k = (x[i] as number) - (y[i] as number); if (Math.abs(k) > 1e-6) return k; } return 0; };
  const best = [...tries].sort(cmp)[0];
  if (!best) return { ...none("No joist direction could be tried on this floor."), action: "manual" };
  const used = bearersOf(elements, best.read.members);
  const words = (t: FloorTry): string => {
    if (!t.read.complete) return "some framing has nothing to bear on";
    const inside = t.supports.filter((x) => x.interior).length;
    return `the longest joist spans ${say(t.spanMm)}${inside ? ` with ${inside} support${inside > 1 ? "s" : ""} inside the floor` : ""}${t.girders.length ? ` and ${t.girders.length} girder${t.girders.length > 1 ? "s" : ""}` : ""}`;
  };
  const because = [`Joists run at ${best.deg}°: ${words(best)}; the limit stated is ${say(stock.maxSpanMm)}.`];
  for (const t of tries) if (t !== best) because.push(`At ${t.deg}°, ${words(t)}.`);
  for (const x of best.supports) if (x.interior && used.includes(x.id)) because.push(`${nameOf(elements[x.id], x.id)} inside the floor is taken as bearing: without it a joist is longer than the limit or has no bearing.`);
  const spare = inner.filter((x) => !best.supports.includes(x));
  if (spare.length) because.push(`${spare.length} more wall${spare.length > 1 ? "s" : ""} or beam${spare.length > 1 ? "s" : ""} inside the floor reach${spare.length > 1 ? "" : "es"} the joists and carr${spare.length > 1 ? "y" : "ies"} none here: ${spare.map((x) => nameOf(elements[x.id], x.id)).join(", ")}.`);
  if (best.girders.length) because.push("Each girder and post is a proposal: check that a post can stand there and has a footing.");
  if (best.read.complete && best.spanMm > stock.maxSpanMm + 1) because.push(stock.girder ? "The girders tried do not bring the span under the limit." : "No girder is stated, so the span stays over the limit.");
  return { ...base, action: good(best) ? "frame" : "manual", because, findings: findingsOf(best.read), supports: used, members: best.read.members.length, values: best.values };
}

// ---------------------------------------------------------------- roofs

interface RoofShape { readonly el: BimElement; readonly ring: readonly Vec2[]; readonly topMm: number; readonly at: (p: Vec2) => number | null }

function roofShape(elements: Elements, el: BimElement): RoofShape | null {
  const row = surfaceFaceRow(el.kind);
  if (row?.role !== "roof") return null;
  const ring = row.footprint(el, elements);
  if (!ring || ring.length < 3) return null;
  const at = (p: Vec2) => row.faceAt(el, elements, p)?.underside ?? null;
  const mid = { x: ring.reduce((s, p) => s + p.x, 0) / ring.length, y: ring.reduce((s, p) => s + p.y, 0) / ring.length };
  const corners = [...(row.planarFacets?.(el, elements) ?? [ring]).flat(), mid].map((p) => at({ x: p.x + (mid.x - p.x) * 0.001, y: p.y + (mid.y - p.y) * 0.001 })).filter((z): z is number => z !== null);
  return { el, ring, topMm: corners.length ? Math.max(...corners) : 0, at };
}

/** Two roofs cross when they overlap in plan and neither is clear of the other over the whole overlap. */
function roofsCross(a: RoofShape, b: RoofShape): boolean {
  if (!isConvex(b.ring) || !isConvex(a.ring)) return false;
  const over = clipPolygonToConvex(a.ring, signedPolygonArea(b.ring) < 0 ? [...b.ring].reverse() : b.ring);
  if (over.length < 3 || Math.abs(signedPolygonArea(over)) < 0.1e6) return false;
  const mid = { x: over.reduce((s, p) => s + p.x, 0) / over.length, y: over.reduce((s, p) => s + p.y, 0) / over.length };
  const gaps = [...over.map((p) => ({ x: p.x + (mid.x - p.x) * 0.01, y: p.y + (mid.y - p.y) * 0.01 })), ...over.map((p) => ({ x: (p.x + mid.x) / 2, y: (p.y + mid.y) / 2 })), mid]
    .map((p) => { const [x, y] = [a.at(p), b.at(p)]; return x === null || y === null ? null : x - y; }).filter((g): g is number => g !== null);
  return gaps.length > 0 && Math.min(...gaps) <= 1 && Math.max(...gaps) >= -1;
}

interface RoofTry { readonly main: BimElement; readonly joined: readonly string[]; readonly valley: "rafters" | "overbuilt" | null; readonly posts: readonly string[]; readonly read: RoofFramingRead; readonly supports: readonly string[]; readonly values: Record<string, string | number> }

function roofItem(elements: Elements, group: readonly RoofShape[], stock: HouseRoofStock, units: UnitSystem | undefined): HouseFramingItem {
  const say = (mm: number) => lengthText(mm, units);
  const ordered = [...group].sort((a, b) => b.topMm - a.topMm > 1 ? 1 : a.topMm - b.topMm > 1 ? -1 : Math.abs(signedPolygonArea(b.ring)) - Math.abs(signedPolygonArea(a.ring)) || (a.el.id < b.el.id ? -1 : 1));
  const ids = ordered.map((r) => r.el.id);
  const base = { key: `roof:${ids[0]}`, kind: "roof" as const, elementIds: ids, framingId: null };
  const all = group.flatMap((r) => r.ring);
  const box = { x0: Math.min(...all.map((p) => p.x)), x1: Math.max(...all.map((p) => p.x)), y0: Math.min(...all.map((p) => p.y)), y1: Math.max(...all.map((p) => p.y)) };
  const top = Math.max(...group.map((r) => r.topMm));
  const walls = elementsOfKind(elements, "wall").filter((w) => w.kind === "wall"
    && Math.min(w.start.x, w.end.x) <= box.x1 && Math.max(w.start.x, w.end.x) >= box.x0 && Math.min(w.start.y, w.end.y) <= box.y1 && Math.max(w.start.y, w.end.y) >= box.y0
    && levelMm(elements, w) < top) as Extract<BimElement, { kind: "wall" }>[];
  if (!walls.length) return { ...base, action: "leave", because: ["No wall stands under this roof, so there is nothing for rafters to bear on."], findings: [], supports: [], members: 0, values: null };

  const attempt = (main: BimElement, valley: "rafters" | "overbuilt" | null, supports: readonly string[], ridge: "board" | "beam", posts: RoofRidgePosts | null): RoofTry | null => {
    const joined = ids.filter((id) => id !== main.id);
    const encoded = roofSettingValues({
      roofId: main.id, system: "rafters", rafterSize: stock.rafterSize, spacingMm: stock.spacingMm, supports, ridge, ridgeSize: stock.ridgeSize, ridgePosts: posts, hipSize: stock.hipSize ?? null,
      headerPlies: stock.headerPlies ?? null, trimmerPlies: stock.trimmerPlies ?? null, joined, valley, valleySize: (valley === "overbuilt" ? stock.valleyPlateSize : valley ? stock.valleySize : null) ?? null,
      rafterTies: ridge === "board" ? (stock.rafterTies ?? null) : null, collarTies: stock.collarTies ?? null,
    });
    if ("refused" in encoded) return null;
    const values = drop(encoded.values);
    const el = trialElement(elements, main, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, values);
    const read = roofFramingOf({ ...elements, [TRIAL]: el }, el, units);
    return read ? { main, joined, valley, posts: [], read, supports, values } : null;
  };

  /** Posts for each ridge: in the end walls it runs over, under a ridge that hangs on it, and between at the stated spacing. */
  const ridgePosts = (probe: RoofFramingRead, main: BimElement): { readonly posts: RoofRidgePosts; readonly words: string[] } | null => {
    if (!stock.ridgePosts) return null;
    const max = stock.ridgePosts.maxSpacingMm;
    const half = (sawnStock(stock.ridgePosts.size)?.widthMm ?? 140) / 2;
    const ridges = probe.members.filter((m) => m.role === "ridge_board");
    const byRidge: Record<string, number[]> = {};
    const words: string[] = [];
    for (const r of ridges) {
      const key = r.key.replace(/^RG/, "RB");
      const len = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
      const d = { x: (r.b.x - r.a.x) / len, y: (r.b.y - r.a.y) / len };
      const off = (p: Vec2) => ({ s: (p.x - r.a.x) * d.x + (p.y - r.a.y) * d.y, o: (p.x - r.a.x) * -d.y + (p.y - r.a.y) * d.x });
      const cross: number[] = [];
      for (const w of walls) {
        const [p, q] = [off(w.start), off(w.end)];
        if (p.o * q.o > 0 || Math.abs(p.o - q.o) < 0.7 * Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y)) continue;
        const s = p.s + ((q.s - p.s) * p.o) / (p.o - q.o);
        if (s > -1 && s < len + 1) cross.push(Math.min(len - half, Math.max(half, s)));
      }
      cross.sort((a, b) => a - b);
      // Another ridge that runs into this one's side stands on it there.
      const hung: number[] = [];
      let [startHeld, endHeld] = [false, false];
      for (const o of ridges) {
        if (o === r) continue;
        for (const p of [o.a, o.b]) { const at = off(p); if (Math.abs(at.o) < 60 && at.s > 60 && at.s < len - 60) hung.push(at.s); }
        const ol = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
        const od = { x: (o.b.x - o.a.x) / ol, y: (o.b.y - o.a.y) / ol };
        const rel = (p: Vec2) => ({ s: (p.x - o.a.x) * od.x + (p.y - o.a.y) * od.y, o: (p.x - o.a.x) * -od.y + (p.y - o.a.y) * od.x });
        const [pa, pb] = [rel(r.a), rel(r.b)];
        if (Math.abs(pa.o) < 60 && pa.s > 60 && pa.s < ol - 60) startHeld = true;
        if (Math.abs(pb.o) < 60 && pb.s > 60 && pb.s < ol - 60) endHeld = true;
      }
      const need = [...hung];
      const first = cross.find((s) => s < 0.25 * len);
      const last = [...cross].reverse().find((s) => s > 0.75 * len);
      if (!startHeld) need.push(first ?? half);
      if (!endHeld) need.push(last ?? len - half);
      need.sort((a, b) => a - b);
      const at = need.filter((s, i) => i === 0 || s - (need[i - 1] as number) > 2 * half);
      const stops = [...(startHeld ? [0] : []), ...at, ...(endHeld ? [len] : [])];
      const out = [...at];
      for (let i = 0; i + 1 < stops.length; i++) {
        let from = stops[i] as number;
        const to = stops[i + 1] as number;
        while (to - from > max + 1) {
          const bays = Math.ceil((to - from - 1) / max);
          // A wall under the ridge is the natural place; else divide what is left evenly.
          const wall = [...cross].reverse().find((s) => s > from + 2 * half && s <= from + max && Math.ceil((to - s - 1) / max) < bays);
          from = wall ?? from + (to - from) / bays;
          out.push(from);
        }
      }
      byRidge[key] = out.sort((a, b) => a - b);
      const free = byRidge[key].filter((s) => !cross.some((c) => Math.abs(c - s) < 1));
      words.push(`${key}: posts at ${byRidge[key].map(say).join(", ") || "none"} along it${free.length ? `; ${free.length} of them (${free.map(say).join(", ")}) stand${free.length > 1 ? "" : "s"} in no wall and need${free.length > 1 ? "" : "s"} a footing` : ""}.`);
    }
    return { posts: { postsMm: byRidge["RB1"] ?? [], ...(Object.keys(byRidge).length > 1 ? { byRidge: Object.fromEntries(Object.entries(byRidge).filter(([k]) => k !== "RB1")) } : {}), postSize: stock.ridgePosts.size, postBaseZMm: stock.ridgePosts.baseZMm ?? levelMm(elements, main) }, words };
  };

  const tries: RoofTry[] = [];
  const valleys: readonly ("rafters" | "overbuilt" | null)[] = ids.length === 1 ? [null] : [...(stock.valleySize ? ["rafters" as const] : []), ...(stock.valleyPlateSize ? ["overbuilt" as const] : [])];
  if (!valleys.length) return { ...base, action: "manual", because: [`Roofs ${ids.map((id) => nameOf(elements[id], id)).join(" and ")} cross, so they need a valley size (valley rafters) or a valley plate size (one built over the other). Neither is stated.`], findings: [], supports: [], members: 0, values: null };
  outer: for (const valley of valleys) for (const r of ids.length > 1 ? ordered : ordered.slice(0, 1)) {
    // First every wall under it, to see which ones rafters really sit on; then only those.
    const wide = attempt(r.el, valley, walls.map((w) => w.id).slice(0, 16), "board", null);
    if (!wide) continue;
    const used = bearersOf(elements, wide.read.members);
    if (!used.length) { tries.push(wide); continue; }
    const probe = attempt(r.el, valley, used, "board", null);
    if (!probe) continue;
    const posts = stock.ridge === "beam" ? ridgePosts(probe.read, r.el) : null;
    const t = stock.ridge === "beam" ? attempt(r.el, valley, used, "beam", posts?.posts ?? null) : probe;
    if (!t) continue;
    tries.push({ ...t, posts: posts?.words ?? [] });
    if (t.read.complete) break outer;
  }
  const best = tries.find((t) => t.read.complete) ?? [...tries].sort((a, b) => a.read.findings.filter((f) => f.incomplete || f.severity === "error").length - b.read.findings.filter((f) => f.incomplete || f.severity === "error").length || b.read.members.length - a.read.members.length)[0];
  if (!best) return { ...base, action: "manual", because: ["No arrangement could be tried on this roof."], findings: [], supports: [], members: 0, values: null };
  const used = bearersOf(elements, best.read.members);
  const because: string[] = [];
  if (best.joined.length) because.push(`${nameOf(best.main, best.main.id)} and ${best.joined.map((id) => nameOf(elements[id], id)).join(", ")} cross, so they are framed together: ${best.valley === "rafters" ? "valley rafters carry the jacks of both" : "the lower roof is built over the main one on plates along the valleys"}.`);
  if (best.valley === "overbuilt" && stock.valleySize) because.push("Valley rafters were tried first and are not complete here.");
  because.push(used.length ? `Rafters sit on ${used.length} walls: ${used.map((id) => nameOf(elements[id], id)).join(", ")}.` : "No wall's top meets the rafters: check the roof's height against the walls.");
  if (stock.ridge === "beam") because.push(...(best.posts.length ? best.posts : ["A ridge beam needs posts: state their size and the longest spacing."]));
  else because.push("The ridge is a board and carries nothing: the rafters push out on the walls, which ties must hold.");
  return { ...base, key: base.key, elementIds: [best.main.id, ...best.joined], action: best.read.complete ? "frame" : "manual", because, findings: findingsOf(best.read), supports: used, members: best.read.members.length, values: best.values };
}

// ---------------------------------------------------------------- the house

export function proposeHouseFraming(elements: Elements, spec: HouseFramingSpec, units?: UnitSystem): readonly HouseFramingItem[] {
  const only = spec.only ? new Set(spec.only) : null;
  const except = new Set(spec.except ?? []);
  const levels = spec.levels ? new Set(spec.levels) : null;
  const wanted = (el: BimElement): boolean => (!only || only.has(el.id)) && !except.has(el.id) && (!levels || levels.has(levelIdOf(elements, el) ?? ""));
  const items: HouseFramingItem[] = [];
  /** What stands on each wall, from framing kept and proposed, in words. */
  const onWall = new Map<string, string[]>();
  const carry = (id: string, what: string): void => { if (elements[id]?.kind === "wall") (onWall.get(id) ?? onWall.set(id, []).get(id) as string[]).push(what); };
  const keep = (kind: "floor" | "roof" | "wall", ids: readonly string[], set: BimElement, read: { readonly findings: Read["findings"]; readonly complete: boolean; readonly members: readonly object[] } | null, supports: readonly string[]): HouseFramingItem => ({
    key: `${kind}:${ids[0]}`, kind, elementIds: ids, action: "keep", framingId: set.id,
    because: [`Framed already by ${set.id}${read?.complete === false ? ", which is not complete" : ""}: left as it is.`], findings: read ? findingsOf(read) : [], supports, members: read?.members.length ?? 0, values: null,
  });

  // A cold-formed deck is framing too. Use its actual bearings, never an assumed support.
  const steel = cfsDeckIndex(elements);
  const keepSteel = (kind: "floor" | "roof", host: BimElement): boolean => {
    const id = steel.get(host.id)?.[0];
    const set = id && elements[id];
    if (!set) return false;
    const read = cfsDeckOf(elements, set, units);
    const supports = [...new Set(read?.members.flatMap((m) => m.supports.map((s) => s.id)) ?? [])].filter((key) => elements[key]);
    for (const key of supports) carry(key, `the steel framing of ${nameOf(host, host.id)}`);
    if ((kind === "floor" ? spec.floors : spec.roofs) && wanted(host)) items.push(keep(kind, [host.id], set, read, supports));
    return true;
  };
  const floorSets = floorSetsByFloor(elements);
  for (const slab of elementsOfKind(elements, "slab")) {
    if (slab.kind !== "slab") continue;
    if (keepSteel("floor", slab)) continue;
    const set = floorSets.get(slab.id)?.[0];
    if (set) {
      const read = floorFramingOf(elements, set, units);
      const supports = bearersOf(elements, read?.members ?? []);
      for (const id of supports) carry(id, `the joists of ${nameOf(slab, slab.id)}`);
      if (spec.floors && wanted(slab)) items.push(keep("floor", [slab.id], set, read, supports));
    } else if (spec.floors && wanted(slab)) {
      const item = floorItem(elements, slab, spec.floors, units);
      if (item.action === "frame") for (const id of item.supports) carry(id, `the joists of ${nameOf(slab, slab.id)}`);
      items.push(item);
    }
  }

  const roofSets = roofSetsByRoof(elements);
  const shapes = Object.values(elements).filter((el) => surfaceFaceRow(el.kind)?.role === "roof").sort((a, b) => (a.id < b.id ? -1 : 1));
  const open: RoofShape[] = [];
  const kept = new Set<string>();
  for (const roof of shapes) {
    if (keepSteel("roof", roof)) continue;
    const set = roofSets.get(roof.id)?.[0];
    if (set) {
      if (kept.has(set.id)) continue;
      kept.add(set.id);
      const read = roofFramingOf(elements, set, units);
      const ids = [read?.roofId ?? roof.id, ...(read?.settings.settings.joined ?? [])];
      const supports = bearersOf(elements, read?.members ?? []);
      for (const id of supports) carry(id, `the rafters of ${nameOf(elements[ids[0] as string], ids[0] as string)}`);
      if (spec.roofs && ids.some((id) => { const el = elements[id]; return el && wanted(el); })) items.push(keep("roof", ids, set, read, supports));
    } else if (spec.roofs && wanted(roof)) {
      const shape = roofShape(elements, roof);
      if (shape) open.push(shape);
      else items.push({ key: `roof:${roof.id}`, kind: "roof", elementIds: [roof.id], action: "manual", framingId: null, because: ["The roof's outline can't be read."], findings: [], supports: [], members: 0, values: null });
    }
  }
  const left = new Set(open);
  for (const seed of open) {
    if (!left.delete(seed)) continue;
    const group = [seed];
    for (let i = 0; i < group.length; i++) for (const o of [...left]) if (roofsCross(group[i] as RoofShape, o)) { left.delete(o); group.push(o); }
    const item = roofItem(elements, group, spec.roofs as HouseRoofStock, units);
    if (item.action === "frame") for (const id of item.supports) carry(id, `the rafters of ${nameOf(elements[item.elementIds[0] as string], item.elementIds[0] as string)}`);
    items.push(item);
  }

  if (spec.walls) items.push(...wallItems(elements, spec.walls, onWall, wanted, units, keep));
  return items;
}

function wallItems(
  elements: Elements, stock: HouseWallStock, onWall: Map<string, string[]>, wanted: (el: BimElement) => boolean, units: UnitSystem | undefined,
  keep: (kind: "wall", ids: readonly string[], set: BimElement, read: ReturnType<typeof wallFramingOf>, supports: readonly string[]) => HouseFramingItem,
): HouseFramingItem[] {
  const walls = elementsOfKind(elements, "wall").filter((w): w is Extract<BimElement, { kind: "wall" }> => w.kind === "wall").sort((a, b) => levelMm(elements, b) - levelMm(elements, a) || (a.id < b.id ? -1 : 1));
  // A wall under a bearing wall bears too: from the top storey down.
  for (const w of walls) {
    if (!onWall.has(w.id)) continue;
    const base = levelMm(elements, w);
    const l = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) || 1;
    const d = { x: (w.end.x - w.start.x) / l, y: (w.end.y - w.start.y) / l };
    for (const u of walls) {
      const topMm = levelMm(elements, u) + Math.max(...(wallBodyProfile(u)?.map((p) => p.topMm) ?? [u.height]));
      if (u === w || topMm > base + BEARING_TOLERANCE_MM || base - topMm > FLOOR_ZONE_MM) continue;
      const at = (p: Vec2) => ({ s: (p.x - w.start.x) * d.x + (p.y - w.start.y) * d.y, o: Math.abs((p.x - w.start.x) * -d.y + (p.y - w.start.y) * d.x) });
      const [p, q] = [at(u.start), at(u.end)];
      if (Math.max(p.o, q.o) > (w.thickness + u.thickness) / 2 || Math.min(l, Math.max(p.s, q.s)) - Math.max(0, Math.min(p.s, q.s)) < 300) continue;
      (onWall.get(u.id) ?? onWall.set(u.id, []).get(u.id) as string[]).push(`bearing wall ${nameOf(w, w.id)} above`);
    }
  }
  const sets = framingSetsByWall(elements);
  const out: HouseFramingItem[] = [];
  for (const w of walls) {
    if (!wanted(w)) continue;
    const set = sets.get(w.id)?.[0];
    const load = onWall.get(w.id);
    if (set) {
      const read = wallFramingOf(elements, set, units);
      const item = keep("wall", [w.id], set, read, []);
      out.push(load && read?.settings.settings.bearing !== "bearing" ? { ...item, because: [...item.because, `It carries ${[...new Set(load)].join(", ")}, but its framing does not say it is bearing.`] } : item);
      continue;
    }
    const base = { key: `wall:${w.id}`, kind: "wall" as const, elementIds: [w.id], framingId: null, supports: [] };
    const other = otherWallMaterial(elements, w.id, "wood");
    const existing = other?.setIds[0];
    if (other && existing) {
      out.push({ ...base, action: "keep", framingId: existing, because: [`Already framed by ${existing} (${other.material}): left as it is.`], findings: [], members: 0, values: null });
      continue;
    }
    const wrong = nonWood(w);
    if (wrong) { out.push({ ...base, action: "leave", because: [`Left alone: ${wrong}.`], findings: [], members: 0, values: null }); continue; }
    const said = stock.bearing?.includes(w.id) === true;
    const values = drop({
      [FRAMING_KEYS.wall]: w.id, [FRAMING_KEYS.studSize]: stock.studSize, [FRAMING_KEYS.studSpacing]: Math.round(stock.spacingMm * 1000) / 1000, [FRAMING_KEYS.topPlates]: stock.topPlates ?? null,
      [FRAMING_KEYS.headerSize]: stock.headerSize ?? null, [FRAMING_KEYS.jacksPerSide]: stock.jacksPerSide ?? null, [FRAMING_KEYS.kingsPerSide]: stock.kingsPerSide ?? null, [FRAMING_KEYS.bearing]: load || said ? "bearing" : (stock.others ?? null),
    });
    const el = trialElement(elements, w, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, values);
    const read = wallFramingOf({ ...elements, [TRIAL]: el }, el, units);
    out.push({
      ...base, action: read?.complete ? "frame" : "manual", findings: read ? findingsOf(read) : [], members: read?.members.length ?? 0, values,
      because: [load ? `Bearing: it carries ${[...new Set(load)].join(", ")}.` : said ? "Bearing, as stated. Nothing found stands on it." : `Nothing found stands on it. ${stock.others ? `${stock.others === "bearing" ? "Bearing" : "Non-bearing"}, as stated for such walls.` : "Say whether it is bearing: it is not framed until then."}`],
    });
  }
  return out;
}

/** Commands that store the proposal: the items ready to frame, and any others named in `include`. `idFor` gives each new set its id. */
export function houseFramingCommands(elements: Elements, items: readonly HouseFramingItem[], idFor: (key: string) => string, include: readonly string[] = []): Command[] {
  const steel = cfsDeckIndex(elements);
  const sets = { floor: floorSetsByFloor(elements), roof: roofSetsByRoof(elements), wall: framingSetsByWall(elements) };
  const out: Command[] = [];
  for (const item of items) {
    if (!item.values || (item.action !== "frame" && !include.includes(item.key))) continue;
    // Framed since the proposal was made: the framing that is there wins.
    if (item.elementIds.some((id) => sets[item.kind].get(id)?.length || (item.kind === "wall" ? otherWallMaterial(elements, id, "wood") !== null : steel.has(id)))) continue;
    const el = elements[item.elementIds[0] as string];
    const levelId = el ? levelIdOf(elements, el) : null;
    if (!el || !levelId) continue;
    const ring = item.kind === "wall" && el.kind === "wall" ? [el.start, el.end] : el.kind === "slab" ? el.outline : (surfaceFaceRow(el.kind)?.footprint(el, elements) ?? []);
    if (ring.length < 2) continue;
    const [xs, ys] = [ring.map((p) => p.x), ring.map((p) => p.y)];
    const span = (v: readonly number[]) => Math.max(1, Math.round(Math.max(...v) - Math.min(...v)));
    const place = el.kind === "wall"
      ? { size: { widthMm: Math.max(1, Math.round(Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y))), depthMm: Math.max(1, Math.round(el.thickness)) }, rotationDeg: (Math.atan2(el.end.y - el.start.y, el.end.x - el.start.x) * 180) / Math.PI }
      : { size: { widthMm: span(xs), depthMm: span(ys) }, rotationDeg: Number(item.values[FLOOR_KEYS.direction] ?? 0) };
    const [category, classId] = item.kind === "floor" ? [FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS] : item.kind === "roof" ? [ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS] : [WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS];
    out.push({
      type: "create_element", elementId: idFor(item.key), levelId, kind: "component", category, classId,
      placement: { kind: "point", position: { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, rotationDeg: place.rotationDeg }, size: place.size, values: item.values,
    } as Command);
  }
  return out;
}
