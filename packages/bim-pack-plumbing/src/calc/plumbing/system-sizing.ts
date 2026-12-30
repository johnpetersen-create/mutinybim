import { pipeRootElevationMm, pipeStationMm } from "../../routing/pipe/pressure-path";
import { segmentAxis, accumulateBelow, connectionSizeIn, elementsOfKind, levelElevationOf, inPerFtLabel, isVerticalLeg, loadAnchorOf, loadPointQuantities, loadTemplateNames, leastSlopeFor, mergePipeDesign, nominalInOf, outfallOf, PIPE_DESIGN_DEFAULTS, serviceOf, slopeColumn, slopeInPerFt, slopeMeets, specOfSize, typicalEdgeFactor, type ElementId, type MepSystem, type ModelState, type PartInstance, type RunSegment, type SystemKind } from "@permitzip/bim-kernel";
import { resolvePlumbingCodeRulesFromEntry, sizingInputs } from "../../routing/pipe/plumbing-settings";
import {
  branchCappedFlow,
  DHWR_DEFAULT_AMBIENT_TEMP_F,
  DHWR_DEFAULT_DELTA_T_F,
  DHWR_DEFAULT_FITTING_ALLOWANCE_PCT,
  dhwrPartFlowGpm,
  extractBufferTankMetadata,
  extractRecircPumpPart,
  fixtureFlowCeilings,
  fixtureNameOf,
  flowTestSupplyPsi,
  hazenWilliamsPsiPer100Ft,
  pipeLoadWalk,
  pipeNodeId,
  pipeSegmentHeatLossBtuh,
  requiredAccessoryLossPsi,
  resolveDhwrDesign,
  resolveWaterFlowTest,
  WATER_STATIC_PSI_PER_FT,
  type DhwrLoopSummary,
  type FlowTestSupplyResult,
  type PipeLoadWalk,
  type PipeWarning,
} from "../../routing/pipe/hydraulics";
import { buildDhwrPumpMetadata, dhwrPumpIssue, resolveDevicePressureDrop } from "../../routing/pipe/hydraulics-extras";
import { PLUMBING_STARTER_CONNECTION_TYPES } from "../../library/plumbing";
import { projectPlumbingSettings } from "../../routing/pipe/plumbing-catalog";
import { z } from "zod";
import { nominalLabel, methodCite, ipcCite, isIpcEdition, type IpcEdition, defineCalc, round, ipcTables } from "@permitzip/bim-calc";
import { readCurve, type DemandCurve } from "../packs/hunter/curves";
import type { ProjectCodeAdoption, CalcIssue, CalcStep, CalcValue, Citation } from "@permitzip/bim-calc";
import { resolveDemandCurve, resolveSizingMode, type PlumbingSettings, type SizingMode } from "./settings";
import { absZ, changeFindings, checkSlopePrecision, labelOf, lengthFt, MM_PER_FT, MM_PER_IN, proposalOf, segOf } from "./sizing-common";
import { sizeStormSystem, sizeVentSystem } from "./vent-storm-sizing";
import { branchIntervalLoads, stackRowFor } from "./drain-capacity";
import { stackChainAt } from "../../plumbing/stacks";
import type { VerticalChain } from "../../plumbing/chains";

const { BUILDING_DRAIN_MIN_WITH_WC_IN, DRAIN_MIN_WITH_WC_IN, findFixtureRow, TABLE_604_3, TABLE_604_5, TABLE_704_1, TABLE_710_1_1, TABLE_710_1_1_SLOPES, TABLE_710_1_2 } = ipcTables;

/**
 * A drawn domestic water or sanitary system sized by the plumbing code, pipe
 * by pipe, on the topology the engineer drew:
 *
 * - Water: each pipe's water supply fixture units (cold or hot, as its
 *   system carries them) become gpm on the system's demand curve (ASHRAE
 *   modified A–D by building type, or the firm's IPC Appendix E import).
 *   The pressure left for friction is the supply pressure less the fixed
 *   losses, the static head to the fixture (0.433 psi/ft) and the pressure
 *   it needs (Table 604.3). Each connected tree uses its most restrictive
 *   fixture path, with its own developed length and fitting allowance. Each pipe is the smallest size of its own product whose
 *   Hazen–Williams loss stays within it and whose velocity stays within the
 *   limit (8 ft/s cold, 5 ft/s hot unless the system says), and no smaller
 *   than Table 604.5 for the fixture it serves.
 * - Sanitary: each pipe's drainage fixture units, by Table 710.1(1) at its
 *   slope for the building drain (the trunk from the outfall and any
 *   horizontal pipe below a stack), Table 710.1(2) for horizontal branches
 *   and stacks (a stack by its total and by the most entering one branch
 *   interval, and its upper parts never under half its largest size, note b);
 *   3 in. at least where a water closet drains through it (a
 *   fixture, or a typical load point whose template has one in it); never
 *   smaller than the waste connection a typical load point writes; and never
 *   smaller than any pipe draining into it (IPC 704.2). A drawn slope reads
 *   the table column it meets within the kernel's stored-point tolerance, and
 *   a pipe carrying no fixture units is never reported as beyond a table.
 *
 * The result is a proposal: what each pipe needs against what is drawn, and
 * findings (undersized, larger than needed, nothing fits, no supply pressure).
 * It never edits the model; `set_pipe_sizes` does, behind the person's
 * approval or the system's auto-sizing. It never proposes another layout.
 */

export type PipeSizingFindingCode =
  | "undersized_pipe"
  | "oversized_pipe"
  | "no_size_fits"
  | "no_demand_curve"
  | "no_supply_pressure"
  | "no_pressure_left"
  | "critical_fixture_pressure_assumed"
  | "level_drain"
  | "system_slope_rule"
  | "slope_precision"
  | "beyond_curve"
  | "not_sized_here"
  | "no_rainfall_rate"
  | "no_vent_terminal"
  | "storm_slope"
  | "missing_fitting_loss"
  | "missing_device_loss"
  | "pump_undersized"
  | "pump_duty_unknown"
  | "walk";

export interface PipeSizingFinding {
  readonly code: PipeSizingFindingCode;
  readonly severity: "error" | "warning" | "info";
  readonly elementId: string | null;
  readonly message: string;
}

export type PipeSizingRole = "water" | "dhwr_return" | "building_drain" | "horizontal_branch" | "stack" | "vent_stack" | "branch_vent" | "storm_leader" | "storm_drain";

/** How VPC 2021 906 / 904.5 reads a vent pipe: 906.1 for stack vents, vent stacks and headers; 906.2 for the rest. */
export type VentKind = "stack_vent" | "vent_stack" | "vent_header" | "individual_vent" | "branch_vent" | "relief_vent";

export interface PipeSizeProposal {
  readonly segmentId: string;
  readonly label: string;
  readonly role: PipeSizingRole;
  readonly currentIn: number | null;
  readonly proposedIn: number;
  readonly current: string | null;
  readonly proposed: string;
  readonly change: "up" | "down" | "same";
  /** What the pipe carries, in words: "43.25 WSFU, 48 gpm" or "88 DFU at 1/8 in/ft". */
  readonly carries: string;
  /** Why this size: friction, velocity, minimum size, table, or "a pipe draining into it". */
  readonly governs: string;
  /** Drainage: a water closet drains through this segment, whether or not its minimum governs. */
  readonly belowWaterCloset?: boolean;
  /** Water: at the proposed size. */
  readonly frictionPsiPer100Ft?: number;
  readonly velocityFps?: number;
  /** Water / DHWR: whether flow came from building-level Hunter curve, branch simultaneous fixture sum, or DHWR loop flow. */
  readonly demandBasis?: "hunter_main" | "fixture_sum_branch" | "dhwr_loop";
  /** Plain-English note contrasting branch-level vs main-level demand basis. */
  readonly demandNote?: string;
  /** Vent: stack vent, vent stack, 904.5 header, or an individual, branch or relief vent. */
  readonly ventKind?: VentKind;
  /** Vent: the drainage fixture units it is sized on (a stack vent or header: the stacks' units at their base). */
  readonly dfu?: number;
  /** Vent: the developed length it is sized on, ft. */
  readonly developedLengthFt?: number;
  /** Vent: the drainage stacks a stack vent, vent stack or header serves. */
  readonly stacks?: readonly string[];
}

export interface PipeSystemSizing {
  readonly systemId: string;
  readonly systemName: string;
  readonly systemKind: SystemKind;
  readonly service: PipeSizingServiceKind;
  readonly sizingMode: SizingMode;
  readonly sizingModeFrom: "system" | "project" | "default";
  readonly curve: { readonly id: string; readonly label: string } | null;
  /** Water: the system's total at its source, the point to mark on the demand curve. */
  readonly designPoint: { readonly wsfu: number; readonly gpm: number } | null;
  readonly availablePsi: number | null;
  readonly allowablePsiPer100Ft: number | null;
  readonly maxVelocityFps: number | null;
  readonly developedLengthFt: number | null;
  /** Water: WSFU at the source. DHWR: recirculation flow (gpm). Sanitary and vent: DFU. Storm: roof area, sq ft. */
  readonly totalLoad: number;
  /** Storm: the design rainfall rate it was sized at, in/h. */
  readonly rainfallInPerHr?: number;
  /** Water: flow-test supply curve evaluation when flow-test data was used. */
  readonly flowTest?: FlowTestSupplyResult;
  /** Water: branch-level vs main-level Hunter WSFU demand notes. */
  readonly demandNotes?: readonly string[];
  /** DHWR: recirculation loop flow, head loss, recirc pump duty & buffer tank metadata. */
  readonly dhwr?: DhwrLoopSummary & { readonly incompleteHead?: true };
  readonly proposals: readonly PipeSizeProposal[];
  readonly findings: readonly PipeSizingFinding[];
}

/** Fittings and valves as a share of the developed length when the friction is allowed for (PermitZIP design default, verify for permit work). */
export const WATER_FITTING_ALLOWANCE_PCT = 30;
/** Table 604.3's least flow pressure for a fixture: used only when the system says nothing, and said so. */
const LEAST_FIXTURE_PSI = Math.min(...TABLE_604_3.map((r) => r.psi));
const WATER_CLOSET = /water\s*closet|toilet|\bw\.?c\.?\b/i;
/** A typical load at or above this many DFU may hold a water closet (Table 709.1 lists a 1.6 gpf water closet at 3 or 4): the least load the sizer asks about. */
const TYPICAL_LOAD_CLOSET_DFU = 3;
/** Only a whole, known fixture description identifies a single non-closet drain. Never borrow the starter's load or size. */
const SINGLE_DRAIN_FIXTURES = new Set(PLUMBING_STARTER_CONNECTION_TYPES
  .filter((entry) => (entry.quantities?.dfu ?? 0) > 0 && !WATER_CLOSET.test(entry.description))
  .map((entry) => entry.description.toLowerCase()));
/** Table 604.5 does not split fixtures by private/public occupancy; fall back to the base fixture name when qualified. */
function supplyMinRow(name: string) {
  return findFixtureRow(TABLE_604_5, name) ?? findFixtureRow(TABLE_604_5, name.replace(/,\s*(?:private|public)\b/gi, ""));
}

/** Table 604.5's usual fixture supply minimum, for a fixture the table can't be read for by name. */
const USUAL_FIXTURE_MIN_IN = 0.5;
const SIZED_WATER: ReadonlySet<SystemKind> = new Set(["domestic_cold_water", "domestic_hot_water"]);
const SIZED_DRAIN: ReadonlySet<SystemKind> = new Set(["sanitary"]);

export type PipeSizingServiceKind = "water" | "dhwr" | "drainage" | "vent" | "storm";

/** The project's plumbing code from its Code Study rows, by name (Plumbing, IPC, VPC, UPC), confirmed first. */
export function plumbingAdoptionFrom(rows: ReadonlyArray<{ readonly code_name: string; readonly edition: string; readonly status: string }>): ProjectCodeAdoption | null {
  const found = rows.filter((r) => /plumbing|\bI?PC\b|\bVPC\b|\bUPC\b/i.test(r.code_name) && !/fuel gas|mechanical/i.test(r.code_name) && (r.status === "confirmed" || r.status === "unconfirmed"));
  const best = found.find((r) => r.status === "confirmed") ?? found[0];
  return best ? { codeName: best.code_name, edition: best.edition, status: best.status as "confirmed" | "unconfirmed" } : null;
}

/** Which systems this sizes, and why not the others. */
export function pipeSizingService(kind: SystemKind): PipeSizingServiceKind | { readonly reason: string } {
  if (SIZED_WATER.has(kind)) return "water";
  if (kind === "domestic_hot_water_return") return "dhwr";
  if (SIZED_DRAIN.has(kind)) return "drainage";
  if (kind === "storm") return "storm";
  const s = serviceOf(kind);
  if (s === null) return { reason: "There is no sizing method for this service in the plumbing calculation." };
  if (s === "vent") return "vent";
  if (s === "gas") return { reason: "Gas systems are sized zone by zone by plumbing.gas_system." };
  return { reason: "Hydronic and condensate piping carry gpm, not fixture units; size them from their flow." };
}

function projectSettingsOf(model: ModelState): PlumbingSettings {
  const inputs = sizingInputs(projectPlumbingSettings(model.elements), null);
  return { sizing_mode: inputs.project.sizing_mode, ...(inputs.project.building_type ? { building_type: inputs.project.building_type } : {}), ...(inputs.project.demand_curve ? { demand_curve: inputs.project.demand_curve } : {}) };
}

/** The sizing mode a system resolves to (its own, else the project's, else check). */
export function systemSizingMode(model: ModelState, system: MepSystem): { readonly mode: SizingMode; readonly from: "system" | "project" | "default" } {
  const inputs = sizingInputs(projectPlumbingSettings(model.elements), system.design?.pipe);
  return resolveSizingMode(inputs.project, inputs.system);
}

function segmentsOf(model: ModelState, system: MepSystem): RunSegment[] {
  return elementsOfKind(model.elements, "run_segment")
    .filter((s) => s.systemId === system.id && s.size.shape === "pipe")
    .sort((a, b) => (a.id === system.entryId ? -1 : b.id === system.entryId ? 1 : a.id.localeCompare(b.id)));
}

/** Every connected piece of the system, walked for loads (the same walk as the pipe report). */
function walks(model: ModelState, system: MepSystem, findings: PipeSizingFinding[]): PipeLoadWalk[] {
  const design = mergePipeDesign(undefined, system.design?.pipe);
  const seen = new Set<string>();
  const out: PipeLoadWalk[] = [];
  for (const seg of segmentsOf(model, system)) {
    if (seen.has(seg.id)) continue;
    const warnings: PipeWarning[] = [];
    const lw = pipeLoadWalk(model.elements, system, seg.id as ElementId, design, warnings);
    for (const id of lw.memberIds) seen.add(id);
    for (const w of warnings) findings.push({ code: "walk", severity: "warning", elementId: w.elementId, message: w.message });
    out.push(lw);
  }
  return out;
}

/** What a fixture node is called: a part's fixture type name, or a load point's connection type ("Water closet"). */
function partNameOf(model: ModelState, n: string): string | null {
  return fixtureNameOf(model.elements, n);
}

/**
 * For each node of a water walk, the one fixture or load point it serves, when it serves exactly one (a node with
 * its own load is one); null when it serves none or several. A pipe whose value is set is that fixture's own branch.
 */
function soleFixtureOf(lw: PipeLoadWalk): Map<string, string | null> {
  const MANY = "\u0000many";
  const served = new Map<string, string | null>();
  for (let i = lw.walk.order.length - 1; i >= 0; i--) {
    const n = lw.walk.order[i];
    if (n === undefined) continue;
    let one: string | null = (lw.own.get(n) ?? 0) > 0 ? n : null;
    for (const k of lw.walk.children.get(n) ?? []) {
      const below = served.get(k) ?? null;
      if (below === null) continue;
      one = one === null || one === below ? below : MANY;
    }
    served.set(n, one);
  }
  const out = new Map<string, string | null>();
  for (const [n, v] of served) out.set(n, v === MANY ? null : v);
  return out;
}

/**
 * What drains in at a node, as the sizer needs it: the names of what is
 * connected there (a fixture's family, a load point's connection type, and
 * for a typical load point what its template counts on this system), and the
 * waste connection a typical load point writes (`sizes.w` on its own values,
 * its connection type or its template; 0 when none). A fixture drawn as a
 * part has a waste connector of its own, so only its name is read.
 */
function drainConnectionOf(model: ModelState, system: MepSystem, n: string): { readonly names: readonly string[]; readonly wasteIn: number; readonly typical?: { readonly id: string; readonly label: string; readonly unreadableWaste?: string; readonly missingWaste: boolean } } {
  const names: string[] = [];
  const own = partNameOf(model, n);
  if (own !== null) names.push(own);
  const lp = model.elements[n];
  // A load on a drawn part is that fixture's own: the part has the waste connector, and the sizer has always read such a fixture by name alone.
  if (lp?.kind !== "load_point" || lp.attachedPartId || loadAnchorOf(lp).kind === "part") return { names, wasteIn: 0 };
  // The largest readable connection cannot certify another member's written minimum.
  let unreadableWaste: string | undefined;
  let missingWaste = false;
  names.push(...loadTemplateNames(model.elements, lp.templateKey, lp.service ?? system.systemKind, (sizes, quantities) => {
    // A smaller fixture in the group cannot supply this member's missing minimum.
    if (!sizes?.w && quantities.dfu >= TYPICAL_LOAD_CLOSET_DFU) missingWaste = true;
    if (sizes?.w && connectionSizeIn(sizes.w) === null) unreadableWaste ??= sizes.w;
  }));
  // An arbitrary connection name does not establish a single fixture.
  // A schematic group or an unreadable minimum still leaves the connection unresolved.
  const waste = loadPointQuantities(model.elements, lp).sizes?.w;
  const wasteIn = connectionSizeIn(waste) ?? 0;
  if (waste && !wasteIn) unreadableWaste ??= waste;
  const identified = !lp.templateKey && !lp.schematic && own !== null && SINGLE_DRAIN_FIXTURES.has(own.trim().toLowerCase()) && (!waste || wasteIn > 0);
  return identified ? { names, wasteIn } : { names, wasteIn, typical: { id: lp.id, label: lp.mark || lp.templateKey || lp.id, unreadableWaste, missingWaste } };
}

export type SizingOutcome ={ ok: true; sizing: PipeSystemSizing; steps: CalcStep[]; cites: Citation[] } | { ok: false; reason: string };

// ------------------------------------------------------------------ water

function sizeWater(model: ModelState, system: MepSystem, ipc: IpcEdition, settings: PlumbingSettings, mode: ReturnType<typeof systemSizingMode>): SizingOutcome {
  const findings: PipeSizingFinding[] = [];
  const steps: CalcStep[] = [];
  const design = mergePipeDesign(undefined, system.design?.pipe);
  const codeRules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(model.elements));
  const override = system.design?.pipe?.demandCurve ? { demand_curve: system.design.pipe.demandCurve } : null;
  const resolved = resolveDemandCurve(settings, override);
  const curve: DemandCurve | null = "curve" in resolved ? resolved.curve : null;
  const hot = system.systemKind === "domestic_hot_water";
  const vmax = design.maxVelocityFps ?? (hot ? codeRules.water.maxHotVelocityFps : codeRules.water.maxColdVelocityFps);
  const velCite = methodCite("Velocity limit", `${vmax} ft/s ${hot ? "hot" : "cold"}`, design.maxVelocityFps ? "the system's" : codeRules.configured ? `${codeRules.codeBasis} project rule` : "PermitZIP design default (verify for permit work)");
  const hazenCite = methodCite("Hazen–Williams", "psi per 100 ft = 4.52 Q^1.852 / (C^1.852 d^4.8704) x 100");
  const cites: Citation[] = [velCite, hazenCite, ipcCite(ipc, "water_sizing")];
  const base = { systemId: system.id, systemName: system.name, systemKind: system.systemKind, service: "water" as const, sizingMode: mode.mode, sizingModeFrom: mode.from, maxVelocityFps: vmax };
  if (!curve) {
    findings.push({ code: "no_demand_curve", severity: "error", elementId: system.id, message: "reason" in resolved ? resolved.reason : "Choose a demand curve." });
    let walkedWsfu = 0;
    for (const lw of walks(model, system, [])) {
      walkedWsfu = Math.max(walkedWsfu, lw.load.get(lw.root) ?? 0, ...lw.walk.order.map((n) => lw.load.get(n) ?? 0));
    }
    return { ok: true, sizing: { ...base, curve: null, designPoint: null, availablePsi: null, allowablePsiPer100Ft: null, developedLengthFt: null, totalLoad: round(walkedWsfu, 2), proposals: [], findings }, steps, cites };
  }
  cites.push(curve.cite);
  steps.push({ label: "Demand curve", detail: `${curve.label}${"from" in resolved ? ` (${resolved.from === "building_type" ? "from the building type" : `the ${resolved.from}'s choice`})` : ""}`, cite: [curve.cite] });
  const proposals: PipeSizeProposal[] = [];
  let total = 0;
  const waterFlowTest = resolveWaterFlowTest(model.elements, system, design);
  const hasSupply = waterFlowTest !== null || design.supplyPressurePsi !== undefined;
  const fixturePsi = design.minFixturePressurePsi ?? LEAST_FIXTURE_PSI;
  if (design.minFixturePressurePsi === undefined && hasSupply) {
    findings.push({ code: "critical_fixture_pressure_assumed", severity: "warning", elementId: system.id, message: `${system.name} doesn't say what pressure its critical fixture needs; ${LEAST_FIXTURE_PSI} psi (the least Table 604.3 lists) is used. Flushometer valves need 25–45 psi: set it on the system.` });
  }
  // Each connected tree gets its own equal-friction limit. Combine length,
  // lift and device losses only along the path to an actual outlet.
  const pieces = walks(model, system, findings).map(lw => {
    const most = fixtureFlowCeilings(model.elements, lw);
    const flowAt = (node: string) => branchCappedFlow(readCurve(curve, lw.load.get(node) ?? 0).gpm, most.get(node) ?? Number.POSITIVE_INFINITY);
    const rootZ = pipeRootElevationMm(model.elements, lw.walk);
    const flowTestGpm = flowAt(lw.root);
    const flowTestResult = waterFlowTest ? flowTestSupplyPsi(waterFlowTest, flowTestGpm, rootZ / MM_PER_FT) : undefined;
    const supply = flowTestResult?.availableAtDesignPsi ?? design.supplyPressurePsi;
    const origin = { developed: 0, elevation: rootZ, inlineDeviceLossPsi: 0 };
    const paths = new Map<string, typeof origin>();
    function budget(path: typeof origin, outlet: string | null) {
      const rise = Math.max(0, path.elevation - rootZ);
      const staticPsi = rise * WATER_STATIC_PSI_PER_FT / MM_PER_FT;
      const fixedTotalPsi = (design.fixedLossesPsi ?? 0) + path.inlineDeviceLossPsi;
      const available = supply === undefined ? null : supply - fixedTotalPsi - staticPsi - fixturePsi;
      const equivalent = path.developed * (1 + WATER_FITTING_ALLOWANCE_PCT / 100);
      const allowable = available !== null && available > 0 && equivalent > 0 ? available * 100 / equivalent : null;
      // A disconnected, unloaded pipe cannot govern a loaded path.
      const rank = outlet === null ? Number.POSITIVE_INFINITY : available === null ? -path.developed : available <= 0 ? available : allowable ?? Number.POSITIVE_INFINITY;
      return { ...path, outlet, rise, staticPsi, fixedTotalPsi, available, equivalent, allowable, rank };
    }
    let limit: ReturnType<typeof budget> | undefined;
    for (const n of lw.walk.order) {
      const parent = lw.walk.parent.get(n);
      const path = { ...((parent ? paths.get(parent) : undefined) ?? origin) };
      const seg = parent ? segOf(model, parent) : null;
      if (seg && parent) {
        const length = lengthFt(seg) * MM_PER_FT;
        const start = pipeStationMm(model.elements, seg, lw.walk.parent.get(parent) ?? null, length);
        const end = pipeStationMm(model.elements, seg, n, length);
        path.developed += Math.abs(end - start) / MM_PER_FT;
        path.elevation = absZ(model, seg, seg.start.z + segmentAxis(seg).z * end);
      }
      const part = model.elements[pipeNodeId(n)];
      const kids = lw.walk.children.get(n) ?? [];
      if (part?.kind === "part" && (n === lw.root || kids.some(k => pipeNodeId(k) === part.id))) {
        const drop = resolveDevicePressureDrop(model.elements, part, flowAt(n));
        if (drop && "issue" in drop) {
          findings.push({ code: "missing_device_loss", severity: "warning", elementId: part.id, message: drop.issue });
        } else if (drop) path.inlineDeviceLossPsi += drop.lossPsi;
      }
      paths.set(n, path);
      total = Math.max(total, lw.load.get(n) ?? 0);
      if ((lw.own.get(n) ?? 0) <= 0) continue;
      const candidate = budget(path, n);
      if (!limit || candidate.rank < limit.rank) limit = candidate;
    }
    return { lw, most, supply, flowTestResult, flowTestGpm, limit: limit ?? budget(origin, null) };
  });
  const controlling = pieces.reduce((a, b) => b.limit.rank < a.limit.rank ? b : a);
  const { flowTestResult, flowTestGpm, supply } = controlling;
  if (pieces.length > 1 && controlling.limit.outlet !== null) {
    steps.push({ label: "Separate water paths", detail: `Each connected tree uses its own friction limit. The limiting path shown runs from ${controlling.lw.root} to ${controlling.limit.outlet}.`, cite: [hazenCite] });
  }
  const { developed, rise, inlineDeviceLossPsi, fixedTotalPsi, staticPsi, equivalent, allowable } = controlling.limit;
  const available = controlling.limit.available === null ? null : round(controlling.limit.available, 2);
  const designPoint = total > 0 ? { wsfu: round(total, 2), gpm: round(readCurve(curve, total).gpm, 1) } : null;
  if (flowTestResult) {
    const ftCite = methodCite("Hydrant / service flow test", "P(Q) = P_static − (P_static − P_residual) × (Q / Q_test)^1.85");
    cites.push(ftCite);
    steps.push({
      label: "Flow-test supply",
      detail: `${flowTestResult.staticPsi} psi static, ${flowTestResult.residualPsi} psi @ ${flowTestResult.testGpm} gpm → ${round(flowTestResult.availableAtDesignPsi, 3)} psi at ${round(flowTestGpm, 3)} gpm${flowTestResult.elevationAdjustPsi !== 0 ? ` (includes ${flowTestResult.elevationAdjustPsi > 0 ? "+" : ""}${flowTestResult.elevationAdjustPsi} psi elevation adjustment)` : ""}`,
      cite: [ftCite],
    });
  }
  for (const piece of pieces) {
    if (piece.flowTestResult?.extrapolated) {
      findings.push({ code: "walk", severity: "warning", elementId: system.id, message: `Design flow (${round(piece.flowTestGpm, 3)} gpm) at ${piece.lw.root} exceeds flow-test rate (${piece.flowTestResult.testGpm} gpm). Supply pressure is extrapolated on the N^1.85 curve.` });
    }
  }
  if (supply === undefined) {
    findings.push({ code: "no_supply_pressure", severity: "warning", elementId: system.id, message: `${system.name} has no supply pressure, so pipes are sized on velocity alone. Set the supply (flow test or design minimum) and fixed losses (meter, backflow preventer) on the system to size by friction.` });
  } else {
    const lossCite = [methodCite("Pressure available for friction", "supply − fixed & device losses − static head (0.433 psi/ft) − critical fixture pressure"), ipcCite(ipc, "fixture_flow_pressure")];
    cites.push(...lossCite);
    steps.push({ label: "Available for friction", detail: `${flowTestResult ? round(supply, 3) : supply} psi − ${round(fixedTotalPsi, 2)} fixed${inlineDeviceLossPsi > 0 ? ` (includes ${round(inlineDeviceLossPsi, 2)} psi inline devices)` : ""} − ${round(staticPsi, 2)} static (${round(rise / MM_PER_FT, 1)} ft) − ${fixturePsi} at the critical fixture = ${available} psi`, cite: lossCite });
    if (controlling.limit.available !== null && controlling.limit.available <= 0) findings.push({ code: "no_pressure_left", severity: "error", elementId: system.id, message: `Nothing is left for pipe friction on ${system.name} (${available} psi): raise the supply (a booster) or cut a loss. Sized on velocity alone meanwhile.` });
    else if (allowable !== null) {
      const allowCite = methodCite("Allowable friction", `available / (developed length + ${WATER_FITTING_ALLOWANCE_PCT}% fittings) x 100`, "fitting allowance: PermitZIP design default (verify for permit work)");
      cites.push(allowCite);
      steps.push({ label: "Allowable friction", detail: `${available} psi over ${round(developed, 1)} ft developed + ${WATER_FITTING_ALLOWANCE_PCT}% fittings (${round(equivalent, 0)} ft): ${round(allowable, 3)} psi per 100 ft`, cite: [allowCite] });
    }
  }
  let beyond = false;
  let capped = false;
  let branchCappedCount = 0;
  let mainCurveCount = 0;
  for (const { lw, most, limit: { allowable } } of pieces) {
    // The most a pipe can carry is every fixture it serves running at once: each fixture's Table 604.3 flow, or its own units on the Hunter fit.
    // plumbing.pipe_system checks velocity on the same flows (fixtureFlowCeilings / branchCappedFlow), so the two agree.
    const sole = soleFixtureOf(lw);
    for (const n of lw.walk.order) {
      const seg = segOf(model, n);
      if (!seg) continue;
      const wsfu = lw.load.get(n) ?? 0;
      if (wsfu <= 0) continue;
      const reading = readCurve(curve, wsfu);
      if (reading.beyondRange) beyond = true;
      const ceiling = most.get(n) ?? Number.POSITIVE_INFINITY;
      const byFixtures = branchCappedFlow(reading.gpm, ceiling) < reading.gpm;
      if (byFixtures) {
        capped = true;
        branchCappedCount += 1;
      } else {
        mainCurveCount += 1;
      }
      const gpm = byFixtures ? ceiling : reading.gpm;
      const spec = seg.size.shape === "pipe" ? specOfSize(seg.size) : null;
      const label = labelOf(model, seg);
      if (!spec) {
        findings.push({ code: "no_size_fits", severity: "warning", elementId: seg.id, message: `The ${label} isn't a listed pipe product, so it isn't sized; give it a material and spec` });
        continue;
      }
      const c = design.hazenC ?? spec.hazenWilliamsC;
      // Table 604.5: the branch to a single fixture is no smaller than the fixture's minimum.
      const childKids = lw.walk.children.get(n) ?? [];
      const fixtureNames = childKids.map((k) => partNameOf(model, k)).filter((x): x is string => x !== null);
      const named = fixtureNames.length === 1 && fixtureNames[0] ? supplyMinRow(fixtureNames[0]) : null;
      // A pipe ending at one fixture or load point is its fixture supply: Table 604.5 by name, else the table's usual 1/2 in.
      const endsAtFixture = childKids.length > 0 && childKids.every((k) => segOf(model, k) === null && (lw.walk.children.get(k) ?? []).length === 0);
      // So is every pipe that serves that one fixture alone, back to the main it tees off: 604.5 has the supply at the
      // table's size reach to within 30 in. of the fixture, so no piece between the main and the fixture is smaller.
      const only = sole.get(n);
      const soleName = only ? partNameOf(model, only) : null;
      const soleRow = only ? ((soleName ? supplyMinRow(soleName) : null) ?? { fixture: "fixture supply", minIn: USUAL_FIXTURE_MIN_IN }) : null;
      const minRow = named ?? soleRow ?? (endsAtFixture ? { fixture: "fixture supply", minIn: USUAL_FIXTURE_MIN_IN } : null);
      const sizes = [...spec.sizes].sort((a, b) => a.nominalIn - b.nominalIn);
      const fits = (s: (typeof sizes)[number]) => {
        const idIn = s.idMm / MM_PER_IN;
        const psi = hazenWilliamsPsiPer100Ft(gpm, c, idIn);
        const fps = gpm / 448.831 / ((Math.PI * (idIn / 12) ** 2) / 4);
        return { psi, fps, ok: (allowable === null || psi <= allowable + 1e-9) && fps <= vmax + 1e-9 };
      };
      const chosen = sizes.find((s) => (!minRow || s.nominalIn >= minRow.minIn - 1e-9) && fits(s).ok);
      const carries = `${round(wsfu, 2)} WSFU, ${round(gpm, 1)} gpm${byFixtures ? " (all its fixtures at once)" : ""}`;
      if (!chosen) {
        findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `No ${spec.name} size carries ${round(gpm, 1)} gpm on the ${label} within ${allowable === null ? "" : `${round(allowable, 3)} psi/100 ft and `}${vmax} ft/s` });
        continue;
      }
      const at = fits(chosen);
      const smallestOk = sizes.find((s) => fits(s).ok);
      const byFriction = sizes.find((s) => allowable === null || hazenWilliamsPsiPer100Ft(gpm, c, s.idMm / MM_PER_IN) <= allowable + 1e-9);
      const governs =
        minRow && smallestOk && chosen.nominalIn > smallestOk.nominalIn + 1e-9
          ? `Table 604.5 minimum (${minRow.fixture})`
          : allowable === null || (byFriction && byFriction.nominalIn < chosen.nominalIn - 1e-9)
            ? `velocity ${vmax} ft/s`
            : `friction ${round(allowable, 3)} psi/100 ft`;
      const demandBasis = byFixtures ? ("fixture_sum_branch" as const) : ("hunter_main" as const);
      const demandNote = byFixtures
        ? `Branch-level demand: connected fixture sum (${round(gpm, 1)} gpm) caps building-level ${curve.label} reading (${round(reading.gpm, 1)} gpm for ${round(wsfu, 2)} WSFU)`
        : `Main-level demand: ${curve.label} applied to ${round(wsfu, 2)} cumulative WSFU = ${round(gpm, 1)} gpm`;
      proposals.push(proposalOf(seg, label, "water", chosen.nominalIn, carries, governs, { frictionPsiPer100Ft: round(at.psi, 3), velocityFps: round(at.fps, 2), demandBasis, demandNote }));
    }
  }
  const demandNotes: string[] = [];
  if (designPoint) {
    demandNotes.push(`Main-level Hunter demand: ${designPoint.wsfu} total WSFU at the source = ${designPoint.gpm} gpm on ${curve.label} (${mainCurveCount} main/header segment${mainCurveCount === 1 ? "" : "s"}).`);
  }
  if (capped) {
    const capCite = methodCite("Fixture flow ceiling", "a pipe never carries more than every fixture it serves running at once: Table 604.3 flow by fixture, else the fixture's own units on the Hunter fit (1.47 FU^0.735, verify for permit work)");
    cites.push(capCite);
    steps.push({ label: "Small branches", detail: `${curve.label} reads a building's demand; on a branch serving a few fixtures that reading is more than those fixtures can draw, so the branch carries their sum instead`, cite: [capCite, curve.cite] });
    demandNotes.push(`Branch-level fixture demand: ${branchCappedCount} small branch${branchCappedCount === 1 ? "" : "es"} capped at simultaneous connected fixture flow (Table 604.3 / fixture ceiling) instead of the building-level Hunter curve.`);
  }
  if (beyond) findings.push({ code: "beyond_curve", severity: "warning", elementId: system.id, message: `Some pipes carry more fixture units than ${curve.label} reaches; their flow is held at the curve's end. Use a curve that covers the load.` });
  changeFindings(proposals, findings);
  if (designPoint) steps.push({ label: "Design point", detail: `${designPoint.wsfu} WSFU at the source: ${designPoint.gpm} gpm on ${curve.label}`, cite: [curve.cite] });
  return {
    ok: true,
    sizing: {
      ...base,
      curve: { id: curve.id, label: curve.label },
      designPoint,
      availablePsi: available,
      allowablePsiPer100Ft: allowable === null ? null : round(allowable, 3),
      developedLengthFt: developed > 0 ? round(developed, 1) : null,
      totalLoad: round(total, 2),
      ...(flowTestResult ? { flowTest: flowTestResult } : {}),
      ...(demandNotes.length > 0 ? { demandNotes } : {}),
      proposals: proposals.sort((a, b) => a.segmentId.localeCompare(b.segmentId)),
      findings,
    },
    steps,
    cites,
  };
}

// ------------------------------------------------------------------ DHWR recirculation loop

function sizeDhwr(model: ModelState, system: MepSystem, ipc: IpcEdition, mode: ReturnType<typeof systemSizingMode>): SizingOutcome {
  const findings: PipeSizingFinding[] = [];
  const steps: CalcStep[] = [];
  const design = mergePipeDesign(undefined, system.design?.pipe);
  const codeRules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(model.elements));
  const dhwrDesign = resolveDhwrDesign(model.elements, system, design);
  const tempF = design.waterTempF ?? PIPE_DESIGN_DEFAULTS.hotWaterTempF;
  const ambientF = dhwrDesign.ambientTempF ?? DHWR_DEFAULT_AMBIENT_TEMP_F;
  const deltaTF = dhwrDesign.deltaTF ?? DHWR_DEFAULT_DELTA_T_F;
  const vmax = dhwrDesign.maxVelocityFps ?? design.maxVelocityFps ?? codeRules.water.maxDhwrVelocityFps;
  const maxFriction = dhwrDesign.maxFrictionPsiPer100Ft ?? null;
  const fitAllowPct = dhwrDesign.fittingAllowancePct ?? DHWR_DEFAULT_FITTING_ALLOWANCE_PCT;
  const velCite = methodCite("DHWR velocity limit", `${vmax} ft/s hot water recirculation`, dhwrDesign.maxVelocityFps || design.maxVelocityFps ? "system setting" : "ASPE / PermitZIP default (verify for permit work)");
  const hazenCite = methodCite("Hazen–Williams", "psi per 100 ft = 4.52 Q^1.852 / (C^1.852 d^4.8704) x 100");
  const heatCite = methodCite("DHWR loop flow", "Q_recirc = Q_heat_loss / (500 × ΔT)", "ASPE Plumbing Engineering Design Handbook");
  const cites: Citation[] = [velCite, hazenCite, heatCite, ipcCite(ipc, "water_sizing")];

  const pieces = walks(model, system, findings);
  const segList = segmentsOf(model, system);
  const connectedParts: PartInstance[] = [];
  const seenParts = new Set<string>();
  let walkedRootFlow = 0;
  for (const lw of pieces) {
    walkedRootFlow = Math.max(walkedRootFlow, lw.load.get(lw.root) ?? 0);
    for (const n of lw.walk.order) {
      if (!n.includes("#")) continue;
      const part = model.elements[pipeNodeId(n)];
      if (part?.kind === "part" && !seenParts.has(part.id)) {
        seenParts.add(part.id);
        connectedParts.push(part);
      }
    }
  }
  const pumpPart = extractRecircPumpPart(model.elements, connectedParts);
  const bufferTank = extractBufferTankMetadata(model.elements, connectedParts, dhwrDesign);
  const loopLengthFt = segList.reduce((sum, s) => sum + lengthFt(s), 0);
  const returnPipeLossBtuh = segList.reduce((sum, s) => sum + pipeSegmentHeatLossBtuh(s, tempF, ambientF, dhwrDesign.heatLossBtuhPerFt), 0);
  let pipeHeatLossBtuh = returnPipeLossBtuh;
  let supplyLengthIncludedFt = 0;
  if (dhwrDesign.heatLossBtuh !== undefined) {
    pipeHeatLossBtuh = dhwrDesign.heatLossBtuh;
    supplyLengthIncludedFt = dhwrDesign.supplyLoopLengthFt ?? 0;
  } else if (dhwrDesign.supplyLoopLengthFt !== undefined && loopLengthFt > 0) {
    supplyLengthIncludedFt = dhwrDesign.supplyLoopLengthFt;
    pipeHeatLossBtuh = returnPipeLossBtuh + supplyLengthIncludedFt * (returnPipeLossBtuh / loopLengthFt);
  }
  const bufferLossBtuh = bufferTank?.standbyLossBtuh ?? 0;
  const totalHeatLossBtuh = pipeHeatLossBtuh + bufferLossBtuh;
  const pumpExplicit = pumpPart ? dhwrPartFlowGpm(model.elements, pumpPart) : null;

  let designFlowGpm = 0;
  let flowBasis: "explicit_gpm" | "heat_loss_delta_t" = "heat_loss_delta_t";
  if (dhwrDesign.designFlowGpm !== undefined && dhwrDesign.designFlowGpm > 0) {
    designFlowGpm = dhwrDesign.designFlowGpm;
    flowBasis = "explicit_gpm";
  } else if (walkedRootFlow > 0) {
    designFlowGpm = walkedRootFlow;
    flowBasis = "explicit_gpm";
  } else if (pumpExplicit !== null && pumpExplicit > 0 && dhwrDesign.heatLossBtuh === undefined && dhwrDesign.heatLossBtuhPerFt === undefined && dhwrDesign.deltaTF === undefined) {
    designFlowGpm = pumpExplicit;
    flowBasis = "explicit_gpm";
  } else if (totalHeatLossBtuh > 0) {
    designFlowGpm = totalHeatLossBtuh / (500 * deltaTF);
    flowBasis = "heat_loss_delta_t";
  }

  steps.push({
    label: "Recirculation flow",
    detail:
      flowBasis === "explicit_gpm"
        ? `${round(designFlowGpm, 2)} gpm (explicit loop flow)`
        : `${round(totalHeatLossBtuh, 0)} Btu/h (${round(pipeHeatLossBtuh, 0)} piping${bufferLossBtuh > 0 ? ` + ${round(bufferLossBtuh, 0)} buffer tank` : ""}) / (500 × ${deltaTF} °F ΔT) = ${round(designFlowGpm, 2)} gpm`,
    cite: [heatCite],
  });
  if (bufferTank) {
    steps.push({
      label: "Buffer tank",
      detail: `${bufferTank.label}${bufferTank.volumeGal !== null ? `, ${bufferTank.volumeGal} gal` : ""}${bufferTank.standbyLossBtuh > 0 ? `, ${bufferTank.standbyLossBtuh} Btu/h standby loss` : ""}`,
      cite: [heatCite],
    });
  }

  const proposals: PipeSizeProposal[] = [];
  let proposedPipeFrictionPsi = 0;
  let deviceLossPsi = 0;
  let missingLoss = false;
  for (const seg of segList) {
    const spec = seg.size.shape === "pipe" ? specOfSize(seg.size) : null;
    const label = labelOf(model, seg);
    if (!spec) {
      missingLoss = true;
      findings.push({ code: "no_size_fits", severity: "warning", elementId: seg.id, message: `The ${label} isn't a listed pipe product, so it isn't sized; give it a material and spec` });
      continue;
    }
    const c = design.hazenC ?? spec.hazenWilliamsC;
    const sizes = [...spec.sizes].filter((s) => s.nominalIn >= USUAL_FIXTURE_MIN_IN - 1e-9).sort((a, b) => a.nominalIn - b.nominalIn);
    const fits = (s: (typeof sizes)[number]) => {
      const idIn = s.idMm / MM_PER_IN;
      const psi = hazenWilliamsPsiPer100Ft(designFlowGpm, c, idIn);
      const fps = designFlowGpm / 448.831 / ((Math.PI * (idIn / 12) ** 2) / 4);
      return { psi, fps, ok: fps <= vmax + 1e-9 && (maxFriction === null || psi <= maxFriction + 1e-9) };
    };
    const chosen = sizes.find((s) => fits(s).ok);
    const carries = `${round(designFlowGpm, 2)} gpm (${flowBasis === "heat_loss_delta_t" ? `${round(totalHeatLossBtuh, 0)} Btu/h @ ${deltaTF} °F ΔT` : "explicit DHWR"})`;
    if (!chosen) {
      missingLoss = true;
      findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `No ${spec.name} size carries ${round(designFlowGpm, 2)} gpm on ${label} within ${vmax} ft/s${maxFriction !== null ? ` and ${maxFriction} psi/100 ft` : ""}` });
      continue;
    }
    const at = fits(chosen);
    proposedPipeFrictionPsi += (at.psi * lengthFt(seg)) / 100;
    for (const id of seg.branches) {
      const fit = model.elements[id];
      if (fit?.kind !== "run_fitting" || fit.fittingType !== "accessory" || fit.host?.segmentId !== seg.id || seg.size.shape !== "pipe") continue;
      const loss = requiredAccessoryLossPsi(system, fit, { ...seg.size, nominalMm: chosen.nominalIn * MM_PER_IN }, designFlowGpm, design, tempF);
      if (loss === null) {
        missingLoss = true;
        findings.push({ code: "missing_fitting_loss", severity: "warning", elementId: fit.id, message: "Inline valve loss is omitted. Supply a verified coefficient for the selected setting before relying on pump duty." });
      } else deviceLossPsi += loss;
    }
    const byVelocity = sizes.find((s) => designFlowGpm / 448.831 / ((Math.PI * (s.idMm / MM_PER_IN / 12) ** 2) / 4) <= vmax + 1e-9);
    const governs =
      chosen.nominalIn <= USUAL_FIXTURE_MIN_IN + 1e-9 && at.fps < vmax * 0.5
        ? `minimum DHWR size (1/2")`
        : maxFriction !== null && byVelocity && byVelocity.nominalIn < chosen.nominalIn - 1e-9
          ? `friction ${maxFriction} psi/100 ft`
          : `velocity ${vmax} ft/s`;
    const demandNote = `DHWR loop demand: ${round(designFlowGpm, 2)} gpm (${flowBasis === "heat_loss_delta_t" ? "heat loss / ΔT" : "explicit flow"}), sized at ≤ ${vmax} ft/s`;
    proposals.push(proposalOf(seg, label, "dhwr_return", chosen.nominalIn, carries, governs, { frictionPsiPer100Ft: round(at.psi, 3), velocityFps: round(at.fps, 2), demandBasis: "dhwr_loop", demandNote }));
  }

  for (const part of connectedParts) {
    if (pumpPart && part.id === pumpPart.id) continue;
    const drop = resolveDevicePressureDrop(model.elements, part, designFlowGpm);
    if (drop && "issue" in drop) {
      missingLoss = true;
      findings.push({ code: "missing_device_loss", severity: "warning", elementId: part.id, message: drop.issue });
    } else if (drop) deviceLossPsi += drop.lossPsi;
  }
  const loopFrictionPsi = proposedPipeFrictionPsi * (1 + fitAllowPct / 100);
  const totalHeadPsi = loopFrictionPsi + deviceLossPsi;
  const totalHeadFt = totalHeadPsi / WATER_STATIC_PSI_PER_FT;
  const pump = buildDhwrPumpMetadata(model.elements, pumpPart, designFlowGpm, totalHeadFt, dhwrDesign, missingLoss);
  if (pump) {
    const message = dhwrPumpIssue(pump, designFlowGpm, totalHeadFt);
    if (message) findings.push({
      code: pump.meetsDuty === false ? "pump_undersized" : "pump_duty_unknown",
      severity: pump.meetsDuty === false ? "error" : "warning",
      elementId: pump.elementId,
      message,
    });
  }
  steps.push({
    label: "Loop head & pump duty",
    detail: `${missingLoss ? "Incomplete head. " : ""}${round(designFlowGpm, 2)} gpm @ ${round(totalHeadFt, 2)} ft head (${round(totalHeadPsi, 3)} psi: ${round(loopFrictionPsi, 3)} psi piping + ${fitAllowPct}% fittings${deviceLossPsi > 0 ? ` + ${round(deviceLossPsi, 3)} psi inline devices` : ""})${pump ? `; ${pump.external ? "external" : "integral"} pump ${pump.label}${pump.meetsDuty === true ? " meets duty" : pump.meetsDuty === false ? " is undersized" : ""}` : ""}`,
    cite: [hazenCite],
  });

  const dhwrSummary: NonNullable<PipeSystemSizing["dhwr"]> = {
    ...(missingLoss ? { incompleteHead: true } : {}),
    flowBasis,
    designFlowGpm: round(designFlowGpm, 3),
    deltaTF,
    waterTempF: tempF,
    ambientTempF: ambientF,
    pipeHeatLossBtuh: round(pipeHeatLossBtuh, 1),
    bufferTankLossBtuh: round(bufferLossBtuh, 1),
    totalHeatLossBtuh: round(totalHeatLossBtuh, 1),
    loopLengthFt: round(loopLengthFt, 2),
    supplyLengthIncludedFt: round(supplyLengthIncludedFt, 2),
    loopFrictionPsi: round(loopFrictionPsi, 4),
    deviceLossPsi: round(deviceLossPsi, 4),
    totalHeadPsi: round(totalHeadPsi, 4),
    totalHeadFt: round(totalHeadFt, 2),
    maxVelocityFps: vmax,
    pump,
    bufferTank,
  };
  changeFindings(proposals, findings);
  return {
    ok: true,
    sizing: {
      systemId: system.id,
      systemName: system.name,
      systemKind: system.systemKind,
      service: "dhwr",
      sizingMode: mode.mode,
      sizingModeFrom: mode.from,
      curve: null,
      designPoint: null,
      availablePsi: null,
      allowablePsiPer100Ft: maxFriction,
      maxVelocityFps: vmax,
      developedLengthFt: loopLengthFt > 0 ? round(loopLengthFt, 1) : null,
      totalLoad: round(designFlowGpm, 2),
      dhwr: dhwrSummary,
      proposals: proposals.sort((a, b) => a.segmentId.localeCompare(b.segmentId)),
      findings,
    },
    steps,
    cites,
  };
}

// ------------------------------------------------------------------ sanitary

const minSlope = (nominalIn: number) => TABLE_704_1.find((b) => nominalIn <= b.maxNominalIn + 1e-9)?.inPerFt ?? 0.0625;

/**
 * The smallest drain for its fixture units at the slope it is drawn at
 * (null slope: level, so each size at its Table 704.1 minimum). A size whose
 * minimum slope is steeper than the drawn fall doesn't qualify. `intervalDfu`:
 * the most entering one branch interval of a stack.
 */
function drainSize(role: PipeSizingRole, dfu: number, slope: RunSegment | null, closet: boolean, systemMinSlope: (nominalIn: number) => number = () => 0, intervalDfu = 0): number | null {
  const required = (nominalIn: number) => Math.max(minSlope(nominalIn), systemMinSlope(nominalIn));
  const eligible = (size: number) => slope === null || slopeMeets(slope, required(size));
  if (role === "building_drain") {
    for (const row of TABLE_710_1_1) {
      if (closet && row.nominalIn < BUILDING_DRAIN_MIN_WITH_WC_IN) continue;
      if (!eligible(row.nominalIn)) continue;
      const idx = slopeColumn(TABLE_710_1_1_SLOPES, slope ?? required(row.nominalIn));
      const max = idx < 0 ? null : row.maxDfu[idx];
      if (max !== null && max !== undefined && max >= dfu) return row.nominalIn;
    }
    return null;
  }
  if (role === "stack") return stackRowFor(dfu, 1, intervalDfu)?.nominalIn ?? null;
  return TABLE_710_1_2.find((r) => r.branch >= dfu && eligible(r.nominalIn))?.nominalIn ?? null;
}

interface StackConnection {
  readonly heightMm: number;
  readonly dfu: number;
}

/**
 * What enters each stack of a drainage walk, and where: for every piece of a
 * stack, the connections at it and above it. A fixture drop is not a stack.
 *
 * - A pipe entering the top of a stack that carries another stack is that stack
 *   carried over by a long offset, not a branch: only the total governs it.
 * - A typical unit drawn once joins at one height and its copies at others, so
 *   an interval counts the drawn copy alone (`typicalAt` says where).
 */
function stackConnections(model: ModelState, lw: PipeLoadWalk): { readonly chainOf: ReadonlyMap<string, VerticalChain>; readonly entering: ReadonlyMap<string, readonly StackConnection[]>; readonly typicalAt: ReadonlySet<string> } {
  const chainOf = new Map<string, VerticalChain>();
  for (const n of lw.walk.order) {
    if (chainOf.has(n) || segOf(model, n) === null) continue;
    const chain = stackChainAt(model.elements, n as ElementId);
    if (chain) for (const id of [...chain.pieces, ...chain.offsets, ...chain.fittings]) chainOf.set(id, chain);
  }
  // A branch can leave its typical at any fitting before reaching the
  // stack. Sum each drawn load once through the whole walk and carry that
  // boundary separately. lw.load still contains the expanded system totals.
  const drawn = accumulateBelow(
    lw.walk.order,
    n => lw.walk.children.get(n) ?? [],
    n => ({ dfu: lw.own.get(n) ?? 0, repeated: false }),
    {
      empty: () => ({ dfu: 0, repeated: false }),
      add: (a, b) => ({ dfu: a.dfu + b.dfu, repeated: a.repeated || b.repeated }),
    },
    (child, parent, load) => load.dfu > 0 && typicalEdgeFactor(model.elements, child, parent) !== 1
      ? { dfu: load.dfu, repeated: true } : load,
  );
  const entering = new Map<string, readonly StackConnection[]>();
  const typicalAt = new Set<string>();
  const carriesStack = new Set<string>();
  for (let i = lw.walk.order.length - 1; i >= 0; i--) {
    const n = lw.walk.order[i];
    if (n === undefined) continue;
    const kids = lw.walk.children.get(n) ?? [];
    const chain = chainOf.get(n);
    if (chain || kids.some((k) => carriesStack.has(k))) carriesStack.add(n);
    if (!chain) continue;
    const here: StackConnection[] = [];
    for (const k of kids) {
      const branch = drawn.get(k);
      if (!branch || branch.dfu <= 0) continue;
      const expandsHere = typicalEdgeFactor(model.elements, k, n) !== 1;
      if (chainOf.get(k) === chain) {
        const above = entering.get(k) ?? [];
        if (expandsHere && above.length > 0) typicalAt.add(n);
        here.push(...above);
        continue;
      }
      const fitting = model.elements[k];
      const hosted = fitting?.kind === "run_fitting" && fitting.host?.segmentId === n;
      if (!hosted && carriesStack.has(k)) continue;
      if (expandsHere || branch.repeated) typicalAt.add(n);
      here.push({ heightMm: connectionHeightMm(model, n, k), dfu: branch.dfu });
    }
    entering.set(n, here);
  }
  return { chainOf, entering, typicalAt };
}

/** How high `child` joins `member` of a stack, above project zero: where its fitting sits on the pipe, else the pipe's upper end. */
function connectionHeightMm(model: ModelState, member: string, child: string): number {
  const el = model.elements[member];
  if (el?.kind === "run_fitting") return levelElevationOf(model.elements, el.levelId) + el.position.z;
  if (el?.kind !== "run_segment") return 0;
  const fitting = model.elements[child];
  const base = levelElevationOf(model.elements, el.levelId);
  if (fitting?.kind !== "run_fitting" || fitting.host?.segmentId !== member) return base + Math.max(el.start.z, el.end.z);
  const along = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y, el.end.z - el.start.z);
  return base + el.start.z + (along > 0 ? ((el.end.z - el.start.z) * fitting.host.s) / along : 0);
}

/** Outfalls receive flow. A missing fixture-unit value there is not an unread load. */
export function isUnknownDrainLoad(model: Pick<ModelState, "elements">, finding: PipeSizingFinding): boolean {
  if (finding.code !== "walk" || finding.severity !== "warning") return false;
  const el = finding.elementId ? model.elements[finding.elementId] : undefined;
  return !(el && outfallOf(el, model.elements));
}

function sizeDrainage(model: ModelState, system: MepSystem, ipc: IpcEdition, mode: ReturnType<typeof systemSizingMode>): SizingOutcome {
  const findings: PipeSizingFinding[] = [];
  const steps: CalcStep[] = [];
  const cites: Citation[] = [ipcCite(ipc, "building_drain"), ipcCite(ipc, "branch_stack"), ipcCite(ipc, "stack_reduction"), ipcCite(ipc, "drain_slope")];
  const proposals: PipeSizeProposal[] = [];
  let total = 0;
  let intervalsNoted = false;
  let stricterNoted = false;
  const effectiveSystemMinSlope = (nominalIn: number): number => leastSlopeFor(model.elements, system, nominalIn);
  const pieces = walks(model, system, findings);
  // Where the walk warned (a fixture with no drainage fixture units): what drains from there is unknown, not zero.
  const unknownLoadAt = new Set(findings.filter((f) => f.elementId !== null && isUnknownDrainLoad(model, f)).map((f) => f.elementId as string));
  for (const lw of pieces) {
    const order = lw.walk.order;
    const kids = (n: string) => lw.walk.children.get(n) ?? [];
    // Upstream is down the tree: the outfall is the root, fixtures are leaves.
    const stackBelow = new Map<string, boolean>();
    const closetBelow = new Map<string, boolean>();
    // The largest waste connection a typical load point upstream writes (in.): the drain it shares is never smaller (704.2).
    const wasteBelow = new Map<string, number>();
    // An unread load or connection invalidates the shared path to the outfall, even alongside known loads.
    const unknownBelow = new Set<string>();
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i];
      if (n === undefined) continue;
      const seg = segOf(model, n);
      const drains = drainConnectionOf(model, system, n);
      // The DFU threshold applies only to missing closet information.
      // An explicit minimum that cannot be read blocks sizing independently.
      const ownDfu = lw.own.get(n) ?? 0;
      const missingMinimum = drains.wasteIn <= 0 || (drains.typical?.missingWaste && drains.wasteIn < DRAIN_MIN_WITH_WC_IN);
      const unclear = ownDfu >= TYPICAL_LOAD_CLOSET_DFU && missingMinimum && !drains.names.some((name) => WATER_CLOSET.test(name));
      if (drains.typical?.unreadableWaste) {
        unknownBelow.add(n);
        const load = unclear ? ` carries ${round(ownDfu, 2)} DFU but doesn't say whether it includes a water closet and` : "";
        findings.push({ code: "walk", severity: "warning", elementId: drains.typical.id, message: `${drains.typical.label}${load} has a waste connection written as ${drains.typical.unreadableWaste}. Give its size in inches. Drains below it are left as drawn.` });
      } else if (drains.typical && unclear) {
        unknownBelow.add(n);
        findings.push({ code: "walk", severity: "warning", elementId: drains.typical.id, message: `${drains.typical.label} carries ${round(ownDfu, 2)} DFU but doesn't say whether it includes a water closet: its drains are left as drawn. Name the water closet on it or give its waste connection in inches (sizes.w: '3"'), so no drain below it is sized under 3 in.` });
      }
      if (unknownLoadAt.has(n.includes("#") ? pipeNodeId(n) : n)) unknownBelow.add(n);
      else if (kids(n).some((k) => unknownBelow.has(k))) unknownBelow.add(n);
      stackBelow.set(n, (seg !== null && isVerticalLeg({ x: seg.end.x - seg.start.x, y: seg.end.y - seg.start.y, z: seg.end.z - seg.start.z })) || kids(n).some((k) => stackBelow.get(k) === true));
      closetBelow.set(n, drains.names.some((name) => WATER_CLOSET.test(name)) || kids(n).some((k) => closetBelow.get(k) === true));
      wasteBelow.set(n, Math.max(drains.wasteIn, ...kids(n).map((k) => wasteBelow.get(k) ?? 0)));
    }
    // The trunk: from the outfall, always into the branch carrying the most.
    const trunk = new Set<string>();
    for (let n: string | undefined = lw.root; n !== undefined; ) {
      trunk.add(n);
      const next: string | undefined = [...kids(n)].sort((a, b) => (lw.load.get(b) ?? 0) - (lw.load.get(a) ?? 0) || a.localeCompare(b))[0];
      n = next;
    }
    const stacks = stackConnections(model, lw);
    for (const at of [...stacks.typicalAt].sort()) {
      const peak = Math.max(0, ...branchIntervalLoads(stacks.entering.get(at) ?? []));
      findings.push({ code: "walk", severity: "info", elementId: at, message: `A typical unit joins this stack. Its total counts every copy. The branch interval check counts the drawn copy only. The largest drawn interval here carries ${round(peak, 2)} DFU. Check any interval that takes more than one copy.` });
    }
    total = Math.max(total, ...order.map((n) => lw.load.get(n) ?? 0));
    const required = new Map<string, { inches: number; role: PipeSizingRole; carries: string; governs: string }>();
    for (const n of order) {
      const seg = segOf(model, n);
      if (!seg) continue;
      const dfu = lw.load.get(n) ?? 0;
      const vertical = isVerticalLeg({ x: seg.end.x - seg.start.x, y: seg.end.y - seg.start.y, z: seg.end.z - seg.start.z });
      const below = kids(n).some((k) => stackBelow.get(k) === true);
      const role: PipeSizingRole = vertical ? "stack" : trunk.has(n) || below ? "building_drain" : "horizontal_branch";
      const slope = vertical ? null : slopeInPerFt(seg);
      const label = labelOf(model, seg);
      if (!vertical && (slope ?? 0) <= 0) findings.push({ code: "level_drain", severity: "error", elementId: seg.id, message: `The ${label} is level; a drain needs fall (Table 704.1). Sized at the minimum slope for now.` });
      if (role === "stack" && !intervalsNoted) {
        intervalsNoted = true;
        findings.push({ code: "walk", severity: "info", elementId: seg.id, message: "Stacks are sized as three branch intervals or fewer (Table 710.1(2))." });
      }
      const closet = closetBelow.get(n) === true;
      const wasteIn = wasteBelow.get(n) ?? 0;
      const drawnSlope = slope !== null && slope > 0 ? seg : null;
      if (drawnSlope && dfu > 0) checkSlopePrecision(seg, label, [...TABLE_710_1_1_SLOPES, effectiveSystemMinSlope(nominalInOf(seg.size))], findings);
      const intervalDfu = role === "stack" ? Math.max(0, ...branchIntervalLoads(stacks.entering.get(n) ?? [])) : 0;
      const sizeIn = drainSize(role, dfu, drawnSlope, closet, effectiveSystemMinSlope, intervalDfu);
      const byCodeAlone = drainSize(role, dfu, drawnSlope, closet, undefined, intervalDfu);
      if (sizeIn !== null && byCodeAlone !== null && sizeIn > byCodeAlone + 1e-9 && !stricterNoted) {
        stricterNoted = true;
        findings.push({ code: "system_slope_rule", severity: "warning", elementId: system.id, message: `${system.name}'s minimum slopes are steeper than Table 704.1 (this project's ${inPerFtLabel(effectiveSystemMinSlope(byCodeAlone))} for ${nominalLabel(byCodeAlone)}" against the code's ${inPerFtLabel(minSlope(byCodeAlone))}), so some drains are sized a size up to keep their drawn fall. Set the system's or the project's minimum slopes from Table 704.1 to size them at the code's minimum.` });
      }
      const carries = `${round(dfu, 2)} DFU${slope !== null ? ` at ${round(slope, 3)} in/ft` : ""}`;
      if (unknownBelow.has(n)) {
        const reason = dfu <= 0 ? "drains a fixture with no drainage fixture units" : "has an upstream load or waste connection that could not be checked";
        findings.push({ code: "not_sized_here", severity: "warning", elementId: seg.id, message: `The ${label} ${reason}, so it isn't sized. Check the fixture units and waste connections, then size again.` });
        continue;
      }
      if (sizeIn === null) {
        // Nothing drains through it (a capped stub, a future connection): no load is beyond a table, so it is left as drawn and not reported.
        if (dfu <= 0) continue;
        const byTotal = role === "stack" && drainSize(role, dfu, null, closet) !== null;
        findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: byTotal ? `${round(intervalDfu, 2)} DFU into one branch interval of the ${label} is beyond Table 710.1(2)` : `${carries} on the ${label} is beyond Table ${role === "building_drain" ? "710.1(1)" : "710.1(2)"}${role === "building_drain" ? " at that slope" : ""}` });
        continue;
      }
      // A water closet's horizontal branch and stack are at least 3 in. as well (704.2: its 3 in. connection isn't reduced downstream).
      const withCloset = closet && role !== "building_drain" ? Math.max(sizeIn, DRAIN_MIN_WITH_WC_IN) : sizeIn;
      // Nor is the waste connection a typical load point writes (a bath group's 3 in.).
      const inches = Math.max(withCloset, wasteIn);
      // Table 710.1(1) note a holds a building drain to 3 in. with a water closet; Table 710.1(2) has no such rule, so a branch or stack is held by 704.2.
      const belowCloset = withCloset > sizeIn ? "; 3 in. below a water closet (704.2)" : "";
      const byTotalIn = role === "stack" ? drainSize(role, dfu, null, closet) : null;
      const byInterval = byTotalIn !== null && sizeIn > byTotalIn ? `, ${round(intervalDfu, 2)} DFU into one branch interval` : "";
      const table = role === "building_drain" ? `Table 710.1(1)${closet ? ", 3 in. with a water closet" : ""}` : role === "stack" ? `Table 710.1(2), stack${byInterval}${belowCloset}` : `Table 710.1(2), horizontal branch${belowCloset}`;
      const governs = inches > withCloset + 1e-9 ? `a ${nominalLabel(wasteIn)} in. waste connection drains into it (704.2)` : table;
      required.set(n, { inches, role, carries, governs });
    }
    // IPC 704.2: never smaller than any pipe draining into it.
    const neverReduced = (): Map<string, number> => {
      const out = new Map<string, number>();
      const maxBelow = new Map<string, number>();
      for (let i = order.length - 1; i >= 0; i--) {
        const n = order[i];
        if (n === undefined) continue;
        const fromKids = Math.max(0, ...kids(n).map((k) => out.get(k) ?? maxBelow.get(k) ?? 0));
        maxBelow.set(n, fromKids);
        const own = required.get(n);
        if (own) out.set(n, Math.max(own.inches, fromKids));
      }
      return out;
    };
    let finalIn = neverReduced();
    // Table 710.1(2) note b: no part of a stack is under half the largest size the stack needs.
    const largestIn = new Map<VerticalChain, number>();
    for (const [n, own] of required) {
      const chain = own.role === "stack" ? stacks.chainOf.get(n) : undefined;
      if (chain) largestIn.set(chain, Math.max(largestIn.get(chain) ?? 0, finalIn.get(n) ?? own.inches));
    }
    for (const [n, own] of required) {
      const chain = own.role === "stack" ? stacks.chainOf.get(n) : undefined;
      const largest = chain ? (largestIn.get(chain) ?? 0) : 0;
      if (largest / 2 <= (finalIn.get(n) ?? own.inches) + 1e-9) continue;
      required.set(n, { ...own, inches: largest / 2, governs: `at least half the stack's largest size, ${nominalLabel(largest)} in. (Table 710.1(2), note b)` });
    }
    finalIn = neverReduced();
    for (const [n, own] of required) {
      const seg = segOf(model, n);
      if (!seg) continue;
      let inches = finalIn.get(n) ?? own.inches;
      const spec = seg.size.shape === "pipe" ? specOfSize(seg.size) : null;
      if (!spec) {
        findings.push({ code: "not_sized_here", severity: "warning", elementId: seg.id, message: `The ${labelOf(model, seg)} has no matching pipe product. Select a listed product before sizing it.` });
        continue;
      }
      const listed = [...spec.sizes].map((s) => s.nominalIn).sort((a, b) => a - b).find((s) => s >= inches - 1e-9);
      if (listed === undefined) {
        findings.push({ code: "no_size_fits", severity: "error", elementId: seg.id, message: `${spec?.name ?? "This pipe"} doesn't come as large as ${nominalLabel(inches)}" (the ${labelOf(model, seg)})` });
        continue;
      }
      const raised = inches > own.inches + 1e-9;
      inches = listed;
      proposals.push(proposalOf(seg, labelOf(model, seg), own.role, inches, own.carries, raised ? "a larger pipe drains into it (704.2)" : own.governs, { belowWaterCloset: closetBelow.get(n) === true }));
    }
  }
  cites.push(methodCite("Direction of flow", "a drain is never reduced in size in the direction of flow", "IPC 704.2"));
  steps.push({ label: "Drainage fixture units", detail: `${round(total, 2)} DFU at the outfall`, cite: [ipcCite(ipc, "dfu_fixtures")] });
  changeFindings(proposals, findings);
  return {
    ok: true,
    sizing: { systemId: system.id, systemName: system.name, systemKind: system.systemKind, service: "drainage", sizingMode: mode.mode, sizingModeFrom: mode.from, curve: null, designPoint: null, availablePsi: null, allowablePsiPer100Ft: null, maxVelocityFps: null, developedLengthFt: null, totalLoad: round(total, 2), proposals: proposals.sort((a, b) => a.segmentId.localeCompare(b.segmentId)), findings },
    steps,
    cites,
  };
}

/**
 * Each domestic water system's design point on its demand curve: the
 * fixture units at its source and the gpm the curve reads there. Needs no
 * code edition (the curve is the project's choice), so the chart draws
 * before the plumbing code is known.
 */
export function waterDesignPoints(model: ModelState): ReadonlyArray<{ readonly systemId: string; readonly systemName: string; readonly systemKind: SystemKind; readonly curve: DemandCurve | null; readonly curveNote: string | null; readonly wsfu: number; readonly gpm: number | null }> {
  const settings = projectSettingsOf(model);
  const out: Array<{ systemId: string; systemName: string; systemKind: SystemKind; curve: DemandCurve | null; curveNote: string | null; wsfu: number; gpm: number | null }> = [];
  for (const system of elementsOfKind(model.elements, "mep_system")) {
    if (system.domain !== "pipe" || pipeSizingService(system.systemKind) !== "water" || segmentsOf(model, system).length === 0) continue;
    const resolved = resolveDemandCurve(settings, system.design?.pipe?.demandCurve ? { demand_curve: system.design.pipe.demandCurve } : null);
    const curve = "curve" in resolved ? resolved.curve : null;
    let wsfu = 0;
    for (const lw of walks(model, system, [])) wsfu = Math.max(wsfu, ...lw.walk.order.map((n) => lw.load.get(n) ?? 0));
    out.push({ systemId: system.id, systemName: system.name, systemKind: system.systemKind, curve, curveNote: "reason" in resolved ? resolved.reason : null, wsfu: round(wsfu, 2), gpm: curve ? round(readCurve(curve, wsfu).gpm, 1) : null });
  }
  return out;
}

/** Size one domestic water or sanitary system. Returns the proposal, or why it can't. */
export function sizePipeSystem(model: ModelState, systemId: string, ipc: IpcEdition): SizingOutcome {
  const system = model.elements[systemId];
  if (system?.kind !== "mep_system" || system.domain !== "pipe") return { ok: false, reason: `${systemId} isn't a pipe system in this model.` };
  const service = pipeSizingService(system.systemKind);
  if (typeof service !== "string") return { ok: false, reason: `${system.name}: ${service.reason}` };
  if (segmentsOf(model, system).length === 0) return { ok: false, reason: `${system.name} has no pipe yet; route it first.` };
  const mode = systemSizingMode(model, system);
  if (service === "water") return sizeWater(model, system, ipc, projectSettingsOf(model), mode);
  if (service === "dhwr") return sizeDhwr(model, system, ipc, mode);
  if (service === "storm") return sizeStormSystem(model, system, ipc, mode);
  if (service === "vent") {
    const sanitary = new Map<string, PipeSystemSizing | null>();
    return sizeVentSystem(model, system, ipc, mode, (id) => {
      if (!sanitary.has(id)) {
        const s = model.elements[id];
        const r = s?.kind === "mep_system" && s.systemKind === "sanitary" ? sizeDrainage(model, s, ipc, systemSizingMode(model, s)) : null;
        sanitary.set(id, r?.ok ? r.sizing : null);
      }
      return sanitary.get(id) ?? null;
    });
  }
  return sizeDrainage(model, system, ipc, mode);
}

const sizeSystemInput = z.object({ system_id: z.string().min(1).max(200).describe("A domestic cold/hot water, hot water return (DHWR), sanitary, vent or storm pipe system (mep_system) id.") }).strict();

const TOTAL_LABEL: Readonly<Record<PipeSizingServiceKind, string>> = { water: "Fixture units at the source", dhwr: "Recirculation flow", drainage: "Drainage fixture units at the outfall", vent: "Drainage fixture units vented", storm: "Roof area drained, sq ft" };

export const sizeSystemCalc = defineCalc({
  id: "plumbing.size_system",
  version: "1.0.0",
  domain: "plumbing",
  title: "Water, DHWR, sanitary, vent and storm system sizing (plumbing code)",
  summary:
    "Sizes a drawn domestic water system (fixture units to gpm on its demand curve; friction within the pressure left after static head and the critical fixture over the developed length; velocity limit; Table 604.5 minimums), domestic hot water return (DHWR) loop (heat loss / ΔT or explicit gpm, velocity-limited sizing, loop head loss, recirc pump duty), sanitary system (DFU by Table 710.1(1) at slope for the building drain, 710.1(2) for branches and stacks, each stack by its total and by the most entering one branch interval, never smaller downstream or under half the stack's largest size), vent system (Table 906.1/906.2) or storm system (Table 1106.2/1106.3). Returns each pipe's needed size against the drawn size and findings. Proposes only; bim_size_pipes applies it, or auto-sizing when the system is set to auto.",
  codeFamily: "ipc",
  needsModel: true,
  input: sizeSystemInput,
  example: { system_id: "sys-cw" },
  run: (input, ctx) => {
    if (!isIpcEdition(ctx.code)) throw new Error("This calc needs the plumbing code pack.");
    if (!ctx.model) return { values: [], steps: [], issues: [{ severity: "error", message: "Give the model to size.", cite: [] }], detail: null };
    const r = sizePipeSystem(ctx.model, input.system_id, ctx.code);
    if (!r.ok) return { values: [], steps: [], issues: [{ severity: "error", message: r.reason, cite: [] }], detail: null };
    const s = r.sizing;
    const issues: CalcIssue[] = s.findings.filter((f) => f.code !== "oversized_pipe").map((f) => ({
      severity: f.severity, message: f.message, cite: r.cites.slice(0, 2), ...(f.elementId ? { elementIds: [f.elementId] } : {}),
    }));
    const values: CalcValue[] = [
      { key: "sizing_mode", label: "Auto-sizing", value: s.sizingMode === "auto" ? "on" : "off (check only)", unit: null, cite: [] },
      { key: "total", label: TOTAL_LABEL[s.service], value: s.totalLoad, unit: s.service === "water" ? "wsfu" : s.service === "dhwr" ? "gpm" : s.service === "storm" ? null : "dfu", cite: r.cites.slice(0, 1) },
      ...(s.designPoint ? [{ key: "design_gpm", label: "Design flow", value: s.designPoint.gpm, unit: "gpm" as const, cite: r.cites }] : []),
      ...(s.dhwr
        ? [
            { key: "recirc_gpm", label: "Recirculation flow", value: s.dhwr.designFlowGpm, unit: "gpm" as const, cite: r.cites },
            { key: "loop_head_ft", label: s.dhwr.incompleteHead ? "Loop head loss (incomplete)" : "Loop head loss", value: s.dhwr.totalHeadFt, unit: "ft" as const, cite: r.cites },
            { key: "heat_loss_btuh", label: "Loop heat loss", value: s.dhwr.totalHeatLossBtuh, unit: null, cite: r.cites },
          ]
        : []),
      ...(s.allowablePsiPer100Ft !== null ? [{ key: "allowable_psi_per_100ft", label: "Allowable friction", value: s.allowablePsiPer100Ft, unit: "psi_per_100ft" as const, cite: r.cites }] : []),
      { key: "pipes_to_resize", label: "Pipes that need another size", value: s.proposals.filter((p) => p.change !== "same").length, unit: null, cite: [] },
      ...s.proposals.filter((p) => p.change !== "same").map((p): CalcValue => ({ key: `size:${p.segmentId}`, label: `${p.label} (drawn ${p.current}")`, value: p.proposed, unit: "in", cite: r.cites })),
      ...s.proposals.filter((p) => p.change !== "same").map((p): CalcValue => ({ key: `size_nominal_in:${p.segmentId}`, label: `${p.label}, nominal inches`, value: p.proposedIn, unit: "in", cite: r.cites })),
    ];
    return { values, steps: r.steps, issues, detail: s };
  },
});
