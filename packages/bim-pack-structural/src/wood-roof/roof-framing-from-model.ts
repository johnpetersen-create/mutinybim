// SPDX-License-Identifier: Apache-2.0
import { areaRingsProblem, derivedId, elementsOfKind, hostVoidsOf, lengthText, levelOf, planHostHoles, signedPolygonArea, surfaceFaceRow, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { isComplete, type FramingFinding } from "../wood-framing/wall-framing-members";
import { wallCornerReach } from "../wood-framing/wall-corner";
import type { WoodTrussData } from "../wood-truss";
import { readWoodTruss } from "../wood-truss-part";
import { frameRoof, isConvex, planeZ, type RoofFacetInput, type RoofFramingInput, type RoofMember, type RoofOpeningInput, type RoofPlane, type RoofSupportInput } from "./roof-framing-members";
import { matchCorners, visibleFacets } from "./joined-roofs";
import { sawnStock } from "../wood-floor/floor-framing-settings";
import { isRoofFraming, missingRoofSettings, readRoofSettings, type ReadRoofSettings } from "./roof-framing-settings";

/**
 * A roof framing set read against its model: the roof's planes (through the
 * kernel's surface faces, so this pack never reads the architecture pack's
 * records), the walls it is said to bear on, and the members `frameRoof`
 * works out from them, each with a stable id, its plan outline and its sloped
 * top and bottom planes. Every reader (3D, plan, schedule, cut list, checks,
 * save, design) goes through `roofFramingOf`, so they all see the same members.
 *
 * The roof element's underside is taken as the top of the rafters: model the
 * roof as its deck and covering, and its outline to the outside of the eaves.
 *
 * With trusses, nothing is framed: the listed truss parts are checked for fit
 * (bearings on listed walls, running with the slope, under the roof, at no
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

export interface RoofTrussFit {
  readonly partId: string;
  readonly mark: string;
  readonly supplier: string | null;
  readonly spanMm: number;
  readonly plies: number;
  /** Each bearing: the wall it sits on, or null. */
  readonly bearings: readonly { readonly id: string; readonly on: string | null; readonly at: Vec2; readonly zMm: number }[];
  /** What its shop drawing says, as entered. */
  readonly data: WoodTrussData;
}

export interface RoofLoadedArea { readonly facetId: string; readonly loaded: readonly (readonly Vec2[])[]; readonly covered: readonly (readonly Vec2[])[] }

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
  /** Roofs framed together: where each plane carries the roof's load, and where another roof is built over it. */
  readonly areas?: readonly RoofLoadedArea[];
  readonly signature: string;
}

/** Within this, a wall's top meets the rafters, a ridge beam's supports meet its underside, and a truss seat meets its wall. */
export const ROOF_BEARING_TOLERANCE_MM = 13;
/** Within this, a truss's peak is at the roof's underside. */
const TRUSS_FIT_MM = 25;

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

/** Every roof framing set by each roof it frames (its own and those joined to it), sorted by id: the first frames it. */
export function roofSetsByRoof(elements: Elements): Map<string, BimElement[]> {
  const out = new Map<string, BimElement[]>();
  // The kind index, reused across revisions: this runs on every edit.
  for (const el of elementsOfKind(elements, "component")) {
    if (!isRoofFraming(el)) continue;
    const { roofId, settings } = readRoofSettings(el);
    for (const id of new Set(roofId ? [roofId, ...settings.joined] : [])) {
      const list = out.get(id);
      if (list) list.push(el);
      else out.set(id, [el]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}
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

/** A listed wall as a roof support: its footprint and its top along its length; or why it can't be one. */
function supportOf(elements: Elements, id: string): (RoofSupportInput & { readonly met: readonly string[] }) | { readonly error: string } {
  const el = elements[id];
  if (!el) return { error: `support ${id} is not in the model` };
  if (el.kind !== "wall") return { error: `support ${id} is a ${el.kind}: only walls carry rafters here (a ridge beam's posts are stated on the framing)` };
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
function readPlanes(elements: Elements, roof: BimElement, row: NonNullable<ReturnType<typeof surfaceFaceRow>>, prefix = "f"): ReadRoof | string {
  if (hasSlopeZones(roof)) return `Roof ${roof.id} falls to its drains in slope zones: they meet in valleys, which are not framed here. Frame it by hand.`;
  const whole = uncutRoof(roof);
  const footprint = row.footprint(roof, elements);
  const rings = row.planarFacets?.(whole, elements) ?? null;
  if (!footprint || !rings || rings.length === 0) return `Roof ${roof.id}'s planes can't be read: frame it by hand.`;
  // Facets may run past the outline (a hip over a bounding box): framing needs them to fill it exactly.
  const facetArea = rings.reduce((sum, f) => sum + Math.abs(signedPolygonArea(f)), 0);
  const roofArea = Math.abs(signedPolygonArea(footprint));
  if (Math.abs(facetArea - roofArea) > 0.005 * roofArea || !isConvex(footprint)) {
    return `Roof ${roof.id}'s outline is not one its planes fill (an L-shaped or other non-convex roof), so its valleys can't be read. Draw it as one roof per ridge and frame them together (struct.roof_joined), or frame it by hand.`;
  }
  const facets: RoofFacetInput[] = [];
  for (const [i, ring] of rings.entries()) {
    const plane = planeOf(ring, (p) => row.faceAt(whole, elements, p)?.underside ?? null);
    const face = row.faceAt(whole, elements, ring.reduce((c, p) => ({ x: c.x + p.x / ring.length, y: c.y + p.y / ring.length }), { x: 0, y: 0 }));
    if (!plane || !face) return `Roof ${roof.id}'s underside can't be read: is its level in the model?`;
    facets.push({ id: `${prefix}${i}`, outline: ring, plane, deckMm: Math.max(0, face.top - face.underside) });
  }
  return { roof, whole, footprint, facets };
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
  const roofs: ReadRoof[] = [];
  const twins: BimElement[] = [];
  for (const id of [settings.roofId, ...s.joined]) {
    const what = id === settings.roofId ? "" : "joined ";
    const roof = elements[id];
    const row = roof ? surfaceFaceRow(roof.kind) : null;
    if (!roof || !row || row.role !== "roof") return fail("roof-missing", `The ${what}roof ${id} this framing frames is not a roof in the model.`);
    if (roofs.some((r) => r.roof.id === id)) return fail("bad-setting", `Roof ${id} is listed twice.`);
    const on = setsOf(elements).get(id) ?? [];
    const first = on[0];
    if (first && first.id !== el.id) return fail("duplicate-set", `Roof ${id} is already framed by ${first.id}. This set (${el.id}) frames nothing: delete it, or move its settings onto ${first.id}.`, [id, first.id], first.id);
    twins.push(...on);
    const read = readPlanes(elements, roof, row, facetPrefix(roofs.length));
    if (typeof read === "string") return fail("unsupported-geometry", read);
    roofs.push(read);
  }
  const main = roofs[0] as ReadRoof;
  const { roof, footprint } = main;
  const rowOf = (r: ReadRoof) => (p: Vec2) => surfaceFaceRow(r.roof.kind)?.faceAt(r.whole, elements, p)?.underside ?? null;
  const faceUnder = rowOf(main);
  // Roofs framed together: what shows of each plane. Built over the main roof, that roof stays whole underneath.
  const joined = roofs.length > 1;
  const seen = joined ? visibleFacets(roofs.map((r) => ({ id: r.roof.id, facets: r.facets }))) : null;
  if (joined && !seen) return fail("unsupported-geometry", `The planes of ${roofs.map((r) => r.roof.id).join(" and ")} can't be followed where they cross: move or resize one, or frame them by hand.`);
  const overbuilt = joined && s.valley === "overbuilt";
  const areas: RoofLoadedArea[] = [];
  const cut: RoofFacetInput[] = [];
  const kept: RoofFacetInput[] = [];
  for (const v of seen ?? []) {
    if (overbuilt && v.roofId === roof.id) { kept.push(v.facet); areas.push({ facetId: v.facet.id, loaded: v.visible, covered: v.covered }); continue; }
    v.visible.forEach((ring, i) => { const id = `${v.facet.id}${i ? String.fromCharCode(97 + i) : ""}`; cut.push({ ...v.facet, id, outline: ring }); areas.push({ facetId: id, loaded: [ring], covered: [] }); });
  }
  const matched = matchCorners(cut.map((f) => f.outline));
  const facets: RoofFacetInput[] = joined ? [...kept, ...cut.map((f, i) => ({ ...f, outline: matched[i] ?? f.outline }))] : [...main.facets];
  const facetInfo = facets.map((f) => ({ id: f.id, slope: Math.round(Math.hypot(f.plane.rise.x, f.plane.rise.y) * 10000) / 10000, uphillDeg: Math.round((Math.atan2(f.plane.rise.y, f.plane.rise.x) * 180) / Math.PI * 10) / 10 }));
  // Its drawn holes and the voids of what it hosts (a skylight add-on's), in plan: each is framed around.
  const holesBy = roofs.map((r) => planHostHoles(elements, r.roof));
  const holes = holesBy.flat();
  const hosted = roofs.flatMap((r) => hostVoidsOf(elements, r.roof.id).map((v) => v.elementId as string));
  const findings: FramingFinding[] = settings.problems.map((p) => ({ code: "bad-setting", severity: "error" as const, message: `A stored roof framing setting can't be read: ${p}.`, incomplete: true }));
  // A hosted void may overlap a drawn hole or another void, or leave the roof: framing round both would frame the overlap twice.
  const ringsProblem = hosted.length > 0 ? roofs.map((r, i) => areaRingsProblem(r.footprint, holesBy[i] ?? [])).find((x) => x) ?? null : null;
  if (ringsProblem) findings.push({ code: "openings-overlap", severity: "error", message: `Roof ${roof.id}'s openings can't be framed as drawn (its holes and the voids of ${hosted.join(", ")}): ${ringsProblem}. Move or resize the openings so each is separate and inside the roof.`, incomplete: true });
  // What the roof needs stated: a ridge where facets meet level, hips where they meet sloped.
  let needsRidge = false;
  let needsHips = false;
  let needsValleys = joined;
  for (let i = 0; i < facets.length; i++) for (let j = i + 1; j < facets.length; j++) {
    const a = facets[i] as RoofFacetInput; const b = facets[j] as RoofFacetInput;
    const kinds = a.outline.map((p, k) => {
      const q = a.outline[(k + 1) % a.outline.length] as Vec2;
      const hit = b.outline.some((r, m) => { const t = b.outline[(m + 1) % b.outline.length] as Vec2; const n = (u: Vec2, v: Vec2) => Math.abs(u.x - v.x) < 2 && Math.abs(u.y - v.y) < 2; return (n(p, r) && n(q, t)) || (n(p, t) && n(q, r)); });
      return hit ? (Math.abs(planeZ(a.plane, p) - planeZ(a.plane, q)) < 2 ? "ridge" : risesFrom(a, p, q) ? "valley" : "hip") : null;
    });
    if (kinds.includes("ridge")) needsRidge = true;
    if (kinds.includes("hip")) needsHips = true;
    if (kinds.includes("valley")) needsValleys = true;
  }
  const missing = missingRoofSettings(s, { openings: holes.length > 0, ridge: needsRidge, hips: needsHips, valleys: needsValleys });
  if (missing.length) findings.push({ code: "missing-settings", severity: "error", message: `State ${missing.join("; ")}. Nothing is assumed.`, incomplete: true });
  const supports: RoofSupportInput[] = [];
  const corners: string[] = [];
  for (const id of s.supports) {
    const r = supportOf(elements, id);
    if ("error" in r) findings.push({ code: "bad-support", severity: "error", message: `Roof framing ${el.id}: ${r.error}.`, incomplete: true });
    else { supports.push(r); corners.push(...r.met); }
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
    const dependsOn = [...new Set([...roofs.map((r) => r.roof.id), ...hosted, ...s.supports, ...corners, ...s.trusses, ...others.map((t) => t.id)])].filter((id) => id !== el.id && !!elements[id]);
    return { ...base, facets: facetInfo, ...(joined ? { areas } : {}), members, findings: all, complete: isComplete(all), duplicateOf: null, stale, dependsOn, signature, ...extra };
  };

  if (s.system === "trusses") {
    if (findings.length) return finish([], findings, {}, []);
    const fits: RoofTrussFit[] = [];
    const placed: { id: string; at: Vec2; dir: Vec2; spacing: number | null }[] = [];
    for (const id of s.trusses) {
      const part = elements[id];
      if (!part || part.kind !== "part") { findings.push({ code: "bad-truss", severity: "error", message: `Truss ${id} is not a placed part in the model.`, incomplete: true }); continue; }
      const type = elements[part.typeId];
      const def = type && type.kind === "part_type" ? (type as { definition?: PartTypeDefinition }).definition : undefined;
      const truss = def ? readWoodTruss(def) : { ok: false as const, problem: `${id}'s type is not in the model` };
      if (!truss.ok) { findings.push({ code: "bad-truss", severity: "error", message: `Truss ${id}: ${truss.problem}`, incomplete: true }); continue; }
      const d = truss.data;
      const rad = (part.rotationDeg * Math.PI) / 180;
      const dir = { x: Math.cos(rad), y: Math.sin(rad) };
      const zSeat = levelMm(elements, part) + part.offsetMm;
      const planAt = (x: number): Vec2 => ({ x: part.position.x + dir.x * x, y: part.position.y + dir.y * x });
      const bearings = d.bearings.map((b) => {
        const c = planAt(b.fromMm + b.widthMm / 2);
        const z = zSeat + b.elevationMm;
        const wall = supports.find((w) => inside(w.footprint, c));
        if (!wall) { findings.push({ code: "truss-bearing", severity: "error", message: `Truss ${id} (${d.mark}) bearing ${b.id} is over no listed wall.`, incomplete: true }); return { id: b.id, on: null, at: c, zMm: z }; }
        const top = wall.topAt(c);
        if (top === null || Math.abs(top - z) > ROOF_BEARING_TOLERANCE_MM) {
          findings.push({ code: "truss-bearing", severity: "error", message: `Truss ${id} (${d.mark}) bearing ${b.id}: the top of ${wall.id} is ${top === null ? "unreadable" : `${say(top - z)} ${top > z ? "above" : "below"} the truss's seat`}.`, incomplete: true });
          return { id: b.id, on: null, at: c, zMm: z };
        }
        return { id: b.id, on: wall.id, at: c, zMm: z };
      });
      const withSlope = facets.some((f) => { const l = Math.hypot(f.plane.rise.x, f.plane.rise.y) || 1; return Math.abs((dir.x * f.plane.rise.y - dir.y * f.plane.rise.x) / l) < 0.02; });
      if (!withSlope) findings.push({ code: "truss-direction", severity: "warning", message: `Truss ${id} (${d.mark}) does not span with the roof's slope: check it is the truss for this roof.` });
      const ends = [planAt(0), planAt(d.spanMm)];
      if (!ends.every((p) => inside(footprint, p, 2))) findings.push({ code: "truss-outside", severity: "warning", message: `Truss ${id} (${d.mark}) runs past the roof's outline.` });
      // Its peak against the roof's underside above it.
      const peak = Object.values(d.points).reduce((best, [x, z]) => (z > best[1] ? [x, z] : best), [0, -Infinity]);
      const under = faceUnder(planAt(peak[0]));
      if (under !== null && Number.isFinite(peak[1]) && Math.abs(zSeat + peak[1] - under) > TRUSS_FIT_MM) {
        const off = zSeat + peak[1] - under;
        findings.push({ code: "truss-height", severity: "warning", message: `Truss ${id} (${d.mark}): its peak is ${say(off)} ${off > 0 ? "above" : "below"} the roof's underside.` });
      }
      const supplier = [d.supplier?.name, d.supplier?.job, d.supplier?.drawing].filter(Boolean).join(", ") || null;
      fits.push({ partId: id, mark: d.mark, supplier, spanMm: d.spanMm, plies: d.plies, bearings, data: d });
      placed.push({ id, at: part.position, dir, spacing: d.spacingMm ?? null });
    }
    // Spacing: neighbours along the run, against what the supplier designed for.
    const first0 = placed[0];
    if (first0) {
      const n = { x: -first0.dir.y, y: first0.dir.x };
      const sorted = [...placed].sort((a, b) => (a.at.x * n.x + a.at.y * n.y) - (b.at.x * n.x + b.at.y * n.y));
      for (let i = 1; i < sorted.length; i++) {
        const a = sorted[i - 1] as (typeof placed)[number]; const b = sorted[i] as (typeof placed)[number];
        const gap = (b.at.x - a.at.x) * n.x + (b.at.y - a.at.y) * n.y;
        const limit = Math.min(a.spacing ?? Infinity, b.spacing ?? Infinity);
        if (Number.isFinite(limit) && gap > limit + ROOF_BEARING_TOLERANCE_MM) findings.push({ code: "truss-spacing", severity: "warning", message: `Trusses ${a.id} and ${b.id} are ${say(gap)} apart, more than the ${say(limit)} the supplier designed them for.` });
      }
    }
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
    const of = holesBy.findIndex((list) => list.includes(ring));
    openings.push({ id, outline: ring, headerPlies, trimmerPlies, ...(joined ? { facetIds: facets.filter((f) => f.id.startsWith(facetPrefix(of))).map((f) => f.id) } : {}) });
    framed.push({ id, headerPlies, trimmerPlies });
  });
  for (const id of Object.keys(s.openings)) if (!/^hole(\d+)$/.test(id) || Number(id.slice(4)) > holes.length) findings.push({ code: "orphan-override", severity: "warning", openingId: id, message: `The override for ${id} names a hole roof ${roof.id} no longer has.` });
  const ridge = s.ridge && s.ridgeStock ? { kind: s.ridge, stock: s.ridgeStock, postsAt: s.ridge === "beam" ? s.ridgePosts.postsMm : [], ...(s.ridgePosts.byRidge ? { postsBy: s.ridgePosts.byRidge } : {}), post: s.ridgePosts.postSize ? sawnPost(s.ridgePosts.postSize) : null, postBaseZ: s.ridgePosts.postBaseZMm } : null;
  if (s.ridge === "board" && s.ridgePosts.postsMm.length) findings.push({ code: "board-posts", severity: "warning", message: "Ridge posts are stated, but the ridge is a board: a board carries nothing, so the posts are not framed. Make it a beam to carry it on them." });
  if (s.ridgePosts.postSize && ridge && !ridge.post) findings.push({ code: "bad-ridge", severity: "error", message: `The ridge post size "${s.ridgePosts.postSize}" is not a sawn size this framing reads (4x4, 6x6).`, incomplete: true });
  const input: RoofFramingInput = {
    unitSystem: units, facets, rafter, hip: s.hip, ridge, spacingMm: s.spacingMm, layoutFrom: s.layoutFrom, supports, openings,
    blockingAtSupports: s.blockingAtSupports, overrides: s.rafters, toleranceMm: ROOF_BEARING_TOLERANCE_MM,
    valley: joined && s.valley && s.valleyStock ? { kind: s.valley, stock: s.valleyStock } : null,
    rafterTies: s.rafterTies, collarTies: s.collarTies,
    purlins: s.purlins.flatMap((p) => { const stock = sawnStock(p.size); return stock ? [{ facetId: p.facetId, upMm: p.upMm, stock, postsAt: p.posts.postsMm, post: p.posts.postSize ? sawnPost(p.posts.postSize) : null, postBaseZ: p.posts.postBaseZMm }] : []; }),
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

function inside(poly: readonly Vec2[], p: Vec2, margin = 0): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2; const b = poly[(i + 1) % poly.length] as Vec2;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const c = ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / l;
    if (Math.abs(c) <= margin) continue;
    const sg = Math.sign(c);
    if (sign === 0) sign = sg;
    else if (sg !== sign) return false;
  }
  return true;
}
