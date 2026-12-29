// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, segmentAxisLengthMm, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { measure } from "@permitzip/bim-units";
import { z } from "zod";
import { balanceAirRing, DRY_AIR_R, type AirSpan } from "./air-ring-balance";

const id = z.string().trim().min(1).max(200);
const end = z.enum(["start", "end"]);
const station = { segment: id, end };
const quantity = (kind: "temperature" | "length" | "pressure" | "flow_air", min: number, max: number) =>
  z.strictObject({ kind: z.literal(kind), value: z.number().min(min).max(max) });
// Input envelope for a dry-air screening calculation, not product or code limits.
const temperature = quantity("temperature", 240, 360);
const atmosphere = quantity("pressure", 50_000, 125_000);
const standardFlow = quantity("flow_air", 0, 100).refine(
  q => q.value === 0 || q.value >= 1e-9, "Enter zero for an idle outlet or at least 1e-9 m³/s.",
);
const inputSchema = z.strictObject({
  system: id,
  source: z.strictObject({ ...station, pressure: quantity("pressure", 1, 2_000_000), reference: z.enum(["absolute", "gauge"]) }),
  atmosphericPressure: atmosphere,
  temperature,
  standardTemperature: temperature,
  standardPressure: atmosphere,
  loads: z.array(z.strictObject({ ...station, standardFlow,
    minimumGauge: quantity("pressure", 0, 2_000_000).optional() })).min(1).max(512),
  pipes: z.array(z.strictObject({ segment: id, bore: quantity("length", 0.001, 2),
    roughness: quantity("length", 0, 0.02), localK: z.array(z.number().min(0).max(1e5)).min(1).max(512) })).min(1).max(512),
});

type Input = z.infer<typeof inputSchema>;
const key = (port: Input["source"] | Input["loads"][number]) => JSON.stringify([port.segment, port.end]);

/** Use reciprocal native links, never coincidence in plan. Fittings are junctions, not extra pipe length. */
function network(model: ModelState, spec: Input) {
  const { elements } = model;
  const system = elements[spec.system];
  if (system?.kind !== "mep_system" || system.domain !== "pipe" || system.systemKind !== "compressed_air")
    return { refused: "Choose a routed compressed_air pipe system." };
  const segments = elementsOfKind(elements, "run_segment").filter(s => s.systemId === system.id);
  const data = new Map(spec.pipes.map(pipe => [pipe.segment, pipe]));
  if (data.size !== spec.pipes.length || data.size !== segments.length || segments.some(s => !data.has(s.id)))
    return { refused: "Supply bore, roughness and local K for every segment of the chosen system exactly once." };
  const spans: AirSpan[] = [];
  const endpoints = new Map<string, string>();
  const terminals = new Set<string>();
  const endpoint = (segment: RunSegment, side: "start" | "end"): string | undefined => {
    const link = segment.links[side];
    const ref = JSON.stringify([segment.id, side]);
    const peer = link && elements[link.elementId];
    if (!link || peer?.kind === "part" || peer?.kind === "load_point") {
      terminals.add(ref);
      return ref;
    }
    if (peer?.kind === "run_segment" && peer.systemId === system.id && (link.port === "start" || link.port === "end")) {
      const reverse = peer.links[link.port];
      if (reverse?.elementId !== segment.id || reverse.port !== side) return;
      return JSON.stringify([ref, JSON.stringify([peer.id, link.port])].sort());
    }
    if (peer?.kind !== "run_fitting" || peer.systemId !== system.id || peer.fittingType === "offset") return;
    const back = peer.ports.find(p => p.id === link.port)?.link;
    if (back?.elementId !== segment.id || back.port !== side) return;
    if (peer.host) {
      const trunk = elements[peer.host.segmentId];
      if (trunk?.kind !== "run_segment" || trunk.systemId !== system.id || !trunk.branches.includes(peer.id)) return;
    }
    if (peer.ports.some(p => !p.link || !data.has(p.link.elementId))) return;
    return peer.id;
  };
  for (const seg of segments) {
    const pipe = data.get(seg.id);
    if (!pipe || seg.flex || seg.size.shape !== "pipe") return { refused: `Choose rigid pipe for ${seg.id}.` };
    if (pipe.roughness.value > 0.05 * pipe.bore.value) return { refused: `Relative roughness exceeds 0.05 on ${seg.id}.` };
    const first = endpoint(seg, "start"), last = endpoint(seg, "end");
    if (!first || !last) return { refused: `Check the links on ${seg.id}. Use directly joined segments, elbows, tees or terminal ends.` };
    endpoints.set(JSON.stringify([seg.id, "start"]), first);
    endpoints.set(JSON.stringify([seg.id, "end"]), last);
    const cuts = [{ node: first, mm: 0 }];
    for (const branch of seg.branches) {
      const fitting = elements[branch];
      if (fitting?.kind !== "run_fitting" || fitting.host?.segmentId !== seg.id || fitting.systemId !== system.id)
        return { refused: `Check hosted fitting ${branch} on ${seg.id}.` };
      if (fitting.fittingType === "accessory") continue; // the entered K includes inline losses
      if (!["tee", "wye", "tap"].includes(fitting.fittingType) ||
          !fitting.ports.length || fitting.ports.some(p => !p.link || !data.has(p.link.elementId)))
        return { refused: `Connect the branches of ${branch} to pipe, or remove the unused fitting.` };
      cuts.push({ node: branch, mm: fitting.host.s });
    }
    cuts.sort((a, b) => a.mm - b.mm);
    cuts.push({ node: last, mm: segmentAxisLengthMm(seg) });
    if (pipe.localK.length !== cuts.length - 1)
      return { refused: `Give ${cuts.length - 1} local K values for ${seg.id}, one per span from start to end, split at each branch.` };
    for (const [index, localK] of pipe.localK.entries()) {
      const a = cuts[index], b = cuts[index + 1];
      if (!a || !b || b.mm <= a.mm || a.node === b.node) return { refused: `Check the tap stations and length on ${seg.id}.` };
      spans.push({ segment: seg.id, index, from: a.node, to: b.node, length: (b.mm - a.mm) / 1000,
        bore: pipe.bore.value, roughness: pipe.roughness.value, localK });
    }
  }
  const source = endpoints.get(key(spec.source));
  if (!source) return { refused: "Choose a source at a segment end on this system." };
  terminals.delete(source);
  const demand = new Map<string, number>();
  const density = spec.standardPressure.value / (DRY_AIR_R * spec.standardTemperature.value);
  for (const load of spec.loads) {
    const node = endpoints.get(key(load));
    if (!node || node === source) return { refused: `Locate the load on ${load.segment} at an end distinct from the source.` };
    terminals.delete(node);
    demand.set(node, (demand.get(node) ?? 0) + density * load.standardFlow.value);
  }
  if (terminals.size) return { refused: `Account for every open or equipment end, including ${[...terminals][0]}. Supply a load (zero for idle), source or cap.` };
  return { source, demand, density, endpoints, spans };
}

const pa = (v: number) => measure("pressure", v, "Pa");

export function compressedAirLoop(model: ModelState, input: unknown, scope?: PackReadScope) {
  const kinds = ["mep_system", "run_segment", "run_fitting", "part", "load_point"];
  if (scope && !kinds.every(k => scope.holdsAll(k))) return { refused: `Read the whole system. Include ${kinds.join(", ")} in reads.kinds.` };
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: `Check ${issue?.path.join(".") || "the compressed air inputs"} in SI. ${issue?.message}` };
  }
  const spec = parsed.data;
  const atmospherePa = spec.atmosphericPressure.value;
  const sourcePa = spec.source.pressure.value + (spec.source.reference === "gauge" ? atmospherePa : 0);
  if (sourcePa <= atmospherePa || sourcePa > 2_000_000) return { refused: "Use a source above atmospheric pressure and at most 2 MPa absolute." };
  const graph = network(model, spec);
  if ("refused" in graph) return graph;
  const { source, demand, density, endpoints, spans } = graph;
  const result = balanceAirRing(spans, source, demand, sourcePa, spec.temperature.value);
  if ("refused" in result) return result;
  const minimum = [...result.pressures.values()].reduce((least, p) => Math.min(least, p), sourcePa);
  if (minimum <= atmospherePa) return { refused: "Pressure reaches ambient. The requested fixed loads cannot be supported." };
  const outlets = spec.loads.map(load => {
    const p = result.pressures.get(endpoints.get(key(load)) ?? "") ?? NaN;
    return { ...load, absolute: pa(p), gauge: pa(p - atmospherePa), drop: pa(sourcePa - p),
      ...(load.minimumGauge ? { margin: pa(p - atmospherePa - load.minimumGauge.value) } : {}) };
  });
  const rows = result.rows.map((row, i) => {
    const span = spans[i];
    if (!span) throw new Error("Missing pipe span.");
    return { segment: span.segment, index: span.index, length: measure("length", span.length, "m"),
      bore: measure("length", span.bore, "m"), localK: span.localK, standardFlow: measure("flow_air", row.mass / density, "m3/s"),
      startAbsolute: pa(row.start), endAbsolute: pa(row.end), drop: pa(Math.abs(row.start - row.end)),
      peakVelocity: measure("velocity", row.velocity, "m/s"), mach: row.mach, reynolds: row.reynolds, friction: row.friction };
  });
  return {
    system: spec.system, sourceAbsolute: pa(sourcePa), minimumGauge: pa(minimum - atmospherePa), maximumDrop: pa(sourcePa - minimum),
    totalStandardFlow: measure("flow_air", result.total / density, "m3/s"), massFlow: measure("mass_flow", result.total, "kg/s"),
    outlets, spans: rows,
    warnings: rows.filter(r => r.reynolds >= 2300 && r.reynolds < 4000).map(r => `${r.segment} span ${r.index}: uncertain transition friction.`),
    basis: [
      "Concurrent dry ideal air, isothermal Darcy-Weisbach pressure-squared balance. Friction uses 64/Re and Colebrook, interpolated from Re 2300 to 4000.",
      "Modeled centerline lengths. Enter each fitting, inline device and branch loss once in span K. Positive flow follows the segment from start to end.",
      "Screening only. No elevation head, acceleration, leaks, transients, compressor or receiver sizing, regulator behavior, moisture or code checks.",
    ],
  };
}
