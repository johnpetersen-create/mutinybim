// SPDX-License-Identifier: Apache-2.0
import { areaRingsProblem, derivedId, hostVoidsOf, lengthText, levelOf, planHostHoles, signedPolygonArea, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { otherHostMaterial } from "../host-material";
import { isComplete, type FramingFinding } from "../wood-framing/wall-framing-members";
import { wallCornerReach } from "../wood-framing/wall-corner";
import { fitTrusses, trussBeamSupport, type RoofTrussFit } from "../truss-fit";
import { framedSurfaceOf } from "./framed-surface";
import { frameRoof, isConvex, levelJoint, planeZ, type RoofFacetInput, type RoofFramingInput, type RoofMember, type RoofOpeningInput, type RoofPlane, type RoofSupportInput } from "./roof-framing-members";
import { matchCorners, visibleFacets } from "./joined-roofs";
import { sawnStock } from "../wood-floor/floor-framing-settings";
import { isRoofFraming, missingRoofSettings, readRoofSettings, roofSetsByRoof, type ReadRoofSettings } from "./roof-framing-settings";

/**
 * A roof framing set read against its model: the roof's planes (through the
 * kernel's surface faces, so this pack never reads the architecture pack's
 * records), the listed walls and beams, and the members `frameRoof`
 * works out from them, each with a stable id, its plan outline and its sloped
 * top and bottom planes. Every reader (3D, plan, schedule, cut list, checks,
 * save, design) goes through `roofFramingOf`, so they all see the same members.
 *
 * The roof element's underside is taken as the top of the rafters: model the
 * roof as its deck and covering, and its outline to the outside of the eaves.
 *
 * With trusses, nothing is framed: the listed truss parts are checked for fit
 * (bearings on listed walls or beams, running with the slope, under the roof, at no
 * more than the spacing the supplier designed them for). The supplier designs
 * them; no capacity is read or claimed here.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface PlacedRoofMember extends RoofMember {
  readonly id: string;
  /** Its plan outline: a rectangle round the centreline (a post: its section). */
  readonly outline: readonly Vec2[];
  /** World z range, for indexes. */
  readonly zMin: number;
  readonly zMax: number;
}

export interface RoofLoadedArea { readonly hostId: string; readonly facetId: string; readonly loaded: readonly (readonly Vec2[])[]; readonly covered: readonly (readonly Vec2[])[] }

export interface RoofFramingRead {
  readonly framingId: string;
  readonly roofId: string | null;
  readonly settings: ReadRoofSettings;
  readonly system: "rafters" | "trusses";
  readonly members: readonly PlacedRoofMember[];
  readonly trusses: readonly RoofTrussFit[];
  readonly findings: readonly FramingFinding[];
  readonly complete: boolean;
  readonly duplicateOf: string | null;
  readonly saved: boolean;
  readonly stale: boolean;
  /** The roof, the listed supports and trusses and the other sets on the roof: a change to one can change the members. */
  readonly dependsOn: readonly string[];
  readonly openings: readonly { readonly id: string; readonly headerPlies: number; readonly trimmerPlies: number }[];
  /** The roof's planes as framed: id, slope (rise over run) and uphill direction in plan. */
  readonly facets: readonly { readonly id: string; readonly slope: number; readonly uphillDeg: number }[];
  /** Roofs framed together, or one roof with hips or valleys: where each plane carries the roof's load, and where another roof is built over it. */
  readonly areas?: readonly RoofLoadedArea[];
  /** Each whole plane the deck lies on, with the openings cut in it: what is sheathed. Absent when the planes can't be read. */
  readonly deck?: readonly { readonly facet: RoofFacetInput; readonly holes: readonly (readonly Vec2[])[] }[];
  readonly signature: string;
}

/** How closely a listed wall or beam must meet a rafter or the underside of a ridge beam. */
export const ROOF_BEARING_TOLERANCE_MM = 13;

export function roofMemberId(framingId: string, key: string): string {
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
  if (!hit) { hit = roofSetsByRoof(elements); setsIndex.set(elements, hit); }
  return hit;
};

const rect = (a: Vec2, b: Vec2, width: number): Vec2[] => {
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = (-(b.y - a.y) / l) * (width / 2);
  const ny = ((b.x - a.x) / l) * (width / 2);
  return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }];
};

/** A listed wall or beam as a roof support: its footprint and its top along its length; or why it can't be one. `rolled` also reads a beam's catalogue section (cold-formed framing lands on a wide flange; sawn wood needs a nailer first). */
export function roofSupportOf(elements: Elements, id: string, rolled = false): (RoofSupportInput & { readonly met: readonly string[] }) | { readonly error: string } {
  const el = elements[id];
  if (!el) return { error: `support ${id} is not in the model` };
  if (el.kind === "beam") {
    const beam = trussBeamSupport(elements, id, rolled);
    return "error" in beam ? beam : { ...beam, met: [] };
  }
  if (el.kind !== "wall") return { error: `support ${id} is a ${el.kind}: only walls and beams carry roof framing here` };
  const base = levelMm(elements, el);
  const prof = wallBodyProfile(el);
  const L = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) || 1;
  const dir = { x: (el.end.x - el.start.x) / L, y: (el.end.y - el.start.y) / L };
  const topAt = (p: Vec2): number | null => {
    if (!prof) return base + el.height;
    const s = Math.min(L, Math.max(0, (p.x - el.start.x) * dir.x + (p.y - el.start.y) * dir.y));
    for (let i = 1; i < prof.length; i++) {
      const a = prof[i - 1];
      const b = prof[i];
      if (!a || !b || s > b.atMm + 1e-6) continue;
      const k = b.atMm - a.atMm > 1e-6 ? (s - a.atMm) / (b.atMm - a.atMm) : 0;
      return base + a.topMm + (b.topMm - a.topMm) * Math.min(1, Math.max(0, k));
    }
    const last = prof[prof.length - 1];
    return last ? base + last.topMm : null;
  };
  // At a corner the plates run on to the other wall's outside face, past the point where the two centrelines meet.
  const corner = wallCornerReach(elements, el);
  const start = { x: el.start.x - dir.x * corner.start, y: el.start.y - dir.y * corner.start };
  const end = { x: el.end.x + dir.x * corner.end, y: el.end.y + dir.y * corner.end };
  return { id, footprint: rect(start, end, el.thickness), topAt, met: corner.met };
}

/** A facet's underside plane, read from the roof's faces at three points inside it. */
function planeOf(outline: readonly Vec2[], at: (p: Vec2) => number | null): RoofPlane | null {
  const c = { x: outline.reduce((s, p) => s + p.x, 0) / outline.length, y: outline.reduce((s, p) => s + p.y, 0) / outline.length };
  const z0 = at(c);
  const zx = at({ x: c.x + 1, y: c.y });
  const zy = at({ x: c.x, y: c.y + 1 });
  if (z0 === null || zx === null || zy === null) return null;
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return { at: c, z: z0, rise: { x: r(zx - z0), y: r(zy - z0) } };
}

/**
 * The roof before its own openings are cut out of it. A roof's planes come with its holes already taken out, in convex
 * pieces; framing starts from whole planes and frames each opening with headers and trimmers.
 */
function uncutRoof(roof: BimElement): BimElement {
  if (!("holes" in roof)) return roof;
  const { holes: _framedAround, ...whole } = roof as BimElement & { readonly holes?: unknown };
  return whole as BimElement;
}

/** Whether a roof falls to its drains in slope zones, which meet in valleys. */
const hasSlopeZones = (roof: BimElement): boolean => Array.isArray((roof as { readonly zones?: unknown }).zones);

const memo = new WeakMap<BimElement, { readonly elements: Elements; readonly units: UnitSystem | undefined; readonly read: RoofFramingRead }>();

/** The framing a roof framing set describes in this model, or null when `el` is not one. Never throws. */
export function roofFramingOf(elements: Elements, el: BimElement, units?: UnitSystem): RoofFramingRead | null {
  if (!isRoofFraming(el)) return null;
  const hit = memo.get(el);
  if (hit && hit.elements === elements && hit.units === units) return hit.read;
  const read = compute(elements, el, units);
  memo.set(el, { elements, units, read });
  return read;
}

interface ReadRoof { readonly roof: BimElement; readonly whole: BimElement; readonly footprint: readonly Vec2[]; readonly facets: readonly RoofFacetInput[] }

/** The planes of the nth roof framed: f0, f1 for the main roof, r2f0 for the second. */
const facetPrefix = (n: number) => (n > 0 ? `r${n + 1}f` : "f");

/** Whether a plane rises from one of its edges into itself. */
function risesFrom(f: RoofFacetInput, p: Vec2, q: Vec2): boolean {
  const side = signedPolygonArea(f.outline) > 0 ? 1 : -1;
  return side * (-(q.y - p.y) * f.plane.rise.x + (q.x - p.x) * f.plane.rise.y) > 0;
}

/** One roof's whole planes, or why they can't be framed. */
function readPlanes(elements: Elements, roof: BimElement, row: NonNullable<ReturnType<typeof framedSurfaceOf>>, prefix = "f"): ReadRoof | string {
  const own = hasSlopeZones(roof);
  const whole = uncutRoof(roof);
  const footprint = row.footprint(roof, elements);
  const rings = row.planarFacets?.(whole, elements) ?? null;
  if (!footprint || !rings || rings.length === 0) return `Roof ${roof.id}'s planes can't be read: frame it by hand.`;
  // Facets may run past the outline (a hip over a bounding box): framing needs them to fill it exactly.
  const facetArea = rings.reduce((sum, f) => sum + Math.abs(signedPolygonArea(f)), 0);
  const roofArea = Math.abs(signedPolygonArea(footprint));
  if (Math.abs(facetArea - roofArea) > 0.005 * roofArea || (!own && !isConvex(footprint))) {
    return `Roof ${roof.id}'s outline is not one its planes fill (an L-shaped or other non-convex roof), so its valleys can't be read. Draw it as one roof per ridge and frame them together, or frame it by hand.`;
  }
  const facets: RoofFacetInput[] = [];
  for (const [i, drawn] of rings.entries()) {
    const ring = own && signedPolygonArea(drawn) < 0 ? [...drawn].reverse() : drawn;
    const plane = planeOf(ring, (p) => row.faceAt(whole, elements, p)?.underside ?? null);
    const face = row.faceAt(whole, elements, ring.reduce((c, p) => ({ x: c.x + p.x / ring.length, y: c.y + p.y / ring.length }), { x: 0, y: 0 }));
    if (!plane || !face) return `Roof ${roof.id}'s underside can't be read: is its level in the model?`;
    facets.push({ id: `${prefix}${i}`, outline: ring, plane, deckMm: Math.max(0, face.top - face.underside) });
  }
  return { roof, whole, footprint, facets };
}

/** A roof as framing reads it, or several framed together: the planes that show, the openings, and which of ridge, hips and valleys it has. Shared with steel roof framing. */
export interface RoofHost {
  readonly footprint: readonly Vec2[];
  readonly deck: NonNullable<RoofFramingRead["deck"]>;
  readonly ownPlanes: boolean;
  readonly facets: readonly RoofFacetInput[];
  readonly facetInfo: RoofFramingRead["facets"];
  /** Its drawn holes and the voids of what it hosts (a skylight add-on's), in plan: each is framed around. */
  readonly holes: readonly (readonly Vec2[])[];
  readonly hosted: readonly string[];
  /** The planes of the roof the nth hole is in. */
  readonly facetsOfHole: (n: number) => readonly string[];
  /** The openings overlap or leave the roof, in words. */
  readonly openingsProblem: string | null;
  /** The first roof's underside at a place. */
  readonly faceUnder: (p: Vec2) => number | null;
  /** Roofs framed together: the part of each plane the deck lies on, and the part another roof is built over. */
  readonly areas: readonly RoofLoadedArea[];
  readonly joined: boolean;
  readonly needsRidge: boolean;
  readonly needsHips: boolean;
  readonly needsValleys: boolean;
}

/** `ids`: the roof, then those framed together with it. */
export function readRoofHost(elements: Elements, ids: readonly string[], valley: "rafters" | "overbuilt" | null = null): RoofHost | { readonly problem: string; readonly missing?: true } {
  const roofs: ReadRoof[] = [];
  for (const id of ids) {
    const what = id === ids[0] ? "" : "joined ";
    const roof = elements[id];
    const row = framedSurfaceOf(roof);
    if (!roof || !row) return { problem: `The ${what}roof ${id} this framing frames is not a roof in the model${roof?.kind === "slab" ? ": it is a level floor, which structural.frameFloor frames" : ""}.`, missing: true };
    const read = readPlanes(elements, roof, row, facetPrefix(roofs.length));
    if (typeof read === "string") return { problem: read };
    roofs.push(read);
  }
  const main = roofs[0] as ReadRoof;
  const { roof, footprint } = main;
  const rowOf = (r: ReadRoof) => (p: Vec2) => framedSurfaceOf(r.roof)?.faceAt(r.whole, elements, p)?.underside ?? null;
  const faceUnder = rowOf(main);
  // Roofs framed together: what shows of each plane. Built over the main roof, that roof stays whole underneath.
  const joined = roofs.length > 1;
  const seen = joined ? visibleFacets(roofs.map((r) => ({ id: r.roof.id, facets: r.facets }))) : null;
  if (joined && !seen) return { problem: `The planes of ${roofs.map((r) => r.roof.id).join(" and ")} can't be followed where they cross: move or resize one, or frame them by hand.` };
  const overbuilt = joined && valley === "overbuilt";
  const areas: RoofLoadedArea[] = [];
  const cut: RoofFacetInput[] = [];
  const kept: RoofFacetInput[] = [];
  for (const v of seen ?? []) {
    if (overbuilt && v.roofId === roof.id) { kept.push(v.facet); areas.push({ hostId: v.roofId, facetId: v.facet.id, loaded: v.visible, covered: v.covered }); continue; }
    v.visible.forEach((ring, i) => { const id = `${v.facet.id}${i ? String.fromCharCode(97 + i) : ""}`; cut.push({ ...v.facet, id, outline: ring }); areas.push({ hostId: v.roofId, facetId: id, loaded: [ring], covered: [] }); });
  }
  const matched = matchCorners(cut.map((f) => f.outline));
  const facets: RoofFacetInput[] = joined ? [...kept, ...cut.map((f, i) => ({ ...f, outline: matched[i] ?? f.outline }))] : [...main.facets];
  const facetInfo = facets.map((f) => ({ id: f.id, slope: Math.hypot(f.plane.rise.x, f.plane.rise.y), uphillDeg: Math.round((Math.atan2(f.plane.rise.y, f.plane.rise.x) * 180) / Math.PI * 10) / 10 }));
  // Its drawn holes and the voids of what it hosts (a skylight add-on's), in plan: each is framed around.
  const holesBy = roofs.map((r) => planHostHoles(elements, r.roof));
  const holes = holesBy.flat();
  const hosted = roofs.flatMap((r) => hostVoidsOf(elements, r.roof.id).map((v) => v.elementId as string));
  // A hosted void may overlap a drawn hole or another void, or leave the roof: framing round both would frame the overlap twice.
  const ringsProblem = hosted.length > 0 ? roofs.map((r, i) => areaRingsProblem(r.footprint, holesBy[i] ?? [])).find((x) => x) ?? null : null;
  const openingsProblem = ringsProblem ? `Roof ${roof.id}'s openings can't be framed as drawn (its holes and the voids of ${hosted.join(", ")}): ${ringsProblem}. Move or resize the openings so each is separate and inside the roof.` : null;
  // What the roof needs stated: a ridge where facets meet level, hips where they meet sloped.
  let needsRidge = false;
  let needsHips = false;
  let needsValleys = joined;
  for (let i = 0; i < facets.length; i++) for (let j = i + 1; j < facets.length; j++) {
    const a = facets[i] as RoofFacetInput; const b = facets[j] as RoofFacetInput;
    const kinds = a.outline.map((p, k) => {
      const q = a.outline[(k + 1) % a.outline.length] as Vec2;
      const hit = b.outline.some((r, m) => { const t = b.outline[(m + 1) % b.outline.length] as Vec2; const n = (u: Vec2, v: Vec2) => Math.abs(u.x - v.x) < 2 && Math.abs(u.y - v.y) < 2; return (n(p, r) && n(q, t)) || (n(p, t) && n(q, r)); });
      return hit ? (Math.abs(planeZ(a.plane, p) - planeZ(a.plane, q)) < 2 ? levelJoint(a.plane.rise, b.plane.rise, signedPolygonArea(a.outline) > 0 ? { x: p.y - q.y, y: q.x - p.x } : { x: q.y - p.y, y: p.x - q.x }) : risesFrom(a, p, q) ? "valley" : "hip") : null;
    });
    if (kinds.includes("ridge")) needsRidge = true;
    if (kinds.includes("hip")) needsHips = true;
    if (kinds.includes("valley")) needsValleys = true;
  }
  // Past a hip or valley the rafters turn, so nothing there stops a jack's strip: each carries its own plane and no more.
  // A gable's or shed's rafters all run one way, and stop each other's.
  if (!joined && (needsHips || needsValleys)) for (const f of facets) areas.push({ hostId: roof.id, facetId: f.id, loaded: [f.outline], covered: [] });
  if (needsValleys && !joined && roofs.some((r) => hasSlopeZones(r.roof))) return { problem: `Roof ${roof.id} falls to its drains in slope zones: they meet in valleys, which are not framed here. Frame it by hand.` };
  const facetsOfHole = (n: number): readonly string[] => {
    const prefix = facetPrefix(holesBy.findIndex((list) => list.includes(holes[n] ?? [])));
    return facets.filter((f) => f.id.startsWith(prefix)).map((f) => f.id);
  };
  const deck = facets.map((facet) => ({ facet, holes: holesBy[Math.max(0, roofs.findIndex((_, i) => facet.id.startsWith(facetPrefix(i))))] ?? [] }));
  return { deck, ownPlanes: roofs.some((r) => hasSlopeZones(r.roof)), footprint, facets, facetInfo, holes, hosted, facetsOfHole, openingsProblem, faceUnder, areas, joined, needsRidge, needsHips, needsValleys };
}

// Gravity transfer resolves element ids before member keys. Reserve both the
// assembly names used in bearsOn and the individual pieces of each assembly.
function isRoofMemberKey(id: string): boolean {
  return /^(?:RG|H|V|VP)\d+$/.test(id)
    || /^(?:RB|PU|BK)\d+(?:-(?:post-\d+|\d+(?:p\d+)?))?$/.test(id)
    || /^[RJT]E?\d+(?:\.\d+)?[a-z]?(?:-(?:r\d+)?f\d+[a-z]?(?:-lo|-hi)?)?$/.test(id)
    || /^(?:RT|CT)E?\d+(?:-R[GB]\d+)?$/.test(id)
    || /^hole\d+-(?:header-(?:lo|hi)|trimmer-[ab])\d*$/.test(id)
    || /^B(?:r\d+)?f\d+[a-z]?-.+-\d+$/.test(id)
    || id === "apex" || id === "nothing";
}

function compute(elements: Elements, el: BimElement, units: UnitSystem | undefined): RoofFramingRead {
  const say = (mm: number) => lengthText(Math.abs(mm), units);
  const settings = readRoofSettings(el);
  const s = settings.settings;
  const base = { framingId: el.id, roofId: settings.roofId, settings, system: s.system, saved: settings.saved !== null, openings: [] as RoofFramingRead["openings"], trusses: [] as RoofTrussFit[], facets: [] as RoofFramingRead["facets"] };
  const fail = (code: string, message: string, dependsOn: readonly string[] = settings.roofId ? [settings.roofId] : [], duplicateOf: string | null = null): RoofFramingRead => {
    const signature = digest(`${code}|${message}`);
    return { ...base, members: [], findings: [{ code, severity: "error", message, incomplete: true }], complete: false, duplicateOf, stale: settings.saved !== null && settings.saved.signature !== signature, dependsOn, signature };
  };
  if (!settings.roofId) return fail("no-roof", "This roof framing names no roof (struct.roof_framing_roof_id).");
  const ids: string[] = [];
  const twins: BimElement[] = [];
  for (const id of [settings.roofId, ...s.joined]) {
    const what = id === settings.roofId ? "" : "joined ";
    const roof = elements[id];
    const row = framedSurfaceOf(roof);
    if (!roof || !row) return fail("roof-missing", `The ${what}roof ${id} this framing frames is not a roof in the model${roof?.kind === "slab" ? ": it is a level floor, which structural.frameFloor frames" : ""}.`);
    if (ids.includes(id)) return fail("bad-setting", `Roof ${id} is listed twice.`);
    const on = setsOf(elements).get(id) ?? [];
    const first = on[0];
    if (first && first.id !== el.id) return fail("duplicate-set", `Roof ${id} is already framed by ${first.id}. This set (${el.id}) frames nothing: delete it, or move its settings onto ${first.id}.`, [id, first.id], first.id);
    twins.push(...on);
    const inSteel = otherHostMaterial(elements, id, "wood");
    if (inSteel) return fail("framed-in-steel", `Not framed: ${inSteel.words}.`, [id, ...inSteel.setIds]);
    ids.push(id);
  }
  const roof = elements[settings.roofId] as BimElement;
  const host = readRoofHost(elements, ids, s.valley);
  if ("problem" in host) return fail("unsupported-geometry", host.problem);
  const { deck, footprint, facets, facetInfo, holes, hosted, faceUnder, areas, joined, needsRidge, needsHips, needsValleys } = host;
  const findings: FramingFinding[] = settings.problems.map((p) => ({ code: "bad-setting", severity: "error" as const, message: `A stored roof framing setting can't be read: ${p}.`, incomplete: true }));
  if (host.openingsProblem) findings.push({ code: "openings-overlap", severity: "error", message: host.openingsProblem, incomplete: true });
  const missing = missingRoofSettings(s, { openings: holes.length > 0, ridge: needsRidge, hips: needsHips, valleys: needsValleys });
  if (missing.length) findings.push({ code: "missing-settings", severity: "error", message: `State ${missing.join("; ")}. Nothing is assumed.`, incomplete: true });
  const supports: RoofSupportInput[] = [];
  const corners: string[] = [];
  for (const id of s.supports) {
    const r = roofSupportOf(elements, id);
    if ("error" in r) findings.push({ code: "bad-support", severity: "error", message: `Roof framing ${el.id}: ${r.error}.`, incomplete: true });
    else if (isRoofMemberKey(id)) {
      const kind = elements[id]?.kind === "beam" ? "beam" : "wall";
      findings.push({ code: "bad-support", severity: "error", message: `${kind === "beam" ? "Beam" : "Wall"} ${id} has the name of a member of this framing. Give the ${kind} another id.`, incomplete: true });
    } else { supports.push(r); corners.push(...r.met); }
  }
  if (joined && s.system === "trusses") findings.push({ code: "bad-setting", severity: "error", message: "Joined roofs are framed with rafters here. Trusses and the valley sets between them are the supplier's.", incomplete: true });
  const roofSig = JSON.stringify([footprint, facets, holes]);
  const supportSig = supports.map((x) => [x.id, x.footprint, x.topAt(x.footprint[0] as Vec2), x.topAt(x.footprint[1] as Vec2)]);
  const finish = (members: PlacedRoofMember[], all: FramingFinding[], extra: Partial<RoofFramingRead>, sigParts: unknown[]): RoofFramingRead => {
    const signature = digest(JSON.stringify([roofSig, supportSig, s, ...sigParts]));
    const stale = settings.saved !== null && settings.saved.signature !== signature;
    if (settings.savedDamaged) all.push({ code: "saved-damaged", severity: "warning", message: "The roof framing's saved-as-parts record can't be read. Save the framing again to replace its parts." });
    else if (stale) all.push({ code: "saved-stale", severity: "warning", message: "The roof framing was saved as parts, and the roof, its openings, its supports or the settings have changed since. Save the framing again to replace the parts." });
    const others = [...new Set(twins)].filter((t) => t.id !== el.id);
    if (others.length) all.push({ code: "framed-twice", severity: "warning", message: `Roof ${roof.id} also has roof framing set(s) ${others.map((t) => t.id).join(", ")}, which frame nothing. Delete them.` });
    const dependsOn = [...new Set([...ids, ...hosted, ...s.supports, ...corners, ...s.trusses, ...others.map((t) => t.id)])].filter((id) => id !== el.id && !!elements[id]);
    return { ...base, facets: facetInfo, deck, ...(areas.length ? { areas } : {}), members, findings: all, complete: isComplete(all), duplicateOf: null, stale, dependsOn, signature, ...extra };
  };

  if (s.system === "trusses") {
    if (findings.length) return finish([], findings, {}, []);
    const fitted = fitTrusses(elements, { ids: s.trusses, supports, footprint, rises: facets.map((f) => f.plane.rise), underAt: faceUnder, say });
    findings.push(...fitted.findings);
    const { fits } = fitted;
    findings.push({ code: "trusses-by-supplier", severity: "info", message: "The trusses are designed by their supplier: their members, plates, bracing and reactions are not checked here." });
    return finish([], findings, { trusses: fits }, [fits.map(({ data: _data, ...f }) => ({ ...f, bearings: f.bearings.map((b) => ({ id: b.id, on: b.on })) }))]);
  }

  const rafter = s.rafter;
  if (!rafter || s.spacingMm === null || findings.some((f) => f.severity === "error")) return finish([], findings, {}, [missing]);
  const openings: RoofOpeningInput[] = [];
  const framed: { id: string; headerPlies: number; trimmerPlies: number }[] = [];
  holes.forEach((ring, i) => {
    const id = `hole${i + 1}`;
    const ov = s.openings[id] ?? {};
    const headerPlies = ov.headerPlies ?? s.headerPlies ?? 2;
    const trimmerPlies = ov.trimmerPlies ?? s.trimmerPlies ?? 2;
    openings.push({ id, outline: ring, headerPlies, trimmerPlies, ...(joined ? { facetIds: host.facetsOfHole(i) } : {}) });
    framed.push({ id, headerPlies, trimmerPlies });
  });
  for (const id of Object.keys(s.openings)) if (!/^hole(\d+)$/.test(id) || Number(id.slice(4)) > holes.length) findings.push({ code: "orphan-override", severity: "warning", openingId: id, message: `The override for ${id} names a hole roof ${roof.id} no longer has.` });
  const ridge = s.ridge && s.ridgeStock ? { kind: s.ridge, stock: s.ridgeStock, postsAt: s.ridge === "beam" ? s.ridgePosts.postsMm : [], ...(s.ridgePosts.byRidge ? { postsBy: s.ridgePosts.byRidge } : {}), post: s.ridgePosts.postSize ? sawnPost(s.ridgePosts.postSize) : null, postBaseZ: s.ridgePosts.postBaseZMm } : null;
  if (s.ridge === "board" && s.ridgePosts.postsMm.length) findings.push({ code: "board-posts", severity: "warning", message: "Ridge posts are stated, but the ridge is a board: a board carries nothing, so the posts are not framed. Make it a beam to carry it on them." });
  if (s.ridgePosts.postSize && ridge && !ridge.post) findings.push({ code: "bad-ridge", severity: "error", message: `The ridge post size "${s.ridgePosts.postSize}" is not a sawn size this framing reads (4x4, 6x6).`, incomplete: true });
  const breakStock = s.breaks ? sawnStock(s.breaks.size) : null;
  const input: RoofFramingInput = {
    unitSystem: units, facets, rafter, hip: s.hip, ridge, spacingMm: s.spacingMm, layoutFrom: s.layoutFrom, supports, openings,
    blockingAtSupports: s.blockingAtSupports, overrides: s.rafters, toleranceMm: ROOF_BEARING_TOLERANCE_MM,
    valley: joined && s.valley && s.valleyStock ? { kind: s.valley, stock: s.valleyStock } : null,
    rafterTies: s.rafterTies, collarTies: s.collarTies,
    purlins: s.purlins.flatMap((p) => { const stock = sawnStock(p.size); return stock ? [{ facetId: p.facetId, upMm: p.upMm, stock, postsAt: p.posts.postsMm, post: p.posts.postSize ? sawnPost(p.posts.postSize) : null, postBaseZ: p.posts.postBaseZMm }] : []; }),
    flatDirectionDeg: s.flatDirectionDeg, ownPlanes: host.ownPlanes,
    breaks: breakStock && s.breaks ? { stock: breakStock, postsAt: s.breaks.postsMm, ...(s.breaks.byBreak ? { postsBy: s.breaks.byBreak } : {}), post: s.breaks.postSize ? sawnPost(s.breaks.postSize) : null, postBaseZ: s.breaks.postBaseZMm } : null,
  };
  const result = frameRoof(input);
  const members = result.members.map((m) => placed(el.id, m));
  return finish(members, [...findings, ...result.findings], { openings: framed }, [openings]);
}

function sawnPost(label: string) {
  const m = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(label);
  const dressed: Record<string, number> = { 4: 3.5, 6: 5.5, 8: 7.25 };
  const a = m ? dressed[m[1] ?? ""] : undefined;
  const b = m ? dressed[m[2] ?? ""] : undefined;
  return a !== undefined && b !== undefined ? { label: `${m?.[1]}x${m?.[2]}`, widthMm: a * 25.4, depthMm: b * 25.4, plies: 1, kind: "sawn" as const } : null;
}

/** A member with its id, plan outline and z range. */
export function placed(framingId: string, m: RoofMember): PlacedRoofMember {
  if (m.role === "post") {
    const hw = m.widthMm / 2;
    const hd = m.depthMm / 2;
    const outline = [{ x: m.a.x - hw, y: m.a.y - hd }, { x: m.a.x + hw, y: m.a.y - hd }, { x: m.a.x + hw, y: m.a.y + hd }, { x: m.a.x - hw, y: m.a.y + hd }];
    return { ...m, id: roofMemberId(framingId, m.key), outline, zMin: m.zBottom ?? 0, zMax: m.zTop ?? 0 };
  }
  const outline = rect(m.a, m.b, m.widthMm);
  const zs = outline.map((p) => planeZ(m.top, p));
  return { ...m, id: roofMemberId(framingId, m.key), outline, zMin: Math.min(...zs) - m.dropMm, zMax: Math.max(...zs) };
}
