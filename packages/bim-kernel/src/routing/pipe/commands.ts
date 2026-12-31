import { z } from "zod";
import { lengthText, unitSystemOf, type UnitSystem } from "../../display-units";
import { finish, refuse, type AuthoredWrite, type ExecuteResult } from "../../command-core";
import { TrackedReader, requireKind } from "../../model";
import { draftElements } from "../../store";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../../types";
import { familyMismatch, fittingFamily, missingFittingFamilyWords, paramIssue, resolveParams } from "../fittings/library";
import { hostedPoints, len3, p3, round3, sub3 } from "../geometry";
import { hostedPortsAt } from "../hosted-double";
import { RunPropagator } from "../propagate";
import { runLabel } from "../validate";
import type { MepSystem, RunFitting, RunPoint, RunSegment } from "../types";
import { MAX_PITCH_IN_PER_FT, gradeRule, inPerFtLabel, isGravity, serviceOf } from "./design";
import { pipeSlopeRule } from "./run-checks";
import { isPitchedOrLevel, isPumpedSegment, nominalInOf, slopeInPerFt, slopeMeets } from "./gravity";
import { jointIssue, pipeParams } from "./families";
import { ELEMENT_ID_MAX_LENGTH } from "../../ids";

/**
 * Pipe commands:
 * - `set_slope` pitches one horizontal pipe segment (a drain at 1/4" per ft):
 *   one end stays, the other rises or drops, and what is connected beyond it
 *   follows (level runs move with it, vertical runs stretch, fixed parts refuse).
 *   A drain that falls the wrong way for what it is joined to is turned round,
 *   even when the size of its slope already matches.
 * - `place_run_accessory` puts an inline item (valve, union, cleanout, trap,
 *   drip leg, test tee) on a pipe at a distance along it; the pipe stays one piece.
 */

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);
const paramsSchema = z.record(z.string().min(1).max(40), z.union([z.number().finite(), z.string().max(40)]));

export const pipeCommandSchemas = [
  z.object({
    type: z.literal("set_slope"),
    segmentId: idSchema,
    /** Inches of fall per foot of run. Absent: the usual slope for this size (`usualSlopeFor`). */
    inPerFt: z.number().finite().min(0).max(MAX_PITCH_IN_PER_FT).optional(),
    /**
     * Which way it drains. Absent: a drain goes the way its connections say (`drainDirection`); otherwise the way it already
     * slopes, else into the run it branches into, else towards its end.
     */
    flow: z.enum(["toward_start", "toward_end"]).optional(),
    /** Which end stays put. Absent: the end that meets a trunk or a fixture, else the upstream end. */
    keep: z.enum(["upstream", "downstream"]).optional(),
  }),
  z.object({
    type: z.literal("place_run_accessory"),
    accessoryId: idSchema,
    segmentId: idSchema,
    /** Centre of the item, along the segment from its start (mm). */
    atMm: z.number().finite().positive(),
    family: z.string().min(1).max(80),
    params: paramsSchema.optional(),
  }),
] as const;

export type PipeCommand = z.infer<(typeof pipeCommandSchemas)[number]>;


// ------------------------------------------------------------------ pitching a route

export interface PitchOptions {
  /** True when water flows from the first point towards the last. */
  readonly flowWithPoints: boolean;
  readonly inPerFt: number;
  /** Which node keeps its height. */
  readonly fixed: "first" | "last";
  /** Only plan bends between two fixed side ports. No rise or drop was drawn. */
  readonly planOnly?: boolean;
  /** The other end: a fixed connector (its height must be met, a vertical leg beside it can absorb the difference), a branch on a stack that slides to meet it, or free. */
  readonly other: "rigid" | "slide" | "free";
  readonly tol: number;
  readonly minStraightMm: number;
  /** The shortest straight piece this size may be (`shortestStraightMm`); absent: `minStraightMm`. */
  readonly shortestMm?: number;
  /** What a refusal prints lengths in (feet and inches when absent). */
  readonly units?: UnitSystem;
}

/**
 * Re-height a drawn route so every level-ish leg falls `inPerFt` in the flow
 * direction, keeping vertical and 45° legs' own rise. Returns the new nodes, or
 * the reason the other end can't be met.
 */
export function pitchNodes(nodes: readonly RunPoint[], o: PitchOptions): { nodes: RunPoint[] } | { refusal: string } {
  const n = nodes.length;
  if (n < 2) return { nodes: [...nodes] };
  // Work from the fixed end, taking each next fall from the stored height
  // of its neighbour. Rounding absolute elevations separately after summing
  // the chain can leave a leg a whole coordinate unit short of its pitch.
  const anchorIdx = o.fixed === "first" ? 0 : n - 1;
  const step = o.fixed === "first" ? 1 : -1;
  const k = (o.flowWithPoints ? -step : step) * o.inPerFt / 12;
  const out = nodes.map((p) => round3(p));
  for (let i = anchorIdx + step; i >= 0 && i < n; i += step) {
    const previous = out[i - step];
    const point = out[i];
    const original = nodes[i - step];
    if (!previous || !point || !original) continue;
    const start = round3(original);
    // A short last leg may initially carry the entire height difference.
    // That provisional slope does not represent an intentional offset.
    const dz = o.planOnly || isPitchedOrLevel({ start, end: point }) ? k * Math.hypot(point.x - previous.x, point.y - previous.y) : point.z - start.z;
    out[i] = round3(p3(point.x, point.y, previous.z + dz));
  }
  if (o.other !== "rigid") return { nodes: out };
  const otherIdx = o.fixed === "first" ? n - 1 : 0;
  const want = nodes[otherIdx]?.z ?? 0;
  const got = out[otherIdx]?.z ?? 0;
  const miss = want - got;
  const towardAnchor = o.fixed === "first" ? -1 : 1;
  if (Math.abs(miss) <= o.tol) {
    const end = round3(p3(out[otherIdx]?.x ?? 0, out[otherIdx]?.y ?? 0, want));
    const start = out[otherIdx + towardAnchor];
    // Connector tolerance is for fit, not grade. Snapping a fixed port must
    // still leave the requested fall, including its direction and grid rounding.
    const downstream = (o.fixed === "first") === o.flowWithPoints;
    if (!start || !isPitchedOrLevel({ start, end }) ||
        (o.inPerFt === 0 ? start.z === end.z :
          (downstream ? start.z > end.z : end.z > start.z) && slopeMeets({ start, end }, o.inPerFt))) {
      out[otherIdx] = end;
      return { nodes: out };
    }
    if (n === 2 || o.planOnly) return { refusal: `The fixed ends do not provide the requested fall of ${inPerFtLabel(o.inPerFt, o.units)} in the flow direction. Change a connection height or the grade` };
  }
  const missed = () => ({
    refusal: `Sloped at ${inPerFtLabel(o.inPerFt, o.units)}, the drain would reach its other end ${lengthText(Math.abs(miss), o.units)} ${miss > 0 ? "below" : "above"} the connection there. Leave that end open, add a rise or drop next to it, or connect into a stack, where the branch finds its own height`,
  });
  if (o.planOnly) return missed();
  // The vertical leg nearest the fixed connector takes up the difference: it and everything past it move by the miss.
  const absorbedAt = (minMm: number): RunPoint[] | null => {
    for (let i = otherIdx; i !== anchorIdx; i += towardAnchor) {
      const a = nodes[i + towardAnchor];
      const b = nodes[i];
      if (!a || !b || Math.hypot(b.x - a.x, b.y - a.y) >= 0.01 || Math.abs(b.z - a.z) < 0.01) continue;
      const before = b.z - a.z;
      const after = (out[i]?.z ?? 0) + miss - (out[i + towardAnchor]?.z ?? 0);
      if (Math.sign(after) === Math.sign(before) && Math.abs(after) >= minMm) {
        for (let j = i; j !== otherIdx - towardAnchor; j -= towardAnchor) {
          const q = out[j];
          if (q) out[j] = round3(p3(q.x, q.y, q.z + miss));
        }
        out[otherIdx] = round3(p3(out[otherIdx]?.x ?? 0, out[otherIdx]?.y ?? 0, want));
        return out;
      }
      break;
    }
    return null;
  };
  const shortest = o.shortestMm ?? o.minStraightMm;
  const absorbed = absorbedAt(o.minStraightMm) ?? withSlopedLeg(nodes, out, o, otherIdx, want, shortest);
  if (absorbed) return { nodes: absorbed };
  // No such leg: a drop of its own on the last level leg, just short of the fixed connector, when it falls the way the water runs.
  const dropped = withDropAtEnd(nodes, out, o, otherIdx, want);
  if (dropped) return { nodes: dropped };
  // A short vertical leg: the size's own shortest piece still has to fit, and its elbows' take-outs are checked once they are chosen.
  const short = absorbedAt(shortest);
  if (short) return { nodes: short };
  return missed();
}

/**
 * A drawn 45° (or 60°, 22½°) rise or drop taking up the miss at a fixed far
 * end: the leg nearest that end grows or shrinks along its own slope, so its
 * elbows keep their turn, and the graded leg it runs on into gives up or gains
 * the plan length and keeps its grade. Null when there is no such leg, the leg
 * on from it turns off line, either would be shorter than `shortest`, or the
 * drop would have to turn into a rise.
 */
function withSlopedLeg(nodes: readonly RunPoint[], out: readonly RunPoint[], o: PitchOptions, otherIdx: number, want: number, shortest: number): RunPoint[] | null {
  const toward = o.fixed === "first" ? -1 : 1;
  const anchorIdx = o.fixed === "first" ? 0 : nodes.length - 1;
  // Grade along the walk from the fixed end to the other: what one unit of plan adds to the height.
  const k = ((o.flowWithPoints ? toward : -toward) * o.inPerFt) / 12;
  for (let i = otherIdx + toward; i !== anchorIdx; i += toward) {
    const [a, b, c] = [out[i + toward], out[i], out[i - toward]];
    if (!a || !b || !c) return null;
    const plan = Math.hypot(b.x - a.x, b.y - a.y);
    const rise = b.z - a.z;
    if (plan < 0.01 || isPitchedOrLevel({ start: a, end: b })) continue;
    const on = Math.hypot(c.x - b.x, c.y - b.y);
    if (on < 0.01 || !isPitchedOrLevel({ start: b, end: c })) return null;
    const u = { x: (b.x - a.x) / plan, y: (b.y - a.y) / plan };
    if (((c.x - b.x) * u.x + (c.y - b.y) * u.y) / on < 1 - 1e-6) return null;
    const miss = want - (out[otherIdx]?.z ?? 0);
    const perRise = plan / rise;
    // Meet the next graded leg at its fixed height. Solving from the
    // already rounded fall of that leg can compound the storage rounding.
    const targetZ = i - toward === otherIdx ? want : c.z + miss;
    const more = (targetZ - b.z - k * on) / (1 - k * perRise);
    const grown = rise + more;
    const shift = more * perRise;
    if (Math.sign(grown) !== Math.sign(rise) || Math.hypot(grown, plan + shift) < shortest || on - shift < shortest) return null;
    const next = [...out];
    const corner = round3(p3(b.x + u.x * shift, b.y + u.y * shift, b.z + more));
    const remaining = Math.hypot(c.x - corner.x, c.y - corner.y);
    // Compute the fall over the stored plan length, then round it once
    // from the fixed end just as pitchNodes does from the anchor.
    const adjusted = round3(p3(corner.x, corner.y, targetZ - k * remaining));
    if (Math.sign(adjusted.z - a.z) !== Math.sign(rise) || len3(sub3(adjusted, a)) < shortest || remaining < shortest) return null;
    next[i] = adjusted;
    for (let j = i - toward; j !== otherIdx - toward; j -= toward) {
      const q = out[j];
      if (q) next[j] = round3(p3(q.x, q.y, j === otherIdx ? want : q.z + miss));
    }
    return next;
  }
  return null;
}

/**
 * A sloped route finishing on a connector at a fixed height, with no vertical
 * leg to take up the miss: put a drop on its last level leg, between one and
 * two shortest straight pieces from the connector, so the short piece into the
 * connector keeps the fall and meets it at its height. Only a drop the water
 * runs down (into a downstream connector, or out of an upstream one) at least
 * the shortest straight piece long; otherwise null.
 */
function withDropAtEnd(nodes: readonly RunPoint[], out: readonly RunPoint[], o: PitchOptions, otherIdx: number, want: number): RunPoint[] | null {
  const nb = o.fixed === "first" ? otherIdx - 1 : otherIdx + 1;
  const near = out[nb];
  const far = out[otherIdx];
  const origNear = nodes[nb];
  const origFar = nodes[otherIdx];
  if (!near || !far || !origNear || !origFar || !isPitchedOrLevel({ start: origNear, end: origFar })) return null;
  const plan = Math.hypot(near.x - far.x, near.y - far.y);
  const back = Math.min(plan / 2, 2 * o.minStraightMm);
  if (back < o.minStraightMm) return null;
  const t = back / plan;
  const downstream = (o.fixed === "first") === o.flowWithPoints;
  const s = downstream ? 1 : -1;
  const x = far.x + (near.x - far.x) * t;
  const y = far.y + (near.y - far.y) * t;
  const zRoute = far.z + (near.z - far.z) * t;
  const zConnector = want + (s * o.inPerFt * back) / 12;
  if (s * (zRoute - zConnector) < o.minStraightMm) return null;
  const onRoute = round3(p3(x, y, zRoute));
  const onConnector = round3(p3(x, y, zConnector));
  const end = round3(p3(far.x, far.y, want));
  return o.fixed === "first" ? [...out.slice(0, otherIdx), onRoute, onConnector, end] : [end, onConnector, onRoute, ...out.slice(1)];
}

// ------------------------------------------------------------------ set_slope

function systemOf(working: Readonly<Record<string, BimElement>>, el: RunSegment | RunFitting): MepSystem {
  const s = working[el.systemId];
  if (s?.kind !== "mep_system") refuse("element_not_found", `${el.id} belongs to system ${el.systemId}, which does not exist`, [el.id]);
  return s;
}

/** True when this end meets the branch port of a tee or wye on a trunk (the segment drains into that trunk). */
function meetsTrunk(working: Readonly<Record<string, BimElement>>, seg: RunSegment, end: "start" | "end"): boolean {
  const link = seg.links[end];
  const el = link ? working[link.elementId] : undefined;
  return el?.kind === "run_fitting" && el.host !== undefined;
}

function meetsPart(working: Readonly<Record<string, BimElement>>, seg: RunSegment, end: "start" | "end"): boolean {
  const link = seg.links[end];
  return link ? working[link.elementId]?.kind === "part" : false;
}

/** Pieces followed from one end of a pipe before giving up on what it reaches. */
const REACH_LIMIT = 200;

/**
 * What one end of a drain runs to, through elbows, couplings and further pipe: "down" into the side of another pipe or a
 * connection the flow enters a part by, "up" to a connection the flow leaves a part by, null when nothing there says.
 */
function drainsAt(elements: Readonly<Record<string, BimElement>>, seg: RunSegment, end: "start" | "end", reader?: TrackedReader): "down" | "up" | null {
  let link = seg.links[end];
  const seen = new Set<string>([seg.id]);
  while (link && !seen.has(link.elementId) && seen.size < REACH_LIMIT) {
    const at = link;
    seen.add(at.elementId);
    // A remote fitting, outlet or connector type can reverse the proposed
    // direction without changing the nearest segment. Track its revision too.
    reader?.find(at.elementId);
    const el = elements[at.elementId];
    if (el?.kind === "run_segment") {
      link = at.port === "start" ? el.links.end : at.port === "end" ? el.links.start : undefined;
      continue;
    }
    if (el?.kind === "run_fitting") {
      if (el.host) return "down";
      if (el.ports.length !== 2) return null;
      link = el.ports.find((p) => p.id !== at.port)?.link;
      continue;
    }
    if (el?.kind !== "part") return null;
    reader?.find(el.typeId);
    const type = elements[el.typeId];
    const c = type?.kind === "part_type" ? type.definition.connectors.find((x) => x.id === at.port) : undefined;
    if (c?.flowDirection === "in") return "down";
    if (c?.flowDirection === "out") return "up";
    return c?.role === "load" ? "up" : c?.role === "source" ? "down" : null;
  }
  return null;
}

/**
 * Which end of a drain is downstream by what it is connected to, whatever way it falls now: into the pipe it branches
 * into, away from an outlet. "unclear" when its two ends disagree; null when neither says, and for pipe that
 * doesn't drain by gravity (pressure pipe, or a pumped drain).
 */
export function drainDirection(elements: Readonly<Record<string, BimElement>>, seg: RunSegment, reader?: TrackedReader): "start" | "end" | "unclear" | null {
  reader?.find(seg.systemId);
  const system = elements[seg.systemId];
  if (seg.domain !== "pipe" || system?.kind !== "mep_system" || !isGravity(system.systemKind) || isPumpedSegment(seg)) return null;
  const start = drainsAt(elements, seg, "start", reader);
  const end = drainsAt(elements, seg, "end", reader);
  const toEnd = end === "down" || start === "up";
  const toStart = start === "down" || end === "up";
  return toEnd && toStart ? "unclear" : toEnd ? "end" : toStart ? "start" : null;
}

/** Which end is downstream before grading: as asked, else by its connections, else the way it falls now. Null when its connections disagree. */
export function pipeSlopeDownstream(
  elements: Readonly<Record<string, BimElement>>,
  seg: RunSegment,
  flow?: "toward_end" | "toward_start",
  reader?: TrackedReader,
): "start" | "end" | null {
  if (flow !== undefined) return flow === "toward_end" ? "end" : "start";
  const known = drainDirection(elements, seg, reader);
  if (known !== null) return known === "unclear" ? null : known;
  const fallsToEnd = seg.start.z - seg.end.z;
  if (Math.abs(fallsToEnd) > 0.1) return fallsToEnd > 0 ? "end" : "start";
  return meetsTrunk(elements, seg, "start") || meetsPart(elements, seg, "end") ? "start" : "end";
}

/** Raise or lower one end of a pipe to `newZ`; what is on the pipe and what is connected beyond that end follows. */
function tilt(reader: TrackedReader, working: Record<string, BimElement>, touched: Set<ElementId>, seg: RunSegment, movingEnd: "start" | "end", newZ: number): void {
  const dz = Math.round((newZ - seg[movingEnd].z) * 1000) / 1000;
  const moved: RunSegment = { ...seg, [movingEnd]: round3(p3(seg[movingEnd].x, seg[movingEnd].y, newZ)) };
  working[seg.id] = moved;
  touched.add(seg.id);
  const prop = new RunPropagator(reader, working, touched);
  prop.markFixed(seg.id);
  // Hosted items keep their station along the piece, now on the graded
  // centreline; every branch off one follows its own opening (both of a
  // double fitting): level runs move, plumb runs stretch, fixed parts refuse.
  const oldLen = len3(sub3(seg.end, seg.start));
  const newLen = len3(sub3(moved.end, moved.start));
  for (const id of seg.branches) {
    reader.find(id);
    const b = working[id];
    if (b?.kind !== "run_fitting" || !b.host) continue;
    const s = Math.round(((b.host.s * newLen) / oldLen) * 1000) / 1000;
    const host = { ...b.host, s };
    const at = hostedPortsAt(working, moved, host, b.ports);
    working[b.id] = { ...b, host, position: at.onAxis, ports: at.ports };
    touched.add(b.id);
    prop.markFixed(b.id);
    for (const port of b.ports) {
      const now = at.ports.find((q) => q.id === port.id);
      if (!port.link || !now) continue;
      const d = round3(sub3(now.position, port.position));
      if (len3(d) > 1e-6) prop.translateInto(port.link, d);
    }
  }
  const beyond = seg.links[movingEnd];
  if (beyond) prop.translateInto(beyond, p3(0, 0, dz));
}

/** The legs upstream of `seg` round its bends that fall backward as well, turned to drain towards it. How many there were. */
function turnUpstreamLegs(reader: TrackedReader, working: Record<string, BimElement>, touched: Set<ElementId>, seg: RunSegment, upstream: "start" | "end"): number {
  let link = seg.links[upstream];
  const seen = new Set<string>([seg.id]);
  let turned = 0;
  while (link && !seen.has(link.elementId)) {
    reader.find(link.elementId);
    const bend = working[link.elementId];
    const entered = link.port;
    if (bend?.kind !== "run_fitting" || bend.host || bend.ports.length !== 2) break;
    seen.add(bend.id);
    const out = bend.ports.find((p) => p.id !== entered)?.link;
    if (out) reader.find(out.elementId);
    const leg = out && working[out.elementId];
    if (leg?.kind !== "run_segment" || seen.has(leg.id) || (out?.port !== "start" && out?.port !== "end")) break;
    seen.add(leg.id);
    const far = out.port === "start" ? "end" : "start";
    const fall = leg[out.port].z - leg[far].z;
    // Plumb, level or already right: nothing to turn, here or past it.
    if (fall <= 0.1 || Math.hypot(leg.end.x - leg.start.x, leg.end.y - leg.start.y) < 1 || drainDirection(working, leg, reader) !== out.port) break;
    tilt(reader, working, touched, leg, far, leg[out.port].z + fall);
    turned += 1;
    link = leg.links[far];
  }
  return turned;
}


/** A matching grade must also put the end at the right height. A small
 * difference in inches per foot can add up to a substantial miss on a long run. */
export function pipeSlopeMatches(seg: RunSegment, downstream: "start" | "end", inPerFt: number, toleranceMm: number): boolean {
  const plan = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
  const upstream = downstream === "start" ? "end" : "start";
  const fall = seg[upstream].z - seg[downstream].z;
  const miss = Math.round((fall - (inPerFt / 12) * plan) * 1000) / 1000;
  return Math.abs(miss) <= toleranceMm && Math.abs((fall / plan) * 12 - inPerFt) < 1e-3;
}

function setSlope(model: ModelState, cmd: Extract<PipeCommand, { type: "set_slope" }>): ExecuteResult {
  const reader = new TrackedReader(model);
  const seg = requireKind(reader.get(asElementId(cmd.segmentId)), "run_segment");
  const working = draftElements(model.elements);
  const touched = new Set<ElementId>();
  const name = runLabel(working, seg);
  if (seg.domain !== "pipe" || seg.size.shape !== "pipe") refuse("unsupported_geometry", `${name} is ${seg.domain}; slope is set on pipe`, [seg.id]);
  const system = requireKind(reader.get(seg.systemId), "mep_system");
  const plan = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
  if (plan < 1) refuse("unsupported_geometry", `${name} is vertical; slope is set on level pipe`, [seg.id]);
  const current = slopeInPerFt(seg);
  if (current > MAX_PITCH_IN_PER_FT + 1e-3) refuse("unsupported_geometry", `${name} runs at 45°; slope is set on level pipe`, [seg.id]);
  for (const end of ["start", "end"] as const) {
    const link = seg.links[end];
    if (link) reader.get(link.elementId);
  }
  const inches = nominalInOf(seg.size);
  const gravity = isGravity(system.systemKind) && !isPumpedSegment(seg);
  const { least: need, usual } = gravity ? pipeSlopeRule(id => reader.find(id), system, inches) : { least: 0, usual: current };
  const target = cmd.inPerFt ?? usual;
  if (gravity && !slopeMeets(target, need)) {
    refuse("invalid_value", `${inPerFtLabel(target, unitSystemOf(model))} is flatter than the ${inPerFtLabel(need, unitSystemOf(model), true)} ${system.name} needs for ${inches}" pipe; change the system's slope rule to go flatter`, [seg.id]);
  }
  if (gradeRule(system.systemKind) === "when_given" && cmd.inPerFt === undefined) {
    refuse("invalid_value", `${system.name} has no slope rule of its own; give the slope you want (1/8" per ft, say) so it drains back by gravity`, [seg.id]);
  }
  if (serviceOf(system.systemKind) === "water" || serviceOf(system.systemKind) === "gas") {
    if (cmd.inPerFt === undefined) refuse("invalid_value", `${system.name} isn't a drain; give the slope you want`, [seg.id]);
  }
  const downstream = pipeSlopeDownstream(working, seg, cmd.flow, reader);
  if (downstream === null) {
    refuse("invalid_value", `${name} could drain either way: what its two ends join doesn't agree. Say which way it drains (flow: toward_start or toward_end)`, [seg.id]);
  }
  const upstream: "start" | "end" = downstream === "end" ? "start" : "end";
  const keep = cmd.keep ?? (meetsTrunk(working, seg, downstream) || meetsPart(working, seg, downstream) ? "downstream" : "upstream");
  const fixedEnd = keep === "downstream" ? downstream : upstream;
  const movingEnd = fixedEnd === "start" ? "end" : "start";
  const fall = (target / 12) * plan;
  const fixedZ = seg[fixedEnd].z;
  const newZ = movingEnd === downstream ? fixedZ - fall : fixedZ + fall;
  const dz = Math.round((newZ - seg[movingEnd].z) * 1000) / 1000;
  // Signed: a pipe that rises toward its downstream end is wrong however well the size of its slope matches.
  const falls = ((seg[upstream].z - seg[downstream].z) / plan) * 12;
  if (pipeSlopeMatches(seg, downstream, target, model.settings.connectorToleranceMm)) {
    const other = gravity && target > 0 && cmd.flow === undefined && drainDirection(working, seg, reader) === null
      ? `. Nothing it joins says which way it should drain; if that is backward, give flow: toward_${upstream}` : "";
    refuse("invalid_value", `${name} already slopes ${inPerFtLabel(target, unitSystemOf(model))}${target > 0 ? ` towards its ${downstream}` : ""}${other}`, [seg.id]);
  }
  tilt(reader, working, touched, seg, movingEnd, newZ);
  // Round a bend, the legs upstream that fell backward with it turn too, each at the slope it has: left as they
  // were, the bend would be a high point no drain can split at.
  const turned = gravity && falls < -1e-3 && target > 0 && movingEnd === upstream ? turnUpstreamLegs(reader, working, touched, seg, upstream) : 0;
  const authored: AuthoredWrite[] = [{ elementId: seg.id, field: "size", value: seg.size }];
  const summary = [`${name} now slopes ${inPerFtLabel(target, unitSystemOf(model))} towards its ${downstream}; the ${movingEnd} ${dz < 0 ? "dropped" : "rose"} ${lengthText(Math.abs(dz), unitSystemOf(model))} and what is connected there followed${falls < -1e-3 ? `. It fell towards its ${upstream} before${turned ? `, and so did ${turned === 1 ? "the next leg" : `the next ${turned} legs`}, turned round with it` : ""}` : ""}`];
  return finish(reader, working, touched, authored, () => [], { summary });
}

// ------------------------------------------------------------------ place_run_accessory

function placeAccessory(model: ModelState, cmd: Extract<PipeCommand, { type: "place_run_accessory" }>): ExecuteResult {
  const reader = new TrackedReader(model);
  const seg = requireKind(reader.get(asElementId(cmd.segmentId)), "run_segment");
  const working = draftElements(model.elements);
  const name = runLabel(working, seg);
  if (seg.domain !== "pipe") refuse("unsupported_geometry", `${name} is ${seg.domain}; inline accessories go on pipe`, [seg.id]);
  const system = systemOf(working, seg);
  const family = fittingFamily(cmd.family);
  if (!family) refuse("element_not_found", missingFittingFamilyWords(cmd.family), [seg.id]);
  if (!family.fittingTypes.includes("accessory")) refuse("profile_incompatible", `${family.name} isn't an inline accessory; valves, unions, cleanouts, traps and drip legs are`, [seg.id]);
  const why = familyMismatch(family, { fittingType: "accessory", domain: "pipe", sizes: [seg.size], systemKind: system.systemKind });
  if (why) refuse("profile_incompatible", `A ${family.name} can't go on the ${name}: ${why}`, [seg.id]);
  const bad = paramIssue(family, cmd.params);
  if (bad) refuse("invalid_value", `${family.name}: ${bad}`, [seg.id]);
  const params = resolveParams(family, pipeParams(family, seg.size, cmd.params));
  const joint = jointIssue(family, params, seg.size);
  if (joint) refuse("profile_incompatible", joint, [seg.id]);
  const id = asElementId(cmd.accessoryId);
  if (reader.find(id)) refuse("already_exists", `${id} already exists; choose a new id`, [id]);
  const total = len3(sub3(seg.end, seg.start));
  const s = Math.round(cmd.atMm * 1000) / 1000;
  if (s >= total) refuse("outside_host", `${name} is ${lengthText(total, unitSystemOf(model))} long; ${lengthText(s, unitSystemOf(model))} is past its end`, [seg.id]);
  const at = hostedPoints(seg, s, 1);
  const item: RunFitting = {
    id,
    kind: "run_fitting",
    version: 0,
    authoredRev: {},
    ...(seg.partition ? { partition: seg.partition } : {}),
    fittingType: "accessory",
    label: family.name,
    domain: "pipe",
    systemId: seg.systemId,
    levelId: seg.levelId,
    position: at.onAxis,
    ports: [],
    host: { segmentId: seg.id, s, side: 1 },
    family: family.id,
    params,
  };
  working[id] = item;
  working[seg.id] = { ...seg, branches: [...seg.branches, id] };
  const authored: AuthoredWrite[] = [{ elementId: id, field: "family", value: family.id }];
  return finish(reader, working, [id, seg.id], authored, () => [{ kind: "field_equals", elementId: id, field: "family", value: family.id }], { summary: [`A ${family.name.toLowerCase()} on the ${name}, ${lengthText(s, unitSystemOf(model))} from its start`] });
}

export function executePipeCommand(model: ModelState, command: PipeCommand): ExecuteResult {
  switch (command.type) {
    case "set_slope":
      return setSlope(model, command);
    case "place_run_accessory":
      return placeAccessory(model, command);
  }
}
