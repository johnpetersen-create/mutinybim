import type { ExtensionOrigin } from "./extension-origins";
import type { ElementId, RunSegment } from "../types";
import type { ImportRuleContext } from "./rule-point";
import { importedRunPoint } from "./rules";
import type { ImportPoint, ImportPort, ImportProduct, ImportRoundArcEnd } from "./types";
import { type AsDrawn, drawnOnLevel } from "./level-runs";
import { runSweep, straightSweep, type StraightSweep } from "./shape";
import { capFace, offsetFaceHit } from "./fitting-kinds";
import { nominalDn } from "../routing/pipe/nominal-size";

/**
 * Fittings the file draws with length (round 9 I9). Here a fitting sits at the one point where the centre lines of
 * the runs it joins meet, and each run is drawn on to that point. Many tools draw a fitting as the piece it is: an
 * elbow's openings a bend radius apart, each straight piece stopping at the fitting's face, the fitting's kind left
 * unsaid, and its connection points with no place of their own (Revit's IFC2X3 export writes all three). This pass
 * proposes a meeting point for the fitting rule to check against the converted runs:
 *
 * - where each opening joins its straight piece, when the file doesn't say: the end of that piece within the
 *   fitting's box; failing that, for a fitting whose other opening is on a piece's end, the point on this piece's
 *   face that the other piece's line meets (a tap on the side of a run);
 * - its kind, from what its openings join, when the file doesn't say: two openings on the ends of two straight
 *   pieces whose lines turn and meet are a bend; two on pieces that run straight on at different sizes, a
 *   transition; one on the side of a straight piece and one on a piece's end, where a branch leaves that run; three,
 *   two of them on pieces that run straight on, a branch on a run the file cuts in two (its rule says why that
 *   stays linked);
 * - for a bend or a transition, the point where the runs meet: where their centre lines cross (a bend), or halfway
 *   between their ends (a transition); for a branch, the point on the run's face where the branch's line meets it.
 *   Each run it joins is drawn on to that point (its body and its connection point there), and the fitting's
 *   openings are put there.
 *
 * A run is drawn on only forward (never cut back), only within the fitting's box, and only at an end no other
 * fitting moves; otherwise the fitting is left as the file writes it, and its rule says why it stays linked. The
 * report says how many fittings were read so.
 *
 * A bend whose surface isn't read has no box. It is read all the same when its body is one round section swept along
 * one arc, which has no third opening to miss, and that arc runs from one of its openings to the other (`sweptBend`).
 * O(connection points in the file).
 */

/** The file's fitting kinds this pass names (the run-fitting rule's words for them). */
const BEND = "BEND";
const TRANSITION = "TRANSITION";
const JUNCTION = "JUNCTION";
const CAP = "OBSTRUCTION";

/** How near, mm: two lines that cross, a point on an end or a line, a meeting point inside a fitting's box. */
const MEET_MM = 1;
/** Two runs run straight on when their lines are within this of one line, degrees. */
const STRAIGHT_DEG = 0.5;

/**
 * What working out a length or an angle from coordinates can add to it, mm and degrees: high up or far from the
 * origin a distance of exactly 1 mm can come out as 1.0000000005. A limit is compared with this much to spare, so
 * the same fitting is read the same wherever it stands.
 */
const ROUNDING = 1e-5;
const within = (value: number, limit: number): boolean => value <= limit + ROUNDING;

/** Whether the file leaves a fitting's kind unsaid (USERDEFINED says it is a kind of the file's own, so isn't). */
function unsaid(type: string | null): boolean {
  return type === null || type === "NOTDEFINED";
}

const sub = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a: ImportPoint, k: number): ImportPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: ImportPoint): number => Math.hypot(a.x, a.y, a.z);
const unit = (a: ImportPoint): ImportPoint => mul(a, 1 / (len(a) || 1));
const dist = (a: ImportPoint, b: ImportPoint): number => len(sub(a, b));

type Box = NonNullable<ImportProduct["geometry"]["bounds"]>;

/** Whether a point is in a box grown by `reach` on every side. */
function inBox(box: Box | null, p: ImportPoint, reach: number): boolean {
  return !!box && p.x >= box.min.x - reach && p.x <= box.max.x + reach && p.y >= box.min.y - reach && p.y <= box.max.y + reach && p.z >= box.min.z - reach && p.z <= box.max.z + reach;
}

/** The angle between two directions, degrees. */
const angle = (a: ImportPoint, b: ImportPoint): number => (2 * Math.atan2(dist(unit(a), unit(b)), len(add(unit(a), unit(b)))) * 180) / Math.PI;
/** Whether two directions are one, within `STRAIGHT_DEG`. */
const alongside = (a: ImportPoint, b: ImportPoint): boolean => within(angle(a, b), STRAIGHT_DEG);
const meets = (a: ImportPoint, b: ImportPoint): boolean => within(dist(a, b), MEET_MM);

/**
 * Whether a round section is the size of a straight piece: as wide as it is drawn, or as the nominal size the file
 * states for it as a size, in inches or by its metric name (some tools draw a pipe at its outside diameter and its
 * bends at its nominal one). A piece comes in only when its stated size fits how wide it is drawn.
 */
function sizedAs(diameter: number, { far, sweep }: Meeting): boolean {
  if (sweep.section.shape !== "round") return false;
  const stated = far.runSizing?.nominalMm;
  return [sweep.section.diameter, ...(stated === undefined ? [] : [stated, nominalDn(stated)])].some((d) => within(Math.abs(d - diameter), MEET_MM));
}

/**
 * A bend with no box, whose body is one arc that shows where it is instead. Each end of the arc lies on one of its
 * openings and on that run's end, and faces along the run; the arc turns as far as the runs do (a right angle or
 * less), and its section is as wide as theirs (the fitting rule then gives it their size, and refuses it when they
 * differ). Its place, plane, way round and bend radius all follow from its ends and how they face, so an arc drawn
 * anywhere else, or turning any other way, isn't read.
 */
function sweptBend(fitting: ImportProduct, reading: Reading): boolean {
  const arc = fitting.geometry.roundArc;
  const [a, b] = reading.moves;
  if (fitting.geometry.bounds || !arc || reading.type !== BEND || !a || !b) return false;
  const turnDeg = angle(a.meeting.out, mul(b.meeting.out, -1));
  if (!within(turnDeg, 90 + STRAIGHT_DEG) || !within(Math.abs(arc.sweepDeg - turnDeg), 2 * STRAIGHT_DEG)) return false;
  // A tighter bend would fold the section through itself.
  if (!within(arc.radiusMm, arc.bendRadiusMm)) return false;
  const [first, last] = arc.ends;
  const fits = ({ meeting, to }: Reading["moves"][number], end: ImportRoundArcEnd): boolean => {
    const { port, at, out } = meeting;
    return !!port.position && !!port.direction && !!at && meets(port.position, at) && meets(end.at, port.position) && meets(end.at, at)
      && alongside(port.direction, mul(out, -1)) && alongside(end.out, port.direction) && alongside(end.out, mul(out, -1))
      && sizedAs(2 * arc.radiusMm, meeting) && dot(sub(to, at), out) >= -ROUNDING;
  };
  return (fits(a, first) && fits(b, last)) || (fits(a, last) && fits(b, first));
}

/**
 * Whether nothing but this fitting is joined to the run ends it would move. Something else joined there (another
 * fitting, read or not, a cap, a piece) comes in at the end as the file draws it, so moving that end could lose it.
 * `joined`: the products joined to each connection point, whichever side the file writes the join on.
 */
function aloneAtItsEnds(fitting: ImportProduct, reading: Reading, joined: Joined): boolean {
  return reading.moves.every(({ meeting: { at, far, farPort } }) =>
    far.ports.every((port) => (joined.get(port.id) ?? []).every((other) => {
      // Where the join is: a point with no place of its own is where what it joins says.
      const where = port.position ?? other.port.position;
      return other.product === fitting || (port.id !== farPort.id && !(at && where && meets(where, at)));
    })));
}

interface Owner {
  readonly product: ImportProduct;
  readonly port: ImportPort;
}
type Joined = ReadonlyMap<string, readonly Owner[]>;

/** What is joined to each connection point, by its id. */
function joinedAt(products: readonly ImportProduct[], owners: ReadonlyMap<string, Owner>): Joined {
  const out = new Map<string, Owner[]>();
  const note = (id: string, owner: Owner) => {
    const known = out.get(id);
    if (known) known.push(owner);
    else out.set(id, [owner]);
  };
  for (const product of products) for (const port of product.ports) for (const id of port.connectedTo) {
    note(id, { product, port });
    const other = owners.get(id);
    if (other) note(port.id, other);
  }
  return out;
}

/** Half a straight piece's section, corner to corner: how far off its line a point on its face can be. */
function reachOf(sweep: StraightSweep): number {
  return (sweep.section.shape === "round" ? sweep.section.diameter : Math.hypot(sweep.section.width, sweep.section.height)) / 2;
}

/** One opening of a fitting and the straight piece it joins. */
interface Meeting {
  readonly port: ImportPort;
  readonly farPort: ImportPort;
  readonly far: ImportProduct;
  readonly sweep: StraightSweep;
  /** Which end of the piece the opening is on; null: on the piece's side, between its ends. */
  readonly end: "start" | "end" | null;
  /** Where the join is (the file's point, else the end found); null: on the side, where the file doesn't say. */
  readonly at: ImportPoint | null;
  /** Unit vector along the piece: out of it through that end (for a side, from its start to its end). */
  readonly out: ImportPoint;
}

/** The opening of `fitting` joined to a straight piece's connection point, read from the file's point or from where the piece's ends are. */
function meetingOf(fitting: ImportProduct, port: ImportPort, farPort: ImportPort, far: ImportProduct, sweep: StraightSweep): Meeting | null {
  const axis = unit(sub(sweep.end, sweep.start));
  const length = dist(sweep.start, sweep.end);
  const said = farPort.position ?? port.position;
  const meeting = (end: Meeting["end"], at: ImportPoint | null): Meeting => ({ port, farPort, far, sweep, end, at, out: end === "start" ? mul(axis, -1) : axis });
  if (said) {
    if (port.position && farPort.position && !meets(port.position, farPort.position)) return null;
    if (meets(said, sweep.start)) return meeting("start", sweep.start);
    if (meets(said, sweep.end)) return meeting("end", sweep.end);
    // On the piece's side: between its ends, on its face.
    const v = sub(said, sweep.start);
    const ahead = dot(v, axis);
    if (ahead <= MEET_MM || ahead >= length - MEET_MM || len(sub(v, mul(axis, ahead))) > reachOf(sweep) + MEET_MM) return null;
    return meeting(null, said);
  }
  // The file doesn't say where: the piece's end in the fitting's box, when one end is; else somewhere on its side.
  const box = fitting.geometry.bounds;
  const inStart = inBox(box, sweep.start, MEET_MM);
  const inEnd = inBox(box, sweep.end, MEET_MM);
  if (inStart !== inEnd) return inStart ? meeting("start", sweep.start) : meeting("end", sweep.end);
  return inStart ? null : meeting(null, null);
}

function sameSection(a: StraightSweep, b: StraightSweep): boolean {
  const s = a.section;
  const t = b.section;
  if (s.shape === "round" && t.shape === "round") return Math.abs(s.diameter - t.diameter) <= MEET_MM;
  if (s.shape === "rect" && t.shape === "rect") return (Math.abs(s.width - t.width) <= MEET_MM && Math.abs(s.height - t.height) <= MEET_MM) || (Math.abs(s.width - t.height) <= MEET_MM && Math.abs(s.height - t.width) <= MEET_MM);
  return false;
}

/** A collar continues a branch's actual section. A swapped width and height describe
 * the same rectangle only when the two width directions are also a quarter turn apart. */
function collarFitsBranch(body: StraightSweep, branch: StraightSweep): boolean {
  const s = body.section;
  const t = branch.section;
  if (s.shape !== "rect" || t.shape !== "rect") return sameSection(body, branch);
  if (!body.across || !branch.across) return false;
  const alignment = Math.abs(dot(body.across, branch.across));
  // Match the half-degree profile rounding allowed by straightSweep.
  if (alignment > 0.99996) return Math.abs(s.width - t.width) <= MEET_MM && Math.abs(s.height - t.height) <= MEET_MM;
  return alignment < 0.009 && Math.abs(s.width - t.height) <= MEET_MM && Math.abs(s.height - t.width) <= MEET_MM;
}

/** Where two lines come nearest: how far along each from its point, and how far apart they are there. Null when they run side by side. */
function nearest(a: ImportPoint, da: ImportPoint, b: ImportPoint, db: ImportPoint): { readonly s: number; readonly t: number; readonly gap: number } | null {
  const w = sub(a, b);
  const c = dot(da, db);
  const denom = 1 - c * c;
  if (denom < 1e-9) return null;
  const d = dot(da, w);
  const e = dot(db, w);
  const s = (c * e - d) / denom;
  const t = (e - c * d) / denom;
  return { s, t, gap: dist(add(a, mul(da, s)), add(b, mul(db, t))) };
}

/**
 * Where a branch's line meets a run's face: the point on the run's line nearest it, moved out to the face the branch
 * comes from (a round run's radius; a rectangle's half height through its top or bottom, half width through a side).
 * Null when the line misses the run's line, or meets it beyond its ends or behind the branch.
 */
function faceHit(run: StraightSweep, from: ImportPoint, dir: ImportPoint): ImportPoint | null {
  const axis = unit(sub(run.end, run.start));
  const n = nearest(run.start, axis, from, dir);
  if (!n || n.gap > MEET_MM || n.s <= MEET_MM || n.s >= dist(run.start, run.end) - MEET_MM || n.t < -MEET_MM) return null;
  const s = run.section;
  const half = s.shape === "round" ? s.diameter / 2 : Math.abs(dir.z) > Math.hypot(dir.x, dir.y) ? s.height / 2 : s.width / 2;
  return sub(add(run.start, mul(axis, n.s)), mul(dir, half));
}

/** A fitting read as this pass reads it: its kind, where its openings are, and which runs are drawn on to where. */
interface Reading {
  readonly type: string;
  readonly tapDepthMm?: number;
  /** For a bend read from its arc: the sizes the file writes on it, for the fitting rule to compare with its runs'. */
  readonly arcSizesMm?: readonly number[];
  /** Each connection point given a place (the fitting's and the far ones), by id. */
  readonly points: ReadonlyMap<string, ImportPoint>;
  /** The run ends drawn on, each to its point. */
  readonly moves: readonly { readonly meeting: Meeting; readonly to: ImportPoint }[];
}

function readFitting(meetings: readonly Meeting[]): Reading | null {
  const ends = meetings.filter((m) => m.end !== null);
  const sides = meetings.filter((m) => m.end === null);
  const straightOn = (a: Meeting, b: Meeting): boolean => !!a.at && !!b.at && dot(a.out, b.out) <= -Math.cos((STRAIGHT_DEG * Math.PI) / 180) && len(sub(sub(b.at, a.at), mul(a.out, dot(sub(b.at, a.at), a.out)))) <= MEET_MM;
  const at = (point: ImportPoint, moved: readonly Meeting[], also: readonly Meeting[] = []): Reading["points"] => new Map([...moved, ...also].flatMap((m) => [[m.port.id, point], [m.farPort.id, point]]));
  if (meetings.length === 2 && ends.length === 2) {
    const [a, b] = ends as [Meeting, Meeting];
    if (!a.at || !b.at) return null;
    if (straightOn(a, b)) {
      // Facing each other across the fitting, at different sizes.
      if (sameSection(a.sweep, b.sweep)) return null;
      // Each drawn on along its own line, to across from the middle (the lines may be up to 1 mm apart).
      const half = dot(sub(b.at, a.at), a.out) / 2;
      const toA = add(a.at, mul(a.out, half));
      const toB = add(b.at, mul(b.out, half));
      return { type: TRANSITION, points: at(mul(add(toA, toB), 0.5), [a, b]), moves: [{ meeting: a, to: toA }, { meeting: b, to: toB }] };
    }
    const n = nearest(a.at, a.out, b.at, b.out);
    if (!n || !within(n.gap, MEET_MM)) return null;
    // Each drawn on along its own line, to where it comes nearest the other (so it keeps its slope exactly).
    const toA = add(a.at, mul(a.out, n.s));
    const toB = add(b.at, mul(b.out, n.t));
    const corner = mul(add(toA, toB), 0.5);
    return { type: BEND, points: at(corner, [a, b]), moves: [{ meeting: a, to: toA }, { meeting: b, to: toB }] };
  }
  if (meetings.length === 2 && sides.length === 1 && ends.length === 1) {
    // A tap: the branch's line meets the run's face where the fitting joins the run's side.
    const [side] = sides as [Meeting];
    const [branch] = ends as [Meeting];
    if (!branch.at) return null;
    const hit = faceHit(side.sweep, branch.at, branch.out) ?? offsetFaceHit(side.sweep, branch.at, branch.out, branch.sweep);
    if (!hit || (side.at && dist(hit, side.at) > MEET_MM)) return null;
    // The branch drawn on along its own line, to across from the hit.
    const to = add(branch.at, mul(branch.out, dot(sub(hit, branch.at), branch.out)));
    const tapDepthMm = dist(branch.at, to);
    return { type: JUNCTION, ...(tapDepthMm > 1e-6 ? { tapDepthMm } : {}), points: at(hit, [branch], [side]), moves: [{ meeting: branch, to }] };
  }
  if (meetings.length === 3 && ends.length === 3) {
    const [a, b, c] = ends as [Meeting, Meeting, Meeting];
    if (!straightOn(a, b) && !straightOn(a, c) && !straightOn(b, c)) return null;
    // A branch on a run the file cuts in two: its openings where the file joins them, nothing moved.
    return { type: JUNCTION, points: new Map(ends.flatMap((m) => (m.at ? [[m.port.id, m.at], [m.farPort.id, m.at]] : []))), moves: [] };
  }
  return null;
}

/** A cap closes the source joint. Its own plate reaches the far face, without extending the run. */
function readCap(fitting: ImportProduct, meetings: readonly Meeting[]): Reading | null {
  const [only] = meetings;
  if (meetings.length !== 1 || fitting.ports.length !== 1 || !only?.end || !only.at) return null;
  const to = capFace(fitting, only.far, only.at, only.out, only.sweep);
  return to ? { type: CAP, points: new Map([[only.port.id, only.at], [only.farPort.id, only.at]]), moves: [] } : null;
}

/**
 * Which proposals settle first: every fitting at a run's end (a bend, a transition, a cap) before any branch, so a
 * branch is measured from a run's start no other fitting will move; among those, the one that moves more ends first.
 */
export function settleRank(reading: Reading | undefined): number {
  if (!reading) return 0;
  return (reading.type === JUNCTION ? 0 : 10) + reading.moves.length;
}

/** Proposals only. The original geometry and openings stay as supplied, even if a later rule declines the fitting. */
export function meetAtFittings(products: readonly ImportProduct[], isFitting: (p: ImportProduct) => boolean, isRun: (p: ImportProduct) => boolean): ReadonlyMap<string, Reading> {
  const fittings = products.filter((p) => (unsaid(p.predefinedType) || (p.predefinedType === JUNCTION && !p.fittingMake && p.ports.length === 2)) && p.ports.length > 0 && isFitting(p));
  if (fittings.length === 0) return new Map();
  const owners = new Map<string, Owner>();
  for (const product of products) for (const port of product.ports) owners.set(port.id, { product, port });
  const sweeps = new Map<string, StraightSweep | null>();
  const sweepOf = (p: ImportProduct): StraightSweep | null => {
    if (!sweeps.has(p.sourceId)) {
      const sweep = isRun(p) ? runSweep(p.geometry, p.runLength) : null;
      sweeps.set(p.sourceId, typeof sweep === "string" ? null : sweep);
    }
    return sweeps.get(p.sourceId) ?? null;
  };
  const readings = new Map<string, Reading>();
  /** Each run end that moves, by run and end, with the fittings that move it: an end two fittings move moves for neither. */
  const movedBy = new Map<string, string[]>();
  let joined: Joined | undefined;
  /** The fittings read from their arc. */
  const swept = new Set<string>();
  for (const fitting of fittings) {
    const meetings: Meeting[] = [];
    for (const port of fitting.ports) {
      const [id, ...more] = port.connectedTo;
      const far = id !== undefined && more.length === 0 ? owners.get(id) : undefined;
      const sweep = far ? sweepOf(far.product) : null;
      const meeting = far && sweep ? meetingOf(fitting, port, far.port, far.product, sweep) : null;
      if (!meeting) break;
      meetings.push(meeting);
    }
    if (meetings.length !== fitting.ports.length) continue;
    let reading = readFitting(meetings) ?? readCap(fitting, meetings);
    if (!reading) continue;
    // A declared junction already has a rule. Only reseat a physical collar if its one
    // straight sweep exactly bridges the verified branch section and the trunk face.
    if (fitting.predefinedType === JUNCTION) {
      const move = reading.moves[0];
      const from = move?.meeting.at;
      const body = straightSweep(fitting.geometry);
      if (!reading.tapDepthMm || !move || !from || !body || !collarFitsBranch(body, move.meeting.sweep)) continue;
      if (!(dist(body.start, from) <= MEET_MM && dist(body.end, move.to) <= MEET_MM)
        && !(dist(body.end, from) <= MEET_MM && dist(body.start, move.to) <= MEET_MM)) continue;
    }
    // Positioned openings still need a local fitting. Check the proposed move to the face of a tap,
    // not just the distance to the host axis beyond that face.
    const box = fitting.geometry.bounds;
    if (sweptBend(fitting, reading)) {
      if (!aloneAtItsEnds(fitting, reading, (joined ??= joinedAt(products, owners)))) continue;
      swept.add(fitting.sourceId);
      reading = { ...reading, arcSizesMm: fitting.writtenSizesMm ?? [] };
    } else if (reading.moves.some(({ meeting, to }) => !meeting.at || !inBox(box, meeting.at, MEET_MM)
      || !inBox(box, to, MEET_MM) || dot(sub(to, meeting.at), meeting.out) < -1e-6)) continue;
    readings.set(fitting.sourceId, reading);
    for (const { meeting } of reading.moves) {
      const key = `${meeting.far.sourceId}\n${meeting.end}`;
      movedBy.set(key, [...(movedBy.get(key) ?? []), fitting.sourceId]);
    }
  }
  // An arc's reading gives way first, so that it takes nothing else with it.
  const contested = [...movedBy.values()].filter((by) => by.length > 1);
  for (const by of contested) for (const id of by) if (swept.has(id)) readings.delete(id);
  for (const by of contested) {
    const others = by.filter((id) => !swept.has(id));
    if (others.length > 1) for (const id of others) readings.delete(id);
  }
  return readings;
}

/** The fitting rule alone sees these proposed run ends and ports. Commit both ends only with a converted fitting. */
export function stageFitting(product: ImportProduct, reading: Reading, ctx: ImportRuleContext, hosts: ReadonlySet<string>, asDrawn: AsDrawn) {
  const runs = new Map<string, RunSegment>();
  const origins: ExtensionOrigin[] = [];
  /** Runs an end of which was kept at the run's own height, off the point the fitting meets it at. */
  const levelled: { readonly id: ElementId; readonly movedMm: number }[] = [];
  for (const { meeting, to } of reading.moves) {
    const run = ctx.converted(meeting.far.sourceId);
    const level = ctx.level(meeting.far);
    // A branch's station is measured from its host's start. Do not move that start after seating a branch.
    if (!meeting.end || run?.kind !== "run_segment" || !level || (meeting.end === "start" && hosts.has(run.id))) return null;
    origins.push({ segmentId: run.id, end: meeting.end, point: run[meeting.end] });
    const point = importedRunPoint(to, level.elevationMm);
    const drawnTo = asDrawn.has(run.id) ? point : drawnOnLevel(run, meeting.end, point);
    if (drawnTo !== point) levelled.push({ id: run.id, movedMm: Math.abs(drawnTo.z - point.z) });
    runs.set(meeting.far.sourceId, { ...run, [meeting.end]: drawnTo });
  }
  const position = (port: ImportPort): ImportPort => ({ ...port, position: reading.points.get(port.id) ?? port.position });
  const staged: ImportRuleContext = {
    ...ctx,
    ...(reading.tapDepthMm !== undefined && { tapDepthMm: reading.tapDepthMm }),
    ...(reading.arcSizesMm && { arcSizesMm: reading.arcSizesMm }),
    converted: (id) => runs.get(id) ?? ctx.converted(id),
    joinedTo: (port) => ctx.joinedTo(port).map((join) => ({ ...join, port: position(join.port) })),
  };
  return { product: { ...product, predefinedType: reading.type, ports: product.ports.map(position) }, ctx: staged, runs, origins, levelled };
}
