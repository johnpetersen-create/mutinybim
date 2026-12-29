// SPDX-License-Identifier: Apache-2.0
import {
  lengthText, partConnector, pipeDims, pipePositionOn, pipeRoutesTo, resolveConnectors, runNeighbours, runNodeElementId, segmentAxisLengthMm, unitSystemOf,
  type BimElement, type ElementId, type ModelState, type RunSegment,
} from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { z } from "zod";
import { hasCheckValve, isWaterHeaterPart } from "../lint/plumbing";
import { isRecircPumpPart } from "../routing/pipe/hydraulics";

/**
 * One water heater's hot water loop: whether the return gets back to the
 * heater, what is on it, and how much pipe stands between each outlet and the
 * nearest water that keeps moving. That pipe is what cools, and what has to
 * run out before the water is hot.
 *
 * A branch tees off part way along a pipe without splitting it, so the walk
 * keeps where on each pipe it is, not just which pipe.
 */

type Elements = ModelState["elements"];

const HOT = "domestic_hot_water";
const RETURN = "domestic_hot_water_return";
const COLD = "domestic_cold_water";
const LITRES_PER_MM3 = 1e-6;
const SLACK = 1 + 1e-9;

const id = z.string().trim().min(1);
const inputSchema = z.object({
  heater: id,
  maxLength: z.object({ kind: z.literal("length"), value: z.number().finite().positive() }).strict().optional(),
  maxVolume: z.object({ kind: z.literal("volume"), value: z.number().finite().positive() }).strict().optional(),
  source: z.string().trim().min(1).max(300).optional(),
}).strict();

export type HotWaterLoopProblem = "not_connected" | "no_return" | "return_open" | "no_pump" | "no_check_valve" | "too_far";

export interface HotWaterOutlet {
  readonly id: string;
  readonly mark: string;
  /** Pipe from the nearest moving hot water, or from the heater where none moves, along the pipe drawn. */
  readonly length: Measure;
  /** What that pipe holds. */
  readonly volume: Measure;
  readonly from: "loop" | "heater";
  readonly status: "within" | "too_far" | "no_limit";
}

export interface HotWaterLoopReview {
  readonly heater: string;
  readonly mark: string;
  /** Whether some return pipe gets back to the heater, or to the cold pipe that feeds it. */
  readonly loop: "complete" | "open" | "none";
  readonly returnBranches: number;
  /** Hot pipe the water keeps moving in, and the return. */
  readonly loopLength: Measure;
  readonly pumps: readonly string[];
  /** On the return. A pump with a check valve inside counts when its check_valve value is true. */
  readonly checkValves: readonly string[];
  /** Farthest first. */
  readonly outlets: readonly HotWaterOutlet[];
  readonly problems: readonly { readonly problem: HotWaterLoopProblem; readonly elementIds: readonly string[]; readonly message: string }[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "Loop flow, pipe size, heat loss and pump head. plumbing.sizeSystem works those out for the return.",
  "Balance between return branches. A balancing valve is stored as a ball valve, so it can't be told apart.",
  "Pump controls, timers and heat tape.",
  "Water inside fixtures, hoses and valves.",
  "Water temperature at the outlets, and scald protection.",
] as const;

const nameOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark !== "" ? el.mark : el.id);
const serviceOf = (elements: Elements, el: BimElement): string | null => {
  const system = el.kind === "run_segment" || el.kind === "run_fitting" ? elements[el.systemId] : undefined;
  return system?.kind === "mep_system" ? system.systemKind : null;
};

/** How far along a pipe `other` meets it, mm from its start. */
function meetsAt(elements: Elements, pipe: RunSegment, other: string): number {
  return pipePositionOn(elements, pipe, other, segmentAxisLengthMm(pipe));
}

/** One place water gets to: a part's connector, a fitting, a load point, or a spot on a pipe. */
interface Spot { readonly node: string; readonly at: number; readonly mm: number; readonly litres: number; readonly parent: Spot | null }
const keyOf = (node: string, at: number): string => `${node}@${Math.round(at)}`;

/** A part's other connectors that carry hot water on, such as a pump's or a mixing valve's. A heater doesn't: its water starts there. */
function onward(elements: Elements, node: string): string[] {
  const [partId = "", connector] = node.split("#");
  const part = elements[partId];
  const type = part?.kind === "part" ? elements[part.typeId] : undefined;
  if (part?.kind !== "part" || type?.kind !== "part_type" || isWaterHeaterPart(elements, part, type.definition)) return [];
  const ports = resolveConnectors(type.definition, part.values).filter((c) => c.domain === "pipe");
  const here = ports.find((c) => c.id === connector);
  // A two-port check can discharge into the heater's cold feed. Do not cross
  // between services through a mixing valve, or follow a check backwards.
  if (here?.systemKind === COLD) return [];
  if (ports.length === 2 && here?.systemKind === RETURN && here.flowDirection === "in" &&
      type.definition.category === "pipe_accessory" && hasCheckValve(elements, part)) {
    const out = ports.find((c) => c.systemKind === COLD && c.flowDirection === "out");
    if (out && part.links?.[out.id]) return [`${part.id}#${out.id}`];
  }
  return ports
    .filter((c) => c.id !== connector && (c.systemKind === HOT || c.systemKind === RETURN) && part.links?.[c.id] !== undefined)
    .map((c) => `${part.id}#${c.id}`);
}

const nextTo = (elements: Elements, node: string): string[] => [...new Set([...runNeighbours(elements, node, { acrossSystems: true }), ...(node.includes("#") ? onward(elements, node) : [])])];

/** Least pipe from `from` to everywhere its hot water goes, and where it meets a return pipe. */
function hotFrom(elements: Elements, from: readonly string[]): { readonly spots: Map<string, Spot>; readonly taps: { readonly spot: Spot; readonly into: string }[] } {
  const spots = new Map<string, Spot>();
  const taps = new Map<string, { spot: Spot; into: string }>();
  const queue: Spot[] = [];
  const reach = (node: string, at: number, parent: Spot | null, mm = 0, litres = 0): void => {
    const key = keyOf(node, at);
    const total = (parent?.mm ?? 0) + mm;
    const had = spots.get(key);
    if (had && had.mm <= total + 1e-6) return;
    const spot = { node, at, mm: total, litres: (parent?.litres ?? 0) + litres, parent };
    spots.set(key, spot);
    queue.push(spot);
  };
  for (const node of from) reach(node, 0, null);
  // The queue grows as it is read.
  for (const spot of queue) {
    if (spots.get(keyOf(spot.node, spot.at)) !== spot) continue;
    const el = elements[runNodeElementId(spot.node)];
    const neighbours = nextTo(elements, spot.node);
    if (el?.kind === "run_segment") {
      // Step to the next place something meets this pipe, each way, so water leaving at the middle is counted from there.
      const area = el.size.shape === "pipe" ? Math.PI * (pipeDims(el.size).idMm / 2) ** 2 : 0;
      const stops = neighbours.map((n) => meetsAt(elements, el, runNodeElementId(n)));
      const [before, after] = [Math.max(...stops.filter((s) => s < spot.at - 0.5)), Math.min(...stops.filter((s) => s > spot.at + 0.5))];
      for (const stop of [before, after]) if (Number.isFinite(stop)) reach(spot.node, stop, spot, Math.abs(stop - spot.at), Math.abs(stop - spot.at) * area * LITRES_PER_MM3);
    }
    for (const next of neighbours) {
      const nextId = runNodeElementId(next);
      const other = elements[nextId];
      if (!other || (el?.kind === "run_segment" && Math.abs(meetsAt(elements, el, nextId) - spot.at) > 0.5)) continue;
      const service = serviceOf(elements, other);
      if (service === RETURN) { taps.set(nextId, { spot, into: next }); continue; }
      if (service !== null && service !== HOT) continue;
      reach(next, other.kind === "run_segment" ? meetsAt(elements, other, runNodeElementId(spot.node)) : 0, spot);
    }
  }
  return { spots, taps: [...taps.values()] };
}

function review(model: ModelState, input: unknown, scope?: PackReadScope): { readonly result: HotWaterLoopReview; readonly reads: readonly string[] } | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { refused: "Name the heater. maxLength is a length and maxVolume a volume, both above 0, and source says where they come from." };
  const { heater: heaterId, maxLength, maxVolume, source } = parsed.data;
  if ((maxLength || maxVolume) && !source) return { refused: "Say where the limit comes from in source: the code section or the owner's requirement." };
  if (scope && !["part", "part_type", "run_segment", "run_fitting", "mep_system", "load_point"].every((k) => scope.holdsAll(k)))
    return { refused: "This follows the hot water to every outlet, so read it all: add part, part_type, run_segment, run_fitting, mep_system and load_point to reads.kinds." };
  const { elements } = model;
  const heater = elements[heaterId];
  const type = heater?.kind === "part" ? elements[heater.typeId] : undefined;
  if (heater?.kind !== "part" || type?.kind !== "part_type" || !isWaterHeaterPart(elements, heater, type.definition)) return { refused: `${heaterId} is not a water heater in this read.` };

  const problems: { problem: HotWaterLoopProblem; elementIds: readonly string[]; message: string }[] = [];
  const say = (problem: HotWaterLoopProblem, elementIds: readonly string[], message: string): void => { problems.push({ problem, elementIds, message }); };
  const units = unitSystemOf(model);
  const long = (mm: number): string => lengthText(mm, units);
  const held = (litres: number): string => (units === "metric" ? `${round(litres, 2)} L` : `${round(measureIn(measure("volume", litres, "L"), "gal"), 2)} gal`);
  const mark = nameOf(heater);

  const outs = resolveConnectors(type.definition, heater.values).filter((c) => c.domain === "pipe" && c.systemKind === HOT && partConnector(heater, type, c.id) !== undefined).map((c) => `${heater.id}#${c.id}`);
  const { spots, taps } = hotFrom(elements, outs);
  const piped = [...spots.values()].some((s) => { const el = elements[runNodeElementId(s.node)]; return el !== undefined && serviceOf(elements, el) === HOT; });
  if (!piped) say("not_connected", [heater.id], `No hot water pipe is on ${mark}.`);

  // ---- the return
  const { visited, toward } = pipeRoutesTo(
    taps.map((tap) => tap.into),
    (node) => nextTo(elements, node).filter((next) => {
      const el = elements[runNodeElementId(next)];
      if (!el) return false;
      const service = serviceOf(elements, el);
      return service === null || service === RETURN || service === COLD;
    }),
    // A cold pipe is only a way back if it feeds this heater.
    (node) => runNodeElementId(node) === heater.id,
  );
  const live = taps.filter((t) => toward.has(t.into));
  const dead = taps.filter((t) => !toward.has(t.into));
  const moving = new Set<Spot>();
  const loopNodes = new Set<string>();
  let loopMm = 0;
  for (const tap of live) for (let s: Spot | null = tap.spot; s && !moving.has(s); s = s.parent) { moving.add(s); loopNodes.add(s.node); loopMm += s.mm - (s.parent?.mm ?? 0); }
  const returning = new Set<string>();
  // All paths using the same segment leave it at the same point. Their
  // intervals therefore overlap, including takeoffs part way along a trunk.
  const spans = new Map<string, { start: number; end: number }>();
  for (const tap of live) {
    let previous = tap.spot.node;
    let node = tap.into;
    for (let next = toward.get(node); next !== undefined; next = toward.get(node)) {
      const el = elements[runNodeElementId(node)];
      if (el?.kind === "run_segment") {
        const a = meetsAt(elements, el, previous);
        const b = meetsAt(elements, el, next);
        const span = spans.get(el.id);
        spans.set(el.id, { start: Math.min(a, b, span?.start ?? a), end: Math.max(a, b, span?.end ?? b) });
      }
      // Include a new entry point on this pipe before stopping at the shared trunk.
      if (returning.has(node)) break;
      returning.add(node);
      loopNodes.add(node);
      previous = node;
      node = next;
    }
  }
  const checkIds = new Set<string>();
  for (const [id, span] of spans) {
    loopMm += span.end - span.start;
    const pipe = elements[id];
    if (pipe?.kind !== "run_segment") continue;
    for (const branch of pipe.branches) {
      const fit = elements[branch];
      if (fit?.kind !== "run_fitting" || fit.ports.length || fit.family !== "pipe.valve.check" || fit.host?.segmentId !== id) continue;
      if (fit.host.s >= span.start && fit.host.s <= span.end) checkIds.add(fit.id);
    }
  }
  const pumpIds = new Set<string>();
  for (const node of loopNodes) {
    const el = elements[runNodeElementId(node)];
    if (el?.kind !== "part") continue;
    if (isRecircPumpPart(elements, el)) pumpIds.add(el.id);
    if (returning.has(node) && hasCheckValve(elements, el)) checkIds.add(el.id);
  }
  const pumps = [...pumpIds].sort();
  const checkValves = [...checkIds].sort();

  if (dead.length > 0) say("return_open", dead.map((t) => runNodeElementId(t.into)), `${dead.length === 1 ? "A return pipe leaves" : `${dead.length} return pipes leave`} ${mark}'s hot water and never ${dead.length === 1 ? "gets" : "get"} back to the heater, so nothing moves in ${dead.length === 1 ? "it" : "them"}.`);
  if (live.length > 0) {
    if (pumps.length === 0) say("no_pump", [heater.id], `No circulating pump is on ${mark}'s loop. Place one on the return, or note how the water is moved.`);
    if (checkValves.length === 0) say("no_check_valve", [heater.id], `No check valve is on ${mark}'s return. Without one, an open tap can draw water backward through it. If the pump has one inside, set its check_valve value to true.`);
  }

  // ---- each outlet
  const [mostMm, mostLitres] = [maxLength ? measureIn(maxLength, "mm") : null, maxVolume ? measureIn(maxVolume, "L") : null];
  const outlets = new Map<string, HotWaterOutlet & { readonly mm: number }>();
  for (const spot of spots.values()) {
    const el = elements[runNodeElementId(spot.node)];
    if (!el || (el.kind !== "part" && el.kind !== "load_point") || el.id === heater.id || (el.kind === "part" && onward(elements, spot.node).length > 0)) continue;
    // A load point on a fixture's pipe stands for the fixture.
    let near: Spot | null = spot;
    while (near.parent && !moving.has(near)) near = near.parent;
    const [mm, litres] = [spot.mm - near.mm, spot.litres - near.litres];
    const had = outlets.get(el.id);
    if (had && had.mm <= mm) continue;
    const far = (mostMm !== null && mm > mostMm * SLACK) || (mostLitres !== null && litres > mostLitres * SLACK);
    outlets.set(el.id, { id: el.id, mark: nameOf(el), length: measure("length", round(mm, 1), "mm"), volume: measure("volume", round(litres, 4), "L"), from: moving.has(near) ? "loop" : "heater", status: far ? "too_far" : mostMm === null && mostLitres === null ? "no_limit" : "within", mm });
  }
  const rows = [...outlets.values()].sort((a, b) => b.mm - a.mm || a.mark.localeCompare(b.mark, "en", { numeric: true })).map(({ mm: _mm, ...row }) => row);
  const far = rows.filter((o) => o.status === "too_far");
  if (piped && taps.length === 0 && far.length > 0) say("no_return", [heater.id], `${mark} has no return pipe, so the water in its hot pipe cools between uses.`);
  const worst = far[0];
  if (worst) {
    const limit = [...(mostMm === null ? [] : [long(mostMm)]), ...(mostLitres === null ? [] : [held(mostLitres)])].join(" or ");
    say("too_far", far.map((o) => o.id), `${far.length} of ${rows.length} outlets ${far.length === 1 ? "is" : "are"} more than ${limit} from ${worst.from === "loop" ? "moving hot water" : mark} (${source}). The farthest is ${worst.mark}, ${long(measureIn(worst.length, "mm"))} and ${held(measureIn(worst.volume, "L"))}.`);
  }

  const reads = new Set<string>([heater.id, heater.typeId]);
  for (const node of [...[...spots.values()].map((s) => s.node), ...visited]) {
    const el = elements[runNodeElementId(node)];
    if (!el) continue;
    reads.add(el.id);
    if (el.kind === "run_segment" || el.kind === "run_fitting") reads.add(el.systemId);
    if (el.kind === "run_segment") for (const b of el.branches) reads.add(b);
    if (el.kind === "part") reads.add(el.typeId);
  }
  return {
    result: {
      heater: heater.id, mark, loop: live.length > 0 ? "complete" : taps.length > 0 ? "open" : "none", returnBranches: live.length,
      loopLength: measure("length", round(loopMm, 1), "mm"), pumps, checkValves, outlets: rows, problems, notChecked: NOT_CHECKED,
    },
    reads: [...reads],
  };
}

/** Read one heater's hot water loop. `refused` says what the call got wrong. */
export function reviewHotWaterLoop(model: ModelState, input: unknown, scope?: PackReadScope): HotWaterLoopReview | { readonly refused: string } {
  const r = review(model, input, scope);
  return "refused" in r ? r : r.result;
}

/** The same, with every element a sheet that prints it must watch. */
export function hotWaterLoopWithReads(model: ModelState, input: unknown): { readonly result: HotWaterLoopReview; readonly reads: readonly ElementId[] } | { readonly refused: string } {
  const r = review(model, input);
  return "refused" in r ? r : { result: r.result, reads: [...new Set(r.reads)].filter((x) => model.elements[x] !== undefined) as ElementId[] };
}
