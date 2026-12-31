// SPDX-License-Identifier: Apache-2.0
import {
  distanceToOutline, isLiveElement, partFootprint, partNode, pointInOutline, pointSegmentDistanceMm, runNeighbours, segmentAxisLengthMm, segmentsCross, signedPolygonArea, spatialOcclusionOf,
  type BimElement, type ModelState, type PartInstance, type RunSegment, type Vec2,
} from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { zoneOutlineOf } from "./site-zoning";

/**
 * An irrigation plan read from what is modeled and what someone states: which heads and drip lines each valve feeds,
 * what each zone asks for, where the stated throw lands, and when the controller runs each zone. Flow, throw and
 * pressure are never assumed: what isn't stated is listed as unknown. It sizes no pipe and works out no pressure.
 */

const LIMIT = 2000;
const MOST_LOOKS = 4_000_000;
/** The throw is taken as a straight line this far above the head, mm: a lower curb doesn't stop it. */
const THROW_HEIGHT_MM = 300;

/** What a plan of this kind can't say. Always listed, whatever the answer is. */
export const IRRIGATION_NOT_VERIFIED = ["pressure at the heads", "pipe sizes and velocity", "even watering and wind", "backflow protection", "local approval"] as const;

const ids = z.array(z.string().min(1)).min(1).max(LIMIT), more = z.number().finite().positive(), source = z.string().trim().min(1);
const headsInput = z.strictObject({ ids, flowLPerMin: more.optional(), radiusMm: more.max(100_000).optional(), arcDeg: more.max(360).optional(), minPressureKPa: more.optional(), source });
const dripInput = z.strictObject({ ids, emitterLPerHour: more.optional(), emitterSpacingMm: more.optional(), minPressureKPa: more.optional(), source });
const zoneInput = z.strictObject({
  zoneId: z.string().min(1), valveId: z.string().min(1).optional(), heads: z.array(headsInput).max(LIMIT).optional(), drip: z.array(dripInput).max(LIMIT).optional(),
  runMinutes: more.max(1440).optional(), runSource: source.optional(),
});
const planInput = z.strictObject({
  zones: z.array(zoneInput).min(1).max(200),
  supply: z.strictObject({ partId: z.string().min(1), flowLPerMin: more.optional(), source }).optional(),
  controller: z.strictObject({ stations: z.number().int().positive().optional(), windowMinutes: more.optional(), source }).optional(),
  keepClear: z.array(z.strictObject({ id: z.string().min(1), distanceMm: z.number().finite().nonnegative(), source })).max(LIMIT).optional(),
  spacingMm: z.number().finite().min(50).max(5000).optional(),
});
export type IrrigationPlanInput = z.infer<typeof planInput>;

export type IrrigationUnknown = "flow" | "radius" | "arc" | "pressure" | "emitter_flow" | "emitter_spacing";
/**
 * How a head or drip line is fed, followed through the pipes joined in the model. `connected`: by its own zone's
 * valve. `other_valve`: by another zone's. `no_valve`: by the supply with no valve between. `loose`: no pipe joins it.
 * `not_reached`: it has a pipe that comes to no valve. `not_checked`: the zone names no valve.
 */
export type IrrigationFeed = "connected" | "other_valve" | "no_valve" | "loose" | "not_reached" | "not_checked";

export interface IrrigationDevice {
  readonly id: string;
  readonly kind: "head" | "drip";
  readonly feed: IrrigationFeed;
  /** The valves it is on, when they aren't only its own zone's. */
  readonly valveIds: readonly string[];
  readonly flowLPerMin: number | null;
  readonly unknown: readonly IrrigationUnknown[];
  /** Heads: the part of the stated throw a wall, column or floor hides from it. Null for drip, or with no throw stated. */
  readonly blockedM2: number | null;
  readonly minPressureKPa: number | null;
  readonly source: string;
}

export interface IrrigationThrow {
  /** Zone area reached by stated throws of heads connected to this valve. Null without a valve or complete throws. Supply and pressure are separate checks. */
  readonly valveConnectedM2: number | null;
  /** Of the zone's area. Measured on a grid `spacingMm` apart. */
  readonly coveredM2: number;
  readonly uncoveredM2: number;
  /** Reached by two heads or more. */
  readonly overlapM2: number;
  /** Outside the zone. */
  readonly outsideM2: number;
  /** False when some of its heads state no throw or arc, so more may be covered than is counted. */
  readonly complete: boolean;
}

export interface IrrigationZone {
  readonly zoneId: string;
  readonly name: string;
  readonly areaM2: number;
  readonly valveId: string | null;
  /** The way from its valve back to the supply. `behind_valve`: another zone's valve is in the way. `not_checked`: no valve or supply is named. */
  readonly supply: "connected" | "behind_valve" | "not_reached" | "not_checked";
  readonly devices: readonly IrrigationDevice[];
  /** Null when any device states no flow. */
  readonly demandLPerMin: number | null;
  /** Null when the zone has no heads, or none that states its throw. Drip lines are never given a wetted area. */
  readonly throw: IrrigationThrow | null;
  readonly runMinutes: number | null;
  readonly litresPerRun: number | null;
  /** Whether it asks for more than the supply is stated to give. Null when either is unknown. */
  readonly overSupply: boolean | null;
  /** When the controller runs it, one zone after another in the order given, minutes from the start. Null after a zone with no run time. */
  readonly run: { readonly fromMin: number; readonly toMin: number } | null;
}

export interface IrrigationClearance { readonly runId: string; readonly zoneId: string; readonly obstacleId: string; readonly apartMm: number; readonly neededMm: number; readonly crosses: boolean; readonly source: string }

export interface IrrigationPlan {
  readonly zones: readonly IrrigationZone[];
  /** Every zone run once, one after another. Null when any run time is unknown. */
  readonly cycleMinutes: number | null;
  readonly overWindow: boolean | null;
  /** Zones beyond the controller's stations. Null when the count isn't stated. */
  readonly stationsShort: number | null;
  /** Pipes nearer to something than was asked, seen from above. */
  readonly tooClose: readonly IrrigationClearance[];
  readonly spacingMm: number;
  readonly notVerified: readonly string[];
}

type Elements = ModelState["elements"];
interface Throw { readonly at: Vec2; readonly z: number; readonly radiusMm: number; readonly arcDeg: number; readonly facingDeg: number }

const part = (elements: Elements, id: string): PartInstance | null => { const el = elements[id]; return el?.kind === "part" && isLiveElement(el) && !el.planned ? el : null; };
const pipeRun = (el: BimElement | undefined): el is RunSegment => el?.kind === "run_segment" && isLiveElement(el) && el.domain === "pipe";

function pipePorts(elements: Elements, p: PartInstance): string[] {
  const type = elements[p.typeId];
  return type?.kind === "part_type" && isLiveElement(type) ? [...new Set(type.definition.connectors.filter((c) => c.domain === "pipe").map((c) => partNode(p.id, c.id)))] : [];
}

/** Keep the declared inlet and outlet distinct when tracing either side of a valve. */
function direction(elements: Elements, node: string) {
  const [id = node] = node.split("#"), p = part(elements, id), type = p ? elements[p.typeId] : undefined;
  return p && type?.kind === "part_type" ? type.definition.connectors.find((c) => c.domain === "pipe" && partNode(p.id, c.id) === node)?.flowDirection : undefined;
}

/** Everything joined to `starts`, not going through a part in `stops`. `ports` are where it came to one of those. */
function follow(elements: Elements, starts: readonly string[], stops: ReadonlySet<string>): { readonly met: ReadonlySet<string>; readonly nodes: ReadonlySet<string>; readonly ports: ReadonlySet<string> } {
  const nodes = new Set(starts), stack = [...starts], met = new Set<string>(), ports = new Set<string>();
  for (let n = stack.pop(); n !== undefined; n = stack.pop()) for (const next of runNeighbours(elements, n)) {
    const id = next.split("#")[0] ?? next;
    const el = elements[id];
    if (!isLiveElement(el) || (el.kind === "part" && el.planned)) continue;
    if (stops.has(id)) { met.add(id); ports.add(next); continue; }
    if (!nodes.has(next)) { nodes.add(next); stack.push(next); }
  }
  return { met, nodes, ports };
}

function outlineOf(elements: Elements, id: string): readonly Vec2[] | null {
  const el = elements[id];
  if (!el || !isLiveElement(el)) return null;
  if (el.kind === "slab") return el.outline;
  if (el.kind === "zone") return zoneOutlineOf(el);
  if (el.kind === "part") { const type = elements[el.typeId]; return type?.kind === "part_type" ? partFootprint(type, el) : null; }
  if (el.kind !== "wall") return null;
  const dx = el.end.x - el.start.x, dy = el.end.y - el.start.y, length = Math.hypot(dx, dy) || 1, nx = (-dy / length) * el.thickness / 2, ny = (dx / length) * el.thickness / 2;
  return [{ x: el.start.x + nx, y: el.start.y + ny }, { x: el.start.x - nx, y: el.start.y - ny }, { x: el.end.x - nx, y: el.end.y - ny }, { x: el.end.x + nx, y: el.end.y + ny }];
}

/** From a run to an outline seen from above. 0 where it crosses or lies inside. */
function apart(a: Vec2, b: Vec2, outline: readonly Vec2[]): number {
  if (pointInOutline(a, outline) || pointInOutline(b, outline)) return 0;
  let best = Math.min(distanceToOutline(a, outline), distanceToOutline(b, outline));
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length] ?? p;
    best = segmentsCross(a, b, p, q) ? 0 : Math.min(best, pointSegmentDistanceMm(p, a, b));
  });
  return best;
}

function inThrow(t: Throw, p: Vec2): boolean {
  const dx = p.x - t.at.x, dy = p.y - t.at.y;
  if (dx * dx + dy * dy > t.radiusMm * t.radiusMm) return false;
  if (t.arcDeg >= 360) return true;
  const off = Math.abs((((Math.atan2(dy, dx) * 180) / Math.PI - t.facingDeg) % 360 + 540) % 360 - 180);
  return off <= t.arcDeg / 2 + 1e-9;
}

export function irrigationPlan(model: ModelState, input: IrrigationPlanInput): IrrigationPlan | { readonly refused: string } {
  const { elements } = model, spacingMm = input.spacingMm ?? 300, shade = spatialOcclusionOf(model);
  const valves = new Set<string>(), used = new Set<string>(), zoneIds = new Set<string>();
  const named = [...input.zones.flatMap((v) => (v.valveId ? [v.valveId] : [])), ...(input.supply ? [input.supply.partId] : [])];
  for (const id of named) {
    const el = elements[id];
    if (el?.kind === "run_fitting") return { refused: `${id} sits on a pipe that stays one piece, so nothing shows which side it closes. Place the valve as a part and join a pipe to each end.` };
    const placed = part(elements, id);
    if (!placed) return { refused: `${id} isn't a placed part in this model.` };
    if (valves.has(id)) return { refused: `${id} is named twice. Give each zone its own valve.` };
    const ports = pipePorts(elements, placed);
    if (id === input.supply?.partId) {
      if (!ports.some((n) => direction(elements, n) !== "in")) return { refused: `${id} has no pipe outlet to supply water.` };
    } else {
      if (ports.length < 2) return { refused: `${id} has fewer than two pipe connectors, so it can't shut off a zone. A valve needs a pipe in and a pipe out.` };
      if (!ports.some((n) => direction(elements, n) !== "out" && ports.some((m) => n !== m && direction(elements, m) !== "in"))) return { refused: `${id} needs a distinct pipe inlet and outlet to shut off a zone.` };
    }
    used.add(id);
    valves.add(id);
  }
  const supplyId = input.supply?.partId ?? null;

  const zones: IrrigationZone[] = [], tooClose: IrrigationClearance[] = [];
  const obstacles: { readonly id: string; readonly distanceMm: number; readonly source: string; readonly outline: readonly Vec2[] }[] = [];
  for (const k of input.keepClear ?? []) {
    const outline = outlineOf(elements, k.id);
    if (!outline) return { refused: `${k.id} isn't a wall, slab, zone with an outline, or placed part, so nothing can be kept clear of it.` };
    obstacles.push({ ...k, outline });
  }

  let clock: number | null = 0, looks = 0;
  for (const spec of input.zones) {
    const el = elements[spec.zoneId], outline = el?.kind === "zone" && isLiveElement(el) ? zoneOutlineOf(el) : null;
    if (el?.kind !== "zone" || !outline) return { refused: `${spec.zoneId} isn't a zone with an outline in this model.` };
    if (zoneIds.has(el.id)) return { refused: `${spec.zoneId} is named twice.` };
    zoneIds.add(el.id);
    if (spec.runMinutes !== undefined && !spec.runSource) return { refused: `Say where the run time of ${spec.zoneId} comes from, as runSource.` };
    const devices: IrrigationDevice[] = [], throws: { readonly index: number; readonly t: Throw }[] = [], reached = new Set<string>();
    let allThrown = true, heads = 0;
    const claim = (id: string): string | null => (used.has(id) ? `${id} is in two zones or named twice. A head cannot also be a valve or supply.` : (used.add(id), null));
    const feedOf = (starts: readonly string[]): Pick<IrrigationDevice, "feed" | "valveIds"> => {
      const { met, nodes, ports } = follow(elements, starts, valves);
      for (const n of nodes) reached.add(n);
      // A valve met only at its way in shuts off nothing here: this is on its supply side.
      const shuts = new Set([...ports].filter((n) => direction(elements, n) !== "in").map((n) => n.split("#")[0] ?? n));
      const others = [...shuts].filter((id) => id !== spec.valveId && id !== supplyId).sort();
      if (starts.length === 0 || (met.size === 0 && nodes.size === starts.length && !starts.some((s) => pipeRun(elements[s])))) return { feed: "loose", valveIds: [] };
      if (supplyId !== null && met.has(supplyId)) return { feed: "no_valve", valveIds: others };
      if (others.length > 0) return { feed: "other_valve", valveIds: others };
      if (met.size > 0 && shuts.size === 0) return { feed: "no_valve", valveIds: [] };
      if (!spec.valveId) return { feed: "not_checked", valveIds: [] };
      return { feed: shuts.has(spec.valveId) ? "connected" : "not_reached", valveIds: [] };
    };

    for (const h of spec.heads ?? []) for (const id of h.ids) {
      const p = part(elements, id), level = p ? elements[p.levelId] : undefined, twice = claim(id);
      if (!p || level?.kind !== "level") return { refused: `${id} isn't a placed part in this model.` };
      if (twice) return { refused: twice };
      const unknown: IrrigationUnknown[] = [...(h.flowLPerMin === undefined ? ["flow" as const] : []), ...(h.radiusMm === undefined ? ["radius" as const] : []), ...(h.arcDeg === undefined ? ["arc" as const] : []), ...(h.minPressureKPa === undefined ? ["pressure" as const] : [])];
      heads++;
      if (h.radiusMm !== undefined && h.arcDeg !== undefined) throws.push({ index: devices.length, t: { at: p.position, z: level.elevationMm + p.offsetMm + THROW_HEIGHT_MM, radiusMm: h.radiusMm, arcDeg: h.arcDeg, facingDeg: p.rotationDeg } });
      else allThrown = false;
      devices.push({ id, kind: "head", ...feedOf(pipePorts(elements, p)), flowLPerMin: h.flowLPerMin ?? null, unknown, blockedM2: null, minPressureKPa: h.minPressureKPa ?? null, source: h.source });
    }
    for (const d of spec.drip ?? []) for (const id of d.ids) {
      const run = elements[id], twice = claim(id);
      if (!pipeRun(run)) return { refused: `${id} isn't a pipe run in this model. Name the drip line's own runs.` };
      if (twice) return { refused: twice };
      const known = d.emitterLPerHour !== undefined && d.emitterSpacingMm !== undefined;
      const unknown: IrrigationUnknown[] = [...(d.emitterLPerHour === undefined ? ["emitter_flow" as const] : []), ...(d.emitterSpacingMm === undefined ? ["emitter_spacing" as const] : []), ...(d.minPressureKPa === undefined ? ["pressure" as const] : [])];
      const flow = known ? ((segmentAxisLengthMm(run) / (d.emitterSpacingMm ?? 1)) * (d.emitterLPerHour ?? 0)) / 60 : null;
      devices.push({ id, kind: "drip", ...feedOf([id]), flowLPerMin: flow, unknown, blockedM2: null, minPressureKPa: d.minPressureKPa ?? null, source: d.source });
    }
    if (devices.length === 0) return { refused: `Name the heads or drip lines of ${spec.zoneId}.` };

    const areaM2 = Math.abs(signedPolygonArea(outline)) / 1e6;
    let thrown: IrrigationThrow | null = null;
    if (throws.length > 0) {
      const xs = [...outline.map((p) => p.x), ...throws.flatMap(({ t }) => [t.at.x - t.radiusMm, t.at.x + t.radiusMm])], ys = [...outline.map((p) => p.y), ...throws.flatMap(({ t }) => [t.at.y - t.radiusMm, t.at.y + t.radiusMm])];
      const x0 = Math.min(...xs), y0 = Math.min(...ys), nx = Math.ceil((Math.max(...xs) - x0) / spacingMm), ny = Math.ceil((Math.max(...ys) - y0) / spacingMm);
      looks += nx * ny * throws.length;
      if (looks > MOST_LOOKS) return { refused: "The zones are too large for this spacing. Give a larger spacing, or fewer zones at a time." };
      const cell = (spacingMm * spacingMm) / 1e6, hidden = new Map<number, number>();
      let inside = 0, covered = 0, connected = 0, overlap = 0, outside = 0;
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
        const p = { x: x0 + (i + 0.5) * spacingMm, y: y0 + (j + 0.5) * spacingMm }, within = pointInOutline(p, outline);
        let count = 0, fromValve = false;
        for (const { index, t } of throws) {
          if (!inThrow(t, p)) continue;
          if (shade.rayTransmittance(t.at.x, t.at.y, t.z, p.x, p.y, t.z) > 0.01) {
            count++;
            if (devices[index]?.feed === "connected") fromValve = true;
          } else hidden.set(index, (hidden.get(index) ?? 0) + cell);
        }
        if (within) {
          inside++;
          if (count > 0) covered++;
          if (fromValve) connected++;
          if (count > 1) overlap++;
        } else if (count > 0) outside += cell;
      }
      if (inside === 0) return { refused: "No grid point falls inside " + spec.zoneId + ". Use a smaller spacing." };
      // Shares of the zone's own area, so a coarse grid doesn't change its size.
      const share = (n: number): number => (n / inside) * areaM2;
      thrown = { valveConnectedM2: spec.valveId && allThrown ? share(connected) : null, coveredM2: share(covered), uncoveredM2: areaM2 - share(covered), overlapM2: share(overlap), outsideM2: outside, complete: allThrown };
      for (const { index } of throws) { const d = devices[index]; if (d) devices[index] = { ...d, blockedM2: hidden.get(index) ?? 0 }; }
    }

    let supply: IrrigationZone["supply"] = "not_checked";
    if (spec.valveId && supplyId) {
      const valve = part(elements, spec.valveId);
      const ways = valve ? pipePorts(elements, valve).filter((n) => direction(elements, n) !== "out").map((n) => follow(elements, [n], valves)) : [];
      supply = ways.some(({ ports }) => [...ports].some((n) => n.split("#")[0] === supplyId && direction(elements, n) !== "in")) ? "connected" : ways.some(({ met }) => [...met].some((id) => id !== spec.valveId && id !== supplyId)) ? "behind_valve" : "not_reached";
    }

    for (const n of [...reached].sort()) {
      const run = elements[n];
      if (!pipeRun(run)) continue;
      for (const o of obstacles) {
        const apartMm = apart(run.start, run.end, o.outline);
        if (apartMm < o.distanceMm || apartMm === 0) tooClose.push({ runId: run.id, zoneId: el.id, obstacleId: o.id, apartMm, neededMm: o.distanceMm, crosses: apartMm === 0, source: o.source });
      }
    }

    const demand = devices.every((d) => d.flowLPerMin !== null) ? devices.reduce((s, d) => s + (d.flowLPerMin ?? 0), 0) : null, minutes = spec.runMinutes ?? null;
    const from: number | null = clock;
    clock = from === null || minutes === null ? null : from + minutes;
    zones.push({
      zoneId: el.id, name: el.name, areaM2, valveId: spec.valveId ?? null, supply, devices, demandLPerMin: demand, throw: heads > 0 ? thrown : null, runMinutes: minutes,
      litresPerRun: demand !== null && minutes !== null ? demand * minutes : null,
      overSupply: demand !== null && input.supply?.flowLPerMin !== undefined ? demand > input.supply.flowLPerMin + 1e-9 : null,
      run: from !== null && clock !== null ? { fromMin: from, toMin: clock } : null,
    });
  }
  const { stations, windowMinutes } = input.controller ?? {};
  return {
    zones, cycleMinutes: clock, overWindow: clock !== null && windowMinutes !== undefined ? clock > windowMinutes + 1e-9 : null,
    stationsShort: stations === undefined ? null : Math.max(0, zones.length - stations), tooClose, spacingMm, notVerified: IRRIGATION_NOT_VERIFIED,
  };
}

/** What the pipes are followed through, and what stands in the way of the throw. */
const READS = ["run_segment", "run_fitting", "mep_system", "part", "part_type", "zone", "level", "wall", "slab", "column", "beam", "roof", "stair", "railing", "opening"];

export const CIVIL_IRRIGATION_PLAN_READ: PackReadDef = {
  id: "civil.irrigation_plan",
  label: "Which heads and drip lines each irrigation valve feeds, what each zone asks for, where the stated throw lands and when the controller runs it",
  run(model, input, scope) {
    const parsed = planInput.safeParse(input);
    if (!parsed.success) { const [issue] = parsed.error.issues; return { refused: `${issue?.path.join(".") ?? "zones"}: ${issue?.message ?? "not understood"}` }; }
    // A wall or pipe the script didn't read would look like none.
    if (!scope || !READS.every((kind) => scope.holdsAll(kind))) return { refused: "This follows every pipe and looks past every wall. Set reads: { all: true }." };
    return irrigationPlan(model, parsed.data);
  },
};
