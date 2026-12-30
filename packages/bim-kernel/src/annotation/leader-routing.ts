import { LEADER_ROUTING_FEATURE } from "../contract-features";
import { registerSchemaStep, schemaSteps, type SchemaStep } from "../schema-version/registry";
import type { Vec2 } from "../types";
import {
  boundsOf, intersect, noteLineBoxes, pointInPolygon, primitiveTextBox, segPolyNear, segSegNear, shrinkQuad, SegGrid,
  type Bounds, type Poly, type Seg, type TextBox,
} from "../drawing/annotation-geometry";
import type { Primitive } from "../drawing/sheet";
import { boxToPaper, paperToBox, textExtent, type TextBlock } from "./text-note";

/**
 * Automatic leader routing (Phase 5B-3).
 *
 * A note leader with `route: "auto"` gets its path chosen when the view is drawn. The tip never moves (it is `to`, or
 * where the 5B-2 reference resolves) and the note never moves; only the path between them is chosen. Everything here is
 * in paper millimetres, so a route means the same thing at every drawing scale, and it reuses the conflict analysis's own
 * geometry (`drawing/annotation-geometry.ts`) so the router and the analysis agree on what a crossing is.
 *
 * Candidates (a bounded set, in a fixed order). Starts: 1 mm past the note's words on the side facing the tip, then on the
 * other side; level with the first line, the line nearest the tip and the last line. From each start:
 *   1. straight to the tip;
 *   2. one bend: a horizontal shoulder (3, 6 or 12 mm along the note's own x axis), then straight to the tip;
 *   3. two bends: a 3 mm shoulder, then a leg to a point 6, 12 or 24 mm back from the tip, so the arrow comes in at 45
 *      degrees from above or below; or to a point 12 or 24 mm straight above or below the tip, so it comes in vertically.
 * At most 2 sides x 3 lines x 14 shapes = 84 candidates per leader. A path that turns more than 100 degrees at a bend
 * (doubling back) is dropped: it is not a drafted leader.
 *
 * Scoring, compared in order, lower is better (`scoreOf`):
 *   1. prohibited collisions: crossing another leader (not at a shared tip), lying along one (exactly or at a hair's
 *      angle) for more than the 3 mm arrowhead at a shared tip or the note's own shared start, any text, a dimension
 *      line or its text, or running back through its own note's words;
 *   2. clearance shortfalls: passing within `clearanceMm` of another leader, text or dimension without touching it;
 *   3. misleading crossings: crossing linework within 3 mm of the tip, where it reads as pointing at that line instead;
 *   4. length, in 5 mm steps;
 *   5. other linework crossings;
 *   6. bends;
 *   7. awkwardness: a last leg within 15 degrees of horizontal, a last leg under 3 mm, or a turn sharper than 60 degrees;
 *   8. the candidate's place in the fixed order.
 * Not counted, by design: hatch and fills (a leader may cross them), the tip touching what it points at (the last 0.6 mm),
 * leaders that only meet at one shared tip, and the path's own start on its note.
 *
 * Status: `valid` when nothing in 1 to 3 is left; `compromised` when only 2 or 3 is; `unresolved` when every candidate
 * collides (the least bad one is drawn, and the collisions are reported, never hidden).
 */

/** Gate-only schema step: a viewport record is not reshaped, but a peer must read routed leaders before one is written. */
export const LEADER_ROUTING_STEP: SchemaStep = { kind: "viewport", from: 2, to: 3, name: "leader_routing", feature: LEADER_ROUTING_FEATURE };
if (!schemaSteps("viewport").some((s) => s.name === LEADER_ROUTING_STEP.name)) registerSchemaStep(LEADER_ROUTING_STEP);

/** Default minimum separation, paper mm, between a routed leader and other annotation it does not touch. */
export const ROUTE_CLEARANCE_MM = 1.0;
const SHOULDERS_MM = [3, 6, 12] as const;
const BACKOFFS_MM = [6, 12, 24] as const;
const DROPS_MM = [12, 24] as const;
const TIP_CONTACT_MM = 0.6;
const MISLEADING_ZONE_MM = 3;
const SHARED_TIP_MM = 0.2;
const START_ZONE_MM = 0.5;
const START_GAP_MM = 1.0;
const MAX_TURN_DEG = 100;
/**
 * How far other text's line boxes are pulled in before a leg counts as through them: the 5B-1 analyzer's own figure
 * (`min(textClearanceMm, 0.1)`), so a route the router calls valid is never a definite leader-through-text conflict there.
 */
export const TEXT_CROSSING_SHRINK_MM = 0.1;
/** The note's own words: a leg may graze its own line boxes by this much where it leaves them. */
const OWN_TEXT_SHRINK_MM = 0.25;
const LENGTH_STEP_MM = 5;

export type LeaderRouteStatus = "valid" | "compromised" | "unresolved";
export type ObstacleKind = "leader" | "dimension" | "linework";

export interface RouteObstacleSegment {
  readonly seg: Seg;
  readonly kind: ObstacleKind;
  /** The drawing item that drew it, when the scene says. */
  readonly owner: string | null;
}

export interface LeaderRouteIssue {
  readonly kind: "crosses_leader" | "crosses_text" | "crosses_dimension" | "too_close" | "misleading_crossing";
  /** The item involved, when known. */
  readonly with: string | null;
  /** Where, paper mm. */
  readonly at: Vec2;
}

export interface LeaderRoute {
  /** From the note to the tip, paper mm; 2 to 4 points. */
  readonly path: readonly Vec2[];
  readonly bends: number;
  readonly lengthMm: number;
  readonly status: LeaderRouteStatus;
  /** Prohibited collisions, clearance shortfalls and misleading crossings of the chosen path. Empty when `valid`. */
  readonly issues: readonly LeaderRouteIssue[];
  /** Other linework the path crosses: reported, not a defect. */
  readonly lineworkCrossings: number;
  readonly candidates: number;
}

/** The view's annotation and linework a route must keep clear of, indexed by paper position. */
export class RouteObstacles {
  private readonly segs: RouteObstacleSegment[] = [];
  private readonly texts: TextBox[] = [];
  private readonly segGrid = new SegGrid(10);
  private readonly textGrid = new SegGrid(10);

  addSegment(o: RouteObstacleSegment): void {
    this.segGrid.add(this.segs.length, boundsOf([o.seg.a, o.seg.b]));
    this.segs.push(o);
  }
  addText(t: TextBox): void {
    this.textGrid.add(this.texts.length, boundsOf(t.quad));
    this.texts.push(t);
  }
  segmentsNear(b: Bounds): RouteObstacleSegment[] {
    return this.segGrid.query(b).map((i) => this.segs[i] as RouteObstacleSegment);
  }
  textsNear(b: Bounds): TextBox[] {
    return this.textGrid.query(b).map((i) => this.texts[i] as TextBox);
  }
}

/** The owner shape the scene's `noteId` names, so a note's leader is told from a dimension's line. */
export type OwnerShape = (itemId: string) => string | null;

/** Read a drawn view's primitives and note blocks into route obstacles. `skip` leaves out the leaders being routed. */
export function obstaclesFromScene(prims: readonly Primitive[], blocks: readonly TextBlock[], ownerShape: OwnerShape, skip: (index: number) => boolean): RouteObstacles {
  const out = new RouteObstacles();
  const kindOf = (noteId: string | undefined): ObstacleKind => {
    if (!noteId) return "linework";
    const shape = ownerShape(noteId);
    return shape === "text" ? "leader" : shape === "dimension" ? "dimension" : "linework";
  };
  prims.forEach((p, i) => {
    if (skip(i)) return;
    const owner = p.noteId ?? null;
    if (p.kind === "line") out.addSegment({ seg: { a: p.a, b: p.b }, kind: kindOf(p.noteId), owner });
    else if (p.kind === "rect") {
      const c = [p.at, { x: p.at.x + p.size.x, y: p.at.y }, { x: p.at.x + p.size.x, y: p.at.y + p.size.y }, { x: p.at.x, y: p.at.y + p.size.y }];
      for (let k = 0; k < 4; k++) out.addSegment({ seg: { a: c[k] as Vec2, b: c[(k + 1) % 4] as Vec2 }, kind: kindOf(p.noteId), owner });
    } else if (p.kind === "circle") {
      const n = 12;
      const pt = (k: number): Vec2 => ({ x: p.at.x + p.r * Math.cos((2 * Math.PI * k) / n), y: p.at.y + p.r * Math.sin((2 * Math.PI * k) / n) });
      for (let k = 0; k < n; k++) out.addSegment({ seg: { a: pt(k), b: pt(k + 1) }, kind: kindOf(p.noteId), owner });
    } else if (p.kind === "text" && p.text.trim()) {
      out.addText(primitiveTextBox(p, kindOf(p.noteId) === "dimension" ? "dimension_text" : "free_text", true));
    }
    // Fills (hatch, poche, masks) and freehand markup strokes are not obstacles: a leader may cross them.
  });
  for (const block of blocks) for (const t of noteLineBoxes(block)) out.addText(t);
  return out;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const pr = (p: Vec2): Vec2 => ({ x: r3(p.x), y: r3(p.y) });
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

/** Candidate paths in the fixed order, in paper mm. */
/** The note's words as a paper outline, pulled in by `OWN_TEXT_SHRINK_MM`: no leg may run back through it. */
function ownTextOutline(block: TextBlock): Poly {
  const e = textExtent(block);
  return [boxToPaper(block, { x: e.left, y: e.top }), boxToPaper(block, { x: e.right, y: e.top }), boxToPaper(block, { x: e.right, y: e.bottom }), boxToPaper(block, { x: e.left, y: e.bottom })];
}

export function routeCandidates(block: TextBlock, tip: Vec2): Vec2[][] {
  const lines = block.layout.lines;
  const extent = textExtent(block);
  const local = paperToBox(block, tip);
  const mid = (i: number) => {
    const ln = lines[i];
    return ln ? ln.top + ln.height / 2 : block.layout.height / 2;
  };
  const lineIdx: number[] = [];
  const pushLine = (i: number) => {
    if (i >= 0 && !lineIdx.includes(i)) lineIdx.push(i);
  };
  pushLine(0);
  if (lines.length > 1) {
    let best = 0;
    for (let i = 1; i < lines.length; i++) if (Math.abs(mid(i) - local.y) < Math.abs(mid(best) - local.y)) best = i;
    pushLine(best);
    pushLine(lines.length - 1);
  }
  const nearRight = local.x >= (extent.left + extent.right) / 2;
  const out: Vec2[][] = [];
  for (const right of [nearRight, !nearRight]) {
    const out_ = right ? 1 : -1;
    // A routed leader leaves just past the words, not the box edge (a box can be much wider than its text).
    const x0 = right ? extent.right + START_GAP_MM : extent.left - START_GAP_MM;
    for (const li of lineIdx) {
      const y = mid(li);
      const start = boxToPaper(block, { x: x0, y });
      out.push([start, tip]);
      for (const s of SHOULDERS_MM) out.push([start, boxToPaper(block, { x: x0 + out_ * s, y }), tip]);
      const shoulder = boxToPaper(block, { x: x0 + out_ * SHOULDERS_MM[0], y });
      for (const back of BACKOFFS_MM) {
        for (const up of [-1, 1]) {
          // Back from the tip toward where the leader comes from, at 45 degrees, in the note's own axes.
          const k = back / Math.SQRT2;
          const from = Math.sign(local.x - x0) || out_;
          out.push([start, shoulder, boxToPaper(block, { x: local.x - from * k, y: local.y + up * k }), tip]);
        }
      }
      // Or straight down (or up) onto the tip, from a point level with the shoulder's side of it.
      for (const drop of DROPS_MM) for (const up of [-1, 1]) out.push([start, shoulder, boxToPaper(block, { x: local.x, y: local.y + up * drop }), tip]);
    }
  }
  return out.map((path) => path.map(pr));
}

interface Scored {
  readonly path: Vec2[];
  readonly score: readonly number[];
  readonly issues: LeaderRouteIssue[];
  readonly prohibited: number;
  readonly lineworkCrossings: number;
}

function segmentsOf(path: readonly Vec2[]): Seg[] {
  const out: Seg[] = [];
  for (let i = 1; i < path.length; i++) out.push({ a: path[i - 1] as Vec2, b: path[i] as Vec2 });
  return out;
}

function pathLength(path: readonly Vec2[]): number {
  let l = 0;
  for (let i = 1; i < path.length; i++) l += dist(path[i - 1] as Vec2, path[i] as Vec2);
  return l;
}

function awkwardness(path: readonly Vec2[]): number {
  let n = 0;
  const a = path[path.length - 2] as Vec2;
  const b = path[path.length - 1] as Vec2;
  const leg = dist(a, b);
  if (leg < 3) n += 1;
  const ang = (Math.abs(Math.atan2(b.y - a.y, b.x - a.x)) * 180) / Math.PI;
  if (Math.min(ang, 180 - ang) < 15) n += 1;
  for (let i = 1; i < path.length - 1; i++) {
    const p = path[i - 1] as Vec2;
    const q = path[i] as Vec2;
    const r = path[i + 1] as Vec2;
    const u = { x: q.x - p.x, y: q.y - p.y };
    const v = { x: r.x - q.x, y: r.y - q.y };
    const lu = Math.hypot(u.x, u.y);
    const lv = Math.hypot(v.x, v.y);
    if (lu < 1e-9 || lv < 1e-9) continue;
    // The angle between the incoming and outgoing directions; above 120 degrees is a turn sharper than 60.
    const turn = (Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (lu * lv)))) * 180) / Math.PI;
    if (turn > 120) n += 1;
  }
  return n;
}

/** The least turn that reads as a bend, degrees. */
const MIN_BEND_DEG = 15;

/** Whether a leader turns somewhere: a level landing, then an angled leg. */
export function hasBend(path: readonly Vec2[]): boolean {
  for (let i = 1; i < path.length - 1; i++) {
    const [p, q, r] = [path[i - 1] as Vec2, path[i] as Vec2, path[i + 1] as Vec2];
    const turn = Math.abs(Math.atan2((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x), (q.x - p.x) * (r.x - q.x) + (q.y - p.y) * (r.y - q.y)));
    if ((turn * 180) / Math.PI >= MIN_BEND_DEG) return true;
  }
  return false;
}

/** Score one candidate. `self` is the note being routed (its own text counts; its own leaders may share the start). */
function scoreCandidate(path: Vec2[], index: number, obstacles: RouteObstacles, block: TextBlock, clearanceMm: number, bend: boolean): Scored {
  const self = block.itemId;
  const tip = path[path.length - 1] as Vec2;
  const start = path[0] as Vec2;
  const issues: LeaderRouteIssue[] = [];
  let prohibited = 0;
  let close = 0;
  let misleading = 0;
  let crossings = 0;
  const nearTip = (p: Vec2, r: number) => dist(p, tip) <= r;
  const nearStart = (p: Vec2) => dist(p, start) <= START_ZONE_MM;
  for (const seg of segmentsOf(path)) {
    const reach = boundsOf([seg.a, seg.b], clearanceMm + 0.5);
    for (const o of obstacles.segmentsNear(reach)) {
      const hit = intersect(seg, o.seg);
      if (hit) {
        let at: Vec2;
        if (hit.kind === "cross") {
          at = hit.at;
          // Touching what it points at or a shared tip, or (its own other leaders) leaving from the same place: excused
          // only as a touch. Two lines that meet there at a hair's angle lie on each other beyond it, and that counts.
          if (nearTip(at, TIP_CONTACT_MM) || (nearStart(at) && o.owner === self)) {
            // Beyond the arrowhead's reach, as the clearance rule measures: within it, lines meeting at a tip merge anyway.
            const graze = grazeBeyond(seg, o.seg, at, MISLEADING_ZONE_MM);
            if (!graze) continue;
            at = graze;
          }
        } else {
          // Running along it: the whole overlap counts, less the arrowhead's reach at the tip (the clearance rule's
          // figure) and, for its own leaders, the same at the start. A shared tip or start excuses only that part,
          // never the run up to it.
          const left = outsideZones(hit.from, hit.to, [[tip, MISLEADING_ZONE_MM], ...(o.owner === self ? [[start, MISLEADING_ZONE_MM] as const] : [])]);
          if (!left) continue;
          at = left;
        }
        if (o.kind === "leader") {
          prohibited += 1;
          issues.push({ kind: "crosses_leader", with: o.owner, at: pr(at) });
        } else if (o.kind === "dimension") {
          prohibited += 1;
          issues.push({ kind: "crosses_dimension", with: o.owner, at: pr(at) });
        } else if (nearTip(at, MISLEADING_ZONE_MM)) {
          misleading += 1;
          issues.push({ kind: "misleading_crossing", with: o.owner, at: pr(at) });
        } else crossings += 1;
        continue;
      }
      if (o.kind === "linework" || clearanceMm <= 0) continue;
      const near = segSegNear(seg, o.seg);
      if (near.d < clearanceMm && !nearTip(near.p, MISLEADING_ZONE_MM) && !(o.owner === self && nearStart(near.p))) {
        close += 1;
        issues.push({ kind: "too_close", with: o.owner, at: pr(near.p) });
      }
    }
    for (const t of obstacles.textsNear(reach)) {
      const body = shrinkQuad(t.quad, TEXT_CROSSING_SHRINK_MM) ?? t.quad;
      const near = segPolyNear(seg, body);
      if (near.d === 0 || crossesPoly(seg, body)) {
        if (nearTip(near.p, TIP_CONTACT_MM) && pointInPolygon(tip, t.quad)) continue; // the tip itself sits in text: not the path's doing
        prohibited += 1;
        issues.push({ kind: t.role === "dimension_text" ? "crosses_dimension" : "crosses_text", with: t.owner, at: pr(near.p) });
      } else if (t.owner !== self && segPolyNear(seg, t.quad).d < clearanceMm && !nearTip(near.p, MISLEADING_ZONE_MM)) {
        close += 1;
        issues.push({ kind: "too_close", with: t.owner, at: pr(near.p) });
      }
    }
  }
  // Its own note: past the side it leaves from, no leg may run back through the note's box.
  const ownBox = shrinkQuad(ownTextOutline(block), OWN_TEXT_SHRINK_MM);
  if (ownBox) {
    for (const seg of segmentsOf(path)) {
      const near = segPolyNear(seg, ownBox);
      if (near.d === 0 || crossesPoly(seg, ownBox)) {
        prohibited += 1;
        issues.push({ kind: "crosses_text", with: self, at: pr(near.p) });
        break;
      }
    }
  }
  const length = pathLength(path);
  const bends = path.length - 2;
  const score = [prohibited, close, misleading, bend && !hasBend(path) ? 1 : 0, Math.round(length / LENGTH_STEP_MM), crossings, bends, awkwardness(path), index];
  return { path, score, issues, prohibited, lineworkCrossings: crossings };
}

/**
 * The middle of what is left of the overlap from `from` to `to` outside the given discs, or null when that is no longer
 * than a shared tip's allowance (`SHARED_TIP_MM`): a touch, not a run along another line.
 */
function outsideZones(from: Vec2, to: Vec2, zones: readonly (readonly [Vec2, number])[]): Vec2 | null {
  const length = dist(from, to);
  if (length <= SHARED_TIP_MM) return null;
  const d = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  // Each disc covers an interval of the overlap's length.
  const covered = zones.flatMap(([c, r]): [number, number][] => {
    const along = (c.x - from.x) * d.x + (c.y - from.y) * d.y;
    const off = Math.abs((c.x - from.x) * d.y - (c.y - from.y) * d.x);
    if (off > r) return [];
    const half = Math.sqrt(r * r - off * off);
    const lo = Math.max(0, along - half);
    const hi = Math.min(length, along + half);
    return hi > lo ? [[lo, hi]] : [];
  }).sort((p, q) => p[0] - q[0]);
  const free: [number, number][] = [];
  let at = 0;
  for (const [lo, hi] of covered) {
    if (lo > at) free.push([at, lo]);
    at = Math.max(at, hi);
  }
  if (at < length) free.push([at, length]);
  const longest = free.reduce<[number, number] | null>((m, f) => (!m || f[1] - f[0] > m[1] - m[0] ? f : m), null);
  const total = free.reduce((sum, f) => sum + f[1] - f[0], 0);
  if (!longest || total <= SHARED_TIP_MM) return null;
  const mid = (longest[0] + longest[1]) / 2;
  return { x: from.x + d.x * mid, y: from.y + d.y * mid };
}

/**
 * Where two segments that cross at `at` lie within a touch (`SHARED_TIP_MM`) of each other for more than a touch beyond
 * `zone` mm of it, the middle of that stretch; otherwise null. Lines meeting at an angle part at once; lines meeting at a
 * hair's angle run on together and read as one.
 */
function grazeBeyond(p: Seg, q: Seg, at: Vec2, zone: number): Vec2 | null {
  const arms = (s: Seg) => [s.a, s.b].map((end) => ({ end, length: dist(at, end) })).filter((a) => a.length > zone + SHARED_TIP_MM);
  let best: { length: number; mid: Vec2 } | null = null;
  for (const u of arms(p)) {
    for (const v of arms(q)) {
      const du = { x: (u.end.x - at.x) / u.length, y: (u.end.y - at.y) / u.length };
      const dv = { x: (v.end.x - at.x) / v.length, y: (v.end.y - at.y) / v.length };
      const cos = du.x * dv.x + du.y * dv.y;
      if (cos <= 0) continue;
      const sin = Math.abs(du.x * dv.y - du.y * dv.x);
      // Along u, the other line is `s · sin` away at `s` from the crossing: within a touch out to SHARED_TIP_MM / sin.
      const reach = Math.min(u.length, v.length * cos, sin > 1e-12 ? SHARED_TIP_MM / sin : Infinity);
      const length = reach - zone;
      if (length > SHARED_TIP_MM && (!best || length > best.length)) {
        const m = (zone + reach) / 2;
        best = { length, mid: { x: at.x + du.x * m, y: at.y + du.y * m } };
      }
    }
  }
  return best?.mid ?? null;
}

/** True when the segment passes through the polygon (both ends outside), which `segPolyNear` reports as touching too. */
function crossesPoly(s: Seg, poly: Poly): boolean {
  for (let i = 0; i < poly.length; i++) if (intersect(s, { a: poly[i] as Vec2, b: poly[(i + 1) % poly.length] as Vec2 })) return true;
  return false;
}

function better(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    if (x !== y) return x < y;
  }
  return false;
}

/** The best path from the note in `block` to `tip`, against `obstacles`. Pure: the same inputs give the same route. */
/** The largest change of direction at any bend, degrees (0 straight on, 180 doubling back). */
function sharpestTurn(path: readonly Vec2[]): number {
  let worst = 0;
  for (let i = 1; i < path.length - 1; i++) {
    const p = path[i - 1] as Vec2;
    const q = path[i] as Vec2;
    const r = path[i + 1] as Vec2;
    const u = { x: q.x - p.x, y: q.y - p.y };
    const v = { x: r.x - q.x, y: r.y - q.y };
    const lu = Math.hypot(u.x, u.y);
    const lv = Math.hypot(v.x, v.y);
    if (lu < 1e-9 || lv < 1e-9) continue;
    worst = Math.max(worst, (Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (lu * lv)))) * 180) / Math.PI);
  }
  return worst;
}

/** How the router judges one given path from the note to its last point: the issues it has and the status they give. */
export function judgeLeaderPath(block: TextBlock, path: readonly Vec2[], obstacles: RouteObstacles, clearanceMm = ROUTE_CLEARANCE_MM): { readonly status: LeaderRouteStatus; readonly issues: readonly LeaderRouteIssue[] } {
  const s = scoreCandidate([...path], 0, obstacles, block, clearanceMm, false);
  return { status: s.prohibited > 0 ? "unresolved" : s.issues.length > 0 ? "compromised" : "valid", issues: s.issues };
}

/** `bend`: a leader that turns is preferred to any straight one that is as clear. */
export function routeLeader(block: TextBlock, tip: Vec2, obstacles: RouteObstacles, clearanceMm = ROUTE_CLEARANCE_MM, bend = false): LeaderRoute {
  // A leader that doubles back on itself (a turn of more than 100 degrees) is not drafted, so it is not a candidate.
  const candidates = routeCandidates(block, tip).filter((path) => segmentsOf(path).every((s) => dist(s.a, s.b) > 1e-6) && sharpestTurn(path) <= MAX_TURN_DEG);
  let best: Scored | null = null;
  candidates.forEach((path, i) => {
    const s = scoreCandidate(path, i, obstacles, block, clearanceMm, bend);
    if (!best || better(s.score, best.score)) best = s;
  });
  const chosen: Scored = best ?? { path: [pr(boxToPaper(block, { x: 0, y: 0 })), pr(tip)], score: [], issues: [], prohibited: 0, lineworkCrossings: 0 };
  const status: LeaderRouteStatus = chosen.prohibited > 0 ? "unresolved" : chosen.issues.length > 0 ? "compromised" : "valid";
  return { path: chosen.path, bends: chosen.path.length - 2, lengthMm: r3(pathLength(chosen.path)), status, issues: chosen.issues, lineworkCrossings: chosen.lineworkCrossings, candidates: candidates.length };
}

/** One routed leader in a drawn view, for `leaderRoutes` and the checks. */
export interface LeaderRouteReport extends LeaderRoute {
  readonly viewId: string;
  readonly itemId: string;
  /** Position among the note's leaders. */
  readonly leader: number;
  readonly tip: Vec2;
}

let collector: LeaderRouteReport[] | null = null;

/** Run `fn` and return its value with the routes drawn while it ran (by `buildViewScene`), in drawing order. */
export function collectLeaderRoutes<T>(fn: () => T): { readonly value: T; readonly routes: LeaderRouteReport[] } {
  const outer = collector;
  const mine: LeaderRouteReport[] = [];
  collector = mine;
  try {
    return { value: fn(), routes: mine };
  } finally {
    collector = outer;
  }
}

export function reportLeaderRoute(r: LeaderRouteReport): void {
  collector?.push(r);
}
