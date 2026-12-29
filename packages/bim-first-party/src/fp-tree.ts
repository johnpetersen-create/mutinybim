import { demandGpm } from "./fp-water";

// Hazen-Williams with length in ft, listed bore in inches and flow in gpm.
function lossPsi(q: number, length: number, bore: number, c: number) {
  const positive = (v: number) => {
    if (!Number.isFinite(v) || v < 2 ** -1022) throw Error("Abnormal hydraulic intermediate");
    return v;
  };
  const numerator = positive(4.52 * positive(positive(q) ** 1.852));
  const denominator = positive(positive(positive(c) ** 1.852) * positive(positive(bore) ** 4.8704));
  return positive(positive(numerator / denominator) * positive(length));
}

export interface Terminal { id: string; k: number; min: number }
export interface Pipe { id: string; lengthFt: number; insideIn: number; c: number; riseFt: number }
export interface Minor { id:string; kind:"valve" | "transition"; k:number; referenceIn:number }
export interface TeePath {
  id: string;
  markerId: string;
  role: "main" | "branch";
  k: number;
  source: string;
}
export interface Edge extends Pipe { minor?: Minor[]; tee?: TeePath; fromMm?: number; toMm?: number; parent: number; children: number[]; head?: Terminal }

// All solver and audit arrays share the edge index.
export function wetSection<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw Error("Missing wet section " + index);
  return value;
}

function pressureLoss(q: number, f: { k: number; referenceIn: number }) {
    // Refuse gradual underflow in intermediate factors, not only the returned psi.
    const normal = (v: number) => {
      if (!Number.isFinite(v) || v < 2 ** -1022) throw Error("Invalid minor loss");
      return v;
    };
    if (!Number.isFinite(f.k) || f.k < 0 || !Number.isFinite(f.referenceIn) || f.referenceIn <= 0)
      throw Error("Invalid minor loss");
    const velocity = normal(normal(0.4085 * q) / normal(f.referenceIn ** 2));
    const psi = f.k === 0 ? 0 : normal(normal(normal(0.433 * f.k) * normal(velocity ** 2)) / (2 * 32.174));
    return psi;
}

function losses(e: Edge, q: number) {
  const frictionPsi = lossPsi(q, e.lengthFt, e.insideIn, e.c);
  const staticPsi = 0.433 * e.riseFt;
  const tee = e.tee;
  const teeLoss = tee && { ...tee, referenceIn:e.insideIn, psi:pressureLoss(q,{ k:tee.k, referenceIn:e.insideIn }) };
  const fittings = e.minor?.map(f => ({ ...f, psi:pressureLoss(q,f) }));
  const minorPsi = (fittings ?? []).reduce((sum,f) => sum + f.psi,teeLoss?.psi ?? 0);
  return { frictionPsi, staticPsi, ...(teeLoss ? { teeLoss } : {}), ...(fittings ? { fittings } : {}),
    ...(teeLoss || fittings ? { minorPsi } : {}) };
}

// Linearize inlet pressure as a + bQ, combine parallel children by conductance,
// then distribute flows at equal pressure. Parent precedes children.
export function solveWet(edges: Edge[]) {
  const state = edges.map(() => ({ a: 0, b: 0, floor: 0, q: 0, downstreamA: 0, downstreamB: 0, allocation: 0, inlet: 0, outlet: 0 }));
  for (let step = 0; step < 64; step++) {
    for (let i = edges.length - 1; i >= 0; i--) {
      const e = wetSection(edges, i), x = wetSection(state, i);
      let a = 0, b = 0, floor = -Infinity;
      if (e.head) {
        const { k, min } = e.head;
        if (!step) x.q = demandGpm(k, min);
        b = 2 * x.q / k ** 2;
        a = -((x.q / k) ** 2);
        floor = a + b * demandGpm(k, min);
      } else {
        let conductance = 0, offset = 0;
        x.q = 0;
        for (const j of e.children) {
          const y = wetSection(state, j);
          conductance += 1 / y.b;
          offset += y.a / y.b;
          floor = Math.max(floor, y.floor);
          x.q += y.q;
        }
        b = 1 / conductance;
        a = offset * b;
      }
      const { frictionPsi, staticPsi, minorPsi = 0 } = losses(e, x.q);
      const slope = (1.852 * frictionPsi + 2 * minorPsi) / x.q;
      x.downstreamA = a;
      x.downstreamB = b;
      x.b = b + slope;
      x.a = a + frictionPsi + minorPsi + staticPsi - slope * x.q;
      x.floor = x.a + x.b * ((floor - a) / b);
    }
    let residual = 0;
    // Absolute psi/gpm tolerances alone do not prove tiny positive demands.
    let relativeResidual = 0;
    let governingRelative = Infinity;
    const rows = edges.map((e,i) => {
      const x = wetSection(state, i);
      // Use the tangent for flow allocation, exact losses for reported pressures.
      const parent = i === 0 ? null : wetSection(state, e.parent);
      x.inlet = parent ? parent.outlet : x.floor;
      x.q = ((parent ? parent.allocation : x.floor) - x.a) / x.b;
      x.allocation = x.downstreamA + x.downstreamB * x.q;
      if (!Number.isFinite(x.q) || x.q <= 0) throw Error("Nonphysical branch flow");
      const detail = losses(e, x.q);
      x.outlet = x.inlet - detail.frictionPsi - (detail.minorPsi ?? 0) - detail.staticPsi;
      if (e.head) {
        const rated = (x.q / e.head.k) ** 2;
        const headError = Math.abs(x.outlet - rated);
        const deficit = Math.max(0, e.head.min - x.outlet);
        governingRelative = Math.min(governingRelative, Math.abs(x.outlet - e.head.min) / e.head.min);
        residual = Math.max(residual, headError, deficit);
        relativeResidual = Math.max(relativeResidual,
          headError / Math.max(Math.abs(x.outlet), rated), deficit / e.head.min);
      }
      return { runId: e.id, fromMm: e.fromMm ?? 0, toMm: e.toMm ?? e.lengthFt * 304.8, headId: e.head?.id ?? null, flowGpm: x.q,
        inletPsi: x.inlet, outletPsi: x.outlet, ...detail };
    });
    edges.forEach((e,i) => {
      if (!e.head) {
        const total = e.children.reduce((s,j) => s + wetSection(state, j).q, 0);
        const flow = wetSection(state, i).q;
        const error = Math.abs(flow - total);
        residual = Math.max(residual, error);
        relativeResidual = Math.max(relativeResidual, error / Math.max(flow, total));
      }
    });
    if (residual < 1e-9 && relativeResidual < 1e-9 && governingRelative < 1e-9 && rows.every(r => r.inletPsi > 0 && r.outletPsi > 0)) {
      const root = wetSection(state, 0);
      return { entryPsi: root.inlet, totalGpm: root.q, rows };
    }
  }
  throw Error("Wet tree did not converge at positive pressures");
}
