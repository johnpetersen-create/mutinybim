// SPDX-License-Identifier: Apache-2.0
/**
 * Door clearance: a beam, pipe, duct, fitting, accessory, part or floor-standing component inside a door's clear floor.
 * These zones per door, for doors drawn in this model and doors in a linked architectural model alike:
 *
 * 1. The leaf sweep the plan draws (`doorLeafSweeps`), where the swing can be read: native doors only, since a linked
 *    door's hinge side and swing aren't in the link.
 * 2. The landing on each side of the doorway: as wide as the door, and as deep as the code basis asks from the wall's
 *    real face, wherever across the wall the door is set (36 in. for an exterior door under IRC R311.3 / VRC, 44 in. under IBC 1010.1.5
 *    / VCC, 36 in. under its exception for Groups R-3 and U and within individual R-2 units), or a depth a firm or
 *    project sets. Both sides are checked for every door. The basis is the one a setting or script names, else what
 *    the model records (`recordedLandingBasis`), else an assumption that every finding states.
 * 3. The doorway itself, through the wall's thickness, for a beam, pipe or duct (native doors only). A part or a
 *    component there is most often the door's own frame, sill or leaf, which nothing in the model may say.
 * A different wall can divide a native doorway or block its approach. Use its cut solids, not a box spanning its
 * openings. A wall beside a jamb is normal. A linked door has no local host identity to exclude.
 * 4. A strip at each jamb beside the landing (`width_allowance_in`). No code asks for it: IBC 1010.1.5 and IRC R311.3
 *    want a landing as wide as the door. Something only in the strip is a note.
 *
 * The landing screen stops at the lower of the door head or 80 in. The leaf sweep extends to the head.
 * The shallow-projection heuristic cannot establish wall attachment or code compliance. An overhead rolling door
 * (ROLLINGUP) has no pedestrian landing. Screen both approaches for obstructions as a coordination warning.
 *
 * 5. Equipment can stand clear of the landing yet block a straight approach. Screen the opening width
 *    out to 60 in. on both sides for equipment and floor racks. This is a coordination warning only.
 *    An explicit project depth replaces both defaults. Never extend a code landing or duplicate a hit.
 *
 * A component counts where it stands. One whose class draws a body (a footing, pedestal, pile or reinforcing bar) is
 * tested at that body's heights, so a bar under the floor is clear and one that sticks up through it isn't. Of the rest,
 * only the categories that stand on their base (furniture, casework) count, over the box the 3D view draws. Any other
 * has no known height and is built into something else (a ceiling, a finish, a mullion), so it says nothing about a door.
 *
 * A door's own frame, levers or panic bar can be a separate part. The model says so: the part's type is declared an
 * opening accessory and the part is mounted on the door's wall, at the door (`isAccessoryOfOpening`, which the hard
 * clash check reads too). Shape alone never clears anything, because a pipe tight to the leaf has the shape of a pull
 * bar. The statement doesn't clear a part by itself either: each of its solids must keep to what the code lets
 * hardware take (`keepsToTheDoor`), and one that doesn't is still reported.
 *
 * Severity: a note (`architecture.door_landing_side`) in the strip; a warning (`architecture.door_clearance`); an error under its own rule id
 * (`architecture.exterior_door_landing`) when the door is exterior (IFC IsExternal on the door or its wall; for a
 * linked door, an exterior name or a doorway with a room on one side only) and the element is in its landing or doorway. The rule hangs off
 * the element in the way, so an edit to that element re-checks it, and the check's scope radius re-checks elements
 * near a door that moved.
 */
import { isWallEndSide, lengthText, unitSystemOf, elementsOfKind, componentBoxSpanMm, componentPlanOutline, elementMarkText, hostLineOf, outlineChords, organizationOf, phaseStandingOf, wallSpan, keepsOwnHeight, hostVoidsOf, linkedPlanFrame, elementLevel, openingBottomOffsetMm, openingFillOffsetMm, readRecordedCode, type BimElement, type Component, type ModelState, type Opening, type Vec2, type Wall, partIsSlab } from "@permitzip/bim-kernel";
import { clip, convexHull2, feet, isAccessoryOfOpening, UniformGrid, type BodyRecord, type LinkedRef, type RuleContext, type RuleDef } from "@permitzip/bim-lint";
import { doorLeafSweeps, resolveDoorOperation, type DoorLeafSweep } from "./graphics";
import { wallBodies } from "./wall-bodies";
import { FRAME_FACE_MM } from "./opening-dimensions";
import { valueOf } from "./values";

/** A beam, pipe, duct, part or component in a door's leaf swing or landing: a warning. */
export const DOOR_CLEARANCE_RULE = "architecture.door_clearance";
/** The same in the landing of an exterior door: an error, under its own rule id. */
export const EXTERIOR_DOOR_LANDING_RULE = "architecture.exterior_door_landing";
/** Only in the strip beside a landing, clear of the door's width: a note, under its own id so that accepting it never hides a warning. */
export const DOOR_LANDING_SIDE_RULE = "architecture.door_landing_side";
/** Every rule here, as `onlyRules` takes them. */
export const DOOR_CLEARANCE_RULES: readonly string[] = [DOOR_CLEARANCE_RULE, EXTERIOR_DOOR_LANDING_RULE, DOOR_LANDING_SIDE_RULE];

/** The code bases a firm or project can pick, and the landing depth each asks for in the direction of travel (in.). */
export const DOOR_LANDING_BASES = {
  "IRC R311.3": { depthIn: 36, cite: "IRC R311.3/VRC" },
  // 2021 IBC 1010.1.5 Landings at doors, as the VCC (2021 IBC as amended) adopts it: at least 44 in. in the direction of travel.
  "IBC 1010.1.5": { depthIn: 44, cite: "2021 IBC 1010.1.5/VCC" },
  // Its exception: in Groups R-3 and U, and within individual units of Group R-2, the landing length need not exceed 36 in.
  // Used when the model records Group R-3 or U for the whole building; the rule can't tell whether a door is inside a unit.
  "IBC 1010.1.5 Exception": { depthIn: 36, cite: "2021 IBC 1010.1.5 Exc. (R-3, U, R-2 unit)/VCC" },
  // Keep saved settings and scripts using the earlier section number at their selected depth.
  "IBC 1010.1.6": { depthIn: 44, cite: "IBC 1010.1.6 (legacy preset)" },
} as const;
export type DoorLandingBasis = keyof typeof DOOR_LANDING_BASES;
/** The `code_basis` default: read the basis from the model. */
const FROM_PROJECT = "project";
/**
 * Assumed when nothing says which code applies. The deeper landing, because an item between 36 and 44 in. out would
 * otherwise pass with no finding, and so with nothing to say that a basis was assumed.
 */
const ASSUMED_BASIS: DoorLandingBasis = "IBC 1010.1.5";

const MM_PER_IN = 25.4;
/** Overlap below this is a touch, not an obstruction (a pipe set tight against the landing's edge). */
const TOUCH_MM = 5;
/** What sits within this of the floor's top or lower stands under the floor, not on it. */
const FLOOR_MM = 25;
const CELL_MM = 2000;
const APPROACH_IN = 60;
/** Landing screen height. General egress ceiling height and exceptions require separate review. */
const HEADROOM_MM = 80 * MM_PER_IN;
/** A protruding object may stick out this far from the wall into the path (IBC 1003.3.3)... */
const PROTRUSION_MM = 4 * MM_PER_IN;
/** ...when its leading edge is at least this high (below it a cane finds it, and it stands in the clear floor). */
const PROTRUSION_BOTTOM_MM = 27 * MM_PER_IN;
/** Nothing may stand in a doorway's clear width below this height; hardware above it may project 4 in. (2021 IBC 1010.1.1.1). */
const CLEAR_WIDTH_BOTTOM_MM = 34 * MM_PER_IN;
/** A door's own sweep or kick plate is no thicker than this and stands no further past the wall's face. It turns with the leaf. */
const LEAF_TRIM_MM = 0.5 * MM_PER_IN;
/** Rounding slack on a limit an item may sit exactly at. */
const FIT_MM = 0.5;
const EXTERIOR_NAME = /\b(?:exterior|external)\b/i;

type Zone =
  | { readonly kind: "landing" | "beside" | "approach"; readonly innerEdge?: 1 | 3; readonly poly: readonly Vec2[]; readonly centre: Vec2; readonly n: Vec2; readonly face: number }
  | { readonly kind: "doorway"; readonly poly: readonly Vec2[] }
  | { readonly kind: "swing"; readonly sweep: DoorLeafSweep };

type LandingZone = Extract<Zone, { readonly face: number }>;

interface Doorway {
  readonly door: Opening;
  /** The doorway's middle on the wall's centerline. The door itself can be set nearer one face. */
  readonly centre: Vec2;
  /** Along the wall, a unit vector. */
  readonly u: Vec2;
  /** From the wall's centerline to its face. */
  readonly faceMm: number;
}

/** One door's zones, native or linked, in model millimetres. */
interface DoorZones {
  readonly rolling?: boolean;
  readonly doorId: string | null;
  /** The doorway its own hardware is held to; null for a linked door, which no part can be mounted at. */
  readonly doorway: Doorway | null;
  readonly linked: LinkedRef | null;
  readonly label: string;
  /** Level name for the finding (native doors), else null. */
  readonly level: string | null;
  readonly centre: Vec2;
  readonly halfWidthMm: number;
  readonly baseMm: number;
  readonly topMm: number;
  readonly exterior: boolean;
  readonly zones: readonly Zone[];
  readonly min: Vec2;
  readonly max: Vec2;
}

interface DoorIndex {
  readonly doors: readonly DoorZones[];
  readonly cite: string;
  readonly assumed: boolean;
  readonly grid: UniformGrid;
}

const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;

/** The one occupancy group recorded for the whole building ("R-3" from "Group R-3"), or null when none or several are. */
function recordedOccupancy(elements: ModelState["elements"]): string | null {
  const groups = new Set<string>();
  for (const { determination: d } of elementsOfKind(elements, "determination")) {
    if (d?.key === "occupancy" && d.status === "recorded" && d.subject?.kind === "model") groups.add(String(d.value).trim().toUpperCase().replace(/^GROUP\s+/, ""));
  }
  const [group] = groups;
  return groups.size === 1 && group ? group : null;
}

/**
 * The landing basis the model records: its building code (Model settings > Codes, `code_of_record.building`) and the
 * occupancy group decided for the whole building. Null when neither settles it: nothing recorded, competing records,
 * or a code that is neither the IBC nor the IRC. A room's use or occupancy never decides it, since a dwelling unit
 * can be in a building under either code.
 */
export function recordedLandingBasis(elements: ModelState["elements"]): DoorLandingBasis | null {
  const recorded = readRecordedCode(elements, "building");
  const name = recorded ? (recorded.code?.instrument ?? recorded.label) : "";
  const residential = /\b(?:IRC|VRC)\b|\binternational residential code\b/i.test(name);
  const building = /\b(?:IBC|VCC)\b|\binternational building code\b/i.test(name);
  if (residential && building) return null;
  if (residential) return "IRC R311.3";
  if (recorded && !building) return null;
  const group = recordedOccupancy(elements);
  // Virginia's Group R-5 is the IRC's own scope (13VAC5-63-210, IBC 310.6 as amended).
  if (group === "R-5") return "IRC R311.3";
  if (group === "R-3" || group === "U") return "IBC 1010.1.5 Exception";
  if (building) {
    const year = Number(/\b(?:19|20)\d{2}\b/.exec(`${recorded?.code?.edition ?? recorded?.edition ?? ""} ${name}`)?.[0] ?? NaN);
    // Landings at doors was 1010.1.6 in the 2015 and 2018 editions.
    return year === 2015 || year === 2018 ? "IBC 1010.1.6" : "IBC 1010.1.5";
  }
  return group && /^(?:A-[1-5]|B|E|F-[12]|H-[1-5]|I-[1-4]|M|R-[124]|S-[12])$/.test(group) ? "IBC 1010.1.5" : null;
}

/**
 * The landing basis and depth in force: the parameters a firm, project or script set, else what the model records,
 * else the assumed basis. `assumed` is true when a finding's depth rests on that assumption.
 */
export function doorLandingOf(
  params: Readonly<Record<string, unknown>>,
  elements: ModelState["elements"],
): { readonly basis: DoorLandingBasis; readonly assumed: boolean; readonly depthMm: number; readonly allowanceMm: number; readonly cite: string } {
  const raw = params.code_basis;
  const known = typeof raw === "string" && Object.hasOwn(DOOR_LANDING_BASES, raw) ? (raw as DoorLandingBasis) : recordedLandingBasis(elements);
  const basis = known ?? ASSUMED_BASIS;
  const set = typeof params.landing_depth_in === "number" && params.landing_depth_in > 0 ? params.landing_depth_in : null;
  const depthIn = set ?? DOOR_LANDING_BASES[basis].depthIn;
  const allowanceIn = typeof params.width_allowance_in === "number" && params.width_allowance_in >= 0 ? params.width_allowance_in : 3;
  const cite = set === null ? `${DOOR_LANDING_BASES[basis].cite} ${depthIn} in.` : known ? `${depthIn} in. set (basis ${DOOR_LANDING_BASES[basis].cite})` : `${depthIn} in. set`;
  return { basis, assumed: set === null && known === null, depthMm: depthIn * MM_PER_IN, allowanceMm: allowanceIn * MM_PER_IN, cite };
}

/** A rectangle along `u` (from `a0` to `a1`) and across `n` (from `n0` to `n1`) about `origin`. */
function rect(origin: Vec2, u: Vec2, n: Vec2, a0: number, a1: number, n0: number, n1: number): Vec2[] {
  const pt = (du: number, dn: number): Vec2 => add(add(origin, mul(u, du)), mul(n, dn));
  return [pt(a0, n0), pt(a1, n0), pt(a1, n1), pt(a0, n1)];
}

/**
 * Both sides' landings, as wide as the door, from the wall's face out to the depth; and the strip at each jamb beside
 * them. `centre` is on the wall's centerline.
 */
function landings(ctx: RuleContext, centre: Vec2, u: Vec2, face: number, widthMm: number, depthMm: number, allowanceMm: number): Zone[] {
  const half = widthMm / 2;
  return ([1, -1] as const).flatMap((side): Zone[] => {
    const n = { x: -u.y * side, y: u.x * side };
    const zone = (kind: LandingZone["kind"], a0: number, a1: number, depth = depthMm): Zone => ({ kind, ...(kind === "beside" ? { innerEdge: a1 === -half ? 1 as const : 3 as const } : {}), poly: rect(centre, u, n, a0, a1, face, face + depth), centre, n, face });
    // Include the whole approach in the same spatial index. Only equipment is tested against it.
    const approach = typeof ctx.params.landing_depth_in === "number" && ctx.params.landing_depth_in > 0
      ? [] : [zone("approach", -half, half, APPROACH_IN * MM_PER_IN)];
    return [zone("landing", -half, half), ...approach, ...(allowanceMm > 0 ? [zone("beside", -half - allowanceMm, -half), zone("beside", half, half + allowanceMm)] : [])];
  });
}

function boundsOf(points: readonly Vec2[]): { min: Vec2; max: Vec2 } {
  let min = { x: Infinity, y: Infinity };
  let max = { x: -Infinity, y: -Infinity };
  for (const p of points) {
    min = { x: Math.min(min.x, p.x), y: Math.min(min.y, p.y) };
    max = { x: Math.max(max.x, p.x), y: Math.max(max.y, p.y) };
  }
  return { min, max };
}

function zonePoints(z: Zone): Vec2[] {
  if (z.kind !== "swing") return [...z.poly];
  const s = z.sweep;
  return [s.hinge, add(s.hinge, mul(s.toward, s.r)), add(s.hinge, mul(s.out, s.r)), add(add(s.hinge, mul(s.toward, s.r)), mul(s.out, s.r))];
}

function isExternal(v: unknown): boolean {
  return v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
}

function nativeDoor(ctx: RuleContext, door: Opening, depthMm: number, allowanceMm: number): DoorZones | null {
  const elements = ctx.model.elements;
  const host = elements[door.hostId];
  const line = host ? hostLineOf(host, elements) : null;
  if (!line || !(door.width > 0) || !(door.height > 0)) return null;
  const len = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  if (len === 0) return null;
  const u = { x: (line.end.x - line.start.x) / len, y: (line.end.y - line.start.y) / len };
  const hostLevel = host && elementLevel(elements, host);
  const level = hostLevel?.name ?? ctx.levelNameOf(door);
  const baseMm = (hostLevel?.elevationMm ?? ctx.elevationOfLevel(level) ?? 0) + openingBottomOffsetMm(door, elements);
  const rolling = resolveDoorOperation(door, elements) === "ROLLINGUP";
  const faceMm = Math.abs(line.widthMm) / 2;
  const across = openingFillOffsetMm(door) ?? 0;
  const centre = add(door.position, { x: u.y * across, y: -u.x * across });
  // A rolling opening has no leaf swing. Reuse the selected depth for coordination
  // on both faces, without widening the opening or asserting an egress requirement.
  const zones: Zone[] = landings(ctx, centre, u, faceMm, door.width, depthMm, rolling ? 0 : allowanceMm);
  // Inside the wall the frame takes the outer edge of the door's width at each jamb.
  const clearHalf = door.width / 2 - FRAME_FACE_MM;
  if (!rolling && clearHalf > 0) zones.push({ kind: "doorway", poly: rect(centre, u, { x: -u.y, y: u.x }, -clearHalf, clearHalf, -faceMm, faceMm) });
  for (const sweep of doorLeafSweeps(door, elements) ?? []) zones.push({ kind: "swing", sweep });
  if (zones.length === 0) return null;
  const { min, max } = boundsOf(zones.flatMap(zonePoints));
  const exterior = isExternal(valueOf(door, elements, "architecture.is_external")) || (host !== undefined && isExternal(valueOf(host, elements, "architecture.is_external")));
  const mark = door.mark.trim();
  return { rolling, doorId: door.id, doorway: { door, centre, u, faceMm }, linked: null, label: mark ? `Door ${mark}` : ctx.name(door.id), level, centre: door.position, halfWidthMm: door.width / 2, baseMm, topMm: baseMm + door.height, exterior, zones, min, max };
}

/** Exterior by name, or a doorway with a room or space on one side and none on the other at the door's floor. */
function linkedExterior(ctx: RuleContext, name: string, centre: Vec2, u: Vec2, face: number, baseMm: number): boolean {
  if (EXTERIOR_NAME.test(name)) return true;
  const z = baseMm + 300;
  const inRoom = (side: 1 | -1): boolean => {
    const p = add(centre, mul({ x: -u.y * side, y: u.x * side }, face + 600));
    return ctx.surfacesAt(p.x, p.y).some((s) => (s.kind === "space" || s.kind === "room") && s.bottom <= z && s.top > z);
  };
  return inRoom(1) !== inRoom(-1);
}

function linkedDoors(ctx: RuleContext, depthMm: number, allowanceMm: number): DoorZones[] {
  const out: DoorZones[] = [];
  for (const model of ctx.linked) {
    for (const el of model.elements) {
      if (el.kind !== "door" && !/^IFCDOOR/i.test(el.ifcClass)) continue;
      if (el.box.length !== 6 || !el.box.every((n) => Number.isFinite(n))) continue;
      const f = linkedPlanFrame(el);
      if (!f) continue;
      const baseMm = el.box[2];
      const topMm = el.box[5];
      if (!(topMm > baseMm)) continue;
      const face = f.thicknessMm / 2;
      const zones = landings(ctx, f.center, f.unitDir, face, f.lengthMm, depthMm, allowanceMm);
      const { min, max } = boundsOf(zones.flatMap(zonePoints));
      const name = el.name || el.ifcClass;
      out.push({
        doorId: null,
        doorway: null,
        linked: { modelId: model.modelId, globalId: el.globalId, name, ifcClass: el.ifcClass },
        label: `Linked door ${JSON.stringify(name.slice(0, 40))}`,
        level: el.storey,
        centre: f.center,
        halfWidthMm: f.lengthMm / 2,
        baseMm,
        topMm: Math.min(topMm, baseMm + HEADROOM_MM),
        exterior: linkedExterior(ctx, name, f.center, f.unitDir, face, baseMm),
        zones,
        min,
        max,
      });
    }
  }
  return out;
}

const doorIndexKey = ({ params }: RuleContext): string => `${DOOR_CLEARANCE_RULE}:${String(params.code_basis)}:${String(params.landing_depth_in)}:${String(params.width_allowance_in)}`;

/** Every door's zones once per check run, bucketed on a plan grid so each element looks only at doors near it. */
function doorIndex(ctx: RuleContext): DoorIndex {
  const { params } = ctx;
  return ctx.once(doorIndexKey(ctx), () => {
    const { depthMm, allowanceMm, cite, assumed } = doorLandingOf(params, ctx.model.elements);
    const doors: DoorZones[] = [];
    for (const o of elementsOfKind(ctx.model.elements, "opening")) {
      if (o.openingType !== "door") continue;
      const d = nativeDoor(ctx, o, depthMm, allowanceMm);
      if (d) doors.push(d);
    }
    doors.push(...linkedDoors(ctx, depthMm, allowanceMm));
    // Use the shared grid's coarse and oversized buckets rather than
    // allocating every plan cell spanned by a long diagonal.
    const grid = new UniformGrid(CELL_MM);
    grid.beginBulk();
    doors.forEach((d, slot) => grid.insert(slot, { min: { ...d.min, z: d.baseMm }, max: { ...d.max, z: d.topMm } }));
    grid.endBulk();
    return { doors, cite, assumed, grid };
  });
}

function at<T>(values: readonly T[], i: number): T {
  const value = values[i];
  if (value === undefined) throw new RangeError(`Door clearance has no entry ${i} of ${values.length}.`);
  return value;
}

function doorsNear(ctx: RuleContext, el: BimElement, index: DoorIndex, min: Vec2, max: Vec2, bottom: number, top: number): DoorZones[] {
  return index.grid.query({ min: { ...min, z: bottom }, max: { ...max, z: top } })
    .map((slot) => at(index.doors, slot))
    .filter((door) => door.doorId === null || ctx.coexists(el.id, door.doorId));
}

/** The polygon's part on the kept side of the line through `p` with inward normal `n` (Sutherland-Hodgman). */
function clip1(poly: readonly Vec2[], p: Vec2, n: Vec2): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    const da = dot(sub(a, p), n);
    const db = dot(sub(b, p), n);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) out.push(add(a, mul(sub(b, a), da / (da - db))));
  }
  return out;
}

function area(poly: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** The part of a convex outline more than a touch inside the convex landing (counter-clockwise or not), or null. */
function inLanding(outline: readonly Vec2[], landing: readonly Vec2[], zone?: Exclude<Zone, { kind: "swing" }>): Vec2[] | null {
  const ccw = landing.reduce((s, a, i) => {
    const b = landing[(i + 1) % landing.length] as Vec2;
    return s + (a.x * b.y - b.x * a.y);
  }, 0) > 0 ? 1 : -1;
  let poly: Vec2[] = [...outline];
  for (let i = 0; i < landing.length && poly.length >= 3; i++) {
    const a = landing[i] as Vec2;
    const b = landing[(i + 1) % landing.length] as Vec2;
    const e = sub(b, a);
    const l = Math.hypot(e.x, e.y) || 1;
    const n = { x: (-e.y * ccw) / l, y: (e.x * ccw) / l };
    // rect walks near, right, far, left. Inset only exposed boundaries. Insetting
    // both rectangles along a shared face would erase narrow plates at that seam.
    // The jamb strip shares its inner edge with the landing. Its back is
    // solid wall, so framing flush with that face still gets touch tolerance.
    const shared = zone?.kind === "doorway" ? i === 0 || i === 2 : zone?.kind === "beside" ? i === zone.innerEdge : i === 0;
    poly = clip1(poly, zone && !shared ? add(a, mul(n, TOUCH_MM)) : a, n);
  }
  return poly.length >= 3 && area(poly) > 1 ? poly : null;
}

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  const d = sub(p, add(a, mul(ab, t)));
  return Math.hypot(d.x, d.y);
}

/** True when the outline reaches more than a touch into the leaf's quarter disc. */
function inSweep(outline: readonly Vec2[], s: DoorLeafSweep): boolean {
  const q = clip1(clip1(outline, add(s.hinge, mul(s.toward, TOUCH_MM)), s.toward), add(s.hinge, mul(s.out, TOUCH_MM)), s.out);
  if (q.length < 3) return false;
  if (q.some((p) => Math.hypot(p.x - s.hinge.x, p.y - s.hinge.y) < s.r - TOUCH_MM)) return true;
  let near = Infinity;
  for (let i = 0; i < q.length; i++) near = Math.min(near, distToSegment(s.hinge, q[i] as Vec2, q[(i + 1) % q.length] as Vec2));
  return near < s.r - TOUCH_MM;
}

type Piece = ReturnType<BodyRecord["pieces"]>[number];

/** How far one solid stands past the wall's faces (0 or less inside them), and how thick it is across the wall. */
function acrossWall(piece: Piece, { centre, u, faceMm }: Doorway): { readonly proudMm: number; readonly thickMm: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of piece.points) {
    const d = sub(p, centre);
    const across = u.x * d.y - u.y * d.x;
    lo = Math.min(lo, across);
    hi = Math.max(hi, across);
  }
  return { proudMm: Math.max(hi, -lo) - faceMm, thickMm: hi - lo };
}

const isLeafTrim = (piece: Piece, doorway: Doorway): boolean => {
  const { proudMm, thickMm } = acrossWall(piece, doorway);
  return Math.max(proudMm, thickMm) <= LEAF_TRIM_MM + FIT_MM;
};

/** Whether a part is placed on this door's own wall, at the door: its frame, leaf or sill, and not something left in the way. */
const mountedAtDoor = (part: Extract<BimElement, { kind: "part" }>, door: Opening): boolean =>
  part.host?.kind === "wall_face" && !isWallEndSide(part.host.side) && part.host.elementId === door.hostId && Math.abs(part.host.stationMm - door.offset) <= door.width / 2;

/**
 * Whether one solid keeps to what a door's own frame and hardware may take: at most 4 in. proud of the wall's faces
 * (IBC 1003.3.3), and out of the clear width unless it is 34 in. or higher (2021 IBC 1010.1.1.1). Lower solids, such as
 * jambs and casings, must stay at the frame. The landing itself need only be as wide as the door (IBC 1010.1.5, IRC R311.3).
 */
function keepsToTheDoor(piece: Piece, doorway: Doorway, baseMm: number): boolean {
  if (acrossWall(piece, doorway).proudMm > PROTRUSION_MM + FIT_MM) return false;
  const { door, centre, u } = doorway;
  let bottom = Infinity;
  let left = Infinity;
  let right = -Infinity;
  for (const p of piece.points) {
    const along = dot(sub(p, centre), u);
    bottom = Math.min(bottom, p.z);
    left = Math.min(left, along);
    right = Math.max(right, along);
  }
  const clearHalf = door.width / 2 - FRAME_FACE_MM - TOUCH_MM;
  return bottom >= baseMm + CLEAR_WIDTH_BOTTOM_MM - FIT_MM || left >= clearHalf || right <= -clearHalf;
}

/**
 * The plan outlines of the solids' parts between two heights: each convex piece cut by the two planes, then seen
 * from above. A chord between two of a convex piece's points stays inside it, so the hull of the points between the
 * planes and the chords' crossings is exactly the cut piece.
 */
function outlinesBetween(pieces: readonly Piece[], zLo: number, zHi: number): Vec2[][] {
  const out: Vec2[][] = [];
  for (const { points: pts } of pieces) {
    // A piece that only touches a plane (a frame head resting on the door's head) has no part between them.
    if (pts.every((p) => p.z >= zHi) || pts.every((p) => p.z <= zLo)) continue;
    const kept: Vec2[] = [];
    for (const p of pts) if (p.z >= zLo && p.z <= zHi) kept.push({ x: p.x, y: p.y });
    for (let i = 0; i < pts.length; i++) {
      const a = at(pts, i);
      for (let j = i + 1; j < pts.length; j++) {
        const b = at(pts, j);
        for (const z of [zLo, zHi]) {
          if ((a.z - z) * (b.z - z) >= 0 || a.z === b.z) continue;
          const t = (z - a.z) / (b.z - a.z);
          kept.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      }
    }
    const hull = convexHull2(kept);
    if (hull.length >= 3) out.push(hull);
  }
  return out;
}

/** What the kernel calls a component that has no type or label: it says nothing, so the category is named instead. */
const UNNAMED_COMPONENT = "Component";

/** A component as a person can find it: its type name, else its category ("Rebar"), then its mark. The mark is never cut. */
function componentName(el: Component, max: number): string {
  const typed = el.typeName.trim();
  const category = el.category.replace(/_/g, " ").trim();
  const noun = typed && typed !== UNNAMED_COMPONENT ? typed : category.charAt(0).toUpperCase() + category.slice(1);
  const mark = elementMarkText(el);
  if (!mark || noun.includes(mark)) return noun || mark;
  const room = max - mark.length - 1;
  return room < 4 ? mark : `${clip(noun, room)} ${mark}`;
}

/** The element as a person reads it: a component by `componentName` (lint's name for one is its id), else lint's name. */
function describe(ctx: RuleContext, el: BimElement, max = 36): string {
  const name = (el.kind === "component" ? componentName(el, max) : ctx.name(el.id).trim()) || el.kind;
  return JSON.stringify(name.length > max ? `${name.slice(0, max - 1)}…` : name);
}

const PARAMS: NonNullable<RuleDef["params"]> = {
  code_basis: { type: "string", default: FROM_PROJECT, options: [FROM_PROJECT, ...Object.keys(DOOR_LANDING_BASES)], description: "Where the landing depth comes from. project reads the model's building code (Model settings > Codes) and the occupancy group recorded for the whole building; when neither settles it, the 2021 IBC's 44 in. is assumed and each finding says so. The others name it: IRC R311.3 / VRC (36 in., exterior doors), 2021 IBC 1010.1.5 / VCC (44 in.), or its exception for Groups R-3 and U and within individual R-2 units (36 in.). IBC 1010.1.6 is a legacy 44 in. preset." },
  landing_depth_in: { type: "number", default: 0, unit: "in", min: 0, max: 120, description: "Landing depth from the wall face in the direction of travel; 0 uses the code basis for the landing and a separate 60 in. equipment approach warning. A positive setting replaces both." },
  width_allowance_in: { type: "number", default: 3, unit: "in", min: 0, max: 24, description: "How far past each jamb, beyond the door's width, to note what stands beside the landing. Never an error or a warning; 0 notes nothing." },
};

/** The rule that reports a hit: each pair of door and element has exactly one. */
const ruleOf = (hit: DoorHit): string => (hit.besideMm !== undefined ? DOOR_LANDING_SIDE_RULE : hit.exteriorLanding ? EXTERIOR_DOOR_LANDING_RULE : DOOR_CLEARANCE_RULE);
const SEVERITY = { [DOOR_CLEARANCE_RULE]: "warning", [EXTERIOR_DOOR_LANDING_RULE]: "error", [DOOR_LANDING_SIDE_RULE]: "info" } as const;

/**
 * One of the three rules. A finding's id is its rule and elements, never its severity, so the error (an element in an
 * exterior door's landing) and the note each have their own rule id: an accepted note or warning about a door never
 * hides the warning or error it becomes.
 */
function doorRule(id: keyof typeof SEVERITY, title: string, version: number): RuleDef {
  return {
    id,
    title,
    version,
    pack: "architecture",
    coordinationGroup: "door_clearance",
    ...(id === DOOR_LANDING_SIDE_RULE ? {} : { constructability: "blocked door" as const }),
    rank: 1296,
    severity: SEVERITY[id],
    scope: "element",
    kinds: ["beam", "part", "run_segment", "run_fitting", "component", ...(id === DOOR_LANDING_SIDE_RULE ? [] : ["wall" as const])],
    params: PARAMS,
    limits: `Coordination only. Check adopted code, occupancy and exceptions separately. The 2021 VCC permits 36 in. in Groups R-3 and U and within individual Group R-2 units. These rectangles do not check ADA maneuvering clearances. A landing is as wide as the door and starts at the wall's face; what stands only within width_allowance_in beside it is a note (${DOOR_LANDING_SIDE_RULE}). A solid in a native door's doorway, inside the wall's thickness, counts too, except frame solids at the jambs and head and a part mounted on the wall at the door. At a native rolling door a warning checks both approaches within the opening width. With no explicit landing depth, freestanding electrical and mechanical equipment and generic floor supports rising above 27 in. in the opening width also prompt a coordination warning out to 60 in. from either face. This does not extend a code landing. This is a coordination screen, independent of pedestrian landing requirements. The landing screen starts 25 mm above the floor and stops at the lower of the head and 80 in. Native swings extend to the head. A part declared opening_accessory and mounted at a native door is its hardware: solids over 4 in. proud of the wall, or in the clear width below 34 in., still count, but not a leaf's sweep or kick plate up to 1/2 in. thick. Linked doors use approximate footprint frames and inferred exterior status, without a swing. Native door checks measure neighboring walls in each shared construction phase. A path wall with openings or a varying height may require manual verification. Parameters code_basis, landing_depth_in and width_allowance_in are the same on every rule here (checks.doorClearance sets them all; checks.clashes takes ruleParams by rule id).`,
    run(ctx, el) {
      // The three rules read the same hits: work them out once.
      const known = ctx.once(`${doorIndexKey(ctx)}:hits`, () => new Map<string, readonly DoorHit[]>());
      let hits = known.get(el.id);
      if (!hits) known.set(el.id, (hits = doorHits(ctx, el)));
      for (const hit of hits) if (ruleOf(hit) === id) emitHit(ctx, el, id, hit);
    },
  };
}

export const doorClearanceRule = doorRule(DOOR_CLEARANCE_RULE, "Wall, beam, pipe, duct, part or floor-standing component in a door's leaf swing or landing (IRC R311.3 / IBC 1010.1.5), or equipment across a door approach", 10);
export const exteriorDoorLandingRule = doorRule(EXTERIOR_DOOR_LANDING_RULE, "Wall, beam, pipe, duct, part or floor-standing component in an exterior door's landing (IRC R311.3 / IBC 1010.1.5)", 8);
export const doorLandingSideRule = doorRule(DOOR_LANDING_SIDE_RULE, "Beam, pipe, duct, part or floor-standing component close beside a door's landing, clear of the door's width", 2);

interface DoorHit {
  readonly d: DoorZones;
  readonly cite: string;
  readonly assumed: boolean;
  readonly where: string;
  readonly approachOnly?: boolean;
  readonly exteriorLanding: boolean;
  /** Only beside the landing: how far it stands outside the door's width. */
  readonly besideMm?: number;
  /** Only in the doorway itself, inside the wall's thickness. */
  readonly doorwayOnly?: boolean;
  /** Undeclared, but shaped as this door's hardware could be: the fix says how to declare it. Never a reason to clear it. */
  readonly maybeHardware?: boolean;
  /** A path wall overlaps the zones but only its uncut envelope can be measured. */
  readonly uncheckedPath?: boolean;
  readonly singleLanding?: { zone: LandingZone; outlines: Vec2[][] };
}

/** A component no class draws a body for: the box it stands in, for a category that stands on its base. */
function standingHits(ctx: RuleContext, el: Component): DoorHit[] {
  if (!keepsOwnHeight(el.category)) return [];
  const level = ctx.levelNameOf(el);
  const floor = ctx.elevationOfLevel(level);
  const own = floor === null ? null : componentBoxSpanMm(el, floor);
  const outline = componentPlanOutline(el);
  const { min, max } = boundsOf(outline);
  const index = doorIndex(ctx);
  const near = doorsNear(ctx, el, index, min, max, own?.bottomMm ?? -Infinity, own?.topMm ?? Infinity);
  return hitsOf(index, near, null, (d, topMm, zone) => {
    // A box round a component that isn't drawn can be the wall itself (a shear wall's design record).
    if (zone === "doorway") return [];
    // A level with no elevation is matched by name, and then the door's floor is its floor.
    const span = own ?? (floor === null && d.level !== null && d.level === level ? componentBoxSpanMm(el, d.baseMm) : null);
    return span !== null && span.bottomMm < topMm && span.topMm > d.baseMm + FLOOR_MM ? [outline] : [];
  });
}

/** The lint index and line joins use a path wall's end-to-end chord. The
 * actual wall can bow into a landing or away from it. Measure each strip of
 * the kernel's chorded path, including the wall thickness and justification. */
function pathWall(ctx: RuleContext, wall: Wall) {
  const path = wall.placement;
  if (path?.kind !== "path") return null;
  const last = path.segments.at(-1);
  if (!last) return null;
  const points = outlineChords([...path.segments.map((s, i) => ({
    ...(path.segments[i - 1]?.to ?? path.start), bulge: s.kind === "arc" ? s.bulge : 0,
  })), last.to]);
  // Bound the axis first. Make the width strips only for walls near doors.
  const { min, max } = boundsOf(points);
  const pad = { x: wall.thickness, y: wall.thickness };
  const outlines = () => {
    const strips: Vec2[][] = [];
    const left = path.lateral === "left" ? 0 : path.lateral === "right" ? wall.thickness : wall.thickness / 2;
    for (let i = 1; i < points.length; i++) {
      const a = at(points, i - 1), b = at(points, i);
      const delta = sub(b, a);
      const length = Math.hypot(delta.x, delta.y);
      if (!length) continue;
      const u = mul(delta, 1 / length);
      strips.push(rect(a, u, { x: -u.y, y: u.x }, 0, length, left - wall.thickness, left));
    }
    return strips;
  };
  const level = ctx.model.elements[path.levelId];
  const floor = level?.kind === "level" ? level.elevationMm : 0;
  const heights = path.profile?.length ? path.profile.map(p => p.elevationMm) : [path.offsetMm];
  const span = wallSpan(wall);
  const bottom = floor + Math.min(...heights) + span.base;
  const top = floor + Math.max(...heights) + span.top;
  return { min: sub(min, pad), max: add(max, pad), bottom, top, outlines,
    uncertain: level?.kind !== "level" || !!wall.bodyProfile?.length || heights.some(h => h !== heights[0]) };
}

function wallHits(ctx: RuleContext, wall: Wall): DoorHit[] {
  const index = doorIndex(ctx);
  if (!index.doors.length) return [];
  const path = pathWall(ctx, wall);
  const box = ctx.body(wall.id)?.box;
  const bounds = path ?? (box && { min: box.min, max: box.max, bottom: box.min.z, top: box.max.z });
  if (!bounds) return [];
  const doors = doorsNear(ctx, wall, index, bounds.min, bounds.max, bounds.bottom, bounds.top)
    .filter(d => d.doorway && d.doorway.door.hostId !== wall.id && bounds.bottom < d.topMm && bounds.top > d.baseMm + FLOOR_MM);
  if (!doors.length) return [];
  // A future or removed passage cannot clear the wall in another phase.
  // Construction checkpoints include temporary work, independent of view filters.
  const checkpoints = ctx.once("architecture.door-wall-checkpoints", () =>
    organizationOf(ctx.model).phases.map(({ id }) => phaseStandingOf(ctx.model, { phaseId: id }, true)));
  const floorMm = bounds.bottom - wallSpan(wall).base;
  const strips = path?.outlines();
  const hits = new Map<DoorZones, DoorHit>();
  for (const standing of checkpoints) {
    if (standing.of(wall) === "absent") continue;
    const present = doors.filter((d) => {
      const prior = hits.get(d);
      if (prior && !prior.uncheckedPath && (!d.exterior || prior.exteriorLanding)) return false;
      if (!d.doorway || standing.of(d.doorway.door) === "absent") return false;
      const host = ctx.model.elements[d.doorway.door.hostId];
      return host && standing.of(host) !== "absent";
    });
    if (!present.length) continue;
    // Hosted cuts are measured along a straight wall. Do not claim a blocked
    // or clear path where that frame is insufficient to resolve an opening.
    const uncertain = path && (path.uncertain || hostVoidsOf(ctx.model.elements, wall.id, standing).length > 0);
    const pieces = path ? [] : wallBodies(ctx.model.elements, wall, floorMm, standing);
    const outlines = (d: DoorZones, top: number) => strips
      ? (bounds.bottom < top ? strips : [])
      : outlinesBetween(pieces, d.baseMm + FLOOR_MM, top);
    for (const hit of hitsOf(index, present, null, outlines)) {
      if (hit.besideMm !== undefined) continue;
      const prior = hits.get(hit.d);
      if (uncertain) {
        if (!prior) hits.set(hit.d, { ...hit, uncheckedPath: true, exteriorLanding: false, assumed: false });
      } else if (!prior || prior.uncheckedPath || hit.exteriorLanding) hits.set(hit.d, hit);
    }
  }
  return [...hits.values()];
}

/** The extended screen is for equipment standing in the path. Keep other fixtures, mounted
 * controls and hardware on the ordinary landing and swing checks. A support can be a generic
 * part whose posts reach the floor outside the opening while a rail crosses the opening. */
function equipmentInPath(ctx: RuleContext, el: BimElement, bottom: number, top: number, floor: number): boolean {
  // Naming the floor beneath a rack does not move it out of the approach.
  // Both our slab and a linked floor or roof supply a standing surface.
  if (el.kind !== "part" || (el.host && el.host.kind !== "slab" && el.host.kind !== "linked")) return false;
  const type = ctx.model.elements[el.typeId];
  if (type?.kind !== "part_type") return false;
  const { category, hosting } = type.definition;
  if (category === "electrical_equipment" || category === "mechanical_equipment") return true;
  // Require an upright for a generic support. Low floor features such as curb ramps
  // are not racks. The 27 in. threshold is a heuristic for this warning alone.
  return category === "generic" && hosting === "floor" && Math.abs(bottom - floor) <= FLOOR_MM && top > floor + PROTRUSION_BOTTOM_MM;
}

/** Every door whose swing or landing the element stands in, below the head. */
function doorHits(ctx: RuleContext, el: BimElement): DoorHit[] {
  // A slab brought in from IFC as a part is floor, as a native slab is (which this rule never checks): a stoop or a
  // balcony at a door is where one stands, not something in the way.
  if (el.kind === "wall") return wallHits(ctx, el);
  if (partIsSlab(ctx.model.elements, el)) return [];
  const body = ctx.body(el.id);
  if (!body) return el.kind === "component" ? standingHits(ctx, el) : [];
  const index = doorIndex(ctx);
  const near = doorsNear(ctx, el, index, body.box.min, body.box.max, body.box.min.z, body.box.max.z)
    .filter((d) => body.box.min.z < d.topMm && body.box.max.z > d.baseMm + FLOOR_MM);
  const hits: DoorHit[] = [];
  for (const d of near) {
    const { doorway } = d;
    let pieces: readonly Piece[] = body.pieces();
    let maybeHardware = false;
    let accessory = false;
    let inLandings = pieces;
    let inDoorway = pieces;
    if (doorway && el.kind === "part") {
      const beyond = pieces.filter((piece) => !keepsToTheDoor(piece, doorway, d.baseMm));
      accessory = isAccessoryOfOpening(ctx.model, el, doorway.door);
      if (accessory) {
        pieces = beyond;
        inLandings = beyond.filter((piece) => !isLeafTrim(piece, doorway));
      } else maybeHardware = beyond.length === 0;
      if (d.rolling) {
        // Test projections per solid. A pull bar can share a part with jambs
        // that reach the floor. A sectional door's own shallow struts move with it.
        inLandings = inLandings.filter((piece) => acrossWall(piece, doorway).proudMm > PROTRUSION_MM ||
          (!accessory && piece.points.some((p) => p.z < d.baseMm + PROTRUSION_BOTTOM_MM)));
      }
      // A frame at the jambs and head is no obstruction, nor is a leaf or sill placed at this door.
      inDoorway = mountedAtDoor(el, doorway.door) ? [] : pieces;
    }
    if (pieces.length === 0) continue;
    const solids = { swing: pieces, landing: inLandings, doorway: inDoorway };
    // Hardware already failed the door-specific limits. The general 27 in. allowance would clear a
    // shallow bar below 34 in. on the landing opposite the swing.
    const bottomMm = accessory ? null : pieces.reduce((z, piece) => piece.points.reduce((low, p) => Math.min(low, p.z), z), Infinity);
    const equipment = !accessory && equipmentInPath(ctx, el, body.box.min.z, body.box.max.z, d.baseMm);
    for (const hit of hitsOf(index, [d], bottomMm, (_, topMm, zone) => outlinesBetween(solids[zone], d.baseMm + FLOOR_MM, topMm), equipment)) {
      hits.push({ ...hit, maybeHardware: maybeHardware || (hit.doorwayOnly === true && el.kind === "part") });
    }
  }
  return hits;
}

/**
 * `bottomMm`: the lowest point, or null when the shallow-projection allowance cannot apply (components and screened
 * hardware). `outlinesFor`: what counts in each kind of zone, up to a height.
 */
function hitsOf(index: DoorIndex, doors: readonly DoorZones[], bottomMm: number | null, outlinesFor: (d: DoorZones, topMm: number, zone: "swing" | "landing" | "doorway") => Vec2[][], equipment = false): DoorHit[] {
  const out: DoorHit[] = [];
  for (const d of doors) {
    // The landing screen stops at the headroom limit. A taller leaf can
    // still strike something above that plane, so sweep its full height.
    const landingTop = Math.min(d.topMm, d.baseMm + HEADROOM_MM);
    const landing = outlinesFor(d, landingTop, "landing");
    const swing = d.zones.some((z) => z.kind === "swing") ? outlinesFor(d, d.topMm, "swing") : [];
    if (landing.length === 0 && swing.length === 0) continue;
    // Screen shallow objects separately from the physical swing. Attachment is not known here.
    const protrudes = bottomMm !== null && bottomMm >= d.baseMm + PROTRUSION_BOTTOM_MM;
    const inZone = (o: readonly Vec2[], z: Zone): boolean => {
      if (z.kind === "swing") return inSweep(o, z.sweep);
      const part = inLanding(o, z.poly, z);
      if (!part) return false;
      if (z.kind === "doorway") return true;
      return !protrudes || Math.max(...part.map((p) => dot(sub(p, z.centre), z.n) - z.face)) > PROTRUSION_MM;
    };
    const hit = (z: Zone, outlines = z.kind === "swing" ? swing : landing): boolean => outlines.some((o) => inZone(o, z));
    const sides = d.zones.filter((z): z is LandingZone => z.kind === "landing" && hit(z));
    const inApproach = () => equipment && d.zones.some((z) => z.kind === "approach" && hit(z));
    if (d.rolling) {
      if (sides.length) out.push({ d, cite: "", assumed: false, where: "rolling door approach", exteriorLanding: false });
      else if (inApproach()) out.push({ d, cite: "", assumed: false, where: "rolling door approach", exteriorLanding: false, approachOnly: true });
      continue;
    }
    const landingsHit = sides.length;
    const swingHit = d.zones.some((z) => z.kind === "swing" && hit(z));
    const doorway = landingsHit === 0 && d.zones.find((z) => z.kind === "doorway");
    const doorwayHit = doorway ? hit(doorway, outlinesFor(d, landingTop, "doorway")) : false;
    if (landingsHit === 0 && !swingHit && !doorwayHit) {
      if (inApproach()) {
        out.push({ d, cite: "", assumed: false, where: "door approach", exteriorLanding: false, approachOnly: true });
        continue;
      }
      const beside = d.zones.filter((z): z is LandingZone => z.kind === "beside" && hit(z));
      if (beside.length > 0) out.push({ d, cite: index.cite, assumed: index.assumed, where: "", exteriorLanding: false, besideMm: Math.min(...beside.map((z) => outsideMm(landing, z, d.halfWidthMm))) });
      continue;
    }
    const where: string[] = [];
    if (swingHit) where.push("leaf swing");
    if (doorwayHit) where.push("doorway");
    if (landingsHit > 0) where.push(landingsHit === 2 ? "landings on both sides" : "landing");
    const singleLanding = !swingHit && landingsHit === 1 && sides[0] ? { zone: sides[0], outlines: landing } : undefined;
    out.push({ d, cite: index.cite, assumed: index.assumed, where: where.join(" and "), exteriorLanding: d.exterior && (landingsHit > 0 || doorwayHit), singleLanding, ...(doorwayHit && !swingHit ? { doorwayOnly: true } : {}) });
  }
  return out;
}

/** How far outside the door's width the outlines stand, in one strip beside the landing. */
function outsideMm(outlines: readonly Vec2[][], z: LandingZone, halfWidthMm: number): number {
  let nearest = Infinity;
  for (const o of outlines) for (const p of inLanding(o, z.poly) ?? []) nearest = Math.min(nearest, Math.abs(dot(sub(p, z.centre), { x: z.n.y, y: -z.n.x })) - halfWidthMm);
  return Math.max(0, nearest);
}

const MESSAGE_MAX = 160;

/** Keep the finding. A full partition can cut the landing short even if the item behind it moves. */
function wallAcrossLanding(ctx: RuleContext, el: BimElement, { d, singleLanding }: DoorHit): boolean {
  if (!d.doorId || !singleLanding) return false;
  const { zone, outlines } = singleLanding;
  const depth = (p: Vec2) => dot(sub(p, zone.centre), zone.n);
  const along = (p: Vec2) => dot(sub(p, zone.centre), { x: zone.n.y, y: -zone.n.x });
  let nearest = Infinity;
  for (const outline of outlines) for (const p of outline) nearest = Math.min(nearest, depth(p));
  if (nearest <= zone.face) return false;
  const corner = zone.poly[0];
  if (!corner) return false;
  const half = Math.abs(along(corner));
  const { min, max } = boundsOf(zone.poly);
  const top = Math.min(d.topMm, d.baseMm + HEADROOM_MM);
  for (const b of ctx.bodiesNear({ min: { ...min, z: d.baseMm }, max: { ...max, z: top } })) {
    const wall = b.elementId && ctx.model.elements[b.elementId];
    if (!wall || wall.kind !== "wall" || b.layer !== null || b.box.min.z > d.baseMm || b.box.max.z < top) continue;
    // Prove a straight, unbroken wall across the whole landing, including the jamb allowances.
    if (wall.placement?.kind === "path" || !(wall.height > 0 && wall.thickness > 0) || wall.bodyProfile?.length) continue;
    const a = depth(wall.start), z = depth(wall.end);
    if (Math.abs(a - z) > 1e-6 || a - wall.thickness / 2 <= zone.face || a + wall.thickness / 2 >= nearest) continue;
    const left = along(wall.start), right = along(wall.end);
    if (Math.min(left, right) > -half || Math.max(left, right) < half) continue;
    if (ctx.coexists(wall.id, el.id) && ctx.coexists(wall.id, d.doorId) && !hostVoidsOf(ctx.model.elements, wall.id).length) return true;
  }
  return false;
}

const ASSUMED_HINT = "The model doesn't say which building code applies, so the 2021 IBC's landing was assumed. Record it in Model settings > Codes, or set this rule's code_basis.";

const BESIDE_HINT = "This item is outside the screened landing width. Verify other required clearances. Check the room for the frame, trim and hardware, or set width_allowance_in to 0 to stop these notes.";

const HARDWARE_HINT = "If it is this door's own hardware, turn on opening_accessory in its part type and mount it on the wall face at this door. Otherwise move it out of the door's swing and landing.";

function emitHit(ctx: RuleContext, el: BimElement, rule: keyof typeof SEVERITY, hit: DoorHit): void {
  const { d, cite, assumed, where } = hit;
  const divided = wallAcrossLanding(ctx, el, hit);
  const beside = hit.besideMm;
  const basis = assumed ? `assumed ${cite}; set code_basis` : `clear floor: ${cite}`;
  const suffix = d.exterior ? " (exterior): " : ": ";
  const tail = hit.approachOnly ? ` stands in the ${APPROACH_IN} in. ${where} (coordination check)` : hit.uncheckedPath ? " needs a manual check of its path, openings and height at this door" : d.rolling ? " obstructs the rolling door approach below the head (coordination check)" : beside !== undefined ? ` stands ${beside < FIT_MM ? "at the edge of" : `${lengthText(beside, unitSystemOf(ctx.model))} outside`} the door's width, beside its landing` : divided ? ` is beyond a wall across the landing (${basis})` : ` is in its ${where} below the head (${basis})`;
  // Shorten the names, not the citation, so the code basis survives the message limit.
  let room = 36;
  let name = describe(ctx, el, room);
  while (room > 12 && d.label.length + suffix.length + name.length + tail.length > MESSAGE_MAX) name = describe(ctx, el, --room);
  const label = clip(d.label, Math.max(16, MESSAGE_MAX - suffix.length - name.length - tail.length));
  const message = `${label}${suffix}${name}${tail}`;
  const hint = hit.approachOnly ? "Verify the clear path to the opening and move the equipment or its support out of the approach. The 60 in. screen is not a code landing." : hit.uncheckedPath ? "Door clearance is unverified. Compare the wall profile and openings with the doorway, swing and approach." : d.rolling ? "Keep the opening clear on both sides. Verify the vehicle path, guides and overhead travel separately." : beside !== undefined ? BESIDE_HINT : hit.maybeHardware ? HARDWARE_HINT : divided ? "Check the clear depth to the wall with the designer before moving anything. Do not cut framing." : el.kind === "beam" ? "Coordinate framing and supports with the structural designer to clear the doorway. Do not field-cut the beam." : "Move it out of the door's swing and landing, or above the door head.";
  ctx.emit({
    rule,
    severity: SEVERITY[rule],
    elementIds: d.doorId ? [d.doorId, el.id] : [el.id],
    ...(d.linked ? { linked: [d.linked] } : {}),
    at: { level: d.level ?? ctx.levelNameOf(el), x_ft: feet(d.centre.x, 5), y_ft: feet(d.centre.y, 5), z_ft: feet(d.baseMm, 5) },
    message: clip(message, MESSAGE_MAX),
    fix: { tool: "bim_run_script", hint: assumed && beside === undefined ? `${hint} ${ASSUMED_HINT}` : hint },
  });
}
