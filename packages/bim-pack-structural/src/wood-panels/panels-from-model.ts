// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, lengthText, levelOf, planHostHoles, signedPolygonArea, slabTop, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { joinsOf, openingsOf, sidesOf, wallFramingOf } from "../wood-framing/wall-framing-from-model";
import type { FramingMember } from "../wood-framing/wall-framing-members";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { planeZ, type RoofRole } from "../wood-roof/roof-framing-members";
import { cutPanels, layPanels, type CutPiece, type CutSheet, type FaceSupport, type LaidPanel, type PanelFace, type PanelLayout } from "./panel-layout";
import { panelStockKey, isWoodPanels, readWoodPanelsSettings, woodPanelSets, type PanelApplication, type WoodPanelsSettings } from "./panel-settings";

/**
 * Panels on the framing as it is now. A wall's face is what its plates and
 * end studs cover on that side, round a corner to the other wall's outside
 * face; a floor's is its outline less its openings; a roof's is each plane
 * along its slope. The framing under a face is the framing's own members, so
 * moving an opening or a joist moves the cuts, the joints and the nails.
 */
type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;
export interface PanelPlace { readonly x: number; readonly y: number; readonly z: number }
export interface PanelledFace {
  /** The application, what is sheathed and which side or plane of it. */
  readonly key: string;
  readonly application: PanelApplication;
  readonly set: string;
  readonly host: string;
  readonly kind: "wall" | "floor" | "roof";
  /** "left" or "right" of a wall, "top" of a floor, a roof plane's id. */
  readonly side: string;
  readonly levelId: string | null;
  readonly layout: PanelLayout;
  /** From the face's own axes to the model: across the supports, along them. */
  readonly place: (p: Vec2) => PanelPlace;
}
export interface PanelPurchase {
  readonly panel: PanelApplication["panel"];
  readonly applications: readonly string[];
  readonly pieces: number;
  readonly whole: number;
  readonly netMm2: number;
  readonly grossMm2: number;
  /** What the plan uses, and what the engineer's allowance adds. */
  readonly sheets: number;
  readonly spare: number;
  readonly least: number;
  readonly cut: readonly CutSheet[];
}
export interface PanelNailCount { readonly application: string; readonly fastener: string; readonly source: string; readonly edge: number; readonly boundary: number; readonly field: number }
export interface PanelFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string; readonly ids: readonly string[] }
export interface WoodPanelsRead {
  readonly id: string;
  readonly settings: WoodPanelsSettings | null;
  readonly faces: readonly PanelledFace[];
  readonly buy: readonly PanelPurchase[];
  readonly nails: readonly PanelNailCount[];
  readonly findings: readonly PanelFinding[];
  readonly complete: boolean;
  readonly dependsOn: readonly string[];
}
export const WOOD_PANELS_NOT_COVERED = "Whether a panel spans its supports, its rating and exposure, adhesive, clips and tape. Panels already on site. Curved and stepped walls.";

const ROOF_DECK_ROLES: ReadonlySet<RoofRole> = new Set<RoofRole>(["rafter", "jack_rafter", "tail_rafter", "trimmer", "header", "hip_rafter", "valley_rafter", "ridge_board", "ridge_beam", "blocking"]);

const cache = new WeakMap<Elements, Map<string, WoodPanelsRead>>();
export function woodPanelsOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): WoodPanelsRead | null {
  if (!isWoodPanels(el)) return null;
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, WoodPanelsRead>()));
  const key = `${el.id}|${units}`;
  const hit = by.get(key);
  if (hit) return hit;
  const read = compute(elements, el, units);
  by.set(key, read);
  return read;
}

/** One panel on one side of one wall, floor or roof plane: laid once, whichever layout lists it. */
const panelPlace = (f: Pick<PanelledFace, "host" | "side" | "application">): string => `${f.host}|${f.side}|${f.application.panel.name}|${f.application.panel.thicknessIn}`;

/**
 * Several layouts read for one list of framing: only its faces, each panel on
 * a face once, in the first layout given. What is left is cut again from its
 * own sheets. `repeats` names what an earlier layout already lays.
 */
export function woodPanelsFor(elements: Elements, layouts: readonly BimElement[], framing: ReadonlySet<string>, units: UnitSystem = "imperial"): readonly { readonly id: string; readonly r: WoodPanelsRead; readonly repeats: readonly string[]; readonly others: readonly string[] }[] {
  const laid = new Set<string>();
  return layouts.flatMap((el) => {
    const full = woodPanelsOf(elements, el, units);
    if (!full) return [];
    const own = full.faces.filter((f) => framing.has(f.set));
    const repeats = [...new Set(own.filter((f) => laid.has(panelPlace(f))).map((f) => f.host))];
    const others = [...new Set((full.settings?.applications ?? []).flatMap((a) => a.sets).filter((id) => !framing.has(id)))];
    const r = repeats.length || others.length ? compute(elements, el, units, { framing, laid: new Set(laid) }) : full;
    for (const f of own) laid.add(panelPlace(f));
    return [{ id: el.id, r, repeats, others }];
  });
}

type Find = (code: string, severity: PanelFinding["severity"], ids: readonly string[], message: string) => void;
interface Bare { readonly face: PanelFace; readonly side: string; readonly place: (p: Vec2) => PanelPlace }

/** Whether a point beside a wall sees out past every wall listed: from inside a closed plan, no direction does. Walls inside the plan change nothing. */
function seesOut(p: Vec2, walls: readonly { readonly a: Vec2; readonly b: Vec2; readonly half: number }[]): boolean {
  const RAYS = 180;
  for (let i = 0; i < RAYS; i++) {
    const t = (2 * Math.PI * (i + 0.37)) / RAYS, d = { x: Math.cos(t), y: Math.sin(t) };
    const shut = walls.some(({ a, b, half }) => {
      const e = { x: b.x - a.x, y: b.y - a.y }, l = Math.hypot(e.x, e.y);
      const det = d.y * e.x - d.x * e.y;
      if (l < 1 || Math.abs(det) < 1e-9 * l) return false;
      const r = { x: a.x - p.x, y: a.y - p.y };
      const far = (r.y * e.x - r.x * e.y) / det, s = (d.x * r.y - d.y * r.x) / det;
      return far > 0 && s >= -half / l && s <= 1 + half / l;
    });
    if (!shut) return true;
  }
  return false;
}

function wallFaces(elements: Elements, set: BimElement, app: PanelApplication, units: UnitSystem, find: Find): readonly Bare[] {
  const read = wallFramingOf(elements, set, units);
  const wall = read?.wallId ? elements[read.wallId] : undefined;
  if (!read || wall?.kind !== "wall" || read.members.length === 0) return [];
  if (app.face === "top") { find("face", "error", [set.id], `${app.id}: ${set.id} frames a wall, which has no top to sheathe. State outside, inside, left, right or both.`); return []; }
  const l = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) || 1;
  const d = { x: (wall.end.x - wall.start.x) / l, y: (wall.end.y - wall.start.y) / l };
  const n = { x: -d.y, y: d.x };
  const level = levelOf(elements, wall);
  let sides: readonly (1 | -1)[] = app.face === "both" ? [1, -1] : app.face === "left" ? [1] : app.face === "right" ? [-1] : [];
  if (app.face === "outside" || app.face === "inside") {
    const loop = app.sets.flatMap((id) => { const w = elements[id] ? wallFramingOf(elements, elements[id], units)?.wallId : null; const x = w ? elements[w] : undefined; return x?.kind === "wall" && levelOf(elements, x)?.id === level?.id ? [{ a: x.start, b: x.end, half: x.thickness / 2 + 1 }] : []; });
    const mid = { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 };
    const reach = Math.max(wall.thickness, 50);
    const isIn = ([1, -1] as const).map((s) => !seesOut({ x: mid.x + n.x * s * reach, y: mid.y + n.y * s * reach }, loop));
    // A wall inside the plan has two inside faces and no outside one.
    if (isIn[0] === isIn[1] && !isIn[0]) { find("side", "error", [set.id, wall.id], `${app.id}: the walls listed with ${wall.id} do not close round it, so which side is outside is not known. State left or right.`); return []; }
    sides = ([1, -1] as const).filter((_, i) => isIn[i] === (app.face === "inside"));
    if (sides.length === 0) find("inside-wall", "info", [set.id, wall.id], `${app.id}: ${wall.id} stands inside the plan and has no outside face, so nothing is laid on it.`);
  }
  const joins = joinsOf(elements, wall), turn = sidesOf(elements, wall);
  const half = Math.max(...read.members.map((m) => m.v1));
  // The upper plate laps over the next wall at a corner; the bottom plate ends where the framing does.
  const plates = read.members.filter((m) => m.role === "bottom_plate");
  const ends = plates.length ? plates : read.members;
  const from = Math.min(...ends.map((m) => m.u0)), to = Math.max(...ends.map((m) => m.u1));
  const z0 = Math.min(...read.members.map((m) => m.z0)), z1 = Math.max(...read.members.map((m) => m.z1));
  const base = wallBodyProfile(wall)?.[0]?.baseMm ?? 0;
  const openings = openingsOf(elements, wall);
  // A sloped top: the upper plates' top edge, run on to the face's ends.
  const slopes = read.members.filter((m) => m.role === "top_plate" && m.tops && m.key.startsWith(`top-${read.settings.settings.topPlates ?? 1}-rake-`)).sort((p, q) => p.u0 - q.u0);
  const rake = slopes.length ? (a: number, b: number): Vec2[] => {
    const line = (m: FramingMember, x: number) => { const [t0, t1] = m.tops ?? [0, 0]; return { x, y: t0 + ((t1 - t0) * (x - m.u0)) / (m.u1 - m.u0) }; };
    const [first, last] = [slopes[0] as FramingMember, slopes[slopes.length - 1] as FramingMember];
    return [line(first, a), ...slopes.slice(1).map((m) => line(m, m.u0)), line(last, b)];
  } : null;
  return sides.map((side): Bare => {
    // At a corner the face turned away from the other wall runs round to its outside; the face toward it stops at it.
    const round = (which: "start" | "end"): number => {
      const e = joins[which];
      const toward = turn[which] === side;
      if (e.kind === "butt") { const tee = !elements[e.otherId] || lineTee(elements, wall, which); return toward || tee ? 0 : e.trimMm * 2; }
      if (e.kind === "through") return toward ? -e.lapGapMm : 0;
      return 0;
    };
    const [a, b] = [from - round("start"), to + round("end")];
    const lap = { below: (app.lapIn?.below ?? 0) * IN, above: (app.lapIn?.above ?? 0) * IN };
    const [lo, hi] = [z0 - lap.below, z1 + lap.above];
    const holes = openings.map((o) => { const [p, q, r, s] = [o.centerMm - o.widthMm / 2, o.centerMm + o.widthMm / 2, o.sillMm < 1 && lap.below === 0 ? lo - 1 : z0 + o.sillMm, z0 + o.sillMm + o.heightMm]; return [{ x: p, y: r }, { x: q, y: r }, { x: q, y: s }, { x: p, y: s }]; });
    // A wall that stands against this side parts its panels.
    for (const t of joins.tees) if (turn.tees[t.otherId] === side && t.otherFramed) holes.push([{ x: t.atMm - t.otherDepthMm / 2, y: lo - 1 }, { x: t.atMm + t.otherDepthMm / 2, y: lo - 1 }, { x: t.atMm + t.otherDepthMm / 2, y: hi + 1 }, { x: t.atMm - t.otherDepthMm / 2, y: hi + 1 }]);
    const supports: FaceSupport[] = read.members.filter((m) => (side > 0 ? m.v1 >= half - 1 : m.v0 <= -half + 1)).map((m) => ({ key: m.key, ring: elevationRing(m) }));
    // Round a corner the face covers the other wall's end: the wide face of its end stud and the ends of its plates.
    if (a < from - 1) supports.push({ key: "corner:start", ring: [{ x: a, y: z0 }, { x: from, y: z0 }, { x: from, y: z1 }, { x: a, y: z1 }] });
    if (b > to + 1) supports.push({ key: "corner:end", ring: [{ x: to, y: z0 }, { x: b, y: z0 }, { x: b, y: z1 }, { x: to, y: z1 }] });
    return {
      side: side > 0 ? "left" : "right", face: { outline: rake ? [{ x: a, y: lo }, { x: b, y: lo }, ...rake(a, b).map((p) => ({ x: p.x, y: p.y + lap.above })).reverse()] : [{ x: a, y: lo }, { x: b, y: lo }, { x: b, y: hi }, { x: a, y: hi }], holes, supports },
      place: (p) => ({ x: wall.start.x + d.x * p.x + n.x * side * half, y: wall.start.y + d.y * p.x + n.y * side * half, z: (level?.elevationMm ?? 0) + base + p.y }),
    };
  });
}
/** A wall member seen from the side: a box, or cut to a sloped top. */
function elevationRing(m: FramingMember): Vec2[] {
  const [t0, t1] = m.tops ?? [m.z1, m.z1];
  const drop = m.dropMm;
  return [{ x: m.u0, y: drop === undefined ? m.z0 : t0 - drop }, { x: m.u1, y: drop === undefined ? m.z0 : t1 - drop }, { x: m.u1, y: t1 }, { x: m.u0, y: t0 }];
}
/** Whether this end stops on the other wall's face instead of at its end. */
function lineTee(elements: Elements, wall: BimElement & { kind: "wall" }, which: "start" | "end"): boolean {
  const j = joinsOf(elements, wall)[which];
  const other = j.kind === "butt" ? elements[j.otherId] : undefined;
  if (other?.kind !== "wall") return false;
  const p = wall[which];
  return [other.start, other.end].every((q) => Math.hypot(p.x - q.x, p.y - q.y) > other.thickness + wall.thickness);
}

function floorFaces(elements: Elements, set: BimElement, units: UnitSystem): readonly Bare[] {
  const read = floorFramingOf(elements, set, units);
  const slab = read?.floorId ? elements[read.floorId] : undefined;
  if (!read || slab?.kind !== "slab" || read.members.length === 0) return [];
  const rad = ((read.settings.settings.directionDeg ?? 0) * Math.PI) / 180;
  const v = { x: Math.cos(rad), y: Math.sin(rad) }, u = { x: Math.sin(rad), y: -Math.cos(rad) };
  const inFace = (p: Vec2): Vec2 => ({ x: p.x * u.x + p.y * u.y, y: p.x * v.x + p.y * v.y });
  const top = Math.max(...read.members.filter((m) => m.role === "joist" || m.role === "rim_joist").map((m) => m.zTop));
  const z = (levelOf(elements, slab)?.elevationMm ?? 0) + slabTop(slab).topMm;
  return [{
    side: "top", face: {
      outline: slab.outline.map(inFace), holes: planHostHoles(elements, slab).map((h) => h.map(inFace)),
      supports: read.members.filter((m) => m.role !== "post" && m.role !== "bridging" && Math.abs(m.zTop - top) < 2).map((m) => ({ key: m.key, ring: m.outline.map(inFace) })),
    }, place: (p) => ({ x: u.x * p.x + v.x * p.y, y: u.y * p.x + v.y * p.y, z }),
  }];
}

function roofFaces(elements: Elements, set: BimElement, units: UnitSystem): readonly Bare[] {
  const read = roofFramingOf(elements, set, units);
  if (!read?.deck || (read.members.length === 0 && read.trusses.length === 0)) return [];
  const trusses = read.trusses.flatMap((t) => {
    const part = elements[t.partId];
    if (part?.kind !== "part") return [];
    const rad = (part.rotationDeg * Math.PI) / 180, dir = { x: Math.cos(rad), y: Math.sin(rad) };
    const xs = Object.values(t.data.points).map(([x]) => x);
    const half = (t.data.plies * t.data.plyThicknessMm) / 2;
    const at = (x: number, o: number): Vec2 => ({ x: part.position.x + dir.x * x - dir.y * o, y: part.position.y + dir.y * x + dir.x * o });
    const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
    return [{ key: t.partId, ring: [at(lo, -half), at(hi, -half), at(hi, half), at(lo, half)] }];
  });
  return read.deck.map(({ facet, holes }): Bare => {
    const s = Math.hypot(facet.plane.rise.x, facet.plane.rise.y);
    const v = s > 1e-9 ? { x: facet.plane.rise.x / s, y: facet.plane.rise.y / s } : { x: 0, y: 1 }, u = { x: v.y, y: -v.x };
    const k = Math.sqrt(1 + s * s);
    const inFace = (p: Vec2): Vec2 => ({ x: p.x * u.x + p.y * u.y, y: (p.x * v.x + p.y * v.y) * k });
    const members = read.members.filter((m) => ROOF_DECK_ROLES.has(m.role)).map((m) => ({ key: m.key, ring: m.outline.map(inFace) }));
    return {
      side: facet.id, face: { outline: facet.outline.map(inFace), holes: holes.map((h) => h.map(inFace)), supports: [...members, ...trusses.map((t) => ({ key: t.key, ring: t.ring.map(inFace) }))] },
      place: (p) => { const q = { x: u.x * p.x + (v.x * p.y) / k, y: u.y * p.x + (v.y * p.y) / k }; return { ...q, z: planeZ(facet.plane, q) + (facet.deckMm ?? 0) }; },
    };
  });
}

const openArea = (f: PanelFace): number => areaConvexPieces(f.outline, f.holes).reduce((n, p) => n + Math.abs(signedPolygonArea(p)), 0);
/** A piece as it is cut: its place on the grid less half the gap at each side that meets another panel. */
function cutSize(p: LaidPanel, strength: "across" | "along", gapMm: number): { readonly lengthMm: number; readonly widthMm: number } {
  const joint = (axis: "x" | "y", v: number) => p.edges.some((e) => e.kind === "joint" && Math.abs(e.a[axis] - v) < 0.1 && Math.abs(e.b[axis] - v) < 0.1);
  const less = (axis: "x" | "y") => ((joint(axis, p.min[axis]) ? 1 : 0) + (joint(axis, p.max[axis]) ? 1 : 0)) * (gapMm / 2);
  const [l, w] = strength === "across" ? [less("x"), less("y")] as const : [less("y"), less("x")] as const;
  return { lengthMm: p.lengthMm - l, widthMm: p.widthMm - w };
}
const layouts = new Map<string, PanelLayout>();
/** Laying a face is the slow part, and most edits change none: the same face and rules give the same panels. */
function lay(face: PanelFace, app: PanelApplication): PanelLayout {
  const n = app.nailing;
  const grid = { lengthMm: app.panel.lengthIn * IN, widthMm: app.panel.widthIn * IN, strength: app.strength, staggerMm: (app.staggerIn ?? 0) * IN, originMm: [(app.originIn?.[0] ?? 0) * IN, (app.originIn?.[1] ?? 0) * IN] as const };
  const nailing = n ? { edgeMm: n.edgeIn * IN, fieldMm: n.fieldIn * IN, boundaryMm: n.boundaryIn === undefined ? null : n.boundaryIn * IN, insetMm: n.edgeDistanceIn * IN, everyPly: n.everyPly ?? false } : null;
  const key = JSON.stringify([face, grid, nailing, app.start]);
  const hit = layouts.get(key);
  if (hit) return hit;
  const made = layPanels(face, app.start === "framing" ? { ...grid, originMm: [onFraming(face, grid), grid.originMm[1]] } : grid, nailing);
  const oldest = layouts.size >= 200 ? layouts.keys().next().value : undefined;
  if (oldest !== undefined) layouts.delete(oldest);
  layouts.set(key, made);
  return made;
}
/** Where the first joint across the supports goes so that the least length of joint is left open: the face's corner, or the middle of a support. The first of equals, nearest a whole panel. */
function onFraming(face: PanelFace, grid: Parameters<typeof layPanels>[1]): number {
  const step = grid.strength === "across" ? grid.lengthMm : grid.widthMm;
  const start = Math.min(...face.outline.map((p) => p.x));
  const tries = [...new Set([0, ...face.supports.map((s) => { const xs = s.ring.map((p) => p.x); const [lo, hi] = [Math.min(...xs), Math.max(...xs)]; return hi - lo > 100 ? 0 : Math.round((((lo + hi) / 2 - start) % step) * 10) / 10; })])].filter((t) => t >= 0).sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : b - a));
  let best = { at: 0, open: Infinity };
  for (const at of tries) { const open = layPanels(face, { ...grid, originMm: [at, grid.originMm[1]] }, null).looseJointMm; if (open < best.open - 1) best = { at, open }; }
  return best.at;
}

function compute(elements: Elements, el: BimElement, units: UnitSystem, only?: { readonly framing: ReadonlySet<string>; readonly laid: ReadonlySet<string> }): WoodPanelsRead {
  const { settings: s, problems } = readWoodPanelsSettings(el);
  const findings: PanelFinding[] = [];
  const find: Find = (code, severity, ids, message) => findings.push({ code, severity, ids: [el.id, ...ids], message });
  const deps = new Set<string>();
  const len = (mm: number) => lengthText(mm, units);
  for (const p of problems) find("unreadable", "error", [], `${el.id}: ${p}. State it again.`);
  if (!s && !problems.length) find("unstated", "error", [], `${el.id} states no panels.`);
  const faces: PanelledFace[] = [];
  const held = new Map<string, string>();
  for (const app of s?.applications ?? []) for (const id of app.sets) {
    if (only && !only.framing.has(id)) continue;
    deps.add(id);
    const set = elements[id];
    const read = !set ? null : isWallFraming(set) ? { kind: "wall" as const, r: wallFramingOf(elements, set, units) } : isFloorFraming(set) ? { kind: "floor" as const, r: floorFramingOf(elements, set, units) } : isRoofFraming(set) ? { kind: "roof" as const, r: roofFramingOf(elements, set, units) } : null;
    if (!set || !read?.r) { find("set-lost", "error", [id], `${app.id}: ${id} is not wood framing in the model, so nothing is laid on it.`); continue; }
    for (const d of read.r.dependsOn) deps.add(d);
    if (read.r.duplicateOf) { find("set-duplicate", "warning", [id], `${app.id}: ${id} frames what ${read.r.duplicateOf} already does, so it adds no panels.`); continue; }
    if (!read.r.complete) find("set-incomplete", "error", [id], `${app.id}: ${id} is not framed completely, so joints and fasteners there may have no wood shown behind them.`);
    if (read.kind !== "wall" && app.face !== "top") { find("face", "error", [id], `${app.id}: ${id} frames a ${read.kind}, which is sheathed on its top. State top.`); continue; }
    const bare = read.kind === "wall" ? wallFaces(elements, set, app, units, find) : read.kind === "floor" ? floorFaces(elements, set, units) : roofFaces(elements, set, units);
    const host = "wallId" in read.r ? read.r.wallId : "floorId" in read.r ? read.r.floorId : read.r.roofId;
    if (!host) continue;
    if (bare.length === 0 && read.kind !== "wall" && read.r.complete) find("no-face", "error", [id], `${app.id}: no face of ${host} can be read, so nothing is laid on it.`);
    for (const b of bare) {
      const where = panelPlace({ host, side: b.side, application: app });
      if (only?.laid.has(where)) continue;
      const had = held.get(where);
      if (had !== undefined) { find("laid-twice", "error", [id, host], `${app.id} and ${had} both lay ${app.panel.name} on the ${b.side} of ${host}: only the first is counted.`); continue; }
      held.set(where, app.id);
      const layout = lay(b.face, app);
      if (Math.abs(layout.netMm2 + layout.sliverMm2 - openArea(b.face)) > 100) find("not-covered", "error", [id, host], `${app.id}: the panels on ${host} do not add up to its face.`);
      faces.push({ key: `${app.id}/${host}/${b.side}`, application: app, set: id, host, kind: read.kind, side: b.side, levelId: levelOf(elements, elements[host] ?? set)?.id ?? null, layout, place: b.place });
    }
  }
  for (const other of woodPanelSets(elements)) {
    if (other.id === el.id || !s) continue;
    const mine = new Set(s.applications.flatMap((a) => a.sets.filter((x) => !only || only.framing.has(x)).map((x) => `${x}|${a.face}|${a.panel.name}`)));
    const twice = (readWoodPanelsSettings(other).settings?.applications ?? []).flatMap((a) => a.sets.filter((x) => mine.has(`${x}|${a.face}|${a.panel.name}`)));
    if (twice.length) { deps.add(other.id); find("in-two-sets", "warning", [other.id, ...twice], `${twice.slice(0, 3).join(", ")} ${twice.length === 1 ? "is" : "are"} sheathed with the same panel in ${other.id}: it would be bought twice.`); }
  }

  // Panels alike are bought and cut together, whichever application they are for.
  const pools = new Map<string, { panel: PanelApplication["panel"]; kerfIn: number; faces: PanelledFace[] }>();
  for (const f of faces) {
    const k = JSON.stringify([panelStockKey(f.application.panel), f.application.kerfIn, f.application.spare?.percent ?? 0]);
    const pool = pools.get(k) ?? { panel: f.application.panel, kerfIn: f.application.kerfIn, faces: [] };
    pool.faces.push(f); pools.set(k, pool);
  }
  const buy = [...pools.values()].map(({ panel, kerfIn, faces: on }): PanelPurchase => {
    const size = { lengthMm: panel.lengthIn * IN, widthMm: panel.widthIn * IN };
    const all = on.flatMap((f) => f.layout.panels.map((p): CutPiece & { whole: boolean } => {
      const c = cutSize(p, f.application.strength, (f.application.gapIn ?? 0) * IN);
      return { key: `${f.key}/${p.key}`, lengthMm: Math.min(size.lengthMm, c.lengthMm), widthMm: Math.min(size.widthMm, c.widthMm), whole: p.whole };
    }));
    const cut = cutPanels(all, size, kerfIn * IN);
    const percent = on[0]?.application.spare?.percent ?? 0;
    return {
      panel, applications: [...new Set(on.map((f) => f.application.id))], pieces: all.length, whole: all.filter((p) => p.whole).length,
      netMm2: on.reduce((n, f) => n + f.layout.netMm2, 0), grossMm2: on.reduce((n, f) => n + f.layout.grossMm2, 0),
      sheets: cut.sheets.length, spare: Math.ceil((cut.sheets.length * percent) / 100 - 1e-9), least: cut.least, cut: cut.sheets,
    };
  });
  const nails = (s?.applications ?? []).flatMap((app): PanelNailCount[] => {
    const on = faces.filter((f) => f.application === app);
    if (!app.nailing) { if (on.length) find("nailing-unstated", "error", app.sets, `${app.id} states no fasteners, so none are counted.`); return []; }
    const count = (k: keyof LaidPanel["nails"]) => on.reduce((n, f) => n + f.layout.panels.reduce((m, p) => m + p.nails[k].length, 0), 0);
    return [{ application: app.id, fastener: app.nailing.fastener, source: app.nailing.source, edge: count("edge"), boundary: count("boundary"), field: count("field") }];
  });
  for (const app of s?.applications ?? []) {
    const on = faces.filter((f) => f.application === app);
    const hosts = [...new Set(on.map((f) => f.host))];
    const joint = on.reduce((n, f) => n + f.layout.looseJointMm, 0), edge = on.reduce((n, f) => n + f.layout.looseEdgeMm, 0);
    if (joint > 25) {
      if (app.edges === "blocked" || app.edges === "on_framing") find("joint-loose", "error", hosts, `${app.id}: ${len(joint)} of panel joints have no framing behind them, and the edges are stated as ${app.edges === "blocked" ? "blocked" : "on framing"}. Add blocking there, or move the joints.`);
      else find("joint-loose", "info", hosts, `${app.id}: ${len(joint)} of panel joints cross open framing, as stated (${app.edges.replace(/_/g, " ")}). They get no fasteners.`);
    }
    if (edge > 25) find("edge-loose", "warning", hosts, `${app.id}: ${len(edge)} round the faces and their openings has no framing behind it (a header set back from the face, a lap past the plates, an overhang, an angled edge). It gets no fasteners.`);
    const least = app.leastIn === undefined ? null : app.leastIn * IN;
    const thin = least === null ? [] : on.flatMap((f) => f.layout.panels.filter((p) => Math.min(p.lengthMm, p.widthMm) < least - 0.5).map((p) => `${f.host} ${p.key}`));
    if (thin.length) find("narrow", "warning", hosts, `${app.id}: ${thin.length} piece${thin.length === 1 ? " is" : "s are"} narrower than ${len(least ?? 0)} (${thin.slice(0, 3).join(", ")}). Move the first panel or the joints.`);
  }
  const spare = buy.filter((b) => b.sheets > b.least);
  if (spare.length) find("not-proved-least", "info", [], `${spare.map((b) => `${b.panel.name}: ${b.sheets} panels, and no plan could use fewer than ${b.least}`).join("; ")}.`);
  const rank = { error: 0, warning: 1, info: 2 };
  return { id: el.id, settings: s, faces, buy, nails, findings: findings.sort((a, b) => rank[a.severity] - rank[b.severity]), complete: s !== null && !findings.some((f) => f.severity === "error"), dependsOn: [...deps].filter((d) => d !== el.id && elements[d]).sort() };
}
