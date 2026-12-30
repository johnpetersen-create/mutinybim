// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind, elementValueSource, hostVoidsOf, isLiveElement, runOuterSize, segmentLevelElevationMm, sizeHeight, sizeLabel, sizeWidth, slabTopElevationMm, storeyElevationMm, unitSystemOf, wallSpan,
  isConvexRing, pointInOutline, signedPolygonArea, slabIsSloped, wallBodyProfile, WALL_JOIN_ROW, type BimElement, type ElementId, type ModelState, type RunSegment, type RunSize, type Slab, type Vec2, type Wall,
} from "@permitzip/bim-kernel";
import { ratingOf } from "@permitzip/bim-kernel/rated-routes";
import { compartmentReport } from "./compartments";
import { compareWithListing, listingKey, listingSection, wrongListings, type FirestopComparison, type FirestopListing } from "./firestop-listing";
import { FIRE_RESISTANCE_RATING } from "./ratings";

/**
 * Pipes, ducts, conduit and tray that go through a modeled wall or floor with a fire rating, and the firestop note
 * someone supplied for each. Nothing here says a firestop is listed, fits, or was installed.
 */

export interface RatedCrossingOptions {
  /** Only these walls and floors. Absent: every one with a fire rating. */
  readonly hostIds?: readonly string[];
  /** The parameter that holds each crossing's firestop note, on the opening it goes through or on the run itself. */
  readonly evidenceKey?: string;
  /** Limits typed from the listings the notes name. Needs `evidenceKey`. Absent: no note is compared with anything. */
  readonly listings?: readonly FirestopListing[];
  /** Only the rated walls round these fire compartments. Each host then says which it bounds. Not with `hostIds`. */
  readonly compartmentIds?: readonly string[];
}

/** `documented`: a note is given. `missing`: none is. `not_assessed`: no `evidenceKey` was given, so none was looked for. */
export type RatedCrossingStatus = "documented" | "missing" | "not_assessed";
/** `through`: in one face and out of another. `inside`: it ends or runs along in there. `edge`: part of its section is, and its middle isn't. */
export type RatedCrossingWay = "through" | "inside" | "edge";

export interface RatedCrossing {
  readonly runId: ElementId;
  /** `pipe`, `duct`, `conduit` or `profile` (cable tray, busway). */
  readonly domain: string;
  readonly system: string | null;
  readonly size: string;
  readonly insulated: boolean;
  readonly way: RatedCrossingWay;
  /** Where its middle is inside, model coordinates, mm. */
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  /** The modeled hole it goes through. Null when none is modeled there. */
  readonly opening: {
    /** Null for a hole drawn in the floor itself. */
    readonly id: ElementId | null;
    /** What fills it: nothing, or a door, window or other part. */
    readonly filled: boolean;
    /** The least space between the run, insulation included, and the hole's edge, mm. Below 0 it doesn't fit. Null when the full crossing cannot be checked. */
    readonly spaceMm: number | null;
  } | null;
  readonly status: RatedCrossingStatus;
  readonly evidence: string | null;
  /** The element the note is on. */
  readonly evidenceOn: ElementId | null;
  /** Set when listings were given and this crossing has a note. */
  readonly listing?: FirestopComparison;
}

export interface RatedCrossingHost {
  readonly id: ElementId;
  readonly name: string;
  readonly kind: "wall" | "slab";
  readonly hours: number;
  readonly crossings: readonly RatedCrossing[];
  /** The compartments asked about that it bounds. */
  readonly bounds?: readonly { readonly id: ElementId; readonly name: string }[];
}

export interface RatedCrossingReport {
  /** Rated walls and floors something goes through, most hours first. */
  readonly hosts: readonly RatedCrossingHost[];
  /** Rated walls and floors read, those nothing goes through included. */
  readonly ratedCount: number;
  readonly count: number;
  /** Notes on a run that goes through more than one: check it covers each. */
  readonly sharedNotes: readonly { readonly runId: ElementId; readonly hostIds: readonly ElementId[] }[];
  readonly notRead: readonly { readonly id: ElementId; readonly reason: string }[];
}

interface P3 { readonly x: number; readonly y: number; readonly z: number }
type Elements = ModelState["elements"];
/** A straight run in model coordinates. Shared with the wet-area read. */
export interface HostRun { readonly seg: RunSegment; readonly bare: RunSize | null; readonly a: P3; readonly b: P3; readonly half: { readonly plan: number; readonly up: number } }

const CELL_MM = 5000;
const EPS_MM = 0.5;

const mix = (a: P3, b: P3, t: number): P3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

/** The part of the line inside `lo`..`hi` on every axis, as fractions of it. */
function clip(a: readonly number[], b: readonly number[], lo: readonly number[], hi: readonly number[]): readonly [number, number] | null {
  let t0 = 0, t1 = 1;
  for (let i = 0; i < a.length; i++) {
    const p = a[i] ?? 0, d = (b[i] ?? 0) - p, l = lo[i] ?? -Infinity, h = hi[i] ?? Infinity;
    if (Math.abs(d) < 1e-9) { if (p <= l || p >= h) return null; continue; }
    const u = (l - p) / d, v = (h - p) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

const distanceToEdge = (p: Vec2, ring: readonly Vec2[]): number => ring.reduce((least, a, i) => {
  const b = ring[(i + 1) % ring.length] ?? a, dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
  const t = len2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.min(least, Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t));
}, Infinity);

/** The least space round a section in a hole: a round one by its radius, a rectangle by its corners. */
function spaceRound(at: Vec2, ring: readonly Vec2[], size: ReturnType<typeof runOuterSize>, across: Vec2): number {
  const w = sizeWidth(size) / 2, h = sizeHeight(size) / 2;
  if (size.shape === "round") return distanceToEdge(at, ring) - w;
  const up = { x: -across.y, y: across.x };
  const corners = [[w, h], [w, -h], [-w, -h], [-w, h]].map(([s = 0, t = 0]) => ({ x: at.x + across.x * s + up.x * t, y: at.y + across.y * s + up.y * t }));
  const out = corners.filter((c) => !pointInOutline(c, ring));
  return out.length > 0 ? -Math.max(...out.map((c) => distanceToEdge(c, ring))) : Math.min(...corners.map((c) => distanceToEdge(c, ring)));
}

/** A round run through parallel faces projects an ellipse onto the hole's plane.
 * Against each edge, the centre is closest at one face. The radius along that
 * edge's inward normal grows by hypot(1, centre drift / host depth). */
function sweptSpace(from: Vec2, to: Vec2, depth: number, ring: readonly Vec2[], run: HostRun, across: Vec2): number | null {
  if (!run.bare) return null;
  const size = runOuterSize(run.bare, run.seg.insulation);
  if (!(depth > 0) || !isConvexRing(ring)) return null;
  if (Math.hypot(to.x - from.x, to.y - from.y) <= 1e-7) return spaceRound(from, ring, size, across);
  if (size.shape !== "round") return null;
  const winding = Math.sign(signedPolygonArea(ring));
  let least = Infinity;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length];
    if (!b) return null;
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    if (!length) continue;
    const distance = (p: Vec2) => winding * (dx * (p.y - a.y) - dy * (p.x - a.x)) / length;
    const start = distance(from), end = distance(to);
    least = Math.min(least, Math.min(start, end) - sizeWidth(size) / 2 * Math.hypot(1, (end - start) / depth));
  }
  return Number.isFinite(least) ? least : null;
}

function nameOf(elements: Elements, el: BimElement): string {
  const mark = "mark" in el && typeof el.mark === "string" ? el.mark : elementValueSource(elements, el, "mark").value;
  return typeof mark === "string" && mark.trim() !== "" ? mark.trim() : el.id;
}

/** One thing a run can go through: its frame, its extent in it, and the holes modeled in it. */
export interface HostBody {
  readonly box: { readonly min: P3; readonly max: P3 };
  read(run: HostRun, grow: boolean): { readonly from: P3; readonly to: P3; readonly throughBoth: boolean } | null;
  hole(at: P3, run: HostRun, faces: { readonly from: P3; readonly to: P3 } | null): RatedCrossing["opening"];
}

/** The elevation a wall's own heights are measured from, mm. */
export function wallDatumMm(elements: Elements, wall: Wall): number {
  return storeyElevationMm({ elements } as ModelState, WALL_JOIN_ROW.line(wall, elements)?.levelId, wall.partition?.level);
}

export function wallBody(elements: Elements, wall: Wall): HostBody | null {
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y, length = Math.hypot(dx, dy);
  if (!(length > 1)) return null;
  const u = { x: dx / length, y: dy / length }, half = wall.thickness / 2;
  const datum = wallDatumMm(elements, wall);
  const spans = [0, ...(wall.bodyProfile ?? []).map((p) => p.atMm), length].map((s) => wallSpan(wall, { x: wall.start.x + u.x * s, y: wall.start.y + u.y * s }));
  const lowest = datum + Math.min(...spans.map((s) => s.base)), highest = datum + Math.max(...spans.map((s) => s.top));
  const own = (p: P3): readonly [number, number, number] => [(p.x - wall.start.x) * u.x + (p.y - wall.start.y) * u.y, -(p.x - wall.start.x) * u.y + (p.y - wall.start.y) * u.x, p.z];
  const spanAt = (s: number): { readonly base: number; readonly top: number } => { const at = Math.max(0, Math.min(length, s)); return wallSpan(wall, { x: wall.start.x + u.x * at, y: wall.start.y + u.y * at }); };
  const xs = [wall.start.x, wall.end.x], ys = [wall.start.y, wall.end.y];
  return {
    box: { min: { x: Math.min(...xs) - half, y: Math.min(...ys) - half, z: lowest }, max: { x: Math.max(...xs) + half, y: Math.max(...ys) + half, z: highest } },
    read(run, grow) {
      const g = grow ? run.half.plan : 0, up = grow ? run.half.up : 0, a = own(run.a), b = own(run.b);
      const t = clip(a, b, [-g, -half - g, lowest - up], [length + g, half + g, highest + up]);
      if (!t) return null;
      const middle = own(mix(run.a, run.b, (t[0] + t[1]) / 2)), here = spanAt(middle[0]);
      // A stepped or sloped wall is only as high as it is there.
      if (middle[2] <= datum + here.base - up || middle[2] >= datum + here.top + up) return null;
      const acrossOf = (f: number): number => a[1] + (b[1] - a[1]) * f;
      return { from: mix(run.a, run.b, t[0]), to: mix(run.a, run.b, t[1]), throughBoth: Math.abs(acrossOf(t[1]) - acrossOf(t[0])) >= 2 * half - EPS_MM };
    },
    hole(at, run, faces) {
      const [s, , z] = own(at), p = { x: s, y: z - datum - spanAt(s).base };
      const found = hostVoidsOf(elements, wall.id).find((v) => v.profile.length > 2 && pointInOutline(p, v.profile));
      if (!found) return null;
      const project = (point: P3) => ({ x: own(point)[0], y: point.z - datum - spanAt(s).base });
      const levelBase = (wallBodyProfile(wall) ?? []).every(point => point.baseMm === spanAt(s).base);
      const spaceMm = faces && levelBase
        ? sweptSpace(project(faces.from), project(faces.to), wall.thickness, found.profile, run, { x: 1, y: 0 }) : null;
      return { id: found.elementId, filled: found.role !== "open", spaceMm };
    },
  };
}

export function slabBody(model: ModelState, slab: Slab): HostBody | null {
  if (slab.outline.length < 3 || !(slab.thickness > 0)) return null;
  const topAt = (p: Vec2): number => slabTopElevationMm(model, slab, p);
  const tops = slab.outline.map(topAt), lowest = Math.min(...tops) - slab.thickness, highest = Math.max(...tops);
  const xs = slab.outline.map((p) => p.x), ys = slab.outline.map((p) => p.y);
  const drawn = slab.placement?.kind === "area" ? slab.placement.holes ?? [] : [];
  return {
    box: { min: { x: Math.min(...xs), y: Math.min(...ys), z: lowest }, max: { x: Math.max(...xs), y: Math.max(...ys), z: highest } },
    read(run, grow) {
      const up = grow ? run.half.up : 0, over = (p: P3): number => p.z - topAt(p), a = over(run.a), b = over(run.b);
      const t = clip([a], [b], [-slab.thickness - up], [up]);
      if (!t) return null;
      const from = mix(run.a, run.b, t[0]), to = mix(run.a, run.b, t[1]), middle = mix(from, to, 0.5);
      const near = grow ? run.half.plan : 0;
      if (!pointInOutline(middle, slab.outline) && !(near > 0 && distanceToEdge(middle, slab.outline) < near)) return null;
      return { from, to, throughBoth: Math.abs(over(to) - over(from)) >= slab.thickness - EPS_MM };
    },
    hole(at, run, faces) {
      const axis = run.seg.widthAxis, len = axis ? Math.hypot(axis.x, axis.y) : 0;
      const across = axis && len > 1e-6 ? { x: axis.x / len, y: axis.y / len } : { x: 1, y: 0 };
      const hosted = hostVoidsOf(model.elements, slab.id).find((v) => v.profile.length > 2 && pointInOutline(at, v.profile));
      const ring = hosted?.profile ?? drawn.find((h) => pointInOutline(at, h));
      return ring ? { id: hosted?.elementId ?? null, filled: hosted !== undefined && hosted.role !== "open", spaceMm: faces && !slabIsSloped(slab)
        ? sweptSpace(faces.from, faces.to, slab.thickness, ring, run, across) : null } : null;
    },
  };
}

/** Runs by the plan squares they pass over, so a wall only looks at the ones near it. */
export function indexRuns(elements: Elements, checkListings: boolean, notRead: { id: ElementId; reason: string }[]): (box: HostBody["box"]) => readonly HostRun[] {
  const cells = new Map<string, HostRun[]>();
  const cellsOf = (box: HostBody["box"], reach: number): string[] => {
    const out: string[] = [];
    for (let i = Math.floor((box.min.x - reach) / CELL_MM); i <= Math.floor((box.max.x + reach) / CELL_MM); i++) for (let j = Math.floor((box.min.y - reach) / CELL_MM); j <= Math.floor((box.max.y + reach) / CELL_MM); j++) out.push(`${i},${j}`);
    return out;
  };
  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (!isLiveElement(seg)) continue;
    if (seg.flex) { notRead.push({ id: seg.id, reason: "It is flexible, so its path isn't one straight line." }); continue; }
    const bare = checkListings ? listingSection(seg.size) : seg.size;
    const datum = segmentLevelElevationMm(elements, seg), size = runOuterSize(bare ?? seg.size, seg.insulation), w = sizeWidth(size) / 2, h = sizeHeight(size) / 2;
    const a = { ...seg.start, z: seg.start.z + datum }, b = { ...seg.end, z: seg.end.z + datum };
    const values = [a.x, a.y, a.z, b.x, b.y, b.z, w, h];
    if (!values.every(Number.isFinite)) { notRead.push({ id: seg.id, reason: "Its ends or size can't be read." }); continue; }
    const steep = Math.abs(b.z - a.z) > Math.hypot(b.x - a.x, b.y - a.y);
    const run: HostRun = { seg, bare, a, b, half: { plan: steep ? Math.max(w, h) : w, up: steep ? 0 : h } };
    for (const c of cellsOf({ min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: 0 }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: 0 } }, Math.max(w, h))) {
      const list = cells.get(c);
      if (list) list.push(run); else cells.set(c, [run]);
    }
  }
  return (box) => [...new Set(cellsOf(box, 0).flatMap((c) => cells.get(c) ?? []))];
}

const NO_LISTING: FirestopComparison = { match: "no_listing", listingId: null, outside: [], notKnown: [] };

export function ratedCrossings(model: ModelState, options: RatedCrossingOptions = {}): RatedCrossingReport | { readonly refused: string } {
  const { elements } = model, key = options.evidenceKey?.trim();
  if (options.evidenceKey !== undefined && !key) return { refused: "evidenceKey is empty. Name the parameter that holds the firestop notes, or leave it out." };
  if (options.listings && !key) return { refused: "listings are matched to the firestop notes, so give evidenceKey too." };
  const badListing = options.listings !== undefined ? wrongListings(options.listings) : null;
  if (badListing) return { refused: badListing };
  if (options.compartmentIds && options.hostIds) return { refused: "Give hostIds or compartmentIds, not both." };
  const listings = options.listings ? new Map(options.listings.map((l) => [listingKey(l.id), l])) : null;
  const notRead: { id: ElementId; reason: string }[] = [];
  const rated: { el: Wall | Slab; hours: number }[] = [];
  const consider = (el: BimElement): boolean => {
    if ((el.kind !== "wall" && el.kind !== "slab") || !isLiveElement(el)) return false;
    const hours = ratingOf(elements, el, FIRE_RESISTANCE_RATING.id);
    if (hours === null || !(hours > 0)) return false;
    rated.push({ el, hours });
    return true;
  };
  const bounds = new Map<ElementId, { id: ElementId; name: string }[]>();
  if (options.compartmentIds) {
    if (options.compartmentIds.length === 0) return { refused: "compartmentIds is empty. Name at least one compartment, or leave it out." };
    const read = compartmentReport(model, { ids: options.compartmentIds });
    if ("refused" in read) return read;
    for (const c of read.compartments) {
      for (const p of c.problems) notRead.push({ id: c.id, reason: p.message });
      for (const side of c.sides) {
        if (side.elementId === null || side.built !== "wall") { notRead.push({ id: side.elementId ?? c.id, reason: `Part of the edge of ${c.name} has no wall built, so nothing through it was looked for.` }); continue; }
        const list = bounds.get(side.elementId) ?? [];
        if (!list.some((b) => b.id === c.id)) list.push({ id: c.id, name: c.name });
        bounds.set(side.elementId, list);
      }
    }
    for (const [id, of] of bounds) {
      const el = elements[id];
      if (!el || !consider(el)) notRead.push({ id, reason: `It bounds ${of.map((b) => b.name).join(" and ")} and has no fire rating, so nothing through it was looked for.` });
    }
  } else if (options.hostIds) {
    for (const id of new Set(options.hostIds)) {
      const el = elements[id];
      if (!el || !consider(el)) return { refused: `${id} isn't a wall or floor with a fire rating.` };
    }
  } else for (const kind of ["wall", "slab"] as const) for (const el of elementsOfKind(elements, kind)) consider(el);

  const note = (id: ElementId | null | undefined): string | null => {
    const el = id && key ? elements[id] : undefined, v = el && key ? elementValueSource(elements, el, key).value : undefined;
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  };
  const near = indexRuns(elements, listings !== null, notRead);
  const hosts = rated.flatMap(({ el, hours }): RatedCrossingHost[] => {
    const body = el.kind === "wall" ? wallBody(elements, el) : slabBody(model, el);
    if (!body) { notRead.push({ id: el.id, reason: "It has no body to go through." }); return []; }
    const crossings = near(body.box).flatMap((run): RatedCrossing[] => {
      const middle = body.read(run, false), met = middle ?? body.read(run, true);
      if (!met || Math.hypot(met.to.x - met.from.x, met.to.y - met.from.y, met.to.z - met.from.z) < 1) return [];
      const at = mix(met.from, met.to, 0.5), opening = body.hole(at, run, middle?.throughBoth ? middle : null);
      const system = elements[run.seg.systemId], onOpening = note(opening?.id), evidence = onOpening ?? note(run.seg.id);
      const way: RatedCrossingWay = !middle ? "edge" : middle.throughBoth ? "through" : "inside";
      const listing = listings && evidence !== null ? listings.get(listingKey(evidence)) : undefined;
      const space = opening && !opening.filled ? opening.spaceMm : null;
      return [{
        runId: run.seg.id, domain: run.seg.domain, system: system?.kind === "mep_system" ? system.name : null, size: sizeLabel(run.seg.size, unitSystemOf(model)), insulated: run.seg.insulation !== undefined,
        way, at, opening,
        status: !key ? "not_assessed" : evidence ? "documented" : "missing", evidence, evidenceOn: evidence === null ? null : onOpening && opening ? opening.id : run.seg.id,
        ...(listings && evidence !== null ? { listing: listing ? compareWithListing(listing, el, hours, run.seg, run.bare, way, space) : NO_LISTING } : {}),
      }];
    }).sort((a, b) => a.at.x - b.at.x || a.at.y - b.at.y || a.runId.localeCompare(b.runId));
    return crossings.length > 0 ? [{ id: el.id, name: nameOf(elements, el), kind: el.kind, hours, crossings, ...(options.compartmentIds ? { bounds: bounds.get(el.id) ?? [] } : {}) }] : [];
  }).sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name, "en", { numeric: true }));

  const byRun = new Map<ElementId, Set<ElementId>>();
  for (const h of hosts) for (const c of h.crossings) if (c.evidenceOn === c.runId) byRun.set(c.runId, (byRun.get(c.runId) ?? new Set()).add(h.id));
  return {
    hosts, ratedCount: rated.length, count: hosts.reduce((n, h) => n + h.crossings.length, 0),
    sharedNotes: [...byRun].filter(([, ids]) => ids.size > 1).map(([runId, ids]) => ({ runId, hostIds: [...ids] })), notRead,
  };
}
