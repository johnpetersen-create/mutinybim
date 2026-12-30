// SPDX-License-Identifier: Apache-2.0
import { areaRingsProblem, beamPlanOutline, beamTopZ, catalogueSectionOf, derivedId, hostVoidsOf, levelOf, memberSectionOutline, planHostHoles, sectionOutlineBox, slabIsSloped, slabTop, lengthText, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { otherHostMaterial } from "../host-material";
import { isComplete, type FramingFinding } from "../wood-framing/wall-framing-members";
import { frameFloor, memberCorners, type FloorFramingInput, type FloorGirderInput, type FloorMember, type FloorOpeningInput, type FloorSupportInput } from "./floor-framing-members";
import { floorSetsByFloor, isFloorFraming, missingFloorSettings, readFloorSettings, sawnStock, type ReadFloorSettings } from "./floor-framing-settings";

/**
 * A floor framing set read against its model: the floor (a slab) and its
 * holes (drawn, or cut by what it hosts), the walls and beams it is said to bear on, and the members
 * `frameFloor` works out from them, each with a stable id and its corners in
 * plan. Every reader (3D, plan, schedule, cut list, checks, save, design)
 * goes through `floorFramingOf`, so they all see the same members.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface PlacedFloorMember extends FloorMember {
  readonly id: string;
  readonly outline: readonly Vec2[];
  /** Above the framing set's level floor (add the floor elevation for world z). */
  readonly zBottom: number;
  readonly zTop: number;
}

export interface FloorFramingRead {
  readonly framingId: string;
  readonly floorId: string | null;
  readonly settings: ReadFloorSettings;
  readonly members: readonly PlacedFloorMember[];
  readonly findings: readonly FramingFinding[];
  readonly complete: boolean;
  readonly duplicateOf: string | null;
  readonly saved: boolean;
  readonly stale: boolean;
  /** The floor, the listed supports and the other sets on the floor: a change to one can change the members. */
  readonly dependsOn: readonly string[];
  /** The hole numbers framed as openings: the slab's drawn holes in order, then the voids of what it hosts. */
  readonly openings: readonly { readonly id: string; readonly headerPlies: number; readonly trimmerPlies: number }[];
  /** World mm of the top of the joists (the floor's underside). */
  readonly joistTopMm: number | null;
  readonly signature: string;
}

/** Within this, a support's top is at the underside of the joists (or, for a flush beam, at their top). */
export const BEARING_TOLERANCE_MM = 13;

export function floorMemberId(framingId: string, key: string): string {
  return derivedId(`${framingId}~${key}`);
}

function digest(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const levelMm = (elements: Elements, el: BimElement): number => levelOf(elements, el)?.elevationMm ?? 0;

const setsIndex = new WeakMap<Elements, Map<string, BimElement[]>>();
const setsOf = (elements: Elements) => {
  let hit = setsIndex.get(elements);
  if (!hit) { hit = floorSetsByFloor(elements); setsIndex.set(elements, hit); }
  return hit;
};

/** A floor's own frame: `d` runs along the joists and `n` across them. Shared with steel floor framing, as are the readers below. */
export interface FloorFrame { readonly d: Vec2; readonly n: Vec2 }
type Frame = FloorFrame;
export const floorFrameAt = (directionDeg: number): FloorFrame => {
  const rad = (directionDeg * Math.PI) / 180;
  return { d: { x: Math.cos(rad), y: Math.sin(rad) }, n: { x: -Math.sin(rad), y: Math.cos(rad) } };
};
export const toFloorFrame = (f: Frame, p: Vec2): Vec2 => ({ x: p.x * f.d.x + p.y * f.d.y, y: p.x * f.n.x + p.y * f.n.y });
export const fromFloorFrame = (f: Frame, u: number, v: number): Vec2 => ({ x: u * f.d.x + v * f.n.x, y: u * f.d.y + v * f.n.y });

/** A support's plan rectangle in the floor's frame. */
function supportRect(a: Vec2, b: Vec2, width: number, frame: Frame): Vec2[] {
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = (-(b.y - a.y) / l) * (width / 2);
  const ny = ((b.x - a.x) / l) * (width / 2);
  return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }].map((p) => toFloorFrame(frame, p));
}

/**
 * Flat horizontal segments of a stepped or sloped wall profile whose top sits within
 * `BEARING_TOLERANCE_MM` of `targetMm`. Interpolates `topMm` before clamping to `[0, len]`,
 * skips vertical steps and sloped segments, and merges contiguous flat runs within tolerance.
 */
function flatWallSegmentsAt(el: Extract<BimElement, { kind: "wall" }>, base: number, prof: readonly { readonly atMm: number; readonly topMm: number }[], targetMm: number, frame: Frame): FloorSupportInput[] {
  const dx = el.end.x - el.start.x;
  const dy = el.end.y - el.start.y;
  const len = Math.hypot(dx, dy);
  if (len <= 0.5) return [];
  // Measure each uninterrupted rise or fall before testing the target height. Subdividing
  // a ramp must never turn the part near the underside into a shelf.
  const runs: { s0: number; s1: number; t0: number; t1: number }[] = [];
  for (let i = 1; i < prof.length; i++) {
    const a = prof[i - 1];
    const b = prof[i];
    if (!a || !b || b.atMm <= a.atMm) continue;
    const s0 = Math.max(0, a.atMm);
    const s1 = Math.min(len, b.atMm);
    if (s1 <= s0) continue;
    const topAt = (s: number) => a.topMm + ((b.topMm - a.topMm) * (s - a.atMm)) / (b.atMm - a.atMm);
    const t0 = topAt(s0);
    const t1 = topAt(s1);
    const prev = runs.at(-1);
    if (prev && prev.s1 === s0 && Math.abs(prev.t1 - t0) < 1e-6 && Math.sign(prev.t1 - prev.t0) === Math.sign(t1 - t0)) {
      prev.s1 = s1;
      prev.t1 = t1;
    } else {
      runs.push({ s0, s1, t0, t1 });
    }
  }
  const spans: { s0: number; s1: number; lo: number; hi: number }[] = [];
  for (const { s0, s1, t0, t1 } of runs) {
    const lo = Math.min(t0, t1);
    const hi = Math.max(t0, t1);
    if (s1 - s0 <= 0.5 || hi - lo > BEARING_TOLERANCE_MM) continue;
    if (Math.abs(base + t0 - targetMm) > BEARING_TOLERANCE_MM || Math.abs(base + t1 - targetMm) > BEARING_TOLERANCE_MM) continue;
    const prev = spans.at(-1);
    if (prev && s0 === prev.s1 && Math.max(prev.hi, hi) - Math.min(prev.lo, lo) <= BEARING_TOLERANCE_MM) {
      prev.s1 = s1;
      prev.lo = Math.min(prev.lo, lo);
      prev.hi = Math.max(prev.hi, hi);
    } else {
      spans.push({ s0, s1, lo, hi });
    }
  }
  const pointAt = (s: number): Vec2 => ({ x: el.start.x + (dx * s) / len, y: el.start.y + (dy * s) / len });
  return spans.map(({ s0, s1 }) => ({ id: el.id, footprint: supportRect(pointAt(s0), pointAt(s1), el.thickness, frame), bears: true, stepped: true }));
}

/**
 * A listed support read in the floor's frame, returning one row per flat bearing segment on a stepped wall
 * (or the single reason nothing bears). `rolled` also takes a beam whose size is only its catalogue section.
 */
export function floorSupportsOf(elements: Elements, id: string, frame: Frame, undersideMm: number, topMm: number, units: UnitSystem | undefined, rolled = false): FloorSupportInput[] | { readonly error: string } {
  const el = elements[id];
  if (el?.kind === "wall") {
    const prof = wallBodyProfile(el);
    if (prof) {
      const tops = prof.map((p) => p.topMm);
      if (Math.max(...tops) - Math.min(...tops) > BEARING_TOLERANCE_MM) {
        const segs = flatWallSegmentsAt(el, levelMm(elements, el), prof, undersideMm, frame);
        if (segs.length > 0) return segs;
      }
    }
  }
  const r = floorSupportOf(elements, id, frame, undersideMm, topMm, units, rolled);
  return "error" in r ? r : [r];
}

/** True when any girder piece actually bears on non-post support `id`. */
export const girderBearsOn = (members: readonly FloorMember[], id: string): boolean =>
  members.some((m) => m.role === "girder" && ((m.bearsOn?.[0] === id && !m.postEnds?.[0]) || (m.bearsOn?.[1] === id && !m.postEnds?.[1])));

/**
 * A listed support read in the floor's frame, or the reason it supports nothing. `rolled` also takes a beam whose size
 * is only its catalogue section: cold-formed joists land on a wide flange, and sawn ones need a nailer first.
 */
export function floorSupportOf(elements: Elements, id: string, frame: Frame, undersideMm: number, topMm: number, units: UnitSystem | undefined, rolled = false): FloorSupportInput | { readonly error: string } {
  const el = elements[id];
  if (!el) return { error: `support ${id} is not in the model` };
  const words = (mm: number) => `${lengthText(Math.abs(mm), units)} ${mm > 0 ? "above" : "below"}`;
  if (el.kind === "wall") {
    const prof = wallBodyProfile(el);
    const tops = prof ? prof.map((p) => p.topMm) : [el.height];
    const lo = Math.min(...tops);
    const hi = Math.max(...tops);
    const base = levelMm(elements, el);
    const footprint = supportRect(el.start, el.end, el.thickness, frame);
    if (hi - lo > BEARING_TOLERANCE_MM) return { id, footprint, bears: false, why: `wall ${id} has a sloped or stepped top` };
    const off = base + hi - undersideMm;
    if (Math.abs(off) > BEARING_TOLERANCE_MM) return { id, footprint, bears: false, why: `the top of wall ${id} is ${words(off)} the underside of the joists` };
    return { id, footprint, bears: true };
  }
  if (el.kind === "beam") {
    const section = rolled ? catalogueSectionOf(el, elements) : null;
    const box = beamSectionBox(el) ?? (section ? sectionOutlineBox(section.outline) : null);
    if (!box) return { error: `beam ${id} has no section size to bear on` };
    if ((el.placement?.kind === "line" ? (el.placement.rollDeg ?? 0) % 360 : 0) !== 0) return { id, footprint: supportRect(el.start, el.end, box.width, frame), bears: false, why: `beam ${id} is rolled, so its top is not level across` };
    const z = beamTopZ(el, levelMm(elements, el), box.depth);
    const outline = beamPlanOutline(el, elements, box.width);
    if (!outline) return { error: `beam ${id} has no usable bearing footprint` };
    const footprint = outline.map(p => toFloorFrame(frame, p));
    if (Math.abs(z.start - z.end) > BEARING_TOLERANCE_MM) return { id, footprint, bears: false, why: `beam ${id} slopes` };
    // A dropped beam carries the joists on its top; a flush beam carries them in hangers, its top at theirs.
    if (Math.abs(z.start - undersideMm) <= BEARING_TOLERANCE_MM) return { id, footprint, bears: true };
    if (Math.abs(z.start - topMm) <= BEARING_TOLERANCE_MM) return { id, footprint, bears: true, hangs: true };
    return { id, footprint, bears: false, why: `the top of beam ${id} is ${words(z.start - undersideMm)} the underside of the joists, and not at their top` };
  }
  return { error: `support ${id} is a ${el.kind}: only walls and beams carry floor joists here` };
}

/**
 * A listed support read at a dropped girder's underside. Reuses `floorSupportsOf` (including flat segments
 * of a stepped wall). Keep non-bearing rows for the saved steel layout signature. The
 * layout checks `bears` before crediting any seat.
 */
export function floorGirderSupportsOf(elements: Elements, id: string, frame: Frame, undersideMm: number, topMm: number, units: UnitSystem | undefined, rolled = false): FloorSupportInput[] {
  const r = floorSupportsOf(elements, id, frame, undersideMm, topMm, units, rolled);
  return "error" in r ? [] : r.filter((x) => !x.hangs);
}

/** The common slab footprint used by wood and cold-formed steel layouts. */
export function floorFramingOpenings(elements: Elements, slab: Extract<BimElement, { kind: "slab" }>) {
  // Every hole in the floor: drawn, or cut by something it hosts (a stair opening, a shaft), as the kernel resolves them.
  const holes = planHostHoles(elements, slab);
  const hosted = hostVoidsOf(elements, slab.id).map((v) => v.elementId);
  const ringsProblem = hosted.length > 0 ? areaRingsProblem(slab.outline, holes) : null;
  const problem = ringsProblem ? `Floor ${slab.id}'s openings can't be framed as drawn (its holes and the voids of ${hosted.join(", ")}): ${ringsProblem}.` : null;
  return { holes, hosted, problem };
}

/** A hole's extents in the floor's frame, and whether it is a rectangle square to the joists, the only kind framed. */
export function floorHoleBox(ring: readonly Vec2[], frame: FloorFrame): { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number; readonly square: boolean } {
  const pts = ring.map((p) => toFloorFrame(frame, p));
  const us = pts.map((p) => p.x);
  const vs = pts.map((p) => p.y);
  const square = pts.length === 4 && pts.every((p, k) => {
    const q = pts[(k + 1) % 4];
    return !!q && (Math.abs(p.x - q.x) < 0.5 || Math.abs(p.y - q.y) < 0.5);
  });
  return { u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs), square };
}

/** Why a floor can't be framed as a flat deck on joists, or null. */
export function floorNotFramed(slab: Extract<BimElement, { kind: "slab" }>, material: "wood" | "steel"): string | null {
  if (slabIsSloped(slab) && material === "wood") return `Floor ${slab.id} slopes: its joists would not be level, and every bearing here is read as level. Frame it as a sloped plane with structural.frameRoof, whose rafters are then its joists and carry the floor's loads.`;
  if (slabIsSloped(slab)) return `Floor ${slab.id} slopes: a sloped ${material} floor is not framed here. Frame it by hand.`;
  if (slab.edgeThickenings?.length) return `Floor ${slab.id} has thickened edges, which a ${material} floor does not: not framed.`;
  return null;
}

/**
 * A beam's section box, mm: its drawn outline's box, or else the plain rectangle its stated width and depth draw
 * (`Beam.sectionOutline`: absent, the beam is a rectangle of widthMm x depthMm). Null when it states neither.
 */
export function beamSectionBox(el: BimElement): { readonly width: number; readonly depth: number } | null {
  if (el.kind !== "beam") return null;
  const outline = memberSectionOutline(el);
  if (outline) return sectionOutlineBox(outline);
  const ok = (v: number | undefined) => typeof v === "number" && Number.isFinite(v) && v > 0;
  return ok(el.widthMm) && ok(el.depthMm) ? { width: el.widthMm as number, depth: el.depthMm as number } : null;
}

const memo = new WeakMap<BimElement, { readonly elements: Elements; readonly units: UnitSystem | undefined; readonly read: FloorFramingRead }>();

/** The framing a floor framing set describes in this model, or null when `el` is not one. Never throws. */
export function floorFramingOf(elements: Elements, el: BimElement, units?: UnitSystem): FloorFramingRead | null {
  if (!isFloorFraming(el)) return null;
  const hit = memo.get(el);
  if (hit && hit.elements === elements && hit.units === units) return hit.read;
  const read = compute(elements, el, units);
  memo.set(el, { elements, units, read });
  return read;
}

function compute(elements: Elements, el: BimElement, units: UnitSystem | undefined): FloorFramingRead {
  const settings = readFloorSettings(el);
  const s = settings.settings;
  const base = { framingId: el.id, floorId: settings.floorId, settings, saved: settings.saved !== null, openings: [] as FloorFramingRead["openings"], joistTopMm: null };
  const fail = (code: string, message: string, dependsOn: readonly string[] = settings.floorId ? [settings.floorId] : [], duplicateOf: string | null = null): FloorFramingRead => {
    const signature = digest(`${code}|${message}`);
    return { ...base, members: [], findings: [{ code, severity: "error", message, incomplete: true }], complete: false, duplicateOf, stale: settings.saved !== null && settings.saved.signature !== signature, dependsOn, signature };
  };
  if (!settings.floorId) return fail("no-floor", "This floor framing names no floor (struct.floor_framing_floor_id).");
  const slab = elements[settings.floorId];
  if (!slab || slab.kind !== "slab") return fail("floor-missing", `The floor ${settings.floorId} this framing frames is not a floor (slab) in the model.`);
  const twins = setsOf(elements).get(slab.id) ?? [];
  const first = twins[0];
  if (first && first.id !== el.id) return fail("duplicate-set", `Floor ${slab.id} is already framed by ${first.id}. This set (${el.id}) frames nothing: delete it, or move its settings onto ${first.id}.`, [slab.id, first.id], first.id);
  const inSteel = otherHostMaterial(elements, slab.id, "wood");
  if (inSteel) return fail("framed-in-steel", `Not framed: ${inSteel.words}.`, [slab.id, ...inSteel.setIds]);
  const cant = floorNotFramed(slab, "wood");
  if (cant) return fail("unsupported-floor", cant);
  const { holes, hosted, problem } = floorFramingOpenings(elements, slab);
  const findings: FramingFinding[] = settings.problems.map((p) => ({ code: "bad-setting", severity: "error" as const, message: `A stored floor framing setting can't be read: ${p}.`, incomplete: true }));
  if (problem) findings.push({ code: "openings-overlap", severity: "error", message: problem, incomplete: true });
  const missing = missingFloorSettings(s, holes.length > 0);
  if (missing.length) findings.push({ code: "missing-settings", severity: "error", message: `State ${missing.join("; ")}. Nothing is assumed.`, incomplete: true });
  const joist = s.joist;
  const rim = s.rim;
  if (!joist || !rim || s.spacingMm === null || s.directionDeg === null || findings.length) {
    const signature = digest(JSON.stringify([slab.outline, holes, settings.problems, missing]));
    return { ...base, members: [], findings, complete: false, duplicateOf: null, stale: settings.saved !== null && settings.saved.signature !== signature, dependsOn: [slab.id, ...hosted, ...s.supports], signature };
  }
  const frame = floorFrameAt(s.directionDeg);
  const floorTop = levelMm(elements, slab) + slabTop(slab).topMm;
  const joistTop = floorTop - slab.thickness;
  const underside = joistTop - joist.depthMm;
  const supports: FloorSupportInput[] = [];
  for (const id of s.supports) {
    const r = floorSupportsOf(elements, id, frame, underside, joistTop, units);
    if ("error" in r) findings.push({ code: "bad-support", severity: "error", message: `Floor framing ${el.id}: ${r.error}.`, incomplete: true });
    else supports.push(...r);
  }
  const outline = slab.outline.map((p) => toFloorFrame(frame, p));
  const uMin = Math.min(...outline.map((p) => p.x));
  const vMin = Math.min(...outline.map((p) => p.y));
  const vMax = Math.max(...outline.map((p) => p.y));
  const listed = new Set(s.supports);
  const girders: FloorGirderInput[] = [];
  const girderSupports: Record<string, readonly FloorSupportInput[]> = {};
  for (const g of s.girders) {
    const stock = sawnStock(g.size);
    const post = g.postSize ? sawnStock(g.postSize) : null;
    if (!stock) { findings.push({ code: "bad-girder", severity: "error", message: `Girder ${g.id}: "${g.size}" is not a sawn or built-up size this framing reads (3-2x10).`, incomplete: true }); continue; }
    if (g.postSize && !post) { findings.push({ code: "bad-girder", severity: "error", message: `Girder ${g.id}: the post size "${g.postSize}" is not a sawn size this framing reads (4x4, 6x6).`, incomplete: true }); continue; }
    if (g.postsMm.length && g.postBaseMm === null) { findings.push({ code: "bad-girder", severity: "error", message: `Girder ${g.id}: state where its posts stand (post_base_mm, below the top of the joists).`, incomplete: true }); continue; }
    girders.push({ id: g.id, atU: toFloorFrame(frame, { x: g.x, y: g.y }).x, stock, postsAt: g.postsMm, post, postBaseZ: g.postBaseMm ?? -joist.depthMm * 4 });
    const seats = [...listed].flatMap((id) => floorGirderSupportsOf(elements, id, frame, underside - stock.depthMm, joistTop, units)).filter((r) => r.bears);
    if (seats.length) girderSupports[g.id] = seats;
  }
  const openings: FloorOpeningInput[] = [];
  const framedOpenings: { id: string; headerPlies: number; trimmerPlies: number }[] = [];
  holes.forEach((ring, i) => {
    const id = `hole${i + 1}`;
    const ov = s.openings[id] ?? {};
    const { square, ...box } = floorHoleBox(ring, frame);
    const pts = ring.map((p) => toFloorFrame(frame, p));
    // Every corner has to be on the frame round it: a corner inside it would have nothing to hang from.
    const follows = !square && ov.follow === true && pts.every((p) => Math.abs(p.x - box.u0) < 0.5 || Math.abs(p.x - box.u1) < 0.5 || Math.abs(p.y - box.v0) < 0.5 || Math.abs(p.y - box.v1) < 0.5);
    if (!square && ov.follow && !follows) findings.push({ code: "opening-not-followed", severity: "error", incomplete: true, openingId: id, message: `Floor opening ${id} has a corner inside the square frame round it, with no header or trimmer there to hang from, so its headers can't follow its edges. Frame it square (leave out follow), or split it.` });
    if (!square && !ov.follow) findings.push({ code: "opening-squared", severity: "info", openingId: id, message: `Floor opening ${id} is not a rectangle square to the joists: its headers and trimmers frame the smallest one around it, ${lengthText(box.u1 - box.u0, units)} along the joists by ${lengthText(box.v1 - box.v0, units)} across. Framing to the hole's own edges is by hand.` });
    const headerPlies = ov.headerPlies ?? s.headerPlies ?? 2;
    const trimmerPlies = ov.trimmerPlies ?? s.trimmerPlies ?? 2;
    openings.push({ id, ...box, headerPlies, trimmerPlies, ...(follows ? { ring: pts } : {}) });
    framedOpenings.push({ id, headerPlies, trimmerPlies });
  });
  for (const id of Object.keys(s.openings)) if (!/^hole(\d+)$/.test(id) || Number(id.slice(4)) > holes.length) findings.push({ code: "orphan-override", severity: "warning", openingId: id, message: `The override for ${id} names a hole floor ${slab.id} no longer has.` });
  const input: FloorFramingInput = {
    unitSystem: units, outline, joist, rim, spacingMm: s.spacingMm, layoutFrom: s.layoutFrom, supports, girders, girderSupports, openings,
    blockingAtSupports: s.blockingAtSupports, blockingRows: s.blockingRows, bridgingRows: s.bridgingRows, overrides: s.joists, ...(s.cantilevers ? { cantilevers: s.cantilevers } : {}), ...(s.curvedRim ? { curvedRim: true } : {}),
  };
  const result = frameFloor(input);
  // Gravity transfer resolves a model id before a local member or assembly name.
  // Refuse the entire ambiguous layout so even a partial load path cannot use it.
  const collision = girders.find((g) => listed.has(g.id))?.id
    ?? result.members.find((m) => listed.has(m.key))?.key
    ?? openings.flatMap(({ id }) => [`H-${id}`, `${id}-trimmer-a`, `${id}-trimmer-b`]).find((key) => listed.has(key));
  if (collision) return fail("bad-support", `Support ${collision} shares its name with a floor framing member. Give the support or girder a different name.`, [slab.id, ...hosted, ...listed]);
  for (const r of supports) {
    if (!r.bears && !girderBearsOn(result.members, r.id)) {
      findings.push({ code: "support-not-bearing", severity: "warning", message: `${r.why ?? `support ${r.id} does not bear`}: it carries no joists.` });
    }
  }
  const zOff = joistTop - levelMm(elements, el);
  const members: PlacedFloorMember[] = result.members.map((m) => ({
    ...m,
    id: floorMemberId(el.id, m.key),
    outline: memberCorners(m).map((p) => fromFloorFrame(frame, p.x, p.y)),
    zBottom: zOff + m.z0,
    zTop: zOff + m.z1,
  }));
  const signature = digest(JSON.stringify([slab.outline, holes, slab.thickness, floorTop, supports, ...(Object.keys(girderSupports).length ? [girderSupports] : []), s, uMin, vMin, vMax]));
  const all = [...findings, ...result.findings];
  const stale = settings.saved !== null && settings.saved.signature !== signature;
  if (settings.savedDamaged) all.push({ code: "saved-damaged", severity: "warning", message: "The floor framing's saved-as-parts record can't be read. Save the framing again to replace its parts." });
  else if (stale) all.push({ code: "saved-stale", severity: "warning", message: "The floor framing was saved as parts, and the floor, its openings, its supports or the settings have changed since. Save the framing again to replace the parts." });
  if (twins.length > 1) all.push({ code: "framed-twice", severity: "warning", message: `Floor ${slab.id} also has floor framing set(s) ${twins.slice(1).map((t) => t.id).join(", ")}, which frame nothing. Delete them.` });
  const dependsOn = [...new Set([slab.id, ...hosted, ...s.supports, ...twins.map((t) => t.id)])].filter((id) => id !== el.id && !!elements[id]);
  return { ...base, openings: framedOpenings, joistTopMm: joistTop, members, findings: all, complete: isComplete(all), duplicateOf: null, stale, dependsOn, signature };
}
