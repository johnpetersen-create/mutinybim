import { PUMPED_SEGMENT_KEY } from "../../connections/regimes/from-model";
import { livePartType, paramValue, type PartConnector, type PartTypeDefinition } from "../../parts";
import type { BimElement, PartInstance } from "../../types";
import { connectorRoleOf } from "../derive";
import { RUN_POINT_UNITS_PER_MM, unit3 } from "../geometry";
import type { RunFitting, RunPoint, RunSegment } from "../types";
import { MAX_PITCH_IN_PER_FT } from "./design";
import type { FlowTurn } from "./families";

/**
 * The gravity regime of a pipe run, shared by every trade that drains or
 * pitches pipe (building waste, storm, civil laterals, fire protection
 * drains, condensate, process): which way flow turns at a fitting, a
 * segment's slope, and its nominal size in inches.
 *
 * Gravity decides direction: water only runs down a vertical pipe, and
 * along a sloped one towards its low end. So a turn whose vertical leg goes
 * down from the fitting takes flow horizontal to vertical; one whose
 * vertical leg rises takes it vertical to horizontal. A leg at 45° or
 * steeper counts as vertical.
 */

const IN = 25.4;

export const TURN_PHRASE: Readonly<Record<FlowTurn, string>> = { hv: "horizontal to vertical", vh: "vertical to horizontal", hh: "horizontal to horizontal" };

export function isVerticalLeg(d: RunPoint): boolean {
  return Math.abs(unit3(d).z) >= Math.SQRT1_2 - 1e-3;
}

/** Which way flow turns at an elbow whose legs leave it along `da` and `db`. */
export function turnOrientation(da: RunPoint, db: RunPoint): FlowTurn {
  const va = isVerticalLeg(da);
  const vb = isVerticalLeg(db);
  if (!va && !vb) return "hh";
  if (va && vb) return "hv";
  const v = va ? da : db;
  return v.z < 0 ? "hv" : "vh";
}

/** Which way flow turns where a branch leaving along `branchDir` joins a run along `hostAxis`. */
export function branchOrientation(hostAxis: RunPoint, branchDir: RunPoint): FlowTurn {
  if (isVerticalLeg(branchDir)) return "vh";
  return isVerticalLeg(hostAxis) ? "hv" : "hh";
}

/** Slope of a segment's plan run, in inches per foot (0 for vertical or level). */
export function slopeInPerFt(seg: Pick<RunSegment, "start" | "end">): number {
  const plan = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
  if (plan < 0.01) return 0;
  return (Math.abs(seg.end.z - seg.start.z) / plan) * 12;
}

/** A specified grade (in/ft) or the two endpoints of a drawn run. */
export type SlopeInput = number | Pick<RunSegment, "start" | "end">;

/**
 * A typed grade has no coordinate rounding allowance. For a drawing compare
 * the required fall over the actual plan length with the stored elevations.
 * A nominal fall rounded once can lose half a coordinate unit. Two endpoints
 * rounded separately can lose up to a whole unit, but that is also consistent
 * with a flatter run. Flag that interval for review and keep the lower column.
 */
export function slopeAssessment(slope: SlopeInput, needInPerFt: number): "meets" | "rounded" | "ambiguous" | "below" {
  if (!Number.isFinite(needInPerFt)) return "below";
  if (typeof slope === "number") return Number.isFinite(slope) && slope >= needInPerFt ? "meets" : "below";
  const { start, end } = slope;
  const plan = Math.hypot(end.x - start.x, end.y - start.y);
  if (!Number.isFinite(plan) || plan < 0.01) return "below";
  const need = (plan * needInPerFt) / 12;
  const fall = Math.abs(end.z - start.z);
  if (!Number.isFinite(fall)) return "below";
  if (fall >= need) return "meets";
  if (fall === 0) return "below";

  // Only elevations on the storage grid carry evidence of rounding. Subtract
  // in whole storage units to avoid cancellation at a large level offset.
  const units = RUN_POINT_UNITS_PER_MM;
  const z0 = Math.round(start.z * units);
  const z1 = Math.round(end.z * units);
  if (!Number.isSafeInteger(z0) || !Number.isSafeInteger(z1)) return "below";
  if (z0 / units !== start.z || z1 / units !== end.z) {
    // Computed endpoints can lose low bits when subtracting two nearby
    // elevations. Allow only their arithmetic error, never a grid allowance.
    const roundoff = Number.EPSILON * Math.max(Math.abs(start.z), Math.abs(end.z), need);
    return roundoff < 0.5 / units && need - fall <= roundoff ? "meets" : "below";
  }
  const shortfall = need * units - Math.abs(z1 - z0);
  const arithmetic = Number.EPSILON * Math.max(1, need * units) * 4;
  if (shortfall <= 0.5 + arithmetic) return "rounded";
  return shortfall <= 1 + arithmetic ? "ambiguous" : "below";
}

/** Only supported nominal rounding may qualify a drawn pipe for a higher grade. */
export function slopeMeets(slope: SlopeInput, needInPerFt: number): boolean {
  const evidence = slopeAssessment(slope, needInPerFt);
  return evidence === "meets" || evidence === "rounded";
}

/** The steepest qualifying column of an ascending in/ft table, or -1. */
export function slopeColumn(columns: readonly number[], slope: SlopeInput): number {
  let at = -1;
  columns.forEach((c, i) => {
    if (slopeMeets(slope, c)) at = i;
  });
  return at;
}

/** A level-ish (not vertical) run, pitched no more than the pitch limit. */
export function isPitchedOrLevel(seg: Pick<RunSegment, "start" | "end">): boolean {
  const plan = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
  return plan > 0.01 && Math.abs(seg.end.z - seg.start.z) <= (plan * MAX_PITCH_IN_PER_FT) / 12 + 0.01;
}

export function nominalInOf(size: RunSegment["size"]): number {
  return size.shape === "pipe" ? Math.round((size.nominalMm / IN) * 1000) / 1000 : 0;
}

type Elements = Readonly<Record<string, BimElement>>;

const PUMP_ROLE_VALUE_RE = /\b(pump|ejector|lift_station|grinder)\b|_pump\b|^pump_/i;
const DISCHARGE_ID_RE = /(discharge|pumped|force_main|^out$|^outlet$)/i;
const DISCHARGE_LABEL_RE = /\b(discharge|pumped|force\s*main)\b/i;

/** True when a run segment is marked as lifted/pressurized (`flow.pumped: true`). */
export function isPumpedSegment(seg: Pick<RunSegment, "values">): boolean {
  return seg.values?.[PUMPED_SEGMENT_KEY] === true;
}

/** True when a part carries pump rating parameters or a pump role parameter value. */
function hasPumpRole(part: PartInstance, def: PartTypeDefinition): boolean {
  for (const key of Object.keys(part.values)) {
    if (key.startsWith("pump_")) return true;
    if (key.endsWith("_role") || key === "role") {
      const v = part.values[key];
      if (typeof v === "string" && PUMP_ROLE_VALUE_RE.test(v)) return true;
    }
  }
  for (const key of Object.keys(def.typeValues)) {
    if (key.startsWith("pump_")) return true;
    if (key.endsWith("_role") || key === "role") {
      const v = paramValue(def, part.values, key);
      if (typeof v === "string" && PUMP_ROLE_VALUE_RE.test(v)) return true;
    }
  }
  for (const p of [...def.typeParams, ...def.instanceParams]) {
    if (p.name.startsWith("pump_")) return true;
    if ((p.name.endsWith("_role") || p.name === "role") && typeof p.default === "string" && PUMP_ROLE_VALUE_RE.test(p.default)) return true;
  }
  return false;
}

function isDischargePort(conn: PartConnector): boolean {
  if (conn.flowDirection === "out") return true;
  if (conn.flowDirection === "in") return false;
  return DISCHARGE_ID_RE.test(conn.id) || DISCHARGE_LABEL_RE.test(conn.label);
}

/**
 * True when `(part, connectorId)` is a pressurized/lifted discharge port on a
 * gravity system:
 * - explicit or resolved `"source"` connector role, OR
 * - an outward/discharge port on a part with pump role or pump rating parameters, OR
 * - an upward-facing (`direction[2] > 0.7`) `"out"` connector (gravity cannot flow up).
 * Never returns true for an explicit `"in"` port (a gravity inlet into a basin).
 */
export function isPumpedDischargeConnector(elements: Elements, part: PartInstance, connectorId: string): boolean {
  const type = livePartType(elements, part);
  if (!type) return false;
  const def = type.definition;
  const conn = def.connectors.find((c) => c.id === connectorId);
  if (!conn || conn.flowDirection === "in") return false;
  if (conn.role === "source" || connectorRoleOf(elements, part, connectorId) === "source") return true;
  if (hasPumpRole(part, def) && isDischargePort(conn)) return true;
  if (conn.flowDirection === "out" && conn.direction[2] > 0.7) return true;
  return false;
}

/** Minimal endpoint shape shared by `route_run` and `connect_into` for lifted-run detection. */
export type PumpedEndpointRef =
  | { readonly kind: "part"; readonly partId: string; readonly connectorId: string }
  | { readonly kind: "run_end"; readonly elementId: string; readonly port: string }
  | { readonly kind: "run_branch"; readonly segmentId: string };

/** True when a route endpoint starts from a pumped discharge or continues an existing lifted run. */
export function isPumpedEndpoint(elements: Elements, ep: PumpedEndpointRef): boolean {
  switch (ep.kind) {
    case "part": {
      const el = elements[ep.partId];
      if (el?.kind === "run_fitting") return isPumpedRunElement(elements, el);
      return el?.kind === "part" && isPumpedDischargeConnector(elements, el, ep.connectorId);
    }
    case "run_end": {
      const el = elements[ep.elementId];
      if (el?.kind === "run_segment") return isPumpedSegment(el);
      if (el?.kind === "run_fitting") return isPumpedRunElement(elements, el);
      return false;
    }
    case "run_branch": {
      const host = elements[ep.segmentId];
      return host?.kind === "run_segment" && isPumpedSegment(host);
    }
  }
}

/** True when a segment is lifted (`flow.pumped: true`) or a fitting connects to at least one lifted segment. */
export function isPumpedRunElement(elements: Elements, el: RunSegment | RunFitting): boolean {
  if (el.kind === "run_segment") return isPumpedSegment(el);
  if (el.host) {
    const host = elements[el.host.segmentId];
    if (host?.kind === "run_segment" && isPumpedSegment(host)) return true;
  }
  for (const p of el.ports) {
    const linked = p.link ? elements[p.link.elementId] : undefined;
    if (linked?.kind === "run_segment" && isPumpedSegment(linked)) return true;
  }
  return false;
}
