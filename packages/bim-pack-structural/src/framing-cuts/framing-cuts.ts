// SPDX-License-Identifier: Apache-2.0
import { elementValueSource, fineLengthText, levelOf, organizationOf, phasesCoexist, RISER_DEFAULT_WIDTH_AXIS, runOuterSize, segmentWidthAxis, sizeHeight, sizeWidth, tradeSizeEnvelope, widthAxisFor, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, elementShape, loftConvex, partApproximation, penetration, pointsInBand, type Aabb, type Convex } from "@permitzip/bim-pack/runtime";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { parseCfsDesignation } from "../cfs/cfs-section";
import { CUT_EPS_IN, cutClause, cutsTooClose, judgeCut, SHIELD_EDGE_IN, type CutMember, type CutMemberKind, type CutStatus, type MemberCut } from "./cutting-rules";
import { iJoistOutline, judgeEngineered, readHoleRules, type EngineeredMember, type HoleRule } from "./hole-rules";

/**
 * What the services cut out of a wood framing set: each pipe, duct, conduit,
 * fitting, box and fixture against each stud, plate, joist and rafter it
 * meets, by the members' real boxes. Worked out on every read; nothing is
 * stored, cut or moved.
 *
 * A run that only touches a member, or passes between two, cuts nothing. One
 * that crosses it makes a hole or a notch as big as the run itself (its
 * outside size, insulation included), so a real hole is a little bigger. One
 * that runs along inside a member, or down through its depth, is no hole at
 * all: that is always a clash, and so is a box or a fixture standing in one.
 *
 * A straight run is read by its axis and size. A flexible run, a fitting and
 * a part are read by the same solids the clash checks use, and a cut says so
 * where those solids are an approximation (`approximation`).
 *
 * The engineer owns the member and the trade owns the run. Each cut lists
 * what either can do; neither element is changed.
 */
type Elements = Readonly<Record<string, BimElement>>;
type Run = Extract<BimElement, { kind: "run_segment" }>;
interface P3 { readonly x: number; readonly y: number; readonly z: number }
const IN = 25.4;
const RULE = "IRC cutting, boring and notching";
const IMPLEMENTED = [{ family: "irc", edition: "2021", rule: RULE }] as const;
/** Overlap below this is contact, mm. */
const CONTACT_MM = 1;
/** Below this share of its direction across the member's thickness, a run goes along the member's face, not through it. */
const THROUGH = 0.25;

/** A member's box: a corner and three square axes with their lengths, mm. `d` is its depth, the way the code measures a cut. */
export interface CutBox { readonly key: string; readonly role: string; readonly size: string; readonly kind: CutMemberKind; readonly bearing: CutMember["bearing"]; readonly exterior?: CutMember["exterior"]; readonly roof?: true; readonly corner: P3; readonly l: P3; readonly d: P3; readonly t: P3; readonly length: number; readonly depth: number; readonly thickness: number; /** Where its span is, mm along it, when that isn't end to end: see `CutMember.span`. */ readonly span?: readonly [number, number] | "several"; /** Engineered members: what the maker's hole rules are read against. */ readonly engineered?: Omit<EngineeredMember, "label" | "depthMm" | "lengthMm"> }
export interface FramingCut {
  readonly member: string;
  readonly role: string;
  readonly size: string;
  /** `lengthwise`: it runs along inside. `stands_in`: a box, fixture or unit that isn't passing through. */
  readonly shape: MemberCut["shape"] | "lengthwise" | "stands_in";
  /** How much of the member's depth it takes, and how much wood is left at its nearer edge, mm. */
  readonly cutMm: number;
  readonly edgeMm: number;
  readonly depthMm: number;
  /** World place of the cut, mm. */
  readonly at: P3;
  /** Where it is in the member, inches: across the depth from its lower edge, and along it from its start. */
  readonly inMember: MemberCut;
  /** Which way `inMember` runs: along the member from its start, and across its depth from its lower or first edge. World unit vectors. */
  readonly axes: { readonly along: P3; readonly across: P3 };
  /** `not_checked`: no confirmed IRC 2021 Code of Record, so only the size is given. */
  readonly status: CutStatus | "not_checked";
  readonly clause: string;
  readonly why: string;
  /** A pipe this near an edge needs a steel shield plate unless it is cast iron or galvanized steel (P2603.2.1). */
  readonly shieldPlate: boolean;
  /** What isn't stated and has to be before this can be judged. */
  readonly missing?: string;
  /** How the service's own body was read, where that isn't exact. */
  readonly approximation?: string;
}
/** A pipe, duct, conduit or flexible run; a fitting; or a box, fixture or unit. */
export type FramingService = Extract<BimElement, { kind: "run_segment" | "run_fitting" | "part" }>;
export interface FramingCutOptions {
  /** Look at only these. Otherwise every service in the model. */
  readonly services?: readonly FramingService[];
  /** The maker's hole rows to use in place of the ones the set states (a product catalog's, say). */
  readonly holeRules?: readonly HoleRule[];
}
export interface FramingCutGroup {
  readonly runId: string;
  /** Its system; the element's own id for a part, which has none. */
  readonly systemId: string;
  readonly framingId: string;
  /** The worst of its cuts. */
  readonly status: FramingCut["status"];
  readonly cuts: readonly FramingCut[];
  /** What can be done, the trade's options first. */
  readonly options: readonly { readonly owner: "trade" | "structural"; readonly text: string }[];
}
export interface FramingCutsRead { readonly framingId: string; readonly record: CodeRecordRead; readonly groups: readonly FramingCutGroup[]; /** Services in a hole another piece of their own system already reports (a coupling on a pipe). */ readonly folded: readonly string[]; readonly saved: boolean; readonly stale: boolean; readonly dependsOn: readonly string[] }

const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = (a: P3): P3 => { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const cross = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const UP: P3 = { x: 0, y: 0, z: 1 };
const EAST: P3 = { x: 1, y: 0, z: 0 };
const flat = (a: Vec2, b: Vec2): P3 => unit({ x: b.x - a.x, y: b.y - a.y, z: 0 });
const ENGINEERED = new Set(["i_joist", "lvl", "lsl", "psl", "rim_board", "glulam"]);
const STUDS = new Set(["stud", "end_stud", "corner_stud", "king_stud", "jack_stud", "pack_stud", "pocket_stud", "cripple"]);

export const isWoodFramingSet = (el: BimElement): boolean => isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el);

/** An upright box on a plan rectangle: along its longer side, or up it for a stud. */
function boxOf(outline: readonly Vec2[], z0: number, z1: number, upright: P3 | null): Pick<CutBox, "corner" | "l" | "d" | "t" | "length" | "depth" | "thickness"> | null {
  const [a, b, , d] = outline;
  if (!a || !b || !d) return null;
  const e1 = flat(a, b), e2 = flat(a, d);
  const n1 = Math.hypot(b.x - a.x, b.y - a.y), n2 = Math.hypot(d.x - a.x, d.y - a.y);
  const corner = { ...a, z: z0 };
  if (upright) {
    // `upright` is the way along the wall: a stud's thickness runs that way and its depth across.
    const first = Math.abs(dot(e1, upright)) >= Math.abs(dot(e2, upright));
    return { corner, l: UP, length: z1 - z0, ...(first ? { t: e1, thickness: n1, d: e2, depth: n2 } : { t: e2, thickness: n2, d: e1, depth: n1 }) };
  }
  if (Math.abs(dot(e1, e2)) > 1e-6) {
    // An end cut at an angle: the straight box around it, along its longer side.
    const l = n1 >= n2 ? e1 : e2;
    const side = n1 >= n2 ? e2 : e1;
    const t = unit(sub(side, { x: l.x * dot(side, l), y: l.y * dot(side, l), z: 0 }));
    const on = (e: P3) => outline.map((p) => (p.x - a.x) * e.x + (p.y - a.y) * e.y);
    const [ls, ts] = [on(l), on(t)];
    const [l0, t0] = [Math.min(...ls), Math.min(...ts)];
    return { corner: { x: a.x + l.x * l0 + t.x * t0, y: a.y + l.y * l0 + t.y * t0, z: z0 }, d: UP, depth: z1 - z0, l, length: Math.max(...ls) - l0, t, thickness: Math.max(...ts) - t0 };
  }
  return { corner, d: UP, depth: z1 - z0, ...(n1 >= n2 ? { l: e1, length: n1, t: e2, thickness: n2 } : { l: e2, length: n2, t: e1, thickness: n1 }) };
}

/** Every member of a framing set as a box to cut, world mm. Trusses have no members of their own here. */
export interface CutBoxesRead { readonly boxes: readonly CutBox[]; readonly dependsOn: readonly string[]; readonly wallId: string | null; /** Saved as parts, and whether the set has changed since. */ readonly saved: boolean; readonly stale: boolean }
export function cutBoxesOf(elements: Elements, el: BimElement, units?: UnitSystem): CutBoxesRead {
  const base = levelOf(elements, el)?.elevationMm ?? 0;
  const boxes: CutBox[] = [];
  if (isWallFraming(el)) {
    const read = wallFramingOf(elements, el, units);
    const wall = read?.wallId ? elements[read.wallId] : undefined;
    if (!read || read.duplicateOf || wall?.kind !== "wall") return { boxes, dependsOn: read?.dependsOn ?? [], wallId: read?.wallId ?? null, saved: false, stale: false };
    const along = flat(wall.start, wall.end);
    const bearing = read.settings.settings.bearing ?? null;
    const exterior = exteriorOf(elements, wall);
    for (const m of read.members) {
      // A stud laid flat has no face the code's stud limits are measured on.
      const kind: CutMemberKind = STUDS.has(m.role) && m.u1 - m.u0 <= m.v1 - m.v0 ? "stud" : m.role === "top_plate" || m.role === "bottom_plate" ? m.role : m.role === "header" ? "joist" : "other";
      const made = boxOf(m.outline, base + m.zBottom, base + m.zTop, kind === "stud" ? along : null);
      if (!made) continue;
      // A plate lies flat: the code measures its cut across its width, and a riser goes through its thickness.
      const lies = kind === "top_plate" || kind === "bottom_plate" || m.role === "sill";
      boxes.push({ key: m.key, role: m.role, size: m.size, kind, bearing, exterior, ...made, ...(lies ? { d: made.t, depth: made.thickness, t: made.d, thickness: made.depth } : {}) });
    }
    return { boxes, dependsOn: [...read.dependsOn, ...(wall.typeId ? [wall.typeId] : [])], wallId: read.wallId, saved: read.saved, stale: read.stale };
  }
  if (isFloorFraming(el)) {
    const read = floorFramingOf(elements, el, units);
    if (!read || read.duplicateOf) return { boxes, dependsOn: read?.dependsOn ?? [], wallId: null, saved: false, stale: false };
    const s = read.settings.settings;
    const stocks = new Map([s.joist, s.rim].flatMap((x) => (x ? [[x.label, x] as const] : [])));
    for (const m of read.members) {
      const made = boxOf(m.outline, base + m.zBottom, base + m.zTop, m.role === "post" ? EAST : null);
      if (!made) continue;
      const stock = stocks.get(m.size);
      const kind: CutMemberKind = isSteel(m.size) ? "steel" : m.role === "bridging" || m.role === "post" ? "other" : (stock ? ENGINEERED.has(stock.kind) : !SAWN.test(m.size)) ? "engineered" : "joist";
      const known = m.ends?.every((e) => e === "seat" || e === "hung") ? m.bearingMm ?? null : null;
      const span = m.between?.length ? { span: "several" as const } : m.overhangMm ? { span: [m.overhangMm[0], made.length - m.overhangMm[1]] as const } : {};
      boxes.push({ key: m.key, role: m.role, size: m.size, kind, bearing: null, ...made, ...span, ...(kind === "engineered" ? { engineered: { product: stock?.kind ?? null, maker: stock?.manufacturer ? [stock.manufacturer, stock.series].filter(Boolean).join(" ") : null, bearingMm: known } } : {}) });
    }
    return { boxes, dependsOn: read.dependsOn, wallId: null, saved: read.saved, stale: read.stale };
  }
  if (!isRoofFraming(el)) return { boxes, dependsOn: [], wallId: null, saved: false, stale: false };
  const read = roofFramingOf(elements, el, units);
  if (!read || read.duplicateOf) return { boxes, dependsOn: read?.dependsOn ?? [], wallId: null, saved: false, stale: false };
  for (const m of read.members) {
    if (m.role === "post") {
      const made = boxOf(m.outline, m.zMin, m.zMax, EAST);
      if (made) boxes.push({ key: m.key, role: m.role, size: m.size, kind: "other", bearing: null, ...made });
      continue;
    }
    const plan = flat(m.a, m.b);
    const l = unit({ x: plan.x, y: plan.y, z: m.slope });
    const t = unit(cross(UP, plan));
    const d = unit(cross(l, t));
    const dUp = d.z < 0 ? { x: -d.x, y: -d.y, z: -d.z } : d;
    const topA = m.top.z + (m.a.x - m.top.at.x) * m.top.rise.x + (m.a.y - m.top.at.y) * m.top.rise.y;
    const foot: P3 = { x: m.a.x - (t.x * m.widthMm) / 2 - dUp.x * m.depthMm, y: m.a.y - (t.y * m.widthMm) / 2 - dUp.y * m.depthMm, z: topA - dUp.z * m.depthMm };
    // The tail is given in plan; the member's length is along the slope.
    const tail = (m.overhangMm ?? 0) * Math.hypot(1, m.slope);
    const span = m.between?.length ? { span: "several" as const } : tail > CONTACT_MM ? { span: [tail, m.lengthMm] as const } : {};
    boxes.push({ key: m.key, role: m.role, size: m.size, kind: isSteel(m.size) ? "steel" : SAWN.test(m.size) ? "joist" : "engineered", bearing: null, roof: true, ...span, corner: foot, l, d: dUp, t, length: m.lengthMm, depth: m.depthMm, thickness: m.widthMm, ...(isSteel(m.size) || SAWN.test(m.size) ? {} : { engineered: { product: null, maker: null, bearingMm: m.between?.length ? null : m.bearingMm ?? null } }) });
  }
  return { boxes, dependsOn: read.dependsOn, wallId: null, saved: read.saved, stale: read.stale };
}
/** Whether a wall, or its type, says it is exterior; null when neither does. */
function exteriorOf(elements: Elements, wall: BimElement): boolean | null {
  const { value } = elementValueSource(elements, wall, "architecture.is_external");
  const word = typeof value === "string" ? value.trim().toLowerCase() : value;
  return word === true || word === "true" ? true : word === false || word === "false" ? false : null;
}
/** "2x10", "3-2x12", "6x6": sawn sizes. Anything else is a product's own label. */
const SAWN = /^(\d+-)?\d+x\d+$/;
/** A cold-formed steel section's designation (1000S162-54). */
const isSteel = (size: string): boolean => parseCfsDesignation(size).ok;

export interface RunLine { readonly widthAxis?: P3; readonly a: P3; readonly b: P3; readonly dir: P3; readonly round: boolean; readonly w: number; readonly h: number }
function lineOf(elements: Elements, run: Run): RunLine | null {
  const z = levelOf(elements, run)?.elevationMm ?? 0;
  const a = { x: run.start.x, y: run.start.y, z: z + run.start.z }, b = { x: run.end.x, y: run.end.y, z: z + run.end.z };
  if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 1) return null;
  const trade = tradeSizeEnvelope(run.size);
  if (trade?.basis === "standard") return { a, b, dir: unit(sub(b, a)), round: true, w: trade.diameterMm, h: trade.diameterMm };
  const size = runOuterSize(run.size, run.insulation);
  return { a, b, dir: unit(sub(b, a)), ...(size.shape === "rect" || size.shape === "oval" ? { widthAxis: segmentWidthAxis(elements, run) } : {}), round: size.shape === "round" || size.shape === "pipe", w: sizeWidth(size), h: sizeHeight(size) };
}

/** The solid of a member's box, for contact with bodies that have no axis. */
export function boxSolid(b: CutBox): Convex {
  const at = (l: number, d: number, t: number): P3 => ({ x: b.corner.x + b.l.x * l + b.d.x * d + b.t.x * t, y: b.corner.y + b.l.y * l + b.d.y * d + b.t.y * t, z: b.corner.z + b.l.z * l + b.d.z * d + b.t.z * t });
  const end = (l: number) => [at(l, 0, 0), at(l, b.depth, 0), at(l, b.depth, b.thickness), at(l, 0, b.thickness)];
  return loftConvex(end(0), end(b.length));
}

/** A member's own solids: an I-joist's two flanges and web where its maker's rows give them, otherwise its box. */
export function memberSolids(b: CutBox, rules: readonly HoleRule[]): readonly Convex[] {
  const cut = b.engineered?.product === "i_joist" ? iJoistOutline(b.size, rules) : null;
  if (!cut || cut.flangeMm * 2 >= b.depth || cut.webMm >= b.thickness) return [boxSolid(b)];
  const slab = (d: number, depth: number, t: number, thickness: number) => boxSolid({ ...b, corner: { x: b.corner.x + b.d.x * d + b.t.x * t, y: b.corner.y + b.d.y * d + b.t.y * t, z: b.corner.z + b.d.z * d + b.t.z * t }, depth, thickness });
  return [slab(0, cut.flangeMm, 0, b.thickness), slab(b.depth - cut.flangeMm, cut.flangeMm, 0, b.thickness), slab(cut.flangeMm, b.depth - 2 * cut.flangeMm, (b.thickness - cut.webMm) / 2, cut.webMm)];
}

/** A service as this reader sees it: a straight run by its axis, anything else by the solids the clash checks use. */
export interface ServiceBody {
  readonly service: FramingService;
  readonly systemId: string;
  readonly box: Aabb;
  readonly line: RunLine | null;
  readonly round: boolean;
  /** A pipe, by which a shield plate is judged. */
  readonly pipe: boolean;
  /** Stands somewhere rather than passes through: a box, a fixture, a unit. */
  readonly stands: boolean;
  readonly pieces: () => readonly Convex[];
  readonly approximation?: string | undefined;
}
// A house asks about every service once for each framing set in it, and measuring one is the slow part. The model never changes in place.
const bodies = new WeakMap<Elements, WeakMap<FramingService, { readonly body: ServiceBody | null }>>();
/** Null: no body, or not a service (a structural part). */
export function serviceBodyOf(elements: Elements, service: FramingService): ServiceBody | null {
  let known = bodies.get(elements);
  if (!known) bodies.set(elements, (known = new WeakMap()));
  const hit = known.get(service);
  if (hit) return hit.body;
  const body = measuredBodyOf(elements, service);
  known.set(service, { body });
  return body;
}
function measuredBodyOf(elements: Elements, service: FramingService): ServiceBody | null {
  const shape = elementShape(elements, service, () => null);
  if (!shape || shape.role === "structure") return null;
  let made: readonly Convex[] | undefined;
  const pieces = () => (made ??= shape.pieces());
  if (service.kind === "part") {
    return {
      service, systemId: service.id, box: shape.box, line: null, round: false, pipe: false, stands: true, pieces,
      // Asked only of a part whose box meets the framing: most of a building's parts are nowhere near it, and their solids are the slow part.
      get approximation() { const how = partApproximation(pieces()); return how ? `its body is read as ${how}, not its exact shape` : undefined; },
    };
  }
  const common = { service, systemId: service.systemId, box: shape.box, stands: false, pieces };
  if (service.kind === "run_fitting") {
    const legs = service.ports.some((p) => Math.hypot(p.position.x - service.position.x, p.position.y - service.position.y, p.position.z - service.position.z) >= 1);
    return { ...common, line: null, round: service.ports.every((p) => p.size.shape === "round" || p.size.shape === "pipe"), pipe: service.domain === "pipe" || service.ports.some((p) => p.size.shape === "pipe"), ...(legs ? { approximation: "the fitting is read as straight legs from its ends to its centre" } : {}) };
  }
  const round = service.size.shape === "round" || service.size.shape === "pipe";
  // A pipe drawn by its plain outside diameter is a pipe all the same.
  const piped = service.domain === "pipe" || service.size.shape === "pipe";
  if (service.flex) return { ...common, line: null, round, pipe: piped, approximation: "a flexible run is read along the curve it is drawn on, and it can hang differently in the field" };
  const line = lineOf(elements, service);
  const trade = tradeSizeEnvelope(service.size);
  return line && { ...common, line, round: line.round, pipe: piped, ...("tradeSizeMm" in service.size && trade?.basis !== "standard" ? { approximation: "its outside size is taken from its trade size, not from a product standard" } : {}) };
}

/** What a body with no axis takes out of a member: its extent inside the member's thickness. */
function cutOfBody(box: CutBox, body: ServiceBody): { readonly shape: FramingCut["shape"]; readonly cut: MemberCut; readonly at: P3 } | null {
  const solid = boxSolid(box);
  if (!aabbOverlap(aabbOfPoints(solid.points), body.box)) return null;
  const inside = body.pieces().filter((p) => penetration(p, solid) > CONTACT_MM).flatMap((p) => pointsInBand(p, (q) => dot(sub(q, box.corner), box.t) - box.thickness / 2, box.thickness / 2, 0));
  if (inside.length === 0) return null;
  const range = (u: P3): [number, number] => { const v = inside.map((q) => dot(sub(q, box.corner), u)); return [v.reduce((a, b) => Math.min(a, b), Infinity), v.reduce((a, b) => Math.max(a, b), -Infinity)]; };
  const [l0, l1] = range(box.l), [d0, d1] = range(box.d), [t0, t1] = range(box.t);
  const low = d0 <= CONTACT_MM, high = d1 >= box.depth - CONTACT_MM;
  const cut: MemberCut = {
    shape: low && high ? "severed" : low || high ? "notch" : "bore", round: body.round, ...(low !== high ? { edge: low ? "bottom" as const : "top" as const } : {}),
    from: Math.max(0, d0) / IN, to: Math.min(box.depth, d1) / IN, alongFrom: Math.max(0, l0) / IN, alongTo: Math.min(box.length, l1) / IN,
  };
  const mid = (a: number, b: number, most: number) => (Math.max(0, a) + Math.min(most, b)) / 2;
  const [l, d, t] = [mid(l0, l1, box.length), mid(d0, d1, box.depth), mid(t0, t1, box.thickness)];
  const at = { x: box.corner.x + box.l.x * l + box.d.x * d + box.t.x * t, y: box.corner.y + box.l.y * l + box.d.y * d + box.t.y * t, z: box.corner.z + box.l.z * l + box.d.z * d + box.t.z * t };
  // Sunk in one face without coming out of the other: no hole.
  const through = t0 <= CONTACT_MM && t1 >= box.thickness - CONTACT_MM;
  return { shape: body.stands ? "stands_in" : through ? cut.shape : "lengthwise", cut, at };
}

/** What one straight run cuts out of one member, or null when they only touch or miss. */
export function cutOf(box: CutBox, run: RunLine): { readonly shape: FramingCut["shape"]; readonly cut: MemberCut; readonly at: P3 } | null {
  const rel = (p: P3) => { const q = sub(p, box.corner); return { l: dot(q, box.l), d: dot(q, box.d), t: dot(q, box.t) }; };
  const A = rel(run.a), B = rel(run.b);
  const dt = dot(run.dir, box.t);
  // Match the kernel solid, including a riser turned by a fitting or a linked file.
  const side = run.widthAxis ?? widthAxisFor(run.dir, RISER_DEFAULT_WIDTH_AXIS);
  const top = unit(cross(run.dir, side));
  const reach = (u: P3) => run.round ? run.w / 2 : (Math.abs(dot(side, u)) * run.w + Math.abs(dot(top, u)) * run.h) / 2;
  const clip = (lo: number, hi: number): [number, number] | null => {
    const span = B.t - A.t;
    if (Math.abs(span) < 1e-9) return A.t > lo && A.t < hi ? [0, 1] : null;
    const s0 = (lo - A.t) / span, s1 = (hi - A.t) / span;
    const from = Math.max(0, Math.min(s0, s1)), to = Math.min(1, Math.max(s0, s1));
    return to > from ? [from, to] : null;
  };
  const place = (s: number): P3 => ({ x: run.a.x + (run.b.x - run.a.x) * s, y: run.a.y + (run.b.y - run.a.y) * s, z: run.a.z + (run.b.z - run.a.z) * s });
  if (Math.abs(dt) >= THROUGH) {
    const part = clip(CONTACT_MM, box.thickness - CONTACT_MM);
    if (!part) return null;
    // A plane square to the thickness cuts a slanting run in a longer shape: by its slant that way.
    const range = (from: number, to: number, u: P3): [number, number] => { const r = reach(u) * Math.hypot(1, dot(run.dir, u) / dt); return [Math.min(from, to) - r, Math.max(from, to) + r]; };
    const at = (k: "l" | "d", s: number) => A[k] + (B[k] - A[k]) * s;
    const [l0, l1] = range(at("l", part[0]), at("l", part[1]), box.l);
    const [d0, d1] = range(at("d", part[0]), at("d", part[1]), box.d);
    if (Math.min(l1, box.length) - Math.max(l0, 0) <= CONTACT_MM || Math.min(d1, box.depth) - Math.max(d0, 0) <= CONTACT_MM) return null;
    const low = d0 <= CONTACT_MM, high = d1 >= box.depth - CONTACT_MM;
    // Cutting a cylinder by a plane at angle theta from normal stretches
    // the major axis by 1 / cos(theta), even when its vertical extent is unchanged.
    const bore = run.round && !low && !high && (Math.abs(dt) < 1 - 1e-9 || (l0 >= 0 && l1 <= box.length))
      ? { diameterIn: run.w / IN, faceSpanIn: Math.abs(dt) >= 1 - 1e-9 ? run.w / IN : run.w / IN / Math.abs(dt) }
      : undefined;
    const cut: MemberCut = {
      ...(bore ? { bore } : {}),
      shape: low && high ? "severed" : low || high ? "notch" : "bore", round: run.round, ...(low !== high ? { edge: low ? "bottom" as const : "top" as const } : {}),
      from: Math.max(0, d0) / IN, to: Math.min(box.depth, d1) / IN, alongFrom: Math.max(0, l0) / IN, alongTo: Math.min(box.length, l1) / IN,
    };
    return { shape: cut.shape, cut, at: place((part[0] + part[1]) / 2) };
  }
  // Along the member's face: it takes wood only where it is sunk into the thickness.
  const rt = reach(box.t);
  const part = clip(CONTACT_MM - rt, box.thickness - CONTACT_MM + rt);
  if (!part) return null;
  let [s0, s1] = part;
  for (const [k, r, size] of [["l", reach(box.l), box.length], ["d", reach(box.d), box.depth]] as const) {
    const span = B[k] - A[k];
    const lo = CONTACT_MM - r, hi = size - CONTACT_MM + r;
    if (Math.abs(span) < 1e-9) { if (A[k] <= lo || A[k] >= hi) return null; continue; }
    const x = (lo - A[k]) / span, y = (hi - A[k]) / span;
    s0 = Math.max(s0, Math.min(x, y)); s1 = Math.min(s1, Math.max(x, y));
  }
  if (s1 <= s0) return null;
  const ends = [s0, s1].map((s) => ({ l: A.l + (B.l - A.l) * s, d: A.d + (B.d - A.d) * s }));
  const [e0, e1] = ends as [{ l: number; d: number }, { l: number; d: number }];
  const rl = reach(box.l), rd = reach(box.d);
  return { shape: "lengthwise", at: place((s0 + s1) / 2), cut: { shape: "severed", round: run.round, from: Math.max(0, Math.min(e0.d, e1.d) - rd) / IN, to: Math.min(box.depth, Math.max(e0.d, e1.d) + rd) / IN, alongFrom: Math.max(0, Math.min(e0.l, e1.l) - rl) / IN, alongTo: Math.min(box.length, Math.max(e0.l, e1.l) + rl) / IN } };
}

const RANK: Record<FramingCut["status"], number> = { over: 5, insufficient: 4, review: 3, not_checked: 2, not_covered: 1, ok: 0 };

/** Only a fitting at a run end and entirely inside its through bore can share
 * it. A common system or overlapping bounds alone say nothing about spacing. */
function insideBore(box: CutBox, fitting: ServiceBody, pipe: ServiceBody, cut: MemberCut): boolean {
  const line = pipe.line, bore = cut.bore;
  if (fitting.service.kind !== "run_fitting" || pipe.service.kind !== "run_segment" || !line || !bore || bore.faceSpanIn !== bore.diameterIn) return false;
  const { start, end } = pipe.service.links;
  if (start?.elementId !== fitting.service.id && end?.elementId !== fitting.service.id) return false;
  const along = (cut.alongFrom + cut.alongTo) * IN / 2;
  const across = (cut.from + cut.to) * IN / 2;
  return fitting.pieces().every((piece) => pointsInBand(piece, (q) => dot(sub(q, box.corner), box.t) - box.thickness / 2, box.thickness / 2, 0).every((point) => {
    const p = sub(point, box.corner);
    return Math.hypot(dot(p, box.l) - along, dot(p, box.d) - across) <= line.w / 2 + 1e-6;
  }));
}

/** Every service's cuts in one framing set. Sentences print in `units`. */
export function framingCutsOf(elements: Elements, set: BimElement, units: UnitSystem = "imperial", options: FramingCutOptions = {}): FramingCutsRead | null {
  if (!isWoodFramingSet(set)) return null;
  const { boxes, dependsOn, saved, stale } = cutBoxesOf(elements, set, units);
  const record = codeRecordFor(elements, "irc", RULE, IMPLEMENTED);
  const words = (mm: number) => fineLengthText(mm, units);
  // The clauses' own inches, or the model's millimetres.
  const say = units === "imperial" ? undefined : (inches: number) => words(inches * IN);
  const stated = options.holeRules ? { rules: options.holeRules, problems: [] } : readHoleRules(set);
  const org = organizationOf({ elements, connections: [] });
  type Found = { readonly body: ServiceBody; readonly box: CutBox; readonly hit: NonNullable<ReturnType<typeof cutOf>> };
  const all: Found[] = [];
  const list = options.services ?? Object.values(elements).filter((e): e is FramingService => e.kind === "run_segment" || e.kind === "run_fitting" || e.kind === "part");
  const solids = boxes.map((b) => aabbOfPoints(boxSolid(b).points));
  const whole = solids.reduce<Aabb | null>((a, b) => (a ? { min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) }, max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) } } : b), null);
  for (const service of whole ? list : []) {
    if (!phasesCoexist(org, set, service)) continue;
    const body = serviceBodyOf(elements, service);
    if (!body || !whole || !aabbOverlap(whole, body.box)) continue;
    boxes.forEach((box, i) => {
      if (!aabbOverlap(solids[i] ?? whole, body.box)) return;
      const hit = body.line ? cutOf(box, body.line) : cutOfBody(box, body);
      if (!hit) return;
      // Inside an I-joist's box and clear of its flanges and web: it lies in the recess, and takes no wood.
      const real = memberSolids(box, stated.rules);
      if (real.length > 1 && !body.pieces().some((p) => real.some((r) => penetration(p, r) > CONTACT_MM))) return;
      all.push({ body, box, hit });
    });
  }
  // Check spacing within each member, independent of the services' systems.
  // Index both ways so each cut only scans its own member's neighbors.
  const byMember = new Map<CutBox, Found[]>();
  const byBody = new Map<ServiceBody, Found[]>();
  for (const f of all) {
    const onMember = byMember.get(f.box);
    if (onMember) onMember.push(f);
    else byMember.set(f.box, [f]);
  }
  for (const [box, hits] of byMember) {
    const kept = hits.filter((f) => f.body.service.kind !== "run_fitting" || !hits.some((o) => o.body.systemId === f.body.systemId && insideBore(box, f.body, o.body, o.hit.cut)));
    byMember.set(box, kept);
    for (const f of kept) {
      const onBody = byBody.get(f.body);
      if (onBody) onBody.push(f);
      else byBody.set(f.body, [f]);
    }
  }
  const groups: FramingCutGroup[] = [];
  for (const [body, mine] of byBody) {
    const bands: { diameterIn: number; from: number; to: number; stud: boolean }[] = [];
    const cuts = mine.map(({ box, hit }): FramingCut => {
      const { cut } = hit;
      const member: CutMember = { kind: box.kind, bearing: box.bearing, exterior: box.exterior ?? null, ...(box.roof ? { roof: true as const } : {}), depthIn: box.depth / IN, thicknessIn: box.thickness / IN, lengthIn: box.length / IN, ...(box.span ? { span: box.span === "several" ? box.span : [box.span[0] / IN, box.span[1] / IN] as const } : {}) };
      const others = (byMember.get(box) ?? []).filter((o) => o.body !== body && o.hit.shape !== "lengthwise" && o.hit.shape !== "stands_in").map((o) => o.hit.cut);
      const base = {
        member: box.key, role: box.role, size: box.size, shape: hit.shape, cutMm: (cut.to - cut.from) * IN, edgeMm: Math.max(0, Math.min(cut.from, member.depthIn - cut.to)) * IN, depthMm: box.depth, at: hit.at, inMember: cut, axes: { along: box.l, across: box.d },
        shieldPlate: false, ...(body.approximation ? { approximation: body.approximation } : {}),
      };
      if (hit.shape === "stands_in") return { ...base, status: "over", clause: "", why: "it stands inside the member" };
      if (hit.shape === "lengthwise") {
        const deep = cut.alongTo - cut.alongFrom < cut.to - cut.from + 1;
        return { ...base, status: "over", clause: cutClause(box.kind, box.roof), why: deep ? "it runs down through the member's depth, not across it" : "it runs along inside the member" };
      }
      const shieldPlate = record.ok && box.kind !== "other" && body.pipe && base.edgeMm / IN < SHIELD_EDGE_IN - CUT_EPS_IN;
      if (box.kind === "engineered") {
        const v = judgeEngineered({ label: box.size, product: box.engineered?.product ?? null, maker: box.engineered?.maker ?? null, depthMm: box.depth, lengthMm: box.length, bearingMm: box.engineered?.bearingMm ?? null, ...(box.span ? { pastSupport: true } : {}) }, cut, others, stated.rules, words, stated.problems);
        return { ...base, shieldPlate, status: v.status, clause: record.ok ? cutClause("engineered", box.roof) : "", why: v.why, ...(v.missing ? { missing: v.missing } : {}) };
      }
      if (!record.ok) return hit.shape === "severed" && box.kind !== "bottom_plate" && box.kind !== "top_plate"
        ? { ...base, status: "over", clause: "", why: "it cuts the member right through" }
        : { ...base, status: "not_checked", clause: "", why: `not judged: ${record.reason}`, missing: "a confirmed IRC 2021 Code of Record" };
      const verdict = judgeCut(member, cut, say);
      if (verdict.allowed) bands.push({ ...verdict.allowed, stud: box.kind === "stud" });
      const near = others.map((o) => cutsTooClose(box.kind, cut, o, say, box.roof)).find((x) => x !== null);
      return { ...base, shieldPlate, status: near ? "over" : verdict.status, clause: verdict.clause, why: near ?? verdict.why, ...(box.kind === "steel" && verdict.status === "insufficient" ? { missing: `the steel design of ${box.size} with this hole` } : {}) };
    }).sort((a, b) => RANK[b.status] - RANK[a.status] || (a.member < b.member ? -1 : 1));
    const [worst] = cuts;
    if (!worst) continue;
    const options: { owner: "trade" | "structural"; text: string }[] = [];
    const passes = worst.shape !== "lengthwise" && worst.shape !== "stands_in";
    if (worst.status === "over" || worst.status === "review") {
      const mixed = new Set(bands.map((b) => b.stud)).size > 1;
      const from = Math.max(...bands.map((b) => b.from)), to = Math.min(...bands.map((b) => b.to)), most = Math.min(...bands.map((b) => b.diameterIn));
      const wide = Math.max(...cuts.map((c) => c.cutMm)) / IN;
      if (passes && bands.length && !mixed && wide <= most + CUT_EPS_IN && to >= from) options.push({ owner: "trade", text: to - from < 0.05 ? `keep its center at the middle of the member's depth` : `keep its center ${words(from * IN)} to ${words(to * IN)} from the member's ${bands[0]?.stud ? "face" : "bottom"}` });
      if (passes && bands.length && !mixed && wide > most + CUT_EPS_IN && most > 0) options.push({ owner: "trade", text: `use a run ${words(most * IN)} or less across, or route it clear of the framing` });
      if (options.length === 0) options.push({ owner: "trade", text: worst.shape === "stands_in" ? "move it clear of the framing" : "route it between the members, or clear of the framing" });
      options.push({ owner: "structural", text: isWallFraming(set) ? "deepen or double the studs, or frame an opening for it" : isFloorFraming(set) ? "frame an opening with headers and trimmers, deepen the joists, or design the member with the cut in it" : "frame an opening for it, or design the member with the cut in it" });
    }
    const missing = cuts.find((c) => c.missing)?.missing;
    if (missing) options.push({ owner: "structural", text: `state ${missing}` });
    if (cuts.some((c) => c.shieldPlate)) options.push({ owner: "trade", text: "fit steel shield plates (0.0575 in, 16 ga) unless the pipe is cast iron or galvanized steel (P2603.2.1)" });
    groups.push({ runId: body.service.id, systemId: body.systemId, framingId: set.id, status: worst.status, cuts, options });
  }
  groups.sort((a, b) => RANK[b.status] - RANK[a.status] || (a.runId < b.runId ? -1 : 1));
  const kept = new Set(groups.map((g) => g.runId));
  return { framingId: set.id, record, groups, folded: [...new Set(all.filter((f) => !kept.has(f.body.service.id)).map((f) => f.body.service.id))].sort(), saved, stale, dependsOn: [...dependsOn, ...codeRecordIds(elements, "irc")] };
}
