import { packRunEnvelope } from "../../registry/fitting-family-point";
import type { BimElement } from "../../types";
import type { ConnectorFace, FittingBody, Plate, Ring, Tube } from "../fittings/geometry";
import type { FittingFamily, ResolvedFitting } from "../fittings/library";
import { add3, dot3, len3, p3, scale3, segmentAxis, sub3, unit3 } from "../geometry";
import { resolveSegmentFlowDirection } from "../flow-direction";
import { sizeWidth } from "../rules";
import type { RunFitting, RunPoint, RunPort, RunSegment, RunSize } from "../types";
import { pipeBranchStyle } from "./families";
import { pipeDims, pipeJointEndType, pipeProductTable } from "./specs";

/**
 * Pipe fitting bodies and take-outs, in model millimetres.
 *
 * Take-out is how much straight pipe a fitting replaces at each opening
 * (centre to end of the fitting, less the pipe's engagement in it). Routing
 * cuts each segment back by it, so a leg too short for its fittings is
 * refused like duct. Proportions are generic: bends R tan(θ/2) with R =
 * r/D x OD; tees half the other pipe's OD plus a margin (more for a swept
 * branch); inline items their laying length. An engineer's own value in
 * `takeout_mm` wins. Verify against the fittings submitted.
 */

type Elements = Readonly<Record<string, BimElement>>;

const Z = p3(0, 0, 1);
const cross3 = (a: RunPoint, b: RunPoint): RunPoint => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const neg3 = (a: RunPoint): RunPoint => p3(-a.x, -a.y, -a.z);

function rotate(v: RunPoint, k: RunPoint, angle: number): RunPoint {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return add3(add3(scale3(v, c), scale3(cross3(k, v), s)), scale3(k, dot3(k, v) * (1 - c)));
}

function axisAcross(t: RunPoint): RunPoint {
  const u = unit3(t);
  return Math.abs(u.z) < 0.999 ? unit3(cross3(Z, u)) : p3(0, 1, 0);
}

/** A round section of diameter `d` square to `t`. */
function ring(center: RunPoint, t: RunPoint, d: number): Ring {
  const a = axisAcross(t);
  const b = unit3(cross3(unit3(t), a));
  return { center, a: scale3(a, d / 2), b: scale3(b, d / 2), shape: "round" };
}

function num(params: Readonly<Record<string, number | string>>, key: string, fallback: number): number {
  const v = params[key];
  return typeof v === "number" ? v : typeof v === "string" && Number.isFinite(Number(v)) ? Number(v) : fallback;
}

/** The active product envelope for a trade size. Null means the drawn width is nominal. */
export function tradeSizeEnvelope(size: RunSize): ReturnType<typeof packRunEnvelope> {
  return "tradeSizeMm" in size ? packRunEnvelope(size) : null;
}

export function odOf(size: RunSize): number {
  return size.shape === "rect" || size.shape === "oval" ? 0 : drawnWidth(size);
}

/** How far a run's body reaches from its centreline in any direction across it: the real radius of a pipe, half the wider side of a flat one. */
export function bodyReachMm(size: RunSize): number {
  return Math.max(drawnWidth(size), size.shape === "rect" || size.shape === "oval" ? size.height : 0) / 2;
}

/** Body width in 3D, sections and print. Ports and labels keep their nominal dimensions. */
export function drawnWidth(size: RunSize): number {
  if (size.shape === "pipe") return pipeDims(size).odMm;
  return "tradeSizeMm" in size ? tradeSizeEnvelope(size)?.diameterMm ?? size.tradeSizeMm : sizeWidth(size);
}

/** A joint no product here sizes a hub for draws this one (outside diameter and length over the pipe's OD). */
const GENERIC_HUB = { od: 1.3, len: 0.5 } as const;

/**
 * The shortest straight piece routing takes for a run of `size`, node to node (mm).
 *
 * Duct, conduit and channel keep the model's setting. A pipe piece only has to
 * seat in the joint at each end (a close nipple between two fittings): two
 * joint engagements, one outside diameter with the generic hub, and never
 * more than the model's setting. So small pipe may be shorter than the
 * setting and pipe whose diameter reaches it is unchanged. The fittings'
 * own take-outs are a separate check (`straightPiece`) and still refuse a
 * piece too short for them at any size.
 *
 * This is a routing default, not a code value: it uses the generic hub
 * proportion for every joint rather than the run's own joint row, which
 * errs long for solvent-weld sockets.
 */
export function shortestStraightMm(settings: { readonly minStraightMm: number }, size: RunSize): number {
  if (size.shape !== "pipe") return settings.minStraightMm;
  return Math.min(settings.minStraightMm, 2 * GENERIC_HUB.len * pipeDims(size).odMm);
}

/** A fitting's hub (socket, coupling band, threaded end): its joint's, from the pipe products' rows. */
function hubOf(params: Readonly<Record<string, number | string>>): { od: number; len: number } {
  const endType = pipeJointEndType(params);
  const hub = endType !== undefined ? pipeProductTable().hub(endType) : undefined;
  return hub ? { od: hub.odOverPipe, len: hub.lengthOverOd } : GENERIC_HUB;
}

/** A hub at an opening: from the fitting end outward along `out`. */
function hubTube(at: RunPoint, out: RunPoint, od: number, params: Readonly<Record<string, number | string>>): Tube {
  const h = hubOf(params);
  return { rings: [ring(at, out, od * h.od), ring(add3(at, scale3(unit3(out), od * h.len)), out, od * h.od)], faceted: true };
}

function ownTakeout(params: Readonly<Record<string, number | string>>): number | null {
  const t = num(params, "takeout_mm", 0);
  return t > 0 ? t : null;
}

// ------------------------------------------------------------------ proportions (exported for validation and tests)

/** Bend take-out: R tan(θ/2), R = r/D x OD. */
export function bendTakeout(family: FittingFamily, params: Readonly<Record<string, number | string>>, od: number, turnDeg: number): { takeout: number; radius: number } {
  const radius = num(params, "r_over_d", family.pipe?.rOverD ?? 1) * od;
  const own = ownTakeout(params);
  return { takeout: own ?? radius * Math.tan(((turnDeg / 2) * Math.PI) / 180), radius };
}

/** A combination or long-turn pattern: its branch sweeps further into the run, so its body and take-out are longer. */
function isLongTurnBranch(family: FittingFamily): boolean {
  const branch = family.pipe?.branch;
  return family.id === "dwv.combo_wye_eighth" || branch?.style === "combo_wye" || branch?.longTurn === true;
}

/** Tee / wye proportions: how far the body reaches along the run each way, and into the branch. */
export function teeProportions(
  family: FittingFamily,
  params: Readonly<Record<string, number | string>>,
  runOd: number,
  branchOd: number,
  lateral45 = false,
): { runHalf: number; branchTakeout: number } {
  const style = pipeBranchStyle(family);
  const sweep = family.pipe?.branch?.sweep ?? false;
  const combination = isLongTurnBranch(family);
  const isTrueLateralWye = lateral45 && style === "wye";
  const runHalf =
    combination || isTrueLateralWye
      ? branchOd / (2 * Math.sin(Math.PI / 4)) + 0.5 * runOd
      : sweep
        ? 0.5 * branchOd + 0.5 * runOd
        : 0.5 * branchOd + 0.2 * runOd;
  const own = ownTakeout(params);
  const branchTakeout =
    own ??
    (combination
      ? 0.5 * runOd + 1.1 * branchOd
      : isTrueLateralWye
        ? (0.5 * runOd) / Math.sin(Math.PI / 4) + 0.85 * branchOd
        : sweep
          ? 0.5 * runOd + 0.75 * branchOd
          : 0.5 * runOd + 0.2 * branchOd);
  return { runHalf, branchTakeout };
}

/** Inline item laying length along its pipe. */
export function layingLength(family: FittingFamily, params: Readonly<Record<string, number | string>>, od: number): number {
  return ownTakeout(params) ?? (family.pipe?.layingOverOd ?? 1) * od;
}

/** Reducer length: generic concentric proportion. */
export function reducerLength(params: Readonly<Record<string, number | string>>, odLarge: number, odSmall: number): number {
  return ownTakeout(params) ?? Math.max(0.6 * odLarge, 0.6 * odLarge + 1.5 * Math.abs(odLarge - odSmall));
}

/** Use the same lateral classification for clearance, plan cuts and the 3D barrel. */
function hasLateralPort(f: RunFitting, family: FittingFamily, direction: RunPoint, axis: RunPoint): boolean {
  const nominal = family.pipe?.branch?.angleDeg ?? 90;
  if (pipeBranchStyle(family) !== "wye" && Math.abs(nominal - 45) > 1) return false;
  return Math.abs((f.host?.angleDeg ?? 90) - 45) <= 1 || Math.abs(dot3(unit3(direction), axis)) > 0.3;
}

/** How far a hosted pipe fitting (tee, valve, cleanout) reaches along its host each way from its centre: what keeps hosted items apart and off the ends. */
export function hostedHalfLength(elements: Elements, f: RunFitting, rf: ResolvedFitting): number {
  const host = f.host ? elements[f.host.segmentId] : undefined;
  if (host?.kind !== "run_segment") return 0;
  const runOd = odOf(host.size);
  if (f.fittingType === "accessory") return layingLength(rf.family, rf.params, runOd) / 2;
  // A double fitting reaches as far as its longer branch needs.
  let half = 0;
  for (const branch of f.ports) half = Math.max(half, teeProportions(rf.family, rf.params, runOd, odOf(branch.size), hasLateralPort(f, rf.family, branch.direction, segmentAxis(host))).runHalf);
  return half;
}

// ------------------------------------------------------------------ bodies

function faceOf(p: RunPort): ConnectorFace {
  return { center: p.position, normal: p.direction, size: p.size };
}

function emptyPipeBody(f: RunFitting, family: FittingFamily): FittingBody {
  const faces: Record<string, ConnectorFace> = {};
  const takeoffs: Record<string, number> = {};
  for (const p of f.ports) {
    faces[p.id] = faceOf(p);
    takeoffs[p.id] = 0;
  }
  return { family, tubes: [], plates: [], faces, takeoffs };
}

function bendBody(f: RunFitting, rf: ResolvedFitting): FittingBody {
  const [pa, pb] = f.ports;
  if (!pa || !pb) return emptyPipeBody(f, rf.family);
  const tin = unit3(neg3(pa.direction));
  const tout = unit3(pb.direction);
  const turn = Math.acos(Math.max(-1, Math.min(1, dot3(tin, tout))));
  const n = cross3(tin, tout);
  if (len3(n) < 1e-9) return emptyPipeBody(f, rf.family);
  const k = unit3(n);
  const od = odOf(pa.size);
  const { takeout, radius } = bendTakeout(rf.family, rf.params, od, (turn * 180) / Math.PI);
  const C = f.position;
  const A = add3(C, scale3(pa.direction, takeout));
  const B = add3(C, scale3(pb.direction, takeout));
  const half = turn / 2;
  // The arc meets both legs at the take-out points (its radius follows from the take-out when that was given).
  const R = Math.tan(half) > 1e-9 ? takeout / Math.tan(half) : radius;
  const bis = unit3(add3(pa.direction, pb.direction));
  const O = add3(C, scale3(bis, R / Math.cos(half)));
  const va = sub3(A, O);
  const steps = Math.max(3, Math.ceil(((turn * 180) / Math.PI) / 7.5));
  const rings: Ring[] = [];
  for (let i = 0; i <= steps; i++) {
    const phi = (turn * i) / steps;
    rings.push(ring(add3(O, rotate(va, k, phi)), rotate(tin, k, phi), od));
  }
  const tubes: Tube[] = [{ rings, faceted: false }];
  if (!rf.family.pipe?.continuousBend) tubes.push(hubTube(A, pa.direction, od, rf.params), hubTube(B, pb.direction, od, rf.params));
  return {
    family: rf.family,
    tubes,
    plates: [],
    faces: { [pa.id]: { center: A, normal: pa.direction, size: pa.size }, [pb.id]: { center: B, normal: pb.direction, size: pb.size } },
    takeoffs: { [pa.id]: takeout, [pb.id]: takeout },
    radiusMm: R,
  };
}

/** A trapped turn is selected explicitly. An inline accessory has no ports and keeps its own reader. */
function trappedTurnPorts(f: RunFitting) {
  const inlet = f.ports.find(p => p.direction.z > 0.999999 && Math.hypot(p.direction.x, p.direction.y) < 1e-6);
  const outlet = f.ports.find(p => p !== inlet);
  if (!inlet || !outlet || f.ports.length !== 2 || inlet.size.shape !== "pipe" || outlet.size.shape !== "pipe"
    || inlet.size.nominalMm !== outlet.size.nominalMm || inlet.size.material !== outlet.size.material
    || outlet.direction.z > 1e-8 || Math.abs(outlet.direction.z) > 0.1) return null;
  return { inlet, outlet, size: inlet.size };
}

export function trappedTurnIssue(f: RunFitting, family: FittingFamily): string | null {
  if (family.pipe?.form !== "trap" || f.fittingType === "accessory") return null;
  return trappedTurnPorts(f) ? null : "A trapped turn needs a vertical inlet above the turn and a matching arm leaving level or falling toward the drain.";
}

/**
 * The virtual intersection of the tailpiece and pitched arm stays put.
 * Measure the seal between the invert at the crest and the crown at
 * the bottom of the return. A tangent arc beyond the crest matches
 * the actual arm pitch. All dimensions are coordination allowances.
 */
function trappedTurnBody(f: RunFitting, rf: ResolvedFitting): FittingBody {
  const ports = trappedTurnPorts(f);
  if (!ports) return emptyPipeBody(f, rf.family);
  const { inlet, outlet, size } = ports;
  const { odMm: od, idMm: bore } = pipeDims(size);
  const u = unit3(outlet.direction);
  const axis = unit3(p3(u.x, u.y, 0));
  const pitch = Math.asin(-u.z);
  const r = 0.95 * od;
  const q = 0.75 * od;
  const length = (2 * r + q * (1 + Math.sin(pitch))) / Math.cos(pitch);
  const shoulder = length * u.z - q * Math.cos(pitch);
  const low = shoulder + q - bore - num(rf.params, "seal_mm", 63.5);
  const at = (x: number, z: number) => add3(f.position, add3(scale3(axis, x), scale3(Z, z)));
  const inletLength = ownTakeout(rf.params) ?? od;
  const start = at(0, inletLength);
  const end = add3(f.position, scale3(u, length));
  const collar = (face: RunPoint, out: RunPoint): Tube => {
    const hub = hubOf(rf.params);
    const far = add3(face, scale3(out, od * hub.len));
    const outer = od * hub.od;
    // Cover both annular shoulders, leaving the connecting pipe bore clear.
    return { rings: [ring(face, out, od), ring(face, out, outer), ring(far, out, outer), ring(far, out, od)], faceted: true };
  };
  const points = [start], tangents = [neg3(Z)];
  const arc = (x: number, z: number, radius: number, sign: number, angle: number) => {
    points.push(at(x - radius, z));
    tangents.push(scale3(Z, sign));
    const steps = Math.ceil(angle * 24 / Math.PI);
    for (let i = 1; i <= steps; i++) {
      const a = angle * i / steps;
      points.push(at(x - radius * Math.cos(a), z + sign * radius * Math.sin(a)));
      tangents.push(add3(scale3(axis, Math.sin(a)), scale3(Z, sign * Math.cos(a))));
    }
  };
  arc(r, low + r, r, -1, Math.PI);
  arc(2 * r + q, shoulder, q, 1, Math.PI / 2);
  if (pitch > 1e-8) {
    points.push(end);
    tangents.push(u);
  }
  return {
    family: rf.family,
    tubes: [{ rings: smoothTubeRings(points, tangents, od), faceted: false },
      collar(start, Z), collar(end, u)],
    plates: [],
    faces: {
      [inlet.id]: { center: start, normal: inlet.direction, size },
      [outlet.id]: { center: end, normal: outlet.direction, size: outlet.size },
    },
    takeoffs: { [inlet.id]: inletLength, [outlet.id]: length },
    outletCrest: { alongMm: length - q * pitch, riseMm: shoulder + q, invertRiseMm: shoulder + q - bore / 2 },
  };
}

function hostOf(elements: Elements, f: RunFitting): RunSegment | null {
  const h = f.host ? elements[f.host.segmentId] : undefined;
  return h?.kind === "run_segment" ? h : null;
}

/** Build a smooth, twist-free sequence of round rings along a polyline using parallel transport. */
function smoothTubeRings(pts: readonly RunPoint[], tangents: readonly RunPoint[], d: number): Ring[] {
  let a: RunPoint | undefined;
  const out: Ring[] = [];
  for (let i = 0; i < pts.length; i++) {
    const center = pts[i], tangent = tangents[i];
    if (!center || !tangent) throw new Error("A smooth tube needs a point and a direction at each step.");
    const t = unit3(tangent);
    // Project previous normal `a` orthogonal to current tangent `t` so rings never flip/twist.
    const before = a ?? axisAcross(t);
    const proj = sub3(before, scale3(t, dot3(before, t)));
    a = len3(proj) > 1e-6 ? unit3(proj) : axisAcross(t);
    const b = unit3(cross3(t, a));
    out.push({ center, a: scale3(a, d / 2), b: scale3(b, d / 2), shape: "round" });
  }
  return out;
}

function teeBody(elements: Elements, f: RunFitting, rf: ResolvedFitting): FittingBody {
  const host = hostOf(elements, f);
  if (!f.ports[0] || !host) return emptyPipeBody(f, rf.family);
  // One run body and a branch per opening: a double fitting (`hosted-double.ts`) has two, on opposite sides.
  const parts = f.ports.map((port) => teeBranch(elements, f, rf, host, port));
  const runHalf = Math.max(...parts.map((b) => b.runHalf));
  const u = segmentAxis(host);
  const runOd = odOf(host.size);
  const P = f.position;
  const run: Tube = { rings: [ring(add3(P, scale3(u, -runHalf)), u, runOd * 1.04), ring(add3(P, scale3(u, runHalf)), u, runOd * 1.04)], faceted: true };
  const faces: Record<string, ConnectorFace> = {};
  const takeoffs: Record<string, number> = {};
  for (const b of parts) {
    faces[b.port.id] = { center: b.end, normal: b.n, size: b.port.size };
    takeoffs[b.port.id] = b.branchTakeout;
  }
  const [first, ...more] = parts;
  return {
    family: rf.family,
    tubes: [
      run,
      ...(first ? [first.branch] : []),
      hubTube(add3(P, scale3(u, runHalf)), u, runOd, rf.params),
      hubTube(add3(P, scale3(u, -runHalf)), neg3(u), runOd, rf.params),
      ...(first ? [hubTube(first.end, first.n, odOf(first.port.size), rf.params)] : []),
      ...more.flatMap((b) => [b.branch, hubTube(b.end, b.n, odOf(b.port.size), rf.params)]),
    ],
    plates: [],
    faces,
    takeoffs,
    lengthMm: 2 * runHalf,
  };
}

/** One branch of a hosted tee or wye: its barrel, where its hub ends, and how much run it needs. */
function teeBranch(elements: Elements, f: RunFitting, rf: ResolvedFitting, host: RunSegment, port: RunPort): { port: RunPort; branch: Tube; end: RunPoint; n: RunPoint; runHalf: number; branchTakeout: number } {
  const u = segmentAxis(host);
  const runOd = odOf(host.size);
  const branchOd = odOf(port.size);
  const P = f.position;
  const n = unit3(port.direction);
  const sweep = rf.family.pipe?.branch?.sweep ?? false;
  const combination = isLongTurnBranch(rf.family);
  // Downstream flow vector along the host run (slope -> flowForestOf -> neighbour slope -> axis).
  const flow = resolveSegmentFlowDirection(elements, host);
  const has45LateralPort = hasLateralPort(f, rf.family, port.direction, u);
  const { runHalf, branchTakeout } = teeProportions(rf.family, rf.params, runOd, branchOd, has45LateralPort);
  const end = add3(P, scale3(n, branchTakeout));
  // Orthogonalize `flow` against `n` so swept branch stays cleanly in the (flow, n) plane.
  const flowProj = sub3(flow, scale3(n, dot3(flow, n)));
  const dFlow = len3(flowProj) > 1e-4 ? unit3(flowProj) : axisAcross(n);
  let branch: Tube;
  if (has45LateralPort) {
    // True 45° lateral wye: straight lateral barrel entering the trunk at 45° in the direction of flow.
    const throat = add3(P, scale3(n, (0.5 * runOd) / Math.SQRT1_2));
    branch = { rings: [ring(P, n, branchOd * 1.04), ring(throat, n, branchOd * 1.04), ring(end, n, branchOd * 1.04)], faceted: true };
  } else if (combination || sweep) {
    // Combination wye + 1/8 bend (or swept branch):
    // Cubic Bezier centerline from downstream run entry sweeping smoothly at 45° into the perpendicular branch hub `end`.
    const p0 = add3(P, scale3(dFlow, combination ? 0.55 * branchOd : 0.25 * branchOd));
    const tStart = unit3(add3(scale3(n, 0.7071), scale3(dFlow, combination ? -0.7071 : -0.45)));
    const p1 = add3(p0, scale3(tStart, 0.48 * branchTakeout));
    const p2 = add3(end, scale3(n, -0.42 * branchTakeout));
    const steps = 10;
    const pts: RunPoint[] = [];
    const tans: RunPoint[] = [];
    for (let i = 0; i <= steps; i++) {
      const s = i / steps;
      const omt = 1 - s;
      const c0 = omt * omt * omt;
      const c1 = 3 * omt * omt * s;
      const c2 = 3 * omt * s * s;
      const c3 = s * s * s;
      pts.push(add3(add3(scale3(p0, c0), scale3(p1, c1)), add3(scale3(p2, c2), scale3(end, c3))));
      const d0 = add3(scale3(sub3(p1, p0), 3 * omt * omt), scale3(sub3(p2, p1), 6 * omt * s));
      tans.push(add3(d0, scale3(sub3(end, p2), 3 * s * s)));
    }
    branch = { rings: smoothTubeRings(pts, tans, branchOd * 1.04), faceted: false };
  } else {
    const throat = add3(P, scale3(n, 0.5 * runOd));
    branch = { rings: [ring(P, n, branchOd), ring(throat, n, branchOd), ring(end, n, branchOd)], faceted: true };
  }
  return { port, branch, end, n, runHalf, branchTakeout };
}

function isSegmentLink(elements: Elements, p: RunPort): boolean {
  return p.link ? elements[p.link.elementId]?.kind === "run_segment" : false;
}

function reducerBody(elements: Elements, f: RunFitting, rf: ResolvedFitting): FittingBody {
  const [pa, pb] = f.ports;
  if (!pa || !pb) return emptyPipeBody(f, rf.family);
  const oa = odOf(pa.size);
  const ob = odOf(pb.size);
  const L = reducerLength(rf.params, Math.max(oa, ob), Math.min(oa, ob));
  const segA = isSegmentLink(elements, pa);
  const segB = isSegmentLink(elements, pb);
  // Centred on the joint between two pipes; against a part or open end, it grows into the pipe side.
  const ta = segA && segB ? L / 2 : segA ? L : 0;
  const tb = L - ta;
  const A = add3(f.position, scale3(pa.direction, ta));
  const B = add3(f.position, scale3(pb.direction, tb));
  return {
    family: rf.family,
    tubes: [{ rings: [ring(A, pb.direction, oa), ring(B, pb.direction, ob)], faceted: true }, hubTube(A, pa.direction, oa, rf.params), hubTube(B, pb.direction, ob, rf.params)],
    plates: [],
    faces: { [pa.id]: { center: A, normal: pa.direction, size: pa.size }, [pb.id]: { center: B, normal: pb.direction, size: pb.size } },
    takeoffs: { [pa.id]: ta, [pb.id]: tb },
    lengthMm: L,
  };
}

function capBody(f: RunFitting, rf: ResolvedFitting): FittingBody {
  const port = f.ports[0];
  if (!port) return emptyPipeBody(f, rf.family);
  const od = odOf(port.size);
  const h = hubOf(rf.params);
  const into = unit3(port.direction);
  const outer = add3(f.position, scale3(into, -0.15 * od));
  const face = ring(outer, into, od * h.od);
  return {
    family: rf.family,
    tubes: [{ rings: [face, ring(add3(f.position, scale3(into, od * h.len)), into, od * h.od)], faceted: true }],
    plates: [{ kind: "disc", ring: face }],
    faces: { [port.id]: faceOf(port) },
    takeoffs: { [port.id]: 0 },
  };
}

/** Generic inline return, in the plane of the pitched arm. Hold the lateral
 * axis through both vertical tangents so the loft cannot twist at a pole.
 * A short custom laying length gets shallower turns to avoid folding the bore. */
function inlineReturn(center: RunPoint, axis: RunPoint, od: number, length: number): Tube {
  const across = axisAcross(axis);
  const normal = unit3(cross3(axis, across));
  const radius = 0.75 * od;
  const turn = Math.asin(Math.min(1, length / (4 * radius)));
  const drop = radius * (1 - Math.cos(turn));
  const depth = length >= 4 * radius ? 1.6 * od : 2 * drop;
  const flat = Math.max(0, length / 2 - 2 * radius);
  const steps = Math.max(1, Math.ceil(turn / (Math.PI / 16)));
  // Sample from the inlet and from the low point towards their common tangent.
  const outer = [], inner = [];
  for (let i = 0; i <= steps; i++) {
    const angle = turn * i / steps;
    const x = radius * Math.sin(angle);
    const h = radius * (1 - Math.cos(angle));
    outer.push({ x: x - length / 2, h, angle });
    if (i < steps || depth > 2 * drop) inner.push({ x: -flat - x, h: depth - h, angle });
  }
  const left = outer.concat(inner.reverse());
  const right = left.slice(0, flat > 0 ? left.length : -1).reverse().map(({ x, h, angle }) => ({ x: -x, h, angle: -angle }));
  const rings = left.concat(right).map(({ x, h, angle }): Ring => {
    const at = add3(center, add3(scale3(axis, x), scale3(normal, -h)));
    const radial = add3(scale3(normal, Math.cos(angle)), scale3(axis, Math.sin(angle)));
    return { center: at, a: scale3(across, od / 2), b: scale3(radial, od / 2), shape: "round" };
  });
  return { rings, faceted: false };
}

/** Inline items hosted on a pipe: a body along the pipe, plus a valve stem, a cleanout plug, a trap's U, or a drip leg's capped nipple. */
function inlineBody(elements: Elements, f: RunFitting, rf: ResolvedFitting): FittingBody {
  const host = hostOf(elements, f);
  if (!host) return emptyPipeBody(f, rf.family);
  const u = segmentAxis(host);
  const od = odOf(host.size);
  const L = layingLength(rf.family, rf.params, od);
  const P = f.position;
  const kind = rf.family.pipe?.accessory;
  const along = (d: number, s: number) => add3(P, scale3(u, s * d));
  const up = Math.abs(u.z) > 0.7 ? axisAcross(u) : Z;
  const tubes: Tube[] = [];
  const plates: Plate[] = [];
  const bodyOd = kind === "valve" || kind === "gas_cock" || kind === "prv" ? 1.5 : kind === "union" ? 1.4 : kind === "coupling" ? 1.15 : 1.25;
  if (kind === "trap") {
    tubes.push(inlineReturn(P, u, od, L));
  } else {
    tubes.push({ rings: [ring(along(L / 2, -1), u, od * bodyOd), ring(along(L / 2, 1), u, od * bodyOd)], faceted: true });
  }
  if (kind === "valve" || kind === "gas_cock" || kind === "prv") {
    tubes.push({ rings: [ring(P, up, od * 0.4), ring(add3(P, scale3(up, od * 1.4)), up, od * 0.4)], faceted: true });
  }
  if (kind === "cleanout" || kind === "test_tee") {
    const side = Math.abs(u.z) > 0.7 ? axisAcross(u) : up;
    const plug = add3(P, scale3(side, 0.9 * od));
    tubes.push({ rings: [ring(P, side, od), ring(plug, side, od)], faceted: true });
    plates.push({ kind: "disc", ring: ring(plug, side, od * 1.1) });
  }
  if (kind === "drip_leg") {
    const nipple = num(rf.params, "nipple_mm", 76.2);
    const down = Math.abs(u.z) > 0.7 ? scale3(u, Math.sign(u.z) || 1) : neg3(Z);
    const bottom = add3(along(L / 2, u.z > 0 ? -1 : 1), scale3(down, -nipple));
    const top = along(L / 2, u.z > 0 ? -1 : 1);
    tubes.push({ rings: [ring(top, sub3(bottom, top), od), ring(bottom, sub3(bottom, top), od)], faceted: true });
    plates.push({ kind: "disc", ring: ring(bottom, sub3(bottom, top), od * 1.2) });
  }
  return { family: rf.family, tubes, plates, faces: {}, takeoffs: {}, lengthMm: L };
}

/** The body of a pipe fitting from the pipe library. */
export function pipeFittingBody(elements: Elements, f: RunFitting, rf: ResolvedFitting): FittingBody {
  switch (rf.family.pipe?.form) {
    case "bend":
      return f.fittingType === "elbow" ? bendBody(f, rf) : emptyPipeBody(f, rf.family);
    case "tee":
      return teeBody(elements, f, rf);
    case "reducer":
      return reducerBody(elements, f, rf);
    case "cap":
      return capBody(f, rf);
    case "trap":
      return f.fittingType === "accessory" ? inlineBody(elements, f, rf) : trappedTurnBody(f, rf);
    case "inline":
    case "drip_leg":
      return inlineBody(elements, f, rf);
    default:
      return emptyPipeBody(f, rf.family);
  }
}
