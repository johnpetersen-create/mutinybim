import { pipeSegmentOf, type BimElement, type FieldPathInfo, type FieldScalar, type MepSystem } from "@permitzip/bim-kernel";
import { pipeSystemReportOf, type PipeSystemReport, type WaterReport, type WaterRunSummary } from "../routing/pipe/hydraulics";

/**
 * Field paths on a domestic water system (or any of its pipes): the numbers
 * the water pressure loss sheet works from, read from the pressure solve the
 * add-on already runs (`pipeSystemReportOf`), so the sheet never disagrees
 * with the hydraulics panel. Pressures in psi, velocity in ft/s.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Static head of water at about 60 °F, psi per foot of rise (0.433). */
export const WATER_PSI_PER_FT = 0.433;

export const WATER_FIELD_PATHS: readonly FieldPathInfo[] = [
  { path: "water.supply_psi", label: "Street (supply) pressure (psi)", on: "pipe", example: "60" },
  { path: "water.fixed_losses_psi", label: "Fixed and inline device losses: meter, backflow preventer, PRV, strainer (psi)", on: "pipe", example: "12" },
  { path: "water.device_losses_psi", label: "Modeled inline device pressure drops along critical path (psi)", on: "pipe", example: "9.8" },
  { path: "water.elevation_psi", label: "Static head from system root to the most remote fixture (psi)", on: "pipe", example: "8.7" },
  { path: "water.friction_psi", label: "Pipe and fitting friction to the most remote fixture (psi)", on: "pipe", example: "9.4" },
  { path: "water.residual_psi", label: "Pressure left at the most remote fixture (psi)", on: "pipe", example: "29.9" },
  { path: "water.min_fixture_psi", label: "Pressure the most remote fixture needs (psi)", on: "pipe", example: "15" },
  { path: "water.max_velocity_fps", label: "Highest velocity in the system (ft/s)", on: "pipe", example: "6.8" },
];

const reports = new WeakMap<Elements, Map<string, PipeSystemReport | null>>();

function systemOf(elements: Elements, elementId: string): MepSystem | null {
  const el = elements[elementId];
  if (el?.kind === "mep_system") return el;
  const seg = pipeSegmentOf(elements, elementId);
  const sys = seg ? elements[seg.systemId] : undefined;
  return sys?.kind === "mep_system" ? sys : null;
}

/** Keep the reason for a refused solve so a water sheet can explain a missing verdict. */
export function pressureResultOf(elements: Elements, systemId: string): PipeSystemReport | null {
  let bySystem = reports.get(elements);
  if (!bySystem) {
    bySystem = new Map();
    reports.set(elements, bySystem);
  }
  if (!bySystem.has(systemId)) {
    const r = pipeSystemReportOf(elements, systemId);
    bySystem.set(systemId, r);
  }
  return bySystem.get(systemId) ?? null;
}

/** The water report of a system, or null when no water calculation is available. */
export function waterReportOf(elements: Elements, systemId: string): WaterReport | null {
  const r = pressureResultOf(elements, systemId);
  return r?.kind === "water" ? r : null;
}

// Round the displayed units only. Calculation sheets use the numeric value.
const psi = (v: number | null): { value: FieldScalar; text: string } => (v === null || !Number.isFinite(v) ? { value: null, text: "" } : { value: v, text: `${Math.round(v * 10) / 10} psi` });

/** Where the supply pressure goes on the way to the critical fixture, psi: the terms the pressure sheet adds up. */
export function waterPressureParts(system: MepSystem, report: WaterReport): { readonly fixed: number; readonly deviceLoss: number; readonly elevation: number | null; readonly friction: number | null } {
  const deviceLoss = report.criticalDeviceLossPsi ?? 0;
  const fixed = (system.design?.pipe?.fixedLossesPsi ?? 0) + deviceLoss;
  const critical = report.critical;
  const elevation = critical ? (critical.elevationFt - report.rootElevationFt) * WATER_PSI_PER_FT : null;
  const friction = report.supplyPsi !== null && critical && elevation !== null ? report.supplyPsi - fixed - critical.pressure - elevation : null;
  return { fixed, deviceLoss, elevation, friction };
}

/** The fastest pipe of the system, across every run it is drawn in. */
export function fastestWaterPipe(report: WaterReport): WaterRunSummary["fastest"] {
  const all = [...report.segments, ...(report.otherRuns ?? []).flatMap((run) => (run.fastest ? [run.fastest] : []))];
  const [first] = all;
  return first ? all.reduce((best, cur) => (cur.velocityFps > best.velocityFps ? cur : best), first) : null;
}

/** A `water.*` path; null when the path isn't one (the next resolver answers). */
export function resolveWaterField(elements: Elements, elementId: string, path: string): { value: FieldScalar; text: string } | null {
  if (!path.startsWith("water.")) return null;
  const system = systemOf(elements, elementId);
  const report = system ? waterReportOf(elements, system.id) : null;
  if (!system || !report) return { value: null, text: "" };
  const { fixed, deviceLoss, elevation, friction } = waterPressureParts(system, report);
  const critical = report.critical;
  switch (path.slice("water.".length)) {
    case "supply_psi":
      return psi(report.supplyPsi);
    case "fixed_losses_psi":
      return psi(fixed);
    case "device_losses_psi":
      return psi(deviceLoss);
    case "root_elevation_ft": {
      const ft = Math.round(report.rootElevationFt * 100) / 100;
      return { value: ft, text: `${Math.round(ft * 10) / 10} ft` };
    }
    case "elevation_psi":
      return psi(elevation);
    case "friction_psi":
      return psi(friction);
    case "residual_psi":
      return psi(report.supplyPsi !== null && critical ? critical.pressure : null);
    case "min_fixture_psi":
      return psi(report.minFixturePsi);
    case "max_velocity_fps": {
      const fastest = fastestWaterPipe(report);
      if (!fastest) return { value: null, text: "" };
      const v = fastest.velocityFps;
      return { value: v, text: `${Math.round(v * 10) / 10} ft/s` };
    }
    case "total_wsfu": {
      const fu = Math.round(report.totalFixtureUnits * 100) / 100;
      return { value: fu, text: `${fu} WSFU` };
    }
    case "peak_gpm": {
      const g = Math.round(report.peakGpm * 100) / 100;
      return { value: g, text: `${Math.round(g * 10) / 10} gpm` };
    }
    default:
      return { value: null, text: "" };
  }
}
