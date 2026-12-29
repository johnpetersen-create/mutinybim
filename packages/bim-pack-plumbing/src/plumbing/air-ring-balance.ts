// SPDX-License-Identifier: Apache-2.0
import { frictionFactor } from "@permitzip/bim-kernel";

/** All inputs are coherent SI. A span ends at a fitting, terminal or hosted tee. */
export interface AirSpan {
  segment: string;
  index: number;
  from: string;
  to: string;
  length: number;
  bore: number;
  roughness: number;
  localK: number;
}

export const DRY_AIR_R = 287.05; // J/(kg K), dry ideal air.
const gamma = 1.4;
// Sutherland's law for air (COMSOL CFD Module User's Guide, Sutherland's Law, Table 5-2).
const viscosity = (kelvin: number) => 1.716e-5 * (kelvin / 273) ** 1.5 * (273 + 111) / (kelvin + 111);

/**
 * Integrate Darcy–Weisbach at constant temperature, density = P/(RT), neglecting
 * acceleration and static head. With mass flux G, signed P1² − P2² =
 * (f L/D + sum K) G |G| RT. Friction is Darcy, not Fanning. Colebrook (1939),
 * doi:10.1680/ijoti.1939.13150. Bridge the uncertain transition continuously
 * so a discontinuous friction factor cannot create a false loop residual.
 */
function resistance(span: AirSpan, temperature: number) {
  const area = Math.PI * span.bore ** 2 / 4;
  const relative = span.roughness / span.bore;
  const mu = viscosity(temperature);
  return (mass: number) => {
    const flux = mass / area;
    const reynolds = Math.abs(flux) * span.bore / mu;
    const f = reynolds >= 2300 && reynolds < 4000
      ? 64 / 2300 + (frictionFactor(4000, relative) - 64 / 2300) * (reynolds - 2300) / 1700
      : frictionFactor(reynolds, relative);
    const loss = (f * span.length / span.bore + span.localK) * flux * Math.abs(flux) * DRY_AIR_R * temperature;
    return { loss, flux, reynolds, friction: f };
  };
}

/** One independent cycle. The tree fixes every flow up to a single signed circulation. */
export function balanceAirRing(spans: readonly AirSpan[], source: string, demand: ReadonlyMap<string, number>, pressure: number, temperature: number) {
  const edges = spans.map(span => ({ ...span, at: resistance(span, temperature), base: 0, cycle: 0 }));
  type Edge = typeof edges[number];
  const adjacent = new Map<string, Edge[]>();
  for (const edge of edges) {
    for (const node of [edge.from, edge.to]) {
      const list = adjacent.get(node) ?? [];
      list.push(edge);
      adjacent.set(node, list);
    }
  }
  const order = [source];
  const parent = new Map<string, Edge>();
  for (const node of order) {
    for (const edge of adjacent.get(node) ?? []) {
      const next = edge.from === node ? edge.to : edge.from;
      if (next !== source && !parent.has(next)) {
        order.push(next);
        parent.set(next, edge);
      }
    }
  }
  const tree = new Set(parent.values());
  const [chord, extra] = edges.filter(edge => !tree.has(edge));
  if (!chord || extra || adjacent.size !== order.length || !adjacent.has(source) || [...demand.keys()].some(n => !adjacent.has(n)))
    return { refused: "Choose one connected ring with its branches. Disconnected pipe, open rings and multiple loops cannot be balanced here." };
  const loads = new Map(demand);
  const cycle = new Map([[chord.from, 1], [chord.to, -1]]);
  chord.cycle = 1;
  for (const node of [...order].reverse()) {
    const edge = parent.get(node);
    if (!edge) continue;
    const upstream = edge.from === node ? edge.to : edge.from;
    const sign = edge.to === node ? 1 : -1;
    edge.base = sign * (loads.get(node) ?? 0);
    edge.cycle = sign * (cycle.get(node) ?? 0);
    loads.set(upstream, (loads.get(upstream) ?? 0) + sign * edge.base);
    cycle.set(upstream, (cycle.get(upstream) ?? 0) + sign * edge.cycle);
  }
  const total = loads.get(source) ?? 0;
  const residual = (x: number) => edges.reduce((sum, edge) =>
    edge.cycle ? sum + edge.cycle * edge.at(edge.base + x * edge.cycle).loss : sum, 0);
  // With one source and passive losses no edge can carry more than the total load.
  let lo = -total, hi = total;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (residual(mid) < 0) lo = mid;
    else hi = mid;
  }
  const x = (lo + hi) / 2;
  const closure = residual(x);
  if (!Number.isFinite(closure) || Math.abs(closure) > 1e-10 * pressure ** 2)
    return { refused: "The pressure balance did not close. Check the bore, flow and loss data." };
  const flow = (edge: Edge) => {
    const value = edge.base + edge.cycle * x;
    return Math.abs(value) < total * 1e-13 ? 0 : value;
  };
  const pressures = new Map([[source, pressure]]);
  for (const node of order) {
    const edge = parent.get(node);
    if (!edge) continue;
    const upstream = edge.from === node ? edge.to : edge.from;
    const inlet = pressures.get(upstream) ?? NaN;
    const loss = edge.at(flow(edge)).loss;
    const p = Math.sqrt(inlet ** 2 - (edge.to === node ? loss : -loss));
    if (!Number.isFinite(p) || p < pressure * 0.8)
      return { refused: "The indicated drop exceeds 20% of the source absolute pressure. Use a compressible network analysis." };
    pressures.set(node, p);
  }
  const rows = edges.map(edge => {
    const mass = flow(edge);
    const { flux, reynolds, friction } = edge.at(mass);
    const start = pressures.get(edge.from) ?? NaN;
    const end = pressures.get(edge.to) ?? NaN;
    const velocity = Math.abs(flux) * DRY_AIR_R * temperature / Math.min(start, end);
    return { mass, start, end, reynolds, friction, velocity, mach: velocity / Math.sqrt(gamma * DRY_AIR_R * temperature) };
  });
  if (rows.some(row => !Number.isFinite(row.mach) || row.mach > 0.1))
    return { refused: "A span exceeds Mach 0.1. This low-speed estimate omits gas acceleration." };
  return { total, rows, pressures, closure };
}
