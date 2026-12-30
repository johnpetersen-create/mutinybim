import { type FeederTypeEntry } from "../catalog/feeder-types";
import { branchSizingA, vaPerAmp, type ElectricalNodeReport } from "../connections/engine";
import { type VoltageSystem } from "../connections/systems";
import type { NecEdition, CalcOutput, DesignCriteria } from "@permitzip/bim-calc";
import { CIRCUIT_SYSTEM_SPEC, sizeCircuit, type CircuitSystem, type SizeCircuitDetail } from "./size-circuit";

/**
 * A feeder type from a load: the circuit sizing every feeder uses (breaker,
 * conductors with voltage drop, parallel sets when one set won't do, EGC,
 * conduit), packaged as the catalog record the model stores ("F225"). The
 * person checks and saves it; nothing here picks the equipment it feeds.
 */

export interface FeederSizingRequest {
  /** The mark to give it; default "F" + the breaker rating ("F225"), with "T" for a three-wire feeder with no neutral ("F100T"). */
  readonly mark?: string;
  /** What the fed equipment needs from the feeder (a transformer's primary). */
  readonly system: VoltageSystem;
  /** Include the panel report when sizing from a model so the proposed breaker can be checked by phase. */
  readonly report?: ElectricalNodeReport;
  /** The calculated load's continuous and noncontinuous parts, amps at that system. */
  readonly continuousA: number;
  readonly noncontinuousA: number;
  /** Keep this breaker instead of the smallest that carries the load (to match a bus or main rating). */
  readonly ratingA?: number;
  readonly lengthFt?: number;
  readonly material?: "copper" | "aluminum";
  readonly conduit?: "emt" | "pvc40" | "pvc80";
  readonly conduitBelowGrade?: "emt" | "pvc40" | "pvc80";
  readonly parallelSets?: number;
}

export interface FeederSizing {
  readonly entry: FeederTypeEntry | null;
  /** The sizing run: steps, values, issues and citations, for the trail. */
  readonly run: CalcOutput<SizeCircuitDetail>;
  /** Why no record could be made, in plain words. */
  readonly refusal: string | null;
  /** Where a balanced sizing proposal still needs a phase check. */
  readonly phaseNote?: string;
}

function circuitSystem(s: VoltageSystem): { readonly system: CircuitSystem; readonly volts: number } {
  const hasNeutral = s.lineToNeutral !== null && (s.wires >= 3 || s.lineToNeutral === s.lineToLine);
  if (s.phases === 3) return { system: hasNeutral ? "3ph_4w" : "3ph_3w", volts: s.lineToLine };
  if (s.wires >= 3 && hasNeutral) return { system: "1ph_3w", volts: s.lineToLine };
  if (s.wires === 2 && hasNeutral) return { system: "1ph_2w", volts: s.lineToNeutral ?? s.lineToLine };
  return { system: "1ph_2pole", volts: s.lineToLine };
}

/**
 * NEC 215.2(A)(1) and 215.3. On a panel of direct line-to-neutral
 * branches at full demand, add the circuit sizing currents on each leg.
 * A divided share of a line-to-line load, a transformer's secondary or
 * a panel-wide demand factor cannot establish a primary phase current.
 */
function checkFeederPhases(report: ElectricalNodeReport, system: VoltageSystem, ratingA: number): { refusal?: string; phaseNote?: string } {
  const { demand, perPhase } = report;
  if (perPhase.length < 2) return {};
  const unchecked = { phaseNote: "This proposal assumes balanced load. Check each phase, including continuous loads, before using it." };
  if (system.lineToNeutral === null || report.kind === "transformer" || report.estimates?.length ||
      demand.demandVa !== report.connectedVa || demand.lines.some(line => line.demandVa !== line.connectedVa)) return unchecked;

  const currents = perPhase.map(() => 0);
  for (const link of report.links) {
    if (link.inventory.va === 0) continue;
    const phase = link.phases[0];
    if (link.role !== "branch" || link.phases.length !== 1 || phase === undefined || currents[phase] === undefined || link.refusals.length) return unchecked;
    currents[phase] += branchSizingA(link, system);
  }
  const peak = Math.max(...currents);
  if (peak <= ratingA + 1e-9) return {};
  const phase = perPhase[currents.indexOf(peak)]?.phase;
  if (!phase) return unchecked;
  return { refusal: `${report.name} needs ${Number(peak.toFixed(2))} A on phase ${phase} with continuous loads at 125%. The ${ratingA} A breaker from balanced demand is too small. Rebalance the circuits or size the feeder for the heaviest phase.` };
}

export function proposeFeederType(nec: NecEdition, criteria: DesignCriteria, req: FeederSizingRequest): FeederSizing {
  const sys = circuitSystem(req.system);
  const run = sizeCircuit(nec, criteria, {
    circuit: "feeder",
    system: sys.system,
    voltage_v: sys.volts,
    continuous_load_a: Math.max(0, req.continuousA),
    noncontinuous_load_a: Math.max(0, req.noncontinuousA),
    ...(req.lengthFt !== undefined ? { length_ft: req.lengthFt } : {}),
    material: req.material ?? "copper",
    insulation: "THHN",
    ...(req.ratingA !== undefined ? { ocpd_a: req.ratingA } : {}),
    conduit: req.conduit ?? "emt",
    supplies_receptacles: false,
    motor_branch: false,
    ...(req.parallelSets !== undefined ? { parallel_sets: req.parallelSets } : {}),
  });
  const d = run.detail;
  const error = run.issues.find((i) => i.severity === "error");
  if (error || !d.chosen || !d.egc) return { entry: null, run, refusal: error?.message ?? "The feeder couldn't be sized from that load." };
  const check = req.report ? checkFeederPhases(req.report, req.system, d.ocpdA) : {};
  if (check.refusal) return { entry: null, run, refusal: check.refusal };
  const spec = CIRCUIT_SYSTEM_SPEC[sys.system];
  const poles = spec.hots as 1 | 2 | 3;
  const hasNeutral = spec.neutral;
  const mark = req.mark ?? `F${d.ocpdA}${hasNeutral ? "" : "T"}`;
  const belowGrade = req.conduitBelowGrade && req.conduitBelowGrade !== (req.conduit ?? "emt") ? req.conduitBelowGrade : null;
  const cite = [...new Set(run.steps.flatMap((s) => s.cite.map((c) => c.text)))].slice(0, 16);
  const entry: FeederTypeEntry = {
    type: "feeder_type",
    mark,
    ratingA: d.ocpdA,
    poles,
    conductors: { sets: d.sets, phaseSize: d.chosen.size, ...(hasNeutral ? { neutralSize: d.chosen.size } : {}), groundSize: d.egc.size, material: (req.material ?? "copper") === "copper" ? "cu" : "al" },
    insulation: "THHN",
    conduit: d.fill?.conduit ? { type: req.conduit ?? "emt", tradeSize: d.fill.conduit.tradeSize } : null,
    conduitBelowGrade: belowGrade && d.fill?.conduit ? { type: belowGrade, tradeSize: d.fill.conduit.tradeSize } : null,
    description: `${hasNeutral ? "" : `${poles}-wire, no neutral; `}sized for ${Math.round(d.requiredA)} A${req.lengthFt !== undefined ? ` over ${req.lengthFt} ft` : ""}`.slice(0, 160),
    basis: { source: "calc", text: (d.description ?? "").slice(0, 400), cite },
  };
  return { entry, run, refusal: null, ...(check.phaseNote ? { phaseNote: check.phaseNote } : {}) };
}

/** What a feeder's "Size it" says when the project has no NEC edition yet. */
export const FEEDER_SIZING_NEEDS_EDITION = "Set the NEC edition in the Code Study to size feeders.";

export type FeederSizingResult = FeederSizing | { readonly entry: null; readonly run: null; readonly refusal: string };

/**
 * Size the feeder to a piece of equipment from its calculated load (the
 * aggregation engine's demand and continuous parts, VA at the system it is
 * fed at), as the feeder's own "Size it" does: the same circuit sizing as
 * `proposeFeederType`, refused in plain words without an NEC edition.
 */
export function sizeFeederFromDemand(nec: NecEdition | null, criteria: DesignCriteria, req: { readonly system: VoltageSystem; readonly report?: ElectricalNodeReport; readonly demandVa: number; readonly continuousVa: number; readonly lengthFt?: number; readonly mark?: string; readonly material?: "copper" | "aluminum" }): FeederSizingResult {
  if (!nec) return { entry: null, run: null, refusal: FEEDER_SIZING_NEEDS_EDITION };
  if (!(req.demandVa > 0)) return { entry: null, run: null, refusal: "It has no calculated load yet, so there is nothing to size the feeder for." };
  const per = vaPerAmp(req.system);
  return proposeFeederType(nec, criteria, {
    system: req.system,
    ...(req.report ? { report: req.report } : {}),
    continuousA: Math.max(0, req.continuousVa) / per,
    noncontinuousA: Math.max(0, req.demandVa - req.continuousVa) / per,
    ...(req.lengthFt !== undefined ? { lengthFt: req.lengthFt } : {}),
    ...(req.mark !== undefined ? { mark: req.mark } : {}),
    ...(req.material !== undefined ? { material: req.material } : {}),
  });
}
