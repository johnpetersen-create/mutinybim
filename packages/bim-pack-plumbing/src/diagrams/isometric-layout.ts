import { ONE_LINE_MASK_PAD_MM as LABEL_PAD_MM, ONE_LINE_TEXT_MM, clipSegment, oneLineMaskWidth, diagramNodes, drainSystemKinds, elevationText, layoutNote, oneLineItemsExtent, oneLineTextHeight, oneLineTextWidth, pointSegmentDistanceMm, segmentOutlineDistance } from "@permitzip/bim-kernel";
import type { UnitSystem, DiagramNode, DiagramPipe, ElementId, IsometricAzimuth, OneLineItem, OneLineTextLine, PipeLabel, RiserLevel, Vec2 } from "@permitzip/bim-kernel";
// Keep the original plumbing package imports working after moving the shared orientation to the kernel.
export { ISOMETRIC_AZIMUTHS, type IsometricAzimuth } from "@permitzip/bim-kernel";
import { edgeLengthText } from "./edge-text";
import { classifyPlumbingDevice } from "./plumbing-topology";
import { defaultPipeLabels, fitRiserLayoutWidth, pipeLook, type PipeRef, type PipingLayout } from "./piping-layout";

/**
 * The plumbing isometric: every pipe of the systems drawn, at its real place
 * in the model, projected at 30° from a configurable viewing azimuth
 * (`sw` | `se` | `nw` | `ne`, default `sw`) so stacks stand vertical and each
 * floor's branches lie on their own planes. Includes 3D over/under crossing
 * break gaps, isometric elbow/tee/wye fitting ticks, non-overlapping fixture
 * AND inline device callouts (meters, RPZs, gas regulators, shutoff valves,
 * cleanouts) with thin displaced leaders, and optional marks where each
 * standing pipe passes a floor, with the floor's name and elevation.
 */

const COS30 = Math.cos(Math.PI / 6);
const SIN30 = 0.5;
/** Paper mm per model mm: 1/4" = 1'-0" down to 1/64" = 1'-0". */
const SMALLEST = 1 / 768;
const SCALES = [1 / 48, 1 / 96, 1 / 192, 1 / 384, SMALLEST] as const;
const MAX_W = 560;
const MAX_H = 400;
/** An isometric labels only pieces long enough to read beside (a fixture's short arm is named by the fixture). */
const MIN_LABEL_MM = 15;
/** Half-width of the break gap opened in a farther pipe where a nearer pipe crosses over it (paper mm). */
const CROSS_GAP_MM = 1.4;
/** Half-length of isometric fitting socket ticks at pipe junctions (paper mm). */
const TICK_HALF_MM = 0.85;
/** Offset along each leg from a junction vertex to its fitting tick (paper mm). */
const TICK_OFFSET_MM = 1.1;
/** How far a floor's mark runs past the pipe on each side, and the gap to its label (paper mm). */
const FLOOR_MARK_MM = 5;
const FLOOR_LABEL_GAP_MM = 1;
/** A longer floor name wraps, so it doesn't take the drawing's room (paper mm). */
const FLOOR_LABEL_MAX_MM = 45;
/** A pipe that ends on a floor passes it: how far off it may stop (model mm). */
const FLOOR_TOUCH_MM = 1;

const round = (p: Vec2): Vec2 => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });

/** Right-handed 30° isometric projection for any viewing azimuth (`sw` default). Vertical Z always maps straight up. */
export function projectIsometric(p: { readonly x: number; readonly y: number; readonly z: number }, azimuth: IsometricAzimuth = "sw"): Vec2 {
  let u: number;
  let v: number;
  switch (azimuth) {
    case "se":
      u = p.y;
      v = -p.x;
      break;
    case "ne":
      u = -p.x;
      v = -p.y;
      break;
    case "nw":
      u = -p.y;
      v = p.x;
      break;
    case "sw":
    default:
      u = p.x;
      v = p.y;
      break;
  }
  return { x: (u - v) * COS30, y: (u + v) * SIN30 + p.z };
}

/** Isometric camera depth for the chosen viewing azimuth (larger is closer to the viewer). */
export function isometricDepth(p: { readonly x: number; readonly y: number; readonly z: number }, azimuth: IsometricAzimuth = "sw"): number {
  switch (azimuth) {
    case "se":
      return p.x - p.y + p.z;
    case "ne":
      return p.x + p.y + p.z;
    case "nw":
      return -p.x + p.y + p.z;
    case "sw":
    default:
      return -p.x - p.y + p.z;
  }
}

function isoDeviceLabel(n: DiagramNode): string {
  const dk = classifyPlumbingDevice(n);
  const raw = (n.lines[0]?.text ?? n.name).trim().toUpperCase();
  if (dk === "cleanout") {
    return /^(F|W)?CO(-\w+)?$/.test(raw) ? raw : "CO";
  }
  if (dk === "shutoff_valve") {
    return /^(SOV|V|BV)(-\w+)?$/.test(raw) ? raw : "SOV";
  }
  if (dk === "check_valve") {
    return /^CV(-\w+)?$/.test(raw) ? raw : "CV";
  }
  if (dk === "balancing_valve") {
    return /^(BV|CS)(-\w+)?$/.test(raw) ? raw : "BV";
  }
  if (dk === "drip_leg") {
    return /^(ST|DRIP)(-\w+)?$/.test(raw) ? raw : "DRIP";
  }
  if (dk === "backwater_valve") {
    return /^BWV(-\w+)?$/.test(raw) ? raw : "BWV";
  }
  if (dk === "prv" && !/^PRV(-\w+)?$/.test(raw)) {
    return "PRV";
  }
  return raw;
}

interface Seg2D {
  readonly pipe: DiagramPipe;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly da: number;
  readonly db: number;
  readonly len: number;
  readonly id: string;
  /** Where a nearer pipe crosses in front, in mm along it from `a`. */
  readonly gaps: Array<readonly [number, number]>;
}

/** A place a label could go: its top left corner, and where its leader starts when it stands off what it names. */
interface LabelSpot {
  readonly at: Vec2;
  readonly from?: Vec2;
}

/** A label on another label is worse than one on any length of pipe (paper mm). */
const ON_A_LABEL = 1e6;
/** A pipe's label that reads as another pipe's is worse than one over a pipe (paper mm). */
const READS_AS_ANOTHER = 1e3;
/** How much nearer a pipe's label stands to its own pipe than to any other, for a reader to tell (paper mm). */
const CLEARLY_NEARER_MM = 0.5;
/** A pipe label's leader starts this far from any other pipe where it can, so it points at one (paper mm). */
const LEADER_CLEAR_MM = 1.5;

interface LabelBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

/** How much of the segment p->q lies inside the box, mm. */
function lengthInBox(p: Vec2, q: Vec2, box: LabelBox): number {
  // Reject distant pipes before clipping. A line along a border stays outside the label's interior.
  if ((p.x <= box.x0 && q.x <= box.x0) || (p.x >= box.x1 && q.x >= box.x1) || (p.y <= box.y0 && q.y <= box.y0) || (p.y >= box.y1 && q.y >= box.y1)) return 0;
  const inside = clipSegment(p, q, { x: box.x0, y: box.y0 }, { x: box.x1, y: box.y1 });
  return inside ? Math.hypot(inside[1].x - inside[0].x, inside[1].y - inside[0].y) : 0;
}

/** Parameter (t, u) where segment p0->p1 strictly crosses q0->q1 away from endpoints, or null. */
function interiorCross(p0: Vec2, p1: Vec2, q0: Vec2, q1: Vec2): { t: number; u: number } | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const ex = q1.x - q0.x;
  const ey = q1.y - q0.y;
  const den = dx * ey - dy * ex;
  if (Math.abs(den) < 1e-6) return null;
  const wx = q0.x - p0.x;
  const wy = q0.y - p0.y;
  const t = (wx * ey - wy * ex) / den;
  const u = (wx * dy - wy * dx) / den;
  if (t <= 0.02 || t >= 0.98 || u <= 0.02 || u >= 0.98) return null;
  return { t, u };
}

/** Merge overlapping [lo, hi] cut intervals along a segment of length `len` and return visible sub-segments. */
function splitByGaps(a: Vec2, b: Vec2, len: number, cuts: ReadonlyArray<readonly [number, number]>): Array<readonly [Vec2, Vec2]> {
  if (cuts.length === 0 || len < 1e-6) return [[a, b]];
  const sorted = [...cuts].sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const [lo, hi] of sorted) {
    const cLo = Math.max(0, lo);
    const cHi = Math.min(len, hi);
    if (cHi <= cLo) continue;
    const last = merged[merged.length - 1];
    if (last && cLo <= last[1] + 0.05) last[1] = Math.max(last[1], cHi);
    else merged.push([cLo, cHi]);
  }
  const out: Array<readonly [Vec2, Vec2]> = [];
  let cursor = 0;
  const lerpPt = (s: number): Vec2 => round({ x: a.x + ((b.x - a.x) * s) / len, y: a.y + ((b.y - a.y) * s) / len });
  for (const [lo, hi] of merged) {
    if (lo - cursor > 0.2) out.push([lerpPt(cursor), lerpPt(lo)]);
    cursor = hi;
  }
  if (len - cursor > 0.2) out.push([lerpPt(cursor), b]);
  return out;
}

export interface IsometricOptions {
  readonly labels?: readonly PipeLabel[];
  /** The units lengths and level heights print in (the model's); absent, imperial. */
  readonly units?: UnitSystem;
  /** Viewing azimuth quadrant (`"sw"` default, `"se"`, `"nw"`, `"ne"`). */
  readonly azimuth?: IsometricAzimuth;
  /** The floors to mark, with `showFloorDatums`. */
  readonly levels?: readonly RiserLevel[];
  /** Mark each floor in `levels` on every standing pipe that passes it, with the floor's name and elevation. */
  readonly showFloorDatums?: boolean;
  /** Optional target maximum paper width (mm); defaults to standard isometric width when omitted. */
  readonly maxWidthMm?: number;
}

export function layoutPipingIsometric(roots: readonly DiagramNode[], pipes: readonly DiagramPipe[], opts: IsometricOptions = {}): PipingLayout & { readonly scale: number } {
  const azimuth: IsometricAzimuth = opts.azimuth ?? "sw";
  const project = (p: { readonly x: number; readonly y: number; readonly z: number }): Vec2 => projectIsometric(p, azimuth);
  const isoDepth = (p: { readonly x: number; readonly y: number; readonly z: number }): number => isometricDepth(p, azimuth);

  const items: OneLineItem[] = [];
  const refs: Record<string, PipeRef> = {};
  const nodesOut: Array<{ id: string; kind: DiagramNode["kind"]; name: string; center: Vec2; depth: number }> = [];
  const all = diagramNodes({ roots });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (pt3: { readonly x: number; readonly y: number; readonly z: number }) => {
    const p = project(pt3);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  for (const p of pipes) {
    grow(p.a);
    grow(p.b);
  }
  for (const n of all) if (n.at) grow(n.at);
  if (!Number.isFinite(minX)) return { items, extent: { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } }, nodes: [], pipes: {}, scale: SMALLEST };
  // The floors to mark, lowest first. Levels at one height share a mark, a name to a line.
  const floors: Array<{ readonly z: number; readonly names: string[] }> = [];
  for (const level of opts.showFloorDatums === true ? [...(opts.levels ?? [])].sort((a, b) => a.elevationMm - b.elevationMm) : []) {
    const last = floors[floors.length - 1];
    if (last && level.elevationMm - last.z <= FLOOR_TOUCH_MM) last.names.push(level.name.toUpperCase());
    else floors.push({ z: level.elevationMm, names: [level.name.toUpperCase()] });
  }
  const floorLabel = ({ z, names }: (typeof floors)[number]): OneLineTextLine[] => names.map((name, i) => ({ text: i === names.length - 1 ? `${name} (${elevationText(z, opts.units)})` : name, bold: true }));
  // As printed, and a little over so a name that fits stays on one line.
  const floorLabelWidth = (floor: (typeof floors)[number]): number => oneLineTextWidth(floorLabel(floor), FLOOR_LABEL_MAX_MM, ONE_LINE_TEXT_MM) + 0.5;
  const maxW = opts.maxWidthMm !== undefined && Number.isFinite(opts.maxWidthMm) && opts.maxWidthMm > 0 ? opts.maxWidthMm : MAX_W;
  // The floor names stand beside the outermost pipes: the pipes are drawn to leave them room.
  const floorRoom = Math.max(0, ...floors.map((floor) => floorLabelWidth(floor) + FLOOR_LABEL_GAP_MM + FLOOR_MARK_MM));
  const targetMaxW = Math.max(maxW / 3, maxW - 2 * floorRoom);
  const scale = SCALES.find((k) => (maxX - minX) * k <= targetMaxW && (maxY - minY) * k <= MAX_H) ?? SMALLEST;
  const P = (p: { readonly x: number; readonly y: number; readonly z: number }): Vec2 => {
    const q = project(p);
    return round({ x: (q.x - minX) * scale, y: (q.y - minY) * scale });
  };

  // Build projected 2D segments with camera depth for over/under crossing break gaps.
  const segs: Seg2D[] = [];
  const byId = new Map<string, DiagramPipe>();
  for (const p of pipes) {
    byId.set(p.elementId, p);
    const a = P(p.a);
    const b = P(p.b);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const id = `pipe:${p.elementId}`;
    refs[id] = { elementId: p.elementId, elementIds: [p.elementId], name: "pipe" };
    segs.push({ pipe: p, a, b, da: isoDepth(p.a), db: isoDepth(p.b), len, id, gaps: [] });
  }

  // Compute over/under crossing break gaps: the farther pipe breaks cleanly behind a nearer pipe.
  const samePoint3 = (u: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }) =>
    Math.abs(u.x - v.x) < 10 && Math.abs(u.y - v.y) < 10 && Math.abs(u.z - v.z) < 10;
  for (const [i, si] of segs.entries()) {
    if (si.len < CROSS_GAP_MM * 2.5) continue;
    for (let j = i + 1; j < segs.length; j++) {
      const sj = segs[j];
      if (sj === undefined) break;
      if (sj.len < CROSS_GAP_MM * 2.5) continue;
      // Skip segments that share a 3D junction endpoint (they meet at a fitting, not an over/under crossing).
      if (samePoint3(si.pipe.a, sj.pipe.a) || samePoint3(si.pipe.a, sj.pipe.b) || samePoint3(si.pipe.b, sj.pipe.a) || samePoint3(si.pipe.b, sj.pipe.b)) continue;
      const hit = interiorCross(si.a, si.b, sj.a, sj.b);
      if (!hit) continue;
      const depthI = si.da + (si.db - si.da) * hit.t;
      const depthJ = sj.da + (sj.db - sj.da) * hit.u;
      if (Math.abs(depthI - depthJ) < 15) continue;
      if (depthI < depthJ) {
        const s = hit.t * si.len;
        si.gaps.push([s - CROSS_GAP_MM, s + CROSS_GAP_MM]);
      } else {
        const s = hit.u * sj.len;
        sj.gaps.push([s - CROSS_GAP_MM, s + CROSS_GAP_MM]);
      }
    }
  }

  for (const s of segs) {
    const look = pipeLook(s.pipe.systemKind);
    for (const [pa, pb] of splitByGaps(s.a, s.b, s.len, s.gaps)) {
      items.push({ shape: "line", points: [pa, pb], weight: look.weight, nodeId: s.id, ...(look.pattern === "dashed" ? { dashed: true } : {}) });
    }
  }

  // Isometric fitting socket ticks & 45° gravity wye indicators at every 3D pipe junction (elbows, tees, wyes).
  const key3 = (p: { x: number; y: number; z: number }) => `${Math.round(p.x / 10)},${Math.round(p.y / 10)},${Math.round(p.z / 10)}`;
  const junctions = new Map<string, { at2: Vec2; legs: Array<{ dir: Vec2; len: number; drain: boolean; nodeId: string }> }>();
  const addLeg = (pt3: { x: number; y: number; z: number }, other2: Vec2, at2: Vec2, len: number, drain: boolean, nodeId: string) => {
    if (len < TICK_OFFSET_MM * 2.2) return;
    const k = key3(pt3);
    const dir = { x: (other2.x - at2.x) / len, y: (other2.y - at2.y) / len };
    let entry = junctions.get(k);
    if (!entry) {
      entry = { at2, legs: [] };
      junctions.set(k, entry);
    }
    entry.legs.push({ dir, len, drain, nodeId });
  };
  for (const s of segs) {
    const isDrain = drainSystemKinds().has(s.pipe.systemKind);
    addLeg(s.pipe.a, s.b, s.a, s.len, isDrain, s.id);
    addLeg(s.pipe.b, s.a, s.b, s.len, isDrain, s.id);
  }
  for (const j of junctions.values()) {
    if (j.legs.length < 2) continue;
    // Skip straight collinear couplings (two opposite legs along the same axis).
    const [first, second] = j.legs;
    if (first && second && j.legs.length === 2) {
      const dot = first.dir.x * second.dir.x + first.dir.y * second.dir.y;
      if (dot < -0.98) continue;
    }
    for (const leg of j.legs) {
      const c = { x: j.at2.x + leg.dir.x * TICK_OFFSET_MM, y: j.at2.y + leg.dir.y * TICK_OFFSET_MM };
      const nx = -leg.dir.y;
      const ny = leg.dir.x;
      items.push({
        shape: "line",
        points: [round({ x: c.x - nx * TICK_HALF_MM, y: c.y - ny * TICK_HALF_MM }), round({ x: c.x + nx * TICK_HALF_MM, y: c.y + ny * TICK_HALF_MM })],
        weight: "thin",
        nodeId: leg.nodeId,
      });
    }
    // At a 3-way gravity sanitary branch (wye), draw a crisp 45° diagonal sweep brace between the branch leg and main leg.
    if (j.legs.length >= 3 && j.legs.some((l) => l.drain)) {
      const branch = j.legs.find((li, i) => !j.legs.some((lj, k) => k !== i && li.dir.x * lj.dir.x + li.dir.y * lj.dir.y < -0.9));
      const main = j.legs.find((l) => l !== branch);
      if (branch && main) {
        const sweep = TICK_OFFSET_MM * 2.1;
        const pB = round({ x: j.at2.x + branch.dir.x * sweep, y: j.at2.y + branch.dir.y * sweep });
        const pM = round({ x: j.at2.x + main.dir.x * sweep, y: j.at2.y + main.dir.y * sweep });
        items.push({ shape: "line", points: [pB, pM], weight: "medium", nodeId: branch.nodeId });
      }
    }
  }

  // Non-overlapping label placement tracker (paper mm).
  const placedBoxes: LabelBox[] = [];
  // What a label must stay off: its backing hides what it covers, so a pipe under one reads as broken.
  const drawn: Array<{ readonly a: Vec2; readonly b: Vec2 }> = segs.map(({ a, b }) => ({ a, b }));
  /** Where a label's leader meets it: the middle of the side facing the pipe or symbol it names. */
  const leaderEnd = ({ at, from }: LabelSpot, w: number, h: number): Vec2 => ({ x: from && at.x > from.x ? at.x - 0.5 : at.x + w + 0.5, y: at.y - h / 2 });
  /** Prints a label at the first spot clear of other labels, pipes and symbols, or the one that covers least, with its leader. */
  const printLabel = (spots: readonly LabelSpot[], w: number, h: number, text: Omit<Extract<OneLineItem, { shape: "text" }>, "shape" | "at" | "mask">, more?: () => Iterable<LabelSpot>, extraX = 0, misread?: (at: Vec2) => boolean): void => {
    const boxAt = (at: Vec2): LabelBox => ({ x0: at.x - LABEL_PAD_MM, y0: at.y - h - LABEL_PAD_MM, x1: at.x + w + LABEL_PAD_MM, y1: at.y + LABEL_PAD_MM });
    const xs = spots.map(({ at }) => at.x);
    const ys = spots.map(({ at }) => at.y);
    // Include obstacles the extra spots can reach beyond the first pair of columns.
    const padX = LABEL_PAD_MM + extraX;
    const reach: LabelBox = { x0: Math.min(...xs) - padX, y0: Math.min(...ys) - h - LABEL_PAD_MM, x1: Math.max(...xs) + w + padX, y1: Math.max(...ys) + LABEL_PAD_MM };
    const lines = drawn.filter(({ a, b }) => lengthInBox(a, b, reach) > 0);
    const labels = placedBoxes.filter((b) => boxesOverlap(reach, b));
    let best: { readonly spot: LabelSpot; readonly covers: number } | null = null;
    function* candidates() {
      yield* spots;
      if (more) yield* more();
    }
    for (const spot of candidates()) {
      const box = boxAt(spot.at);
      const { from } = spot;
      let covers = lines.reduce((sum, { a, b }) => sum + lengthInBox(a, b, box), 0)
        + (labels.some((b) => boxesOverlap(box, b)) ? ON_A_LABEL : 0)
        + (from ? labels.reduce((sum, b) => sum + lengthInBox(from, leaderEnd(spot, w, h), b), 0) : 0);
      // Only a spot that would win needs the longer look at how it reads.
      if (!from && (!best || covers < best.covers - 0.01) && misread?.(spot.at)) covers += READS_AS_ANOTHER;
      if (!best || covers < best.covers - 0.01) best = { spot, covers };
      if (covers === 0) break;
    }
    const spot = best?.spot ?? { at: { x: 0, y: 0 } };
    const at = round(spot.at);
    placedBoxes.push(boxAt(at));
    items.push({ shape: "text", at, mask: true, ...text });
    if (spot.from) {
      const leader = { a: leaderEnd(spot, w, h), b: spot.from };
      // Right after its label and under the same id, so moving the label in the editor moves this leader too.
      items.push({ shape: "polyline", points: [round(leader.a), round(leader.b)], weight: "thin", endDot: true, nodeId: text.nodeId });
      drawn.push(leader);
    }
  };
  /** How wide a label prints in a box this wide, its backing included; a wrapped one is as wide as its longest line. */
  const labelWidth = (lines: readonly OneLineTextLine[], w: number): number => {
    if (oneLineTextWidth(lines, Infinity, ONE_LINE_TEXT_MM) > w) return Math.min(w, Math.max(...layoutNote(lines.map((l) => ({ runs: [l] })), { width: w, height: null, size: ONE_LINE_TEXT_MM }).lines.map((l) => l.right)) + 0.5);
    return Math.max(oneLineTextWidth(lines, w, ONE_LINE_TEXT_MM), oneLineMaskWidth(lines, w));
  };

  // Fixtures, inline devices (meters, RPZs, gas regulators, shutoff valves, cleanouts), and sources: labelled before the pipes, so pipe callouts route cleanly around them.
  // Deduplicate shared physical fixtures & inline devices (`elementId`) across systems so each is labeled ONCE on the isometric.
  const seenIsoElements = new Set<string>();
  const stations: Array<{ readonly n: DiagramNode; readonly c: Vec2; readonly r: number }> = [];
  for (const n of all) {
    if (!n.at || n.role === "branch" || n.elementId === null) continue;
    const upperName = n.name.toUpperCase();
    if (upperName === "OPEN END" || upperName === "CAP") continue;
    if (n.role === "terminal" || n.role === "device") {
      if (seenIsoElements.has(n.elementId)) continue;
      seenIsoElements.add(n.elementId);
    }
    const c = P(n.at);
    const r = n.role === "device" ? 1.1 : 1.5;
    stations.push({ n, c, r });
    drawn.push({ a: { x: c.x - r, y: c.y }, b: { x: c.x + r, y: c.y } }, { a: { x: c.x, y: c.y - r }, b: { x: c.x, y: c.y + r } });
  }

  // Where each standing pipe passes a floor. An isometric has no one height for a floor across the sheet,
  // so the floor is marked on each pipe, at that pipe's own place. Marks with no room for a name are left out.
  // They are named before anything else: a mark can only be named beside it, where other labels can move further off.
  for (const floor of floors) {
    const marks: Array<{ x0: number; x1: number; y: number }> = [];
    const passes = segs.flatMap(({ pipe: { a, b } }) => {
      const rise = Math.abs(b.z - a.z);
      const standing = rise > FLOOR_TOUCH_MM && rise >= Math.hypot(b.x - a.x, b.y - a.y);
      if (!standing || floor.z < Math.min(a.z, b.z) - FLOOR_TOUCH_MM || floor.z > Math.max(a.z, b.z) + FLOOR_TOUCH_MM) return [];
      const t = (floor.z - a.z) / (b.z - a.z);
      return [P({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: floor.z })];
    });
    // Pipes side by side at one height share a mark.
    for (const at of passes.sort((p, q) => p.x - q.x || p.y - q.y)) {
      const near = marks.find((m) => Math.abs(m.y - at.y) < 0.5 && at.x - FLOOR_MARK_MM <= m.x1);
      if (near) near.x1 = at.x + FLOOR_MARK_MM;
      else marks.push({ x0: at.x - FLOOR_MARK_MM, x1: at.x + FLOOR_MARK_MM, y: at.y });
    }
    const lines = floorLabel(floor);
    const w = floorLabelWidth(floor);
    const h = oneLineTextHeight(lines, w, ONE_LINE_TEXT_MM);
    /** Name a mark beside it, `up` off its height, on the first side with room; false when neither has. */
    const name = (mark: (typeof marks)[number], up: number): boolean => {
      for (const [end, x] of [[mark.x0, mark.x0 - FLOOR_LABEL_GAP_MM - w], [mark.x1, mark.x1 + FLOOR_LABEL_GAP_MM]] as const) {
        const box: LabelBox = { x0: x, x1: x + w, y0: mark.y + up - h / 2, y1: mark.y + up + h / 2 };
        if (placedBoxes.some((b) => boxesOverlap(box, b)) || drawn.some(({ a, b }) => lengthInBox(a, b, box) > 0)) continue;
        // The labels placed next stay off the mark too.
        placedBoxes.push(box, { x0: mark.x0, x1: mark.x1, y0: mark.y - 0.3, y1: mark.y + 0.3 });
        items.push({ shape: "line", points: [round({ x: mark.x0, y: mark.y }), round({ x: mark.x1, y: mark.y })], weight: "thin", dashed: true, nodeId: "floors" });
        if (up !== 0) items.push({ shape: "line", points: [round({ x: end, y: mark.y }), round({ x: end < x ? x : x + w, y: mark.y + up })], weight: "thin", nodeId: "floors" });
        items.push({ shape: "text", at: round({ x: box.x0, y: box.y1 }), widthMm: w, lines, nodeId: "floors", role: "note" });
        return true;
      }
      return false;
    };
    const named = marks.filter((mark) => name(mark, 0));
    // Two floors close together: the second is named a line up or down, on a leader.
    if (named.length === 0) [h, -h, 2 * h, -2 * h].some((up) => marks.some((mark) => name(mark, up)));
  }

  for (const { n, c, r } of stations) {
    items.push({ shape: "polyline", points: [round({ x: c.x - r, y: c.y }), round({ x: c.x, y: c.y + r }), round({ x: c.x + r, y: c.y }), round({ x: c.x, y: c.y - r })], closed: true, weight: "medium", nodeId: n.id });

    // Label sources, fixtures, AND named inline devices (meters, RPZs, regulators, SOVs, cleanouts). Anonymous reducers (lines.length === 0) stay unlabeled.
    const lines: OneLineTextLine[] =
      n.role === "device"
        ? n.lines.length > 0
          ? [{ text: isoDeviceLabel(n), bold: true }]
          : []
        : [...n.lines.slice(0, 1)];
    if (lines.length > 0) {
      const room = n.role === "source" ? 36 : n.role === "device" ? Math.max(10, Math.min(24, (lines[0]?.text.length ?? 4) * 2.1 + 2)) : 14;
      const printed = labelWidth(lines, room);
      // A name that wraps takes only its longest line, so its backing doesn't reach the symbol from the left.
      const w = oneLineTextWidth(lines, Infinity, ONE_LINE_TEXT_MM) > room ? printed : room;
      const h = oneLineTextHeight(lines, w);
      // Beside the symbol, on its right or its left; then a line or more up or down, on a leader.
      const beside = c.y + h / 2;
      const row = h + 1.4;
      const spots = [0, row, -row, 2 * row, -2 * row, 3 * row, -3 * row].flatMap((up) => [c.x + r + 1.0, c.x - r - 1.0 - printed].map((x): LabelSpot => (
        { at: { x, y: beside + up }, ...(up === 0 ? {} : { from: { x: c.x, y: c.y + Math.sign(up) * r } }) }
      )));
      // Parallel risers can block both columns on every row around an inline device.
      // Only then step farther out on a leader, keeping fixture and source placement unchanged.
      const maxShift = n.role === "device" ? 24 : 0;
      function* farther(): Generator<LabelSpot> {
        for (let dx = 3; dx <= maxShift; dx += 3) {
          for (const { at, from } of spots) {
            const side = at.x > c.x ? 1 : -1;
            yield { at: { x: at.x + side * dx, y: at.y }, from: from ?? { x: c.x + side * r, y: c.y } };
          }
        }
      }
      printLabel(spots, printed, h, { widthMm: w, lines, nodeId: n.id, role: n.role === "device" ? "device" : "equipment" }, farther, maxShift);
    }
    nodesOut.push({ id: n.id, kind: n.kind, name: n.name, center: c, depth: 0 });
  }

  // Each piece of pipe between two stations: its labels at the middle of its longest drawn segment (each segment labelled once).
  const labelled = new Set<string>();
  for (const n of all) {
    const edge = n.feed;
    if (!edge?.elementIds) continue;
    const labels = opts.labels ?? defaultPipeLabels(n.service).filter((l) => l === "size" || l === "load");
    let best: { a: Vec2; b: Vec2; len: number; id: ElementId } | null = null;
    for (const id of edge.elementIds) {
      const p = byId.get(id);
      if (!p || labelled.has(id)) continue;
      const a = P(p.a);
      const b = P(p.b);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (!best || len > best.len) best = { a, b, len, id };
    }
    if (!best || best.len < MIN_LABEL_MM) continue;
    const lines: OneLineTextLine[] = [];
    for (const l of labels) {
      if (l === "size" && edge.label) lines.push({ text: edge.label });
      if (l === "load" && edge.load && n.role !== "terminal") lines.push({ text: edge.load });
      if (l === "slope" && edge.slope) lines.push({ text: edge.slope });
      if (l === "invert" && edge.invert) lines.push({ text: edge.invert });
      if (l === "length" && edge.lengthFt) lines.push({ text: edgeLengthText(edge, opts.units) });
    }
    if (lines.length === 0) continue;
    labelled.add(best.id);
    const w = 13;
    const h = oneLineTextHeight(lines, w);
    // Pipe labels keep a fixed text box when wrapping. Reserve its whole backing.
    const printed = Math.max(labelWidth(lines, w), oneLineMaskWidth(lines, w));
    // Beside the pipe's middle, on whichever side its slant leaves clear; then further along it; then off it, on a leader.
    const { a, b } = best;
    const along = [0.5, 0.35, 0.65, 0.2, 0.8].map((t): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }));
    const beside = along.flatMap((on) => [on.y + h + 0.6, on.y - 0.8].flatMap((y): LabelSpot[] => [{ at: { x: on.x + 1.0, y } }, { at: { x: on.x - 1.0 - printed, y } }]));
    // The pipes a label beside this one could be taken to name.
    const near = Math.max(printed, h) + 3;
    const own: Seg2D[] = [];
    const others: Seg2D[] = [];
    for (const s of segs) {
      if (edge.elementIds.includes(s.pipe.elementId)) own.push(s);
      else if (Math.min(s.a.x, s.b.x) < Math.max(a.x, b.x) + near && Math.max(s.a.x, s.b.x) > Math.min(a.x, b.x) - near && Math.min(s.a.y, s.b.y) < Math.max(a.y, b.y) + near && Math.max(s.a.y, s.b.y) > Math.min(a.y, b.y) - near) others.push(s);
    }
    const words = { w: oneLineTextWidth(lines, w, ONE_LINE_TEXT_MM), h: oneLineTextHeight(lines, w, ONE_LINE_TEXT_MM) };
    /** Whether a label here, with no leader, could be taken for another pipe's: its words aren't clearly nearest their own. */
    const nearerAnother = (at: Vec2): boolean => {
      const box = [{ x: at.x, y: at.y - words.h }, { x: at.x + words.w, y: at.y - words.h }, { x: at.x + words.w, y: at.y }, at];
      const to = (some: readonly Seg2D[]): number => some.reduce((d, s) => Math.min(d, segmentOutlineDistance(s.a, s.b, box)), Infinity);
      return to(others) < to(own) + CLEARLY_NEARER_MM;
    };
    // A leader starts at the pipe's middle. Where another pipe crosses there it would point at both, so the clearest places to start come first.
    const clearance = (p: Vec2): number => others.reduce((d, s) => Math.min(d, pointSegmentDistanceMm(p, s.a, s.b)), LEADER_CLEAR_MM);
    const middle = along.slice(0, 1);
    const starts = middle.every((p) => clearance(p) === LEADER_CLEAR_MM) ? middle : along.map((at) => ({ at, clear: clearance(at) })).sort((p, q) => q.clear - p.clear).map(({ at }) => at);
    const sides = (dx: number, y: number, from: Vec2): LabelSpot[] => [{ at: { x: from.x + dx, y }, from }, { at: { x: from.x - dx - printed, y }, from }];
    const off = starts.flatMap((start) => [6, 9, 12, 15, 18, 24].flatMap((d) => [start.y + d + h, start.y + h / 2, start.y - d].flatMap((y) => sides(d, y, start))));
    // If the diagonals all run under other labels, search the same 24 mm range on
    // shallower and steeper leaders. Try the closest first, only on a crowded sheet.
    function* between(): Generator<LabelSpot> {
      for (let reach = 6; reach <= 24; reach += 3) {
        for (let near = 3; near < reach; near += 3) {
          for (const [dx, dy] of [[near, reach], [reach, near]] as const) {
            for (const start of starts) {
              yield* sides(dx, start.y + dy + h, start);
              yield* sides(dx, start.y - dy, start);
            }
          }
        }
      }
    }
    printLabel([...beside, ...off], printed, h, { widthMm: w, lines, nodeId: `pipe:${best.id}`, role: "device" }, between, 0, nearerAnother);
  }

  const raw: PipingLayout & { readonly scale: number } = { items, extent: oneLineItemsExtent(items), nodes: nodesOut, pipes: refs, scale };
  if (opts.maxWidthMm !== undefined && Number.isFinite(opts.maxWidthMm) && opts.maxWidthMm > 0) {
    const fitted = fitRiserLayoutWidth(raw, opts.maxWidthMm);
    return { ...fitted, scale };
  }
  return raw;
}
