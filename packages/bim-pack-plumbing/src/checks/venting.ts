import {
  elementsOfKind,
  isPumpedDischargeConnector,
  isVerticalLeg,
  levelElevationOf,
  loadPointTotals,
  nominalInOf,
  paramValue,
  primaryQuantity,
  resolveConnectors,
  runLabel,
  runNeighbours as systemRunNeighbours,
  serviceOf,
  sub3,
  type BimElement,
  type ElementId,
  type MepSystem,
  type ModelState,
  type PackParameterSet,
  type PartInstance,
  type PartTypeDefinition,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { isIpc2021Basis } from "@permitzip/bim-calc";
import { branchIntervalLoads } from "../calc/plumbing/branch-intervals";
import { ventPipeIndex } from "./vent-pipe-index";
import { isCleanoutFitting, isCleanoutPart } from "../drainage/cleanouts";
import { projectPlumbingSettings } from "../routing/pipe/plumbing-catalog";
import { resolvePlumbingCodeRulesFromEntry, type ResolvedPlumbingCodeRules } from "../routing/pipe/plumbing-settings";

/** Vents are read with the drains they relieve: a vent takeoff on a drain is followed onto that drain. */
const runNeighbours = (elements: Parameters<typeof systemRunNeighbours>[0], node: string): string[] => systemRunNeighbours(elements, node, { acrossSystems: true });

/**
 * Full IPC / configurable venting checks alongside wet venting (`wet-vent.ts`, IPC 912):
 *
 *  - **Circuit venting (IPC 914)**: battery of fixtures on a uniformly sized horizontal
 *    branch vented by a single circuit vent between the two most upstream fixtures;
 *    checks fixture count limit (default 8), minimum circuit vent size (default 2" and
 *    >= half the branch drain), and relief vent requirement when discharging to a stack
 *    receiving drainage from an upper story.
 *  - **Island fixture venting (IPC 916)**: under-counter loop / foot vent for island
 *    sinks & lavatories; prohibits water closets/urinals, requires return/foot vent
 *    rising above flood-level rim (or connected to a vent stack), and requires cleanout
 *    access on the island loop.
 *  - **Waste stack vent (IPC 913)**: unvented fixtures discharging into a waste stack whose
 *    stack vent carries it on up; checks eligibility (IPC 913.2: no water closets or urinals,
 *    no horizontal or vertical offsets between lowest and highest fixture drain connections),
 *    full-size stack vent (IPC 913.3), and per-branch-interval and total DFU caps (IPC Table
 *    913.4 or project override). A story limit is a project rule (`venting.stackVentMaxStories`),
 *    off by default: the IPC sets none.
 *  - **Single-stack vent system (IPC 917)**: stack-vented stacks carrying water closets (or
 *    explicitly tagged as single-stack vent systems); checks minimum 3" size and height-band
 *    eligibility (IPC Table 917.2: < 75 ft, 75 to < 160 ft, >= 160 ft), 3" stack 2-water-closet
 *    limit (IPC 917.2), full-size stack vent (IPC 917.2), and total connected DFU (IPC Table
 *    917.2 or project override).
 *
 * Every threshold is read from `resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(elements))`
 * so UPC, state-amended, and firm-specific rules work without hardcoding IPC-only numbers.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type VentingCheckKind = "circuit_vent" | "island_vent" | "stack_vent" | "trap_vent" | "vent_connection";

export type VentingFindingCode =
  | "circuit_vent_too_many_fixtures"
  | "circuit_vent_undersized"
  | "circuit_vent_relief_missing"
  | "island_vent_prohibited_fixture"
  | "island_vent_return_missing"
  | "island_vent_cleanout_missing"
  | "stack_vent_too_many_stories"
  | "stack_vent_undersized"
  | "stack_vent_oversized"
  | "stack_vent_nonuniform"
  | "stack_vent_table_size_unlisted"
  | "stack_vent_missing"
  | "stack_vent_over_dfu"
  | "stack_vent_branch_interval_over_dfu"
  | "stack_vent_prohibited_fixture"
  | "stack_vent_offset_between_fixtures"
  | "stack_vent_too_many_water_closets"
  | "stack_vent_single_stack_not_permitted"
  | "unvented_fixture_trap"
  | "vent_takeoff_below_centerline";

export interface VentingFinding {
  readonly kind: VentingCheckKind;
  readonly code: VentingFindingCode;
  readonly severity: "error" | "warning" | "info";
  readonly elementIds: readonly ElementId[];
  readonly anchorId: ElementId;
  readonly message: string;
  readonly cite: string;
  readonly fixHint: string;
}

/**
 * IPC Table 913.4: maximum DFU a waste stack vent may carry, by stack diameter (in.),
 * both within any one branch interval (`maxBranchIntervalDfu`; null = no limit) and
 * total for the stack (`maxTotalDfu`). Built-in values to check against the code adopted
 * for the permit work.
 */
const IPC_913_4_ROWS: ReadonlyArray<{
  readonly sizeIn: number;
  readonly maxBranchIntervalDfu: number | null;
  readonly maxTotalDfu: number;
}> = [
  { sizeIn: 1.5, maxBranchIntervalDfu: 1, maxTotalDfu: 2 },
  { sizeIn: 2, maxBranchIntervalDfu: 2, maxTotalDfu: 4 },
  { sizeIn: 2.5, maxBranchIntervalDfu: null, maxTotalDfu: 8 },
  { sizeIn: 3, maxBranchIntervalDfu: null, maxTotalDfu: 24 },
  { sizeIn: 4, maxBranchIntervalDfu: null, maxTotalDfu: 50 },
  { sizeIn: 5, maxBranchIntervalDfu: null, maxTotalDfu: 75 },
  { sizeIn: 6, maxBranchIntervalDfu: null, maxTotalDfu: 100 },
];

/**
 * IPC Table 917.2: maximum connected DFU on a single-stack vent system by stack diameter
 * (in.) and stack height band (< 75 ft, 75 ft to < 160 ft, >= 160 ft). `null` = NP (not
 * permitted). Built-in values to check against the code adopted for the permit work.
 */
const IPC_917_2_ROWS: ReadonlyArray<{
  readonly sizeIn: number;
  readonly under75Ft: number;
  readonly under160Ft: number | null;
  readonly atLeast160Ft: number | null;
}> = [
  { sizeIn: 3, under75Ft: 24, under160Ft: null, atLeast160Ft: null },
  { sizeIn: 4, under75Ft: 225, under160Ft: 24, atLeast160Ft: null },
  { sizeIn: 5, under75Ft: 480, under160Ft: 225, atLeast160Ft: 24 },
  { sizeIn: 6, under75Ft: 1015, under160Ft: 480, atLeast160Ft: 225 },
  { sizeIn: 8, under75Ft: 2320, under160Ft: 1015, atLeast160Ft: 480 },
  { sizeIn: 10, under75Ft: 4500, under160Ft: 2320, atLeast160Ft: 1015 },
  { sizeIn: 12, under75Ft: 8100, under160Ft: 4500, atLeast160Ft: 2320 },
  { sizeIn: 15, under75Ft: 13600, under160Ft: 8100, atLeast160Ft: 4500 },
];

const WATER_CLOSET_RE = /\b(water[- ]?closet|toilet|wc[- ]?f[tv]|wc)\b/i;
const URINAL_RE = /\burinals?\b/i;
export const WATER_CLOSET_OR_URINAL_RE = /\b(water[- ]?closet|toilet|urinal|wc[- ]?f[tv]|wc)\b/i;

function isWaterClosetPart(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  if (!def) return false;
  const starter = readPartParam(def, part, "default_connection_type");
  if (typeof starter === "string" && /^(WC|WC-FT|WC-FV)$/i.test(starter.trim())) return true;
  return WATER_CLOSET_RE.test(readPartText(def, part));
}

function isUrinalPart(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  if (!def) return false;
  const starter = readPartParam(def, part, "default_connection_type");
  if (typeof starter === "string" && /^UR$/i.test(starter.trim())) return true;
  return URINAL_RE.test(readPartText(def, part));
}

export function partDefOf(els: Elements, part: PartInstance): PartTypeDefinition | null {
  const t = els[part.typeId];
  return t?.kind === "part_type" ? t.definition : null;
}

export function readPartParam(def: PartTypeDefinition, part: PartInstance, name: string): unknown {
  const v = paramValue(def, part.values, name);
  if (v !== undefined) return v;
  if (name in part.values) return part.values[name];
  if (name in def.typeValues) return def.typeValues[name];
  return undefined;
}

export function readPartText(def: PartTypeDefinition, part: PartInstance): string {
  return [
    def.familyName,
    def.typeName,
    part.mark,
    String(readPartParam(def, part, "description") ?? ""),
    String(readPartParam(def, part, "note") ?? ""),
    String(readPartParam(def, part, "vent_method") ?? ""),
    part.planned?.note ?? "",
  ].join(" ");
}

function isVertical(seg: RunSegment): boolean {
  return isVerticalLeg(sub3(seg.end, seg.start));
}

function worldZ(els: Elements, levelId: string, localZ: number): number {
  return levelElevationOf(els, levelId) + localZ;
}

function isDrainSegment(els: Elements, el: BimElement | undefined): el is RunSegment {
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return false;
  const sys = els[el.systemId];
  return sys?.kind === "mep_system" && (sys.systemKind === "sanitary" || sys.systemKind === "grease_waste");
}

function isVentSegment(els: Elements, el: BimElement | undefined): el is RunSegment {
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return false;
  const sys = els[el.systemId];
  return sys?.kind === "mep_system" && serviceOf(sys.systemKind) === "vent";
}

/**
 * Where the vent pipes' ends are, read once per model: the checks below ask "which vent pipes end
 * near this point" for every branch and stack, and a scan of every pipe for each made them cost
 * (branches x pipes). The pipes keep the order `elementsOfKind` gives them, so findings come out
 * in the order they always did.
 */
interface VentEnds {
  /** Every vent pipe, in model order. */
  readonly segs: readonly RunSegment[];
  readonly byId: ReadonlyMap<string, number>;
  /** Pipe ends by plan cell: the pipe's place in `segs`, and the end's world position. */
  readonly cells: ReadonlyMap<string, readonly { readonly at: number; readonly x: number; readonly y: number; readonly z: number }[]>;
  /** Vent pipes linked to a part at either end, by the part's id. */
  readonly byPart: ReadonlyMap<string, readonly number[]>;
  /** The first load point attached to each part, as a scan in model order finds it. */
  readonly loadOfPart: ReadonlyMap<string, Extract<BimElement, { kind: "load_point" }>>;
}

const VENT_END_CELL_MM = 1000;
const ventEndsCache = new WeakMap<object, VentEnds>();

function ventEndsOf(els: Elements): VentEnds {
  const hit = ventEndsCache.get(els);
  if (hit) return hit;
  const segs = ventPipeIndex(els).vents;
  const byId = new Map<string, number>();
  const cells = new Map<string, { at: number; x: number; y: number; z: number }[]>();
  const byPart = new Map<string, number[]>();
  for (const [at, seg] of segs.entries()) {
    byId.set(seg.id, at);
    for (const end of ["start", "end"] as const) {
      const p = seg[end];
      const key = `${Math.floor(p.x / VENT_END_CELL_MM)}:${Math.floor(p.y / VENT_END_CELL_MM)}`;
      const entry = { at, x: p.x, y: p.y, z: worldZ(els, seg.levelId, p.z) };
      const list = cells.get(key);
      if (list) list.push(entry);
      else cells.set(key, [entry]);
      const linked = seg.links[end]?.elementId;
      if (linked && els[linked]?.kind === "part") {
        const mine = byPart.get(linked);
        if (!mine) byPart.set(linked, [at]);
        else if (mine[mine.length - 1] !== at) mine.push(at);
      }
    }
  }
  const loadOfPart = new Map<string, Extract<BimElement, { kind: "load_point" }>>();
  for (const lp of elementsOfKind(els, "load_point")) {
    if (lp.attachedPartId && !loadOfPart.has(lp.attachedPartId)) loadOfPart.set(lp.attachedPartId, lp);
  }
  const index: VentEnds = { segs, byId, cells, byPart, loadOfPart };
  ventEndsCache.set(els, index);
  return index;
}

/** The vent pipe ends in the plan cells a box (grown by `reach`) touches. */
function ventEndsNear(index: VentEnds, minX: number, minY: number, maxX: number, maxY: number, reach: number): { readonly at: number; readonly x: number; readonly y: number; readonly z: number }[] {
  const out: { at: number; x: number; y: number; z: number }[] = [];
  const x0 = Math.floor((minX - reach) / VENT_END_CELL_MM);
  const x1 = Math.floor((maxX + reach) / VENT_END_CELL_MM);
  const y0 = Math.floor((minY - reach) / VENT_END_CELL_MM);
  const y1 = Math.floor((maxY + reach) / VENT_END_CELL_MM);
  for (let cx = x0; cx <= x1; cx++) {
    for (let cy = y0; cy <= y1; cy++) {
      const list = index.cells.get(`${cx}:${cy}`);
      if (list) out.push(...list);
    }
  }
  return out;
}

/** In-line parts that hold water or move it (a trap, an interceptor, a pump or its basin): a drainage walk stops at them. */
const TRAPPING_INLINE_RE = /\b(interceptors?|separators?|traps?|pumps?|basins?|ejectors?|neutrali[sz]ers?|tanks?|sumps?|lift[- ]stations?|manholes?)\b/i;

/**
 * The pipes beyond an in-line drainage part that a walk reaches on one of its ports
 * (`part#port`): a cleanout or a backwater valve is part of the pipe it sits on, so
 * drainage and venting walks go on through it. Empty for a fixture, a part that holds or
 * moves water (a trap, an interceptor, a pump), a sewer connection, or a part the kernel
 * doesn't join through (`runNeighbours` gives no other port of the same part).
 */
export function throughInlineDrainPart(els: Elements, node: string): string[] {
  const hash = node.indexOf("#");
  if (hash < 0) return [];
  const part = els[node.slice(0, hash)];
  if (part?.kind !== "part" || isPlumbingFixturePart(els, part)) return [];
  const def = partDefOf(els, part);
  if (!def) return [];
  const role = readPartParam(def, part, "drainage_role");
  if (role === "sewer_connection" || role === "drain_outfall" || role === "sewage_pump") return [];
  if (!isCleanoutPart(els, part) && TRAPPING_INLINE_RE.test(`${def.familyName} ${def.typeName}`)) return [];
  const own = `${part.id}#`;
  const out: string[] = [];
  for (const sibling of runNeighbours(els, node)) {
    if (!sibling.startsWith(own)) continue;
    for (const beyond of runNeighbours(els, sibling)) if (!beyond.startsWith(own) && !out.includes(beyond)) out.push(beyond);
  }
  return out;
}

export function isPlumbingFixturePart(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  if (!def || def.category !== "plumbing_fixture") return false;
  if (isCleanoutPart(els, part)) return false;
  return resolveConnectors(def, part.values).some(
    (c) => c.domain === "pipe" && (c.systemKind === "sanitary" || c.systemKind === "grease_waste" || c.systemKind === "indirect_waste"),
  );
}

/** Pack parameter key marking whether a fixture, appliance or pump discharges by pumping action (IPC 706.3). */
export const PUMPED_DISCHARGE_PARAM = "plumbing_gas.pumped_discharge";

/** Pack parameter set contributed on `PARAMETER_SET_POINT` so any fixture, pipe accessory or equipment can be marked as pumped discharge. */
export const PUMPED_DISCHARGE_PARAMETERS: PackParameterSet = {
  id: "plumbing_gas.pumped_discharge",
  label: "Pumped discharge",
  parameters: [
    {
      key: PUMPED_DISCHARGE_PARAM,
      classes: ["mep.plumbing_fixture", "mep.pipe_accessory", "mep.equipment"],
      valueType: "boolean",
      group: "Drainage",
      label: "Pumped discharge",
      description: "Fixture or appliance discharges by pumping action (clothes washer, dishwasher, ejector, sump or condensate pump). Kept off short-pattern double sanitary tees (IPC 706.3).",
    },
  ],
};

/** Starter connection types whose discharge is known to be pumped by default (dishwasher, clothes washer, sump pump). */
const PUMPED_STARTER_RE = /^(DW|CW|WM|ACW|SP)(?:-|$)/i;

const DRAIN_DISCHARGE_SYSTEM_KINDS: ReadonlySet<string> = new Set([
  "sanitary",
  "grease_waste",
  "indirect_waste",
  "condensate",
  "storm",
  "plumbing_gas.force_main",
  "plumbing_gas.sump_discharge",
]);

/**
 * Whether `part` discharges by pumping action (IPC 706.3):
 *  1. explicit instance pack parameter `plumbing_gas.pumped_discharge` (`true` or `false` wins over type/starter defaults),
 *  2. explicit part/type parameter `pumped_discharge` (`boolean`, e.g. on starter dishwashers/pumps or custom part types),
 *  3. known pumped starter connection type (`DW`, `CW`, `WM`, `ACW`, `SP`, or prefixed variants such as `DW-AM16`),
 *  4. existing lifted-flow pump discharge connector (`isPumpedDischargeConnector` from `@permitzip/bim-kernel`).
 * A port-specific query requires a real drain outlet. A pump vent, supply or gravity inlet never qualifies.
 */
export function isPumpedDischargePart(els: Elements, part: PartInstance, connectorId?: string): boolean {
  const def = partDefOf(els, part);
  if (!def) return false;
  if (connectorId !== undefined) {
    const conn = def.connectors.find((c) => c.id === connectorId);
    if (!conn || conn.domain !== "pipe" || !DRAIN_DISCHARGE_SYSTEM_KINDS.has(conn.systemKind) || conn.flowDirection === "in") return false;
  }
  const packVal = part.values?.[PUMPED_DISCHARGE_PARAM];
  if (typeof packVal === "boolean") return packVal;
  const paramVal = readPartParam(def, part, "pumped_discharge");
  if (typeof paramVal === "boolean") return paramVal;
  const starter = readPartParam(def, part, "default_connection_type");
  if (typeof starter === "string" && PUMPED_STARTER_RE.test(starter.trim())) return true;
  if (connectorId !== undefined) {
    return isPumpedDischargeConnector(els, part, connectorId);
  }
  return def.connectors.some(
    (c) => c.domain === "pipe" && DRAIN_DISCHARGE_SYSTEM_KINDS.has(c.systemKind) && isPumpedDischargeConnector(els, part, c.id),
  );
}

/** A roof outlet must be declared by the placed part. A vent connector or a mark alone is insufficient. */
export function isDeclaredVentThroughRoof(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  const role = def && readPartParam(def, part, "default_connection_type");
  return part.planned === undefined && typeof role === "string" && role.trim().toUpperCase() === "VTR";
}

/** A placed air admittance valve, told by its starter type or its family and type names. A mark such as "AAV-1" alone is insufficient. */
export function isAirAdmittanceValvePart(els: Elements, valve: BimElement | undefined): valve is PartInstance {
  if (valve?.kind !== "part" || valve.planned !== undefined) return false;
  const def = partDefOf(els, valve);
  if (!def) return false;
  const role = readPartParam(def, valve, "default_connection_type");
  return (typeof role === "string" && /^AAV$/i.test(role.trim())) ||
    /\bair[\s-]+admittance[\s-]+valve\b/i.test(`${def.familyName} ${def.typeName}`) ||
    [def.familyName, def.typeName].some((name) => /^AAV$/i.test(name.trim()));
}

/** A valve on the fixture's own vent path. */
export function isAirAdmittanceVent(els: Elements, node: string, levelId: string): boolean {
  const hash = node.indexOf("#");
  if (hash < 0) return false;
  const valve = els[node.slice(0, hash)];
  if (!isAirAdmittanceValvePart(els, valve) || valve.levelId !== levelId) return false;
  const def = partDefOf(els, valve);
  if (!def) return false;
  const port = node.slice(hash + 1);
  return resolveConnectors(def, valve.values).some((c) => c.id === port && c.domain === "pipe" && serviceOf(c.systemKind) === "vent");
}

/**
 * A vent pipe, or for the individual trap check a modeled valve, is reached
 * through fittings alone. A fitting joined to nothing further is not a vent.
 */
function reachesVentThroughFittings(els: Elements, start: string, aavLevelId?: string): boolean {
  const seen = new Set<string>([start]);
  const queue: string[] = [start];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const el = els[id];
    if (isVentSegment(els, el)) return true;
    if (aavLevelId !== undefined && isAirAdmittanceVent(els, id, aavLevelId)) return true;
    if (el?.kind !== "run_fitting") continue;
    for (const nb of runNeighbours(els, id)) {
      if (seen.has(nb) || (aavLevelId === undefined && nb.includes("#"))) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return false;
}

export function fixtureHasOwnVent(els: Elements, part: PartInstance, acceptAav = false): boolean {
  const def = partDefOf(els, part);
  if (!def) return false;
  for (const c of resolveConnectors(def, part.values)) {
    if (c.domain !== "pipe" || serviceOf(c.systemKind) !== "vent") continue;
    if (runNeighbours(els, `${part.id}#${c.id}`).some((nb) => reachesVentThroughFittings(els, nb, acceptAav ? part.levelId : undefined))) return true;
  }
  return false;
}

export function fixtureDfu(els: Elements, part: PartInstance): number {
  const def = partDefOf(els, part);
  if (!def) return 0;
  for (const key of ["dfu", "fixture_units"]) {
    const v = readPartParam(def, part, key);
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  }
  for (const c of resolveConnectors(def, part.values)) {
    if (c.domain === "pipe" && (c.systemKind === "sanitary" || c.systemKind === "grease_waste") && typeof c.flow === "number" && c.flow > 0) {
      return c.flow;
    }
  }
  // Fallback from attached load_point if any
  const lp = ventEndsOf(els).loadOfPart.get(part.id);
  if (lp) return loadPointTotals(els, lp).dfu;
  const text = `${def.familyName} ${def.typeName}`;
  if (WATER_CLOSET_OR_URINAL_RE.test(text)) return 3;
  if (/\b(lavator\w*|hand[- ]?sink)\b/i.test(text)) return 1;
  return 2;
}

export function partVentMethod(els: Elements, part: PartInstance): string {
  const def = partDefOf(els, part);
  if (!def) return "";
  const m = readPartParam(def, part, "vent_method");
  if (typeof m === "string" && m.trim()) return m.trim().toLowerCase();
  if (readPartParam(def, part, "circuit_vent") === true) return "circuit";
  if (readPartParam(def, part, "island_vent") === true) return "island";
  if (readPartParam(def, part, "single_stack_vent") === true) return "single_stack";
  if (readPartParam(def, part, "stack_vent") === true || readPartParam(def, part, "waste_stack_vent") === true) return "stack";
  return "";
}

function isExplicitWasteStackPart(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  if (!def) return false;
  if (readPartParam(def, part, "waste_stack_vent") === true) return true;
  const m = readPartParam(def, part, "vent_method");
  return typeof m === "string" && /^waste[-_ ]?stack(?:[-_ ]?vent)?$/i.test(m.trim());
}

function isExplicitSingleStackPart(els: Elements, part: PartInstance): boolean {
  const def = partDefOf(els, part);
  if (!def) return false;
  if (readPartParam(def, part, "single_stack_vent") === true) return true;
  const m = readPartParam(def, part, "vent_method");
  return typeof m === "string" && /^single[-_ ]?stack(?:[-_ ]?vent)?$/i.test(m.trim());
}

function isStackVentMethod(method: string): boolean {
  return method === "stack" || /^waste[-_ ]?stack(?:[-_ ]?vent)?$/.test(method) || /^single[-_ ]?stack(?:[-_ ]?vent)?$/.test(method);
}

function segmentLabelOf(seg: RunSegment): string {
  return typeof (seg as { label?: unknown }).label === "string" ? String((seg as { label?: unknown }).label) : "";
}

function systemOf(els: Elements, id: string): MepSystem | null {
  const el = els[id];
  return el?.kind === "mep_system" ? el : null;
}

function codeRulesFor(els: Elements, override?: ResolvedPlumbingCodeRules): ResolvedPlumbingCodeRules {
  return override ?? resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(els));
}

// ------------------------------------------------------------------ 1. Circuit Venting (IPC 914)

/**
 * Checks circuit-vented horizontal branches (IPC 914):
 *  - Detects branches tagged with `vent_method: "circuit"` / `circuit_vent: true` / system name
 *    matching `circuit vent`, OR horizontal sanitary branches serving a battery of >= 3 fixtures
 *    where fixtures share branch-level vent(s) instead of individual fixture vents.
 *  - Verifies fixture count <= `venting.circuitVentMaxFixtures` (default 8),
 *    circuit vent pipe size >= `venting.circuitVentMinSizeIn` (default 2") and >= half the branch drain,
 *    and relief vent presence when discharging into a multi-story stack (`venting.circuitVentRequireReliefVent`).
 */
export function checkCircuitVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const vr = rules.venting;
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];

  // Group horizontal sanitary segments into connected horizontal branches (stop at vertical stacks).
  const horizDrains = elementsOfKind(els, "run_segment").filter((s) => isDrainSegment(els, s) && !isVertical(s));
  const seen = new Set<string>();

  for (const seed of horizDrains) {
    if (seen.has(seed.id)) continue;
    const branchSegs: RunSegment[] = [];
    const fixtureParts = new Map<string, PartInstance>();
    const ventSegs = new Map<string, RunSegment>();
    const connectedStacks = new Map<ElementId, RunSegment>();
    const queue: string[] = [seed.id];
    const localSeen = new Set<string>([seed.id]);

    while (queue.length > 0) {
      const node = queue.shift() as string;
      const hash = node.indexOf("#");
      if (hash >= 0) {
        const part = els[node.slice(0, hash)];
        if (part?.kind === "part" && isPlumbingFixturePart(els, part)) {
          fixtureParts.set(part.id, part);
        }
        for (const nb of throughInlineDrainPart(els, node)) {
          if (localSeen.has(nb)) continue;
          localSeen.add(nb);
          queue.push(nb);
        }
        continue;
      }
      const el = els[node];
      if (!el) continue;
      if (el.kind === "run_segment") {
        const seg: RunSegment = el;
        if (Boolean(isDrainSegment(els, seg))) {
          if (isVertical(seg)) {
            // A short vertical fixture drop (<= 6 ft) terminating at a fixture is part of this
            // horizontal battery branch, not a multi-story soil/waste stack.
            const riseMm = Math.abs(seg.end.z - seg.start.z);
            const linksFixture =
              (seg.links.start && els[seg.links.start.elementId]?.kind === "part" && isPlumbingFixturePart(els, els[seg.links.start.elementId] as PartInstance)) ||
              (seg.links.end && els[seg.links.end.elementId]?.kind === "part" && isPlumbingFixturePart(els, els[seg.links.end.elementId] as PartInstance));
            if (!linksFixture && riseMm >= 1800) {
              connectedStacks.set(seg.id, seg);
              continue;
            }
            // Traverse short vertical fixture drops to collect their attached fixtures without merging separate stories
            if (riseMm >= 1800) {
              connectedStacks.set(seg.id, seg);
              continue;
            }
          } else {
            seen.add(seg.id);
            branchSegs.push(seg);
          }
        } else if (Boolean(isVentSegment(els, seg))) {
          ventSegs.set(seg.id, seg);
          continue;
        } else {
          continue;
        }
      } else if (el.kind !== "run_fitting") {
        continue;
      }
      for (const nb of runNeighbours(els, node)) {
        if (localSeen.has(nb)) continue;
        localSeen.add(nb);
        queue.push(nb);
      }
    }

    const [anchor] = branchSegs;
    if (!anchor) continue;
    const fixtures = [...fixtureParts.values()];
    // Also discover any vent segments tapping a fixture's vent connector or starting directly on this horizontal branch.
    const ventEnds = ventEndsOf(els);
    const found = new Set<number>();
    for (const f of fixtures) for (const at of ventEnds.byPart.get(f.id) ?? []) found.add(at);
    for (const at of ventEndsAtBranch(els, branchSegs)) found.add(at);
    // In model order, as a scan of every pipe would add them.
    for (const at of [...found].sort((a, b) => a - b)) {
      const seg = ventEnds.segs[at] as RunSegment;
      if (!ventSegs.has(seg.id)) ventSegs.set(seg.id, seg);
    }
    const sys = systemOf(els, anchor.systemId);
    const taggedCircuit =
      (sys ? /\bcircuit[- ]?vent/i.test(sys.name) : false) ||
      fixtures.some((p) => partVentMethod(els, p) === "circuit") ||
      [...ventSegs.values()].some((v) => {
        const vs = systemOf(els, v.systemId);
        return (vs ? /\bcircuit[- ]?vent/i.test(vs.name) : false) || /\bcircuit[- ]?vent/i.test(segmentLabelOf(v));
      });

    // Topological battery detection: >= 3 unvented fixtures on a horizontal branch with at least 1 vent tapping the branch directly.
    const unventedFixtures = fixtures.filter((p) => !fixtureHasOwnVent(els, p));
    const isCircuitBranch = taggedCircuit || (unventedFixtures.length >= 3 && ventSegs.size >= 1);
    if (!isCircuitBranch) continue;

    const branchMaxIn = Math.max(...branchSegs.map((s) => nominalInOf(s.size)));
    const fixtureCount = taggedCircuit ? Math.max(fixtures.length, unventedFixtures.length) : unventedFixtures.length;

    // 1. Max fixtures on a circuit-vented branch (IPC 914.1: default 8)
    if (fixtureCount > vr.circuitVentMaxFixtures) {
      findings.push({
        kind: "circuit_vent",
        code: "circuit_vent_too_many_fixtures",
        severity: "error",
        elementIds: [anchor.id, ...fixtures.map((f) => f.id)],
        anchorId: anchor.id,
        message: `Circuit-vented branch ${runLabel(els, anchor)} serves ${fixtureCount} fixtures, exceeding the ${vr.circuitVentMaxFixtures}-fixture limit (${code} / IPC 914.1)`,
        cite: `${code} / IPC 914.1`,
        fixHint: `split the battery into separate circuit-vented branches of at most ${vr.circuitVentMaxFixtures} fixtures each, or add individual/branch vents`,
      });
    }

    // 2. Minimum circuit vent diameter (IPC 914.3: >= 2" and >= half the horizontal branch drain)
    const minVentIn = Math.max(vr.circuitVentMinSizeIn, branchMaxIn / 2);
    for (const vs of ventSegs.values()) {
      const ventIn = nominalInOf(vs.size);
      if (ventIn + 1e-6 < minVentIn) {
        findings.push({
          kind: "circuit_vent",
          code: "circuit_vent_undersized",
          severity: "error",
          elementIds: [vs.id, anchor.id],
          anchorId: vs.id,
          message: `Circuit vent ${runLabel(els, vs)} is ${Math.round(ventIn * 100) / 100}", smaller than the ${Math.round(minVentIn * 100) / 100}" minimum (>= ${vr.circuitVentMinSizeIn}" and half the ${Math.round(branchMaxIn * 100) / 100}" branch; ${code} / IPC 914.3)`,
          cite: `${code} / IPC 914.3`,
          fixHint: `resize the circuit vent to at least ${Math.round(minVentIn * 100) / 100}"`,
        });
      }
    }

    // 3. Relief vent required when a circuit-vented branch connects to a stack receiving drainage from an upper story (IPC 914.4)
    if (vr.circuitVentRequireReliefVent && connectedStacks.size > 0) {
      const branchElev = levelElevationOf(els, anchor.levelId) + (anchor.start.z + anchor.end.z) / 2;
      const hasUpperDrainage = [...connectedStacks.values()].some((st) => {
        const topZ = Math.max(levelElevationOf(els, st.levelId) + st.start.z, levelElevationOf(els, st.levelId) + st.end.z);
        return topZ > branchElev + 1800; // stack extends >= 6 ft above this branch (upper floor drainage)
      });
      // A circuit-vented branch on a multi-story stack needs at least 2 vent connections (circuit vent + relief vent)
      // Keep sizing diagnostics on physical vents, but do not credit low takeoffs as protection.
      const connections = [...ventSegs.values()].filter((seg) =>
        ![seg.links.start, seg.links.end].some((link) => link && isVentTakeoffBelowCenterline(els, els[link.elementId])),
      ).length;
      if (hasUpperDrainage && connections < 2) {
        findings.push({
          kind: "circuit_vent",
          code: "circuit_vent_relief_missing",
          severity: "warning",
          elementIds: [anchor.id, ...connectedStacks.keys()],
          anchorId: anchor.id,
          message: `Circuit-vented branch ${runLabel(els, anchor)} joins a stack receiving upper-story drainage with no relief vent (${connections} vent connection found; ${code} / IPC 914.4)`,
          cite: `${code} / IPC 914.4`,
          fixHint: "add a relief vent between the most downstream fixture on the circuit-vented branch and the soil/waste stack",
        });
      }
    }
  }

  return findings;
}

// ------------------------------------------------------------------ 2. Island Fixture Venting (IPC 916)

/**
 * Checks island fixture vents (IPC 916):
 *  - Identifies fixtures/runs marked `vent_method: "island"` / `island_vent: true` or
 *    named/described as an island sink/vent, or vent runs looping down below a fixture's
 *    drain elevation (foot vent).
 *  - Prohibits water closets and urinals (`venting.islandVentProhibitWaterCloset`),
 *    requires return/foot vent rising above the fixture's flood-level rim (`venting.islandVentRequireReturnVent`),
 *    and requires cleanout access on the island drain/vent loop (`venting.islandVentRequireCleanout`).
 */
export function checkIslandVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const vr = rules.venting;
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];

  for (const part of elementsOfKind(els, "part")) {
    const def = partDefOf(els, part);
    if (!def || !isPlumbingFixturePart(els, part)) continue;
    const method = partVentMethod(els, part);
    const words = readPartText(def, part);
    const taggedIsland = method === "island" || /\bisland[- ]?(sink|fixture|vent|lav)/i.test(words);

    // Also detect an island loop topologically: fixture vent rises then drops back down below fixture offset (U-loop foot vent)
    let hasLoopVent = false;
    let maxVentZ = Number.NEGATIVE_INFINITY;
    let hasCleanoutNearby = false;
    const fixtureBaseZ = levelElevationOf(els, part.levelId) + part.offsetMm;
    const fixtureRimZ = fixtureBaseZ + (typeof def.typeValues.height === "number" ? def.typeValues.height : 850);

    const ventSeedNodes: string[] = [];
    const drainSeedNodes: string[] = [];
    for (const c of resolveConnectors(def, part.values)) {
      if (c.domain !== "pipe") continue;
      for (const nb of runNeighbours(els, `${part.id}#${c.id}`)) {
        const nbId = nb.includes("#") ? nb.slice(0, nb.indexOf("#")) : nb;
        if (serviceOf(c.systemKind) === "vent") ventSeedNodes.push(nbId);
        if (c.systemKind === "sanitary" || c.systemKind === "grease_waste") drainSeedNodes.push(nbId);
      }
    }

    /** `onNode` returns false to stop the walk going on past that element. */
    const walkLocal = (seeds: readonly string[], maxHops: number, onNode: (el: BimElement) => boolean | void) => {
      const seen = new Set<string>([part.id, ...seeds]);
      const queue: Array<{ id: string; depth: number }> = seeds.map((id) => ({ id, depth: 0 }));
      while (queue.length > 0) {
        const { id, depth } = queue.shift() as { id: string; depth: number };
        const cleanId = id.includes("#") ? id.slice(0, id.indexOf("#")) : id;
        const el = els[cleanId];
        if (!el) continue;
        if (onNode(el) === false) continue;
        if (depth >= maxHops) continue;
        for (const nb of runNeighbours(els, id)) {
          if (seen.has(nb)) continue;
          seen.add(nb);
          queue.push({ id: nb, depth: depth + 1 });
        }
      }
    };

    let ventDropsBelowBase = false;
    let ventRisesAboveRim = false;
    let ventTaggedIsland = false;
    walkLocal(ventSeedNodes, 12, (el) => {
      if (isCleanoutPart(els, el) || isCleanoutFitting(el)) hasCleanoutNearby = true;
      if (isVentSegment(els, el)) {
        const vs = systemOf(els, el.systemId);
        if (/\bisland/i.test(segmentLabelOf(el)) || (vs && /\bisland/i.test(vs.name))) ventTaggedIsland = true;
        const z1 = levelElevationOf(els, el.levelId) + el.start.z;
        const z2 = levelElevationOf(els, el.levelId) + el.end.z;
        maxVentZ = Math.max(maxVentZ, z1, z2);
        if (Math.min(z1, z2) < fixtureBaseZ - 150) ventDropsBelowBase = true;
        if (Math.max(z1, z2) >= fixtureRimZ + 150) {
          // Once the fixture's vent has risen 6 in. above its rim it is an ordinary dry vent: where the
          // vent system goes past that (a vent stack down to the floor below) is not this fixture's loop.
          ventRisesAboveRim = true;
          return false;
        }
      }
      return true;
    });
    if (ventDropsBelowBase && ventSeedNodes.length > 0) hasLoopVent = true;
    const isIslandFixture = taggedIsland || hasLoopVent || ventTaggedIsland;
    if (!isIslandFixture) continue;

    // For confirmed island fixtures, continue cleanout discovery past the 6 in. above-rim cutoff along the return/foot vent.
    if (!hasCleanoutNearby) {
      walkLocal(ventSeedNodes, 12, (el) => {
        if (isCleanoutPart(els, el) || isCleanoutFitting(el)) hasCleanoutNearby = true;
      });
    }

    // Also inspect local drain segments and nearby cleanout parts (within 6 ft horizontally) for cleanouts (IPC 916.2 / 916.3)
    walkLocal(drainSeedNodes, 6, (el) => {
      if (isCleanoutPart(els, el) || isCleanoutFitting(el)) hasCleanoutNearby = true;
    });
    if (!hasCleanoutNearby) {
      for (const co of elementsOfKind(els, "part")) {
        if (!isCleanoutPart(els, co)) continue;
        if (Math.hypot(co.position.x - part.position.x, co.position.y - part.position.y) <= 6 * 304.8) {
          hasCleanoutNearby = true;
          break;
        }
      }
    }

    const partName = part.mark.trim() || part.id;

    // 1. Prohibited fixtures (WC / urinal) on island fixture vent (IPC 916.1)
    if (vr.islandVentProhibitWaterCloset && WATER_CLOSET_OR_URINAL_RE.test(words)) {
      findings.push({
        kind: "island_vent",
        code: "island_vent_prohibited_fixture",
        severity: "error",
        elementIds: [part.id],
        anchorId: part.id,
        message: `${partName} is a water closet/urinal and cannot use an island fixture vent; island venting is restricted to sinks and lavatories (${code} / IPC 916.1)`,
        cite: `${code} / IPC 916.1`,
        fixHint: "provide a conventional individual, wet, or circuit vent instead of an island fixture vent",
      });
    }

    // 2. Return / foot vent must rise above flood-level rim (IPC 916.2)
    if (vr.islandVentRequireReturnVent && (ventSeedNodes.length === 0 || !ventRisesAboveRim)) {
      findings.push({
        kind: "island_vent",
        code: "island_vent_return_missing",
        severity: "error",
        elementIds: [part.id],
        anchorId: part.id,
        message: `Island fixture ${partName} has no return/foot vent rising at least 6" above the fixture flood-level rim (${code} / IPC 916.2)`,
        cite: `${code} / IPC 916.2`,
        fixHint: "route the island loop vent down to a foot vent and extend a vertical vent at least 6 in. above the flood-level rim before connecting to a vent stack",
      });
    }

    // 3. Cleanouts required on island fixture vent / drain loop (IPC 916.2 / 916.3)
    if (vr.islandVentRequireCleanout && !hasCleanoutNearby) {
      findings.push({
        kind: "island_vent",
        code: "island_vent_cleanout_missing",
        severity: "warning",
        elementIds: [part.id],
        anchorId: part.id,
        message: `Island fixture ${partName} has no cleanout on its fixture drain or foot vent loop (${code} / IPC 916.2)`,
        cite: `${code} / IPC 916.2`,
        fixHint: "install cleanouts on the island fixture drain and foot vent for rodding access",
      });
    }
  }

  return findings;
}

// ------------------------------------------------------------------ 3. Waste Stack Vent (IPC 913) & Single-Stack Vent System (IPC 917)

/** A vertical drain shorter than this is not a story-high stack (the same height the trap check takes for a stack). */
export const STACK_MIN_RISE_MM = 1800;

const MM_PER_FT = 304.8;
/** Plan drift a plumb stack piece may have (same 1 in. tolerance as `plumbing/chains.ts`). */
const STACK_PLUMB_MM = 25.4;
/** Longest horizontal/angled jog read as a stack offset rather than a building drain (same 12 ft cap as `plumbing/chains.ts`). */
const MAX_STACK_OFFSET_MM = 12 * MM_PER_FT;

function isPlumbVertical(seg: RunSegment): boolean {
  const rise = Math.abs(seg.end.z - seg.start.z);
  return rise > 1 && Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y) <= STACK_PLUMB_MM;
}

function segLowZ(els: Elements, seg: RunSegment): number {
  return Math.min(worldZ(els, seg.levelId, seg.start.z), worldZ(els, seg.levelId, seg.end.z));
}

function segHighZ(els: Elements, seg: RunSegment): number {
  return Math.max(worldZ(els, seg.levelId, seg.start.z), worldZ(els, seg.levelId, seg.end.z));
}

function bottomEndOf(els: Elements, seg: RunSegment): "start" | "end" {
  return worldZ(els, seg.levelId, seg.start.z) <= worldZ(els, seg.levelId, seg.end.z) ? "start" : "end";
}

interface InlineDrainStep {
  readonly fittingId: string | null;
  readonly seg: RunSegment;
  readonly arrived: "start" | "end";
}

/** Follow a drain segment end across at most one non-hosted 2-port fitting to the next drain segment. */
function inlineDrainStep(els: Elements, seg: RunSegment, end: "start" | "end"): InlineDrainStep | null {
  const link = seg.links[end];
  if (!link) return null;
  const next = els[link.elementId];
  if (isDrainSegment(els, next) && (link.port === "start" || link.port === "end")) {
    return { fittingId: null, seg: next, arrived: link.port };
  }
  if (next?.kind === "run_fitting" && !next.host && next.ports.length === 2) {
    const out = next.ports.find((p) => p.id !== link.port);
    const target = out?.link ? els[out.link.elementId] : undefined;
    if (out?.link && isDrainSegment(els, target) && (out.link.port === "start" || out.link.port === "end")) {
      return { fittingId: next.id, seg: target, arrived: out.link.port };
    }
  }
  return null;
}

/** A short vertical drop whose top links directly to a single fixture's drain port, with no branches hosted on it. */
function isShortFixtureDropSeg(els: Elements, seg: RunSegment): boolean {
  if (segHighZ(els, seg) - segLowZ(els, seg) >= STACK_MIN_RISE_MM) return false;
  if (seg.branches.length > 0) return false;
  const topEnd = bottomEndOf(els, seg) === "start" ? "end" : "start";
  const topLink = seg.links[topEnd];
  if (!topLink) return false;
  const topEl = els[topLink.elementId];
  return topEl?.kind === "part" && isPlumbingFixturePart(els, topEl);
}

/** The contiguous vertical drain segments (and the fittings joining them) that `seedId` belongs to. */
function verticalDrainStack(els: Elements, seedId: string): { readonly ids: Set<string>; readonly segs: RunSegment[] } {
  const segs: RunSegment[] = [];
  const queue: string[] = [seedId];
  const ids = new Set<string>([seedId]);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const el = els[id];
    if (isDrainSegment(els, el) && isVertical(el)) {
      segs.push(el);
    } else if (el?.kind !== "run_fitting") {
      continue;
    }
    for (const nb of runNeighbours(els, id)) {
      if (ids.has(nb) || nb.includes("#")) continue;
      const nbEl = els[nb];
      if ((isDrainSegment(els, nbEl) && isVertical(nbEl)) || nbEl?.kind === "run_fitting") {
        ids.add(nb);
        queue.push(nb);
      }
    }
  }
  return { ids, segs };
}

/**
 * The vertical drain stack through `seedId`, including any inline horizontal or 45-degree
 * vertical offsets connecting one plumb stack segment to the next. Offsets are kept separate
 * from `segs` so IPC 913.2 can report offsets between fixture connections without merging
 * separate stacks joined only by a building drain or mistaking a fixture branch for an offset.
 */
function drainStackWithOffsets(els: Elements, seedId: string): {
  readonly ids: Set<string>;
  readonly segs: RunSegment[];
  readonly offsets: RunSegment[];
} {
  const segs: RunSegment[] = [];
  const offsets: RunSegment[] = [];
  const seenSeg = new Set<string>();
  const seenOffset = new Set<string>();
  const ids = new Set<string>([seedId]);
  const queue: string[] = [seedId];
  const seedEl = els[seedId];
  const plumbOnly = isDrainSegment(els, seedEl) && isPlumbVertical(seedEl);

  const tryOffset = (seg: RunSegment, end: "start" | "end", up: boolean): void => {
    const first = inlineDrainStep(els, seg, end);
    if (!first || first.seg.systemId !== seg.systemId || isPlumbVertical(first.seg)) return;
    // Follow up to 4 inline non-plumb segments (e.g. an offset with a coupling or inline fitting)
    // to see if they resume as a plumb vertical stack segment going the same direction.
    const chainSegs: RunSegment[] = [];
    const chainFittings: string[] = [];
    let planMm = 0;
    let cur: InlineDrainStep | null = first;
    const localSeen = new Set<string>([seg.id]);
    for (let hops = 0; cur && hops < 4; hops++) {
      if (cur.seg.systemId !== seg.systemId || localSeen.has(cur.seg.id)) return;
      if (isPlumbVertical(cur.seg)) {
        // Going up we must arrive at the upper piece's bottom; going down at the lower piece's top.
        if ((bottomEndOf(els, cur.seg) === cur.arrived) !== up) return;
        if (isShortFixtureDropSeg(els, cur.seg)) return;
        if (cur.fittingId) chainFittings.push(cur.fittingId);
        for (const o of chainSegs) {
          ids.add(o.id);
          if (!seenOffset.has(o.id)) {
            seenOffset.add(o.id);
            offsets.push(o);
          }
        }
        for (const fid of chainFittings) ids.add(fid);
        if (!ids.has(cur.seg.id)) {
          ids.add(cur.seg.id);
          queue.push(cur.seg.id);
        }
        return;
      }
      planMm += Math.hypot(cur.seg.end.x - cur.seg.start.x, cur.seg.end.y - cur.seg.start.y);
      if (planMm > MAX_STACK_OFFSET_MM) return;
      localSeen.add(cur.seg.id);
      chainSegs.push(cur.seg);
      if (cur.fittingId) chainFittings.push(cur.fittingId);
      const exitEnd = cur.arrived === "start" ? "end" : "start";
      cur = inlineDrainStep(els, cur.seg, exitEnd);
    }
  };

  for (let i = 0; i < queue.length; i++) {
    const id = queue[i] as string;
    const el = els[id];
    if (isDrainSegment(els, el) && (plumbOnly ? isPlumbVertical(el) : isVertical(el))) {
      if (!seenSeg.has(el.id)) {
        seenSeg.add(el.id);
        segs.push(el);
      }
      if (plumbOnly) {
        const bottom = bottomEndOf(els, el);
        const top = bottom === "start" ? "end" : "start";
        tryOffset(el, top, true);
        tryOffset(el, bottom, false);
      }
    } else if (el?.kind !== "run_fitting") {
      continue;
    }
    for (const nb of runNeighbours(els, id)) {
      if (ids.has(nb) || nb.includes("#")) continue;
      const nbEl = els[nb];
      if ((isDrainSegment(els, nbEl) && (plumbOnly ? isPlumbVertical(nbEl) : isVertical(nbEl))) || nbEl?.kind === "run_fitting") {
        ids.add(nb);
        queue.push(nb);
      }
    }
  }
  return { ids, segs, offsets };
}

/** The highest point of a stack, in world coordinates. */
function stackTop(els: Elements, stackSegs: readonly RunSegment[]): { readonly x: number; readonly y: number; readonly z: number } {
  let top = { x: 0, y: 0, z: -Infinity };
  for (const s of stackSegs) {
    for (const p of [s.start, s.end]) {
      const z = worldZ(els, s.levelId, p.z);
      if (z > top.z) top = { x: p.x, y: p.y, z };
    }
  }
  return top;
}

/** The lowest point of a stack, in world coordinates. */
function stackBottomZ(els: Elements, stackSegs: readonly RunSegment[]): number {
  return Math.min(...stackSegs.flatMap((s) => [worldZ(els, s.levelId, s.start.z), worldZ(els, s.levelId, s.end.z)]));
}

/** How far off the stack's axis a vent pipe may start and still read as the stack going on up (drawing tolerance). */
export const STACK_VENT_AXIS_TOL_MM = 50;

/**
 * The stack goes on up as a vent: a vertical vent pipe rises from its top on the same axis, starting
 * within STACK_VENT_AXIS_TOL_MM of the stack top (a stack-to-vent change of system the kernel draws
 * as two runs meeting at the same point). A fixture's own vent rising beside its trap-arm drop is
 * not this: it stands off the drop's axis.
 */
function stackVentsOnAxis(els: Elements, top: ReturnType<typeof stackTop>): RunSegment[] {
  const ventEnds = ventEndsOf(els);
  const near = new Set(ventEndsNear(ventEnds, top.x, top.y, top.x, top.y, STACK_VENT_AXIS_TOL_MM).map((p) => p.at));
  const out: RunSegment[] = [];
  for (const at of [...near].sort((a, b) => a - b)) {
    const vs = ventEnds.segs[at] as RunSegment;
    if (!isVertical(vs)) continue;
    const zStart = worldZ(els, vs.levelId, vs.start.z);
    const zEnd = worldZ(els, vs.levelId, vs.end.z);
    const foot = zStart <= zEnd ? { x: vs.start.x, y: vs.start.y, z: zStart } : { x: vs.end.x, y: vs.end.y, z: zEnd };
    if (Math.max(zStart, zEnd) <= top.z) continue;
    if (Math.hypot(foot.x - top.x, foot.y - top.y) <= STACK_VENT_AXIS_TOL_MM && Math.abs(foot.z - top.z) <= STACK_VENT_AXIS_TOL_MM) out.push(vs);
  }
  return out;
}

function stackContinuesAsFullSizeVent(els: Elements, stackSegs: readonly RunSegment[]): boolean {
  const stackSizeIn = Math.max(...stackSegs.map((s) => nominalInOf(s.size)));
  return stackVentsOnAxis(els, stackTop(els, stackSegs)).some((vs) => nominalInOf(vs.size) + 1e-6 >= stackSizeIn);
}

interface StackFixtureConnection {
  readonly levelId: string;
  /** World elevation (mm) where this fixture's drain branch enters the stack. */
  readonly joinZ: number;
  /** Offset segment id if this fixture connects directly to an offset segment of the stack. */
  readonly joinedOffsetId: string | null;
}

/** World Z (mm) where a branch node `nb` meets stack member `stackNode`. */
function connectionZAtStack(els: Elements, stackNode: BimElement, nb: string): number {
  if (stackNode.kind === "run_fitting") return worldZ(els, stackNode.levelId, stackNode.position.z);
  if (stackNode.kind === "run_segment") {
    const nbEl = els[nb];
    if (nbEl?.kind === "run_fitting") return worldZ(els, nbEl.levelId, nbEl.position.z);
    const targetId = nb.includes("#") ? nb.slice(0, nb.indexOf("#")) : nb;
    if (stackNode.links.start?.elementId === targetId) return worldZ(els, stackNode.levelId, stackNode.start.z);
    if (stackNode.links.end?.elementId === targetId) return worldZ(els, stackNode.levelId, stackNode.end.z);
    return (worldZ(els, stackNode.levelId, stackNode.start.z) + worldZ(els, stackNode.levelId, stackNode.end.z)) / 2;
  }
  return 0;
}

/**
 * The fixtures whose branches drain into a stack above its foot, with their levels and the elevation
 * where each branch joins the stack. The walk leaves out what sits at the foot (the drain the stack
 * empties into, and any branch joining there), so a one-storey stack on a building drain shared with
 * taller stacks still reads as one storey.
 */
function fixturesDrainingIntoStackDetailed(
  els: Elements,
  ids: ReadonlySet<string>,
  stackSegs: readonly RunSegment[],
  offsetIds: ReadonlySet<string> = new Set(),
): Map<string, StackFixtureConnection> {
  const footZ = stackBottomZ(els, stackSegs) + 50;
  const fixtures = new Map<string, StackFixtureConnection>();
  const seen = new Set<string>(ids);
  const queue: Array<{ readonly node: string; readonly joinZ: number; readonly joinedOffsetId: string | null }> = [];
  const atFoot = (el: BimElement): boolean => {
    if (el.kind === "run_segment") return Math.max(worldZ(els, el.levelId, el.start.z), worldZ(els, el.levelId, el.end.z)) <= footZ;
    if (el.kind === "run_fitting") return worldZ(els, el.levelId, el.position.z) <= footZ;
    return false;
  };
  const visit = (nb: string, joinZ: number, joinedOffsetId: string | null): void => {
    if (seen.has(nb)) return;
    seen.add(nb);
    queue.push({ node: nb, joinZ, joinedOffsetId });
  };
  for (const id of ids) {
    // A bottom tap belongs to the vertical group. Its pitched host can rise above
    // the foot far upstream, but no flow from that host enters this stack.
    const junction = els[id];
    if (!junction) continue;
    if (junction.kind === "run_fitting" && atFoot(junction)) continue;
    const joinedOffsetId = offsetIds.has(id) ? id : null;
    for (const nb of runNeighbours(els, id)) {
      const nbEl = els[nb];
      if (nbEl && atFoot(nbEl)) continue;
      visit(nb, connectionZAtStack(els, junction, nb), joinedOffsetId);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i];
    if (!entry) continue;
    const { node, joinZ, joinedOffsetId } = entry;
    const hash = node.indexOf("#");
    if (hash >= 0) {
      const part = els[node.slice(0, hash)];
      if (part?.kind === "part" && isPlumbingFixturePart(els, part) && !fixtures.has(part.id)) {
        fixtures.set(part.id, { levelId: part.levelId, joinZ, joinedOffsetId });
      }
      for (const nb of throughInlineDrainPart(els, node)) visit(nb, joinZ, joinedOffsetId);
      continue;
    }
    const el = els[node];
    if (!el || (el.kind !== "run_fitting" && !isDrainSegment(els, el)) || atFoot(el)) continue;
    for (const nb of runNeighbours(els, node)) visit(nb, joinZ, joinedOffsetId);
  }
  return fixtures;
}

function fixturesDrainingIntoStack(els: Elements, ids: ReadonlySet<string>, stackSegs: readonly RunSegment[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, info] of fixturesDrainingIntoStackDetailed(els, ids, stackSegs)) out.set(id, info.levelId);
  return out;
}

/**
 * A short vertical drain that starts at a fixture's own drain connector is that fixture's tail
 * (the drop from its trap down to the branch), not a soil or waste stack: a fixture discharges
 * into a stack through its branch. Without this, a lavatory's 1-1/4" tail was taken as a stack
 * and given the DFU of every fixture on its branch.
 */
function isFixtureTail(els: Elements, group: ReadonlySet<string>, stackSegs: readonly RunSegment[]): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  const segIds = new Set<string>();
  for (const s of stackSegs) {
    segIds.add(s.id);
    for (const z of [worldZ(els, s.levelId, s.start.z), worldZ(els, s.levelId, s.end.z)]) {
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
  }
  if (hi - lo >= STACK_MIN_RISE_MM) return false;
  // A fixture tail serves only its single originating fixture and receives no other drainage branches.
  const fixtures = new Set<string>();
  const externalDrainSegs = new Set<string>();
  for (const id of group) {
    const el = els[id];
    if (el?.kind === "run_fitting" && el.host && segIds.has(el.host.segmentId) && (el.fittingType === "wye" || el.fittingType === "tee" || el.fittingType === "tap")) {
      return false;
    }
    for (const nb of runNeighbours(els, id)) {
      if (group.has(nb)) continue;
      const hash = nb.indexOf("#");
      if (hash >= 0) {
        const partId = nb.slice(0, hash);
        const part = els[partId];
        if (part?.kind === "part" && isPlumbingFixturePart(els, part)) fixtures.add(partId);
        continue;
      }
      const nbEl = els[nb];
      if (isDrainSegment(els, nbEl)) externalDrainSegs.add(nbEl.id);
    }
  }
  return fixtures.size === 1 && externalDrainSegs.size <= 1;
}

const STACK_VENT_NAME_RE = /\bstack[- ]?vent/i;
const WASTE_STACK_VENT_NAME_RE = /\bwaste[- ]?stack[- ]?vent/i;
const SINGLE_STACK_VENT_NAME_RE = /\bsingle[- ]?stack[- ]?vent/i;

/**
 * The vent pipes that carry a stack on up as its stack vent, whatever their size: a vertical vent rising
 * on the stack's axis from its top (two runs meeting at a change of system), or a vent joined to the stack
 * at its top. A vent joined lower down (a relief or yoke vent) or standing beside the top (a fixture's own
 * vent next to its drop) is not the stack vent, so it is not sized against the stack.
 */
function stackVentsOf(els: Elements, ids: ReadonlySet<string>, stackSegs: readonly RunSegment[]): Map<string, RunSegment> {
  const top = stackTop(els, stackSegs);
  const lowZ = (vs: RunSegment): number => Math.min(worldZ(els, vs.levelId, vs.start.z), worldZ(els, vs.levelId, vs.end.z));
  const out = new Map<string, RunSegment>();
  for (const id of ids) {
    for (const nb of runNeighbours(els, id)) {
      const vs = els[nb];
      if (isVentSegment(els, vs) && lowZ(vs) >= top.z - STACK_VENT_AXIS_TOL_MM) out.set(vs.id, vs);
    }
  }
  for (const vs of stackVentsOnAxis(els, top)) out.set(vs.id, vs);
  return out;
}

/** Joined vents are found by walking the links. For unlinked ends, use the same unique
 * 3D drain tap as the layout check, never the vent of a nearby fixture or parallel branch. */
function ventEndsAtBranch(els: Elements, branchSegs: readonly RunSegment[]): Set<number> {
  const { tapsOnDrain } = ventPipeIndex(els);
  const { byId } = ventEndsOf(els);
  const found = new Set<number>();
  for (const seg of branchSegs) {
    for (const tap of tapsOnDrain.get(seg.id) ?? []) {
      const at = byId.get(tap.ventSegId);
      if (at !== undefined) found.add(at);
    }
  }
  return found;
}

/**
 * A fixture draining into a stack is vented apart from the stack's own vent: by its own vent or air
 * admittance valve (IPC 918), by a vent on its branch before the branch reaches the stack (branch
 * or circuit vent, IPC 914), by a horizontal wet vent from a dry-vented lavatory on the same branch and
 * level (IPC 912). A declared circuit or island method counts only with a vent on its branch: a vent
 * pipe joined to it, or one whose end stands on it as the circuit check reads a circuit vent (IPC 914.2 / 916).
 */
function ventedApartFromStack(els: Elements, part: PartInstance, stackIds: ReadonlySet<string>): boolean {
  if (fixtureHasOwnVent(els, part, true)) return true;
  // A declared method is no vent by itself (#1166 review): a circuit or island fixture needs a vent on its
  // branch. Where a circuit vent sits along the battery (IPC 914.2) is the circuit check's to judge.
  const method = partVentMethod(els, part);
  const def = partDefOf(els, part);
  if (!def) return false;
  const seeds: string[] = [];
  for (const c of resolveConnectors(def, part.values)) {
    if (c.domain !== "pipe" || (c.systemKind !== "sanitary" && c.systemKind !== "grease_waste")) continue;
    seeds.push(...runNeighbours(els, `${part.id}#${c.id}`));
  }
  // The branch between the fixture and the stack: drains and fittings, short of the stack and of any other story-high stack.
  const seen = new Set<string>([part.id, ...stackIds, ...seeds]);
  const queue = seeds.filter((id) => !stackIds.has(id));
  const branchFixtures: PartInstance[] = [];
  const horizontalBranch: RunSegment[] = [];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i] as string;
    const hash = node.indexOf("#");
    if (hash >= 0) {
      const other = els[node.slice(0, hash)];
      if (other?.kind === "part" && other.id !== part.id && isPlumbingFixturePart(els, other)) branchFixtures.push(other);
      for (const nb of throughInlineDrainPart(els, node)) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        queue.push(nb);
      }
      continue;
    }
    const el = els[node];
    if (el?.kind === "run_segment") {
      const vent: boolean = isVentSegment(els, el);
      if (vent) return true;
      const drain: boolean = isDrainSegment(els, el);
      if (!drain) continue;
      if (isVertical(el) && Math.abs(worldZ(els, el.levelId, el.end.z) - worldZ(els, el.levelId, el.start.z)) >= STACK_MIN_RISE_MM) continue;
      if (!isVertical(el)) horizontalBranch.push(el);
    } else if (el?.kind !== "run_fitting" || isVentTakeoffBelowCenterline(els, el)) {
      continue;
    }
    for (const nb of runNeighbours(els, node)) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  if ((method === "circuit" || method === "island") && ventEndsAtBranch(els, horizontalBranch).size > 0) return true;
  if (!BATHROOM_GROUP_WET_VENT_RE.test(readPartText(def, part))) return false;
  return branchFixtures.some((other) => {
    if (other.levelId !== part.levelId || !fixtureHasOwnVent(els, other)) return false;
    const oDef = partDefOf(els, other);
    return oDef !== null && WET_VENT_SOURCE_RE.test(readPartText(oDef, other));
  });
}

/**
 * Checks stack-vented drainage stacks under IPC 913 (Waste Stack Vent) and IPC 917 (Single-Stack
 * Vent System):
 *  - Detects stacks explicitly marked `vent_method: "stack"` / `"waste_stack"` / `"single_stack"` /
 *    `stack_vent: true` / `waste_stack_vent: true` / `single_stack_vent: true` (or system/label naming
 *    a stack vent), OR vertical sanitary stacks that >= 2 fixtures drain through with no other vent
 *    (individual, AAV, branch, circuit or horizontal wet vent), OR one such fixture on a stack that
 *    goes on up as a vent. A vertical drain that only one fixture drains through is that fixture's
 *    drain, not a stack.
 *  - Stacks carrying water closets (unless explicitly tagged as a waste stack vent) or explicitly
 *    tagged as a single-stack vent system are judged under **IPC 917 / Table 917.2**: minimum 3"
 *    size and height-band eligibility (< 75 ft, 75 to < 160 ft, >= 160 ft), 3" stack max 2 water
 *    closets (IPC 917.2), full-size stack vent (IPC 917.2), and total connected DFU (IPC Table
 *    917.2 or project override `venting.stackVentMaxDfu`).
 *  - All other stack-vented stacks are judged as **Waste Stack Vents (IPC 913)**: no water closets
 *    or urinals (IPC 913.2), no horizontal or vertical offsets between lowest and highest fixture
 *    drain connections (IPC 913.2), full-size stack vent (IPC 913.3), and both per-branch-interval
 *    and total stack DFU caps (IPC Table 913.4 or project override `venting.stackVentMaxDfu`).
 *  - A story limit applies only when a project sets `venting.stackVentMaxStories` (a firm or
 *    jurisdiction rule, not IPC).
 */
export function checkStackVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const vr = rules.venting;
  // A comparison against an IPC table does not establish a different book's requirements.
  const code = isIpc2021Basis(rules.codeBasis) ? rules.codeBasis : "IPC 2021 reference only";
  const findings: VentingFinding[] = [];

  // Process plumb vertical drain segments first so 45-degree offsets between plumb pieces are
  // absorbed into their parent stack rather than visited as standalone vertical stacks.
  const allVerticalDrains = elementsOfKind(els, "run_segment").filter((s) => isDrainSegment(els, s) && isVertical(s));
  const verticalDrains = [
    ...allVerticalDrains.filter((s) => isPlumbVertical(s)),
    ...allVerticalDrains.filter((s) => !isPlumbVertical(s)),
  ];
  const visitedStack = new Set<string>();

  for (const seed of verticalDrains) {
    if (visitedStack.has(seed.id)) continue;

    // Collect vertical stack segments together with any inline horizontal or 45-degree offsets.
    const { ids: localStack, segs: stackSegs, offsets } = drainStackWithOffsets(els, seed.id);
    for (const s of stackSegs) visitedStack.add(s.id);
    for (const o of offsets) visitedStack.add(o.id);
    const [anchor] = stackSegs;
    if (!anchor) continue;
    if (offsets.length === 0 && isFixtureTail(els, localStack, stackSegs)) continue;

    const offsetIds = new Set<string>(offsets.map((o) => o.id));
    const allStackSegs = [...stackSegs, ...offsets];
    // Only fixtures whose flow passes through the stack (their branches join it above its foot) count toward its
    // fixture units, branch intervals and levels.
    const upstream = fixturesDrainingIntoStackDetailed(els, localStack, allStackSegs, offsetIds);
    const stackVentSegs = stackVentsOf(els, localStack, stackSegs);
    const sys = systemOf(els, anchor.systemId);
    const labelTexts = [
      sys?.name ?? "",
      ...stackSegs.map((s) => segmentLabelOf(s)),
      ...[...stackVentSegs.values()].flatMap((vs) => [systemOf(els, vs.systemId)?.name ?? "", segmentLabelOf(vs)]),
    ];
    let explicitWasteStack = labelTexts.some((t) => WASTE_STACK_VENT_NAME_RE.test(t));
    let explicitSingleStack = labelTexts.some((t) => SINGLE_STACK_VENT_NAME_RE.test(t));
    let explicitStackVent = explicitWasteStack || explicitSingleStack || labelTexts.some((t) => STACK_VENT_NAME_RE.test(t));

    // One such fixture makes the vertical drain that fixture's own drain, however many segments lie between them
    // (#1147), unless the stack is marked stack-vented: its system, its vent continuation, or the fixture says so.
    const [onlyId] = upstream.keys();
    if (upstream.size === 1 && onlyId !== undefined && !explicitStackVent) {
      const only = els[onlyId];
      if (only?.kind !== "part" || !isStackVentMethod(partVentMethod(els, only))) continue;
    }

    // A fixture vented some other way (its own vent or AAV, a branch or circuit vent, a horizontal wet vent) does not rely on the stack vent.
    const upstreamParts: PartInstance[] = [];
    const unventedFixtures = new Map<string, PartInstance>();
    for (const partId of upstream.keys()) {
      const part = els[partId];
      if (part?.kind !== "part") continue;
      upstreamParts.push(part);
      if (isExplicitWasteStackPart(els, part)) explicitWasteStack = true;
      if (isExplicitSingleStackPart(els, part)) explicitSingleStack = true;
      if (isStackVentMethod(partVentMethod(els, part))) {
        explicitStackVent = true;
        unventedFixtures.set(part.id, part);
      } else if (!ventedApartFromStack(els, part, localStack)) {
        unventedFixtures.set(part.id, part);
      }
    }
    const fixtures = [...unventedFixtures.values()];
    // Evidence of stack venting: an explicit mark, two or more fixtures with no other vent, or one such fixture on a stack that goes on up as a vent.
    if (!explicitStackVent && fixtures.length < 2 && !(fixtures.length === 1 && stackVentSegs.size > 0)) continue;

    const sizes = allStackSegs.map((s) => nominalInOf(s.size));
    // Both methods require a uniform stack. Never grant a narrow section the
    // capacity of a larger one while the designer resolves a size change.
    const stackMinIn = Math.min(...sizes);
    const stackMaxIn = Math.max(...sizes);
    const stackSizeText = `${Math.round(stackMinIn * 100) / 100}"`;
    const distinctLevels = new Set<string>(fixtures.map((f) => f.levelId));

    // 1. Stories served: a project rule only (the IPC sets no story limit on a waste stack vent).
    if (vr.stackVentMaxStories !== null && distinctLevels.size > vr.stackVentMaxStories) {
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_too_many_stories",
        severity: "error",
        elementIds: [anchor.id, ...fixtures.map((f) => f.id)],
        anchorId: anchor.id,
        message: `Stack-vented stack ${runLabel(els, anchor)} serves unvented fixtures across ${distinctLevels.size} levels (max ${vr.stackVentMaxStories} set by this project's plumbing settings for stack venting without individual, branch or relief vents)`,
        cite: "Project plumbing settings (venting.stackVentMaxStories)",
        fixHint: "add individual, wet, or branch vents for lower-story fixtures discharging into a multi-story soil/waste stack",
      });
    }

    const waterClosets = upstreamParts.filter((p) => isWaterClosetPart(els, p));
    const urinals = upstreamParts.filter((p) => isUrinalPart(els, p));
    const isSingleStack = explicitSingleStack || (waterClosets.length > 0 && !explicitWasteStack);

    if (stackMaxIn - stackMinIn > 1e-6) {
      const cite = `${code} / IPC ${isSingleStack ? "917.2" : "913.4"}`;
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_nonuniform",
        severity: "error",
        elementIds: allStackSegs.map((s) => s.id),
        anchorId: anchor.id,
        message: `Stack ${runLabel(els, anchor)} changes size from ${stackSizeText} to ${Math.round(stackMaxIn * 100) / 100}". Capacity is checked at the smallest size (${cite})`,
        cite,
        fixHint: "use one diameter throughout the stack and check the full connected discharge",
      });
    }
    if (explicitStackVent && stackVentSegs.size === 0) {
      const cite = `${code} / IPC ${isSingleStack ? "917.1" : "913.3"}`;
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_missing",
        severity: "error",
        elementIds: [anchor.id],
        anchorId: anchor.id,
        message: `No stack vent found at the top of ${runLabel(els, anchor)} (${cite})`,
        cite,
        fixHint: "verify or model the stack vent at the top of the drainage stack",
      });
    }

    if (isSingleStack) {
      // --- IPC 917: Single-Stack Vent System ---

      // 2a. Stack vent must be the same size as the drainage stack (IPC 917.2)
      for (const sv of stackVentSegs.values()) {
        const svIn = nominalInOf(sv.size);
        if (Math.abs(svIn - stackMaxIn) > 1e-6) {
          findings.push({
            kind: "stack_vent",
            code: svIn < stackMaxIn ? "stack_vent_undersized" : "stack_vent_oversized",
            severity: "error",
            elementIds: [sv.id, anchor.id],
            anchorId: sv.id,
            message: `Single-stack vent ${runLabel(els, sv)} (${Math.round(svIn * 100) / 100}") must match the ${Math.round(stackMaxIn * 100) / 100}" drainage stack it continues (${code} / IPC 917.2)`,
            cite: `${code} / IPC 917.2`,
            fixHint: "verify the uniform stack size and match its vent diameter",
          });
        }
      }

      // 2b. Table 917.2 stack height (base of stack to uppermost drainage connection) & size row
      const stackBaseZ = stackBottomZ(els, allStackSegs);
      const joinZs = [...upstream.values()].map((c) => c.joinZ);
      const highestConnZ = joinZs.length > 0 ? Math.max(...joinZs) : stackTop(els, stackSegs).z;
      const stackHeightFt = Math.max(0, highestConnZ - stackBaseZ) / MM_PER_FT;
      const row917 = IPC_917_2_ROWS.find((r) => Math.abs(r.sizeIn - stackMinIn) <= 1e-6);

      // 2c. 3-inch single stack may serve at most two water closets (IPC 917.2)
      if (row917?.sizeIn === 3 && waterClosets.length > 2) {
        findings.push({
          kind: "stack_vent",
          code: "stack_vent_too_many_water_closets",
          severity: "error",
          elementIds: [anchor.id, ...waterClosets.map((p) => p.id)],
          anchorId: anchor.id,
          message: `Single-stack vent system ${runLabel(els, anchor)} (3") serves ${waterClosets.length} water closets; a 3" single stack may serve at most 2 water closets (${code} / IPC 917.2)`,
          cite: `${code} / IPC 917.2`,
          fixHint: "select a listed stack size of at least 4\" for the height and connected load or relocate the extra water closets",
        });
      }

      // 2d. Minimum diameter (3") and Table 917.2 height-band / DFU capacity
      const singleStackDfu = upstreamParts.reduce((sum, f) => sum + fixtureDfu(els, f), 0);
      if (!row917) {
        findings.push({
          kind: "stack_vent",
          code: "stack_vent_single_stack_not_permitted",
          severity: "error",
          elementIds: [anchor.id, ...upstreamParts.map((f) => f.id)],
          anchorId: anchor.id,
          message: `Single-stack vent system ${runLabel(els, anchor)} (${stackSizeText}) ${stackMinIn < 3 ? 'is smaller than the 3" minimum stack diameter' : "has no size row in the single-stack table"} (${code} / IPC 917.2 / Table 917.2)`,
          cite: `${code} / IPC Table 917.2`,
          fixHint: "select a listed drainage stack and matching vent size for the connected load and height",
        });
      } else {
        const band =
          stackHeightFt < 75 - 1e-6
            ? { label: "< 75 ft", limit: row917.under75Ft }
            : stackHeightFt < 160 - 1e-6
              ? { label: "75 to < 160 ft", limit: row917.under160Ft }
              : { label: ">= 160 ft", limit: row917.atLeast160Ft };
        if (band.limit === null) {
          findings.push({
            kind: "stack_vent",
            code: "stack_vent_single_stack_not_permitted",
            severity: "error",
            elementIds: [anchor.id, ...upstreamParts.map((f) => f.id)],
            anchorId: anchor.id,
            message: `Single-stack vent system ${runLabel(els, anchor)} (${stackSizeText}, ${Math.round(stackHeightFt * 10) / 10} ft tall) is not permitted in the ${band.label} height band (${code} / IPC Table 917.2)`,
            cite: `${code} / IPC Table 917.2`,
            fixHint: "upsize the single stack for its height per IPC Table 917.2 or provide conventional individual/branch vents and a vent stack",
          });
        } else {
          const maxDfu = vr.stackVentMaxDfu ?? band.limit;
          if (singleStackDfu > maxDfu + 1e-6) {
            const cite = vr.stackVentMaxDfu !== null
              ? "Project plumbing settings (venting.stackVentMaxDfu)"
              : `${code} / IPC Table 917.2`;
            findings.push({
              kind: "stack_vent",
              code: "stack_vent_over_dfu",
              severity: "error",
              elementIds: [anchor.id, ...upstreamParts.map((f) => f.id)],
              anchorId: anchor.id,
              message: `Single-stack vent system ${runLabel(els, anchor)} (${stackSizeText}, ${band.label}) carries ${Math.round(singleStackDfu * 10) / 10} DFU, exceeding the ${maxDfu} DFU limit (${cite})`,
              cite,
              fixHint: "size the single stack for all connected discharge or reroute excess discharge",
            });
          }
        }
      }
      continue;
    }

    // --- IPC 913: Waste Stack Vent ---

    // 2. IPC 913.2: a waste stack vent shall not receive water closets or urinals
    const prohibitedFixtures = [...waterClosets, ...urinals];
    if (prohibitedFixtures.length > 0) {
      const names = prohibitedFixtures.map((p) => p.mark.trim() || p.id);
      const kinds = [
        ...(waterClosets.length > 0 ? ["water closet" + (waterClosets.length === 1 ? "" : "s")] : []),
        ...(urinals.length > 0 ? ["urinal" + (urinals.length === 1 ? "" : "s")] : []),
      ].join(" and ");
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_prohibited_fixture",
        severity: "error",
        elementIds: [anchor.id, ...prohibitedFixtures.map((p) => p.id)],
        anchorId: anchor.id,
        message: `Waste stack vent ${runLabel(els, anchor)} receives ${kinds} (${names.join(", ")}); waste stack vents shall not receive water closets or urinals (${code} / IPC 913.2)`,
        cite: `${code} / IPC 913.2`,
        fixHint: "remove water closets and urinals from the waste stack vent, add individual/wet/branch vents, or design the stack as a single-stack vent system under IPC 917",
      });
    }

    // 3. IPC 913.2: horizontal and vertical offsets are prohibited between lowest and highest fixture drain connections
    if (offsets.length > 0 && upstream.size > 0) {
      const joinZs = [...upstream.values()].map((c) => c.joinZ);
      const minJoinZ = Math.min(...joinZs);
      const maxJoinZ = Math.max(...joinZs);
      const directOffsetIds = new Set<string>([...upstream.values()].map((c) => c.joinedOffsetId).filter((id): id is string => id !== null));
      const badOffsets = offsets.filter(
        (off) => directOffsetIds.has(off.id) || (minJoinZ < segHighZ(els, off) - 1 && maxJoinZ > segLowZ(els, off) + 1),
      );
      if (badOffsets.length > 0) {
        const firstOffset = badOffsets[0] as RunSegment;
        findings.push({
          kind: "stack_vent",
          code: "stack_vent_offset_between_fixtures",
          severity: "error",
          elementIds: [anchor.id, ...badOffsets.map((o) => o.id)],
          anchorId: firstOffset.id,
          message: `Waste stack vent ${runLabel(els, anchor)} has ${badOffsets.length === 1 ? "an offset" : `${badOffsets.length} offsets`} between its lowest and highest fixture drain connections (${code} / IPC 913.2)`,
          cite: `${code} / IPC 913.2`,
          fixHint: "keep the waste stack strictly vertical between its lowest and highest fixture drain connections, or add individual/branch vents",
        });
      }
    }

    // 4. The stack vent is not smaller than the waste stack (IPC 913.3)
    for (const sv of stackVentSegs.values()) {
      const svIn = nominalInOf(sv.size);
      if (svIn + 1e-6 < stackMaxIn) {
        findings.push({
          kind: "stack_vent",
          code: "stack_vent_undersized",
          severity: "error",
          elementIds: [sv.id, anchor.id],
          anchorId: sv.id,
          message: `Stack vent ${runLabel(els, sv)} (${Math.round(svIn * 100) / 100}") is smaller than the ${Math.round(stackMaxIn * 100) / 100}" stack it continues (${code} / IPC 913.3)`,
          cite: `${code} / IPC 913.3`,
          fixHint: `carry a vent at least as large as the uniform waste stack to the vent terminal`,
        });
      }
    }

    // 5. Stack vent DFU capacity — total stack and per branch interval (project override or IPC Table 913.4)
    // Venting a trap independently changes which fixtures rely on this
    // method. It does not remove discharge from the stack or its intervals.
    const loads = upstreamParts.map((f) => ({
      heightMm: upstream.get(f.id)?.joinZ ?? worldZ(els, f.levelId, f.offsetMm),
      dfu: fixtureDfu(els, f),
    }));
    const totalDfu = loads.reduce((sum, c) => sum + c.dfu, 0);
    const table = IPC_913_4_ROWS.find((row) => Math.abs(row.sizeIn - stackMinIn) <= 1e-6);
    if (!table) {
      const cite = `${code} / IPC Table 913.4`;
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_table_size_unlisted",
        severity: "warning",
        elementIds: [anchor.id],
        anchorId: anchor.id,
        message: `Waste stack vent ${runLabel(els, anchor)} (${stackSizeText}) has no table row. Branch interval and total table limits are unchecked (${cite})`,
        cite,
        fixHint: "verify the nominal diameter and the applicable limits for this size",
      });
    }
    const maxDfu = vr.stackVentMaxDfu ?? table?.maxTotalDfu;
    if (maxDfu !== undefined && totalDfu > maxDfu + 1e-6) {
      const cite = vr.stackVentMaxDfu !== null
        ? "Project plumbing settings (venting.stackVentMaxDfu)"
        : table ? `${code} / IPC Table 913.4` : "Fallback limit outside the stack vent table";
      findings.push({
        kind: "stack_vent",
        code: "stack_vent_over_dfu",
        severity: "error",
        elementIds: [anchor.id, ...upstreamParts.map((f) => f.id)],
        anchorId: anchor.id,
        message: `Stack-vented stack ${runLabel(els, anchor)} (${stackSizeText}) carries ${Math.round(totalDfu * 10) / 10} DFU, exceeding the ${maxDfu} DFU limit (${cite}). ${fixtures.length} of ${upstreamParts.length} fixtures rely on this stack for venting.`,
        cite,
        fixHint: "size the waste stack for all connected discharge or reroute excess discharge",
      });
    }

    const maxIntervalDfu = table?.maxBranchIntervalDfu ?? null;
    if (maxIntervalDfu !== null && loads.length > 0) {
      const intervalLoads = branchIntervalLoads(loads);
      const peakIntervalDfu = Math.max(0, ...intervalLoads);
      if (peakIntervalDfu > maxIntervalDfu + 1e-6) {
        const cite = `${code} / IPC Table 913.4`;
        findings.push({
          kind: "stack_vent",
          code: "stack_vent_branch_interval_over_dfu",
          severity: "error",
          elementIds: [anchor.id, ...upstreamParts.map((f) => f.id)],
          anchorId: anchor.id,
          message: `Waste stack vent ${runLabel(els, anchor)} (${stackSizeText}) receives ${Math.round(peakIntervalDfu * 10) / 10} DFU in one branch interval, exceeding the ${maxIntervalDfu} DFU per-branch-interval limit (${cite})`,
          cite,
          fixHint: "upsize the waste stack to at least 2-1/2\" (no per-branch-interval cap), spread connections across branch intervals or reroute excess discharge",
        });
      }
    }
  }

  return findings;
}

// ------------------------------------------------------------------ 4. IPC Trap Venting Compliance (IPC 901.2 / 909.1 / 912)

const BATHROOM_GROUP_WET_VENT_RE = /\b(water[- ]?closet|toilet|wc|urinal|shower|tub|bathtub|floor[- ]?drain)\b/i;
const WET_VENT_SOURCE_RE = /\b(lavator\w*|lav|hand[- ]?sink)\b/i;

/**
 * Verifies that every connected sanitary/grease plumbing fixture trap is properly vented
 * per IPC Chapter 9:
 *  - Individual / common dry vent attached to the fixture's vent connector (IPC 910 / 911), OR
 *  - Horizontal bathroom-group wet vent from a dry-vented lavatory on the SAME horizontal
 *    branch / story (IPC 912), OR
 *  - Branch / circuit vent tapping the fixture's horizontal drainage branch (IPC 914 / 915), OR
 *  - Compliant single-story waste stack vent extending full-size upward to a vent (IPC 913).
 *
 * Unvented fixtures (especially upper-level fixtures draining into a soil stack with no
 * vent branch tying into the vent stack) are flagged with `unvented_fixture_trap`.
 */
export function checkTrapVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const els = model.elements;
  const rules = codeRulesFor(els, rulesOverride);
  const code = rules.codeBasis;
  const findings: VentingFinding[] = [];
  // Per vertical drain segment: the above-foot fixtures when the stack continues full-size as a vent.
  const stackVentFixtures = new Map<string, ReadonlyMap<string, string> | null>();

  for (const part of elementsOfKind(els, "part")) {
    if (part.planned !== undefined) continue;
    if (!isPlumbingFixturePart(els, part)) continue;
    const def = partDefOf(els, part);
    if (!def) continue;

    // Must actually be connected to a sanitary or grease_waste drain (unrouted placeholders are checked separately)
    const drainSeeds: string[] = [];
    for (const c of resolveConnectors(def, part.values)) {
      if (c.domain !== "pipe" || (c.systemKind !== "sanitary" && c.systemKind !== "grease_waste")) continue;
      for (const nb of runNeighbours(els, `${part.id}#${c.id}`)) drainSeeds.push(nb);
    }
    if (drainSeeds.length === 0) continue;

    // 1. A direct individual/common vent, including a modeled AAV on this fixture.
    // AAV presence is topology only. It doesn't establish installation compliance
    // or satisfy the building's outdoor vent or another fixture's wet vent (IPC 918).
    if (fixtureHasOwnVent(els, part, true)) continue;

    // 2. Walk this fixture's SAME-STORY horizontal drainage branch (stop at multi-story vertical soil stacks >= 1800 mm!)
    const seen = new Set<string>([part.id, ...drainSeeds]);
    const queue: string[] = [...drainSeeds];
    const sameBranchFixtures: PartInstance[] = [];
    let hasBranchVent = false;
    let joinedMultiStoryStack = false;
    let hasSingleStoryStackVent = false;

    while (queue.length > 0) {
      const node = queue.shift() as string;
      const hash = node.indexOf("#");
      if (hash >= 0) {
        const pid = node.slice(0, hash);
        if (pid === part.id) continue;
        const other = els[pid];
        if (other?.kind === "part" && isPlumbingFixturePart(els, other)) {
          sameBranchFixtures.push(other);
        }
        // A cleanout or backwater valve on the branch is part of the pipe: go on through it.
        for (const nb of throughInlineDrainPart(els, node)) {
          if (seen.has(nb)) continue;
          seen.add(nb);
          queue.push(nb);
        }
        continue;
      }
      const el = els[node];
      if (!el) continue;
      if (el.kind === "run_segment") {
        const ventFlag: boolean = isVentSegment(els, el);
        if (ventFlag) {
          hasBranchVent = true;
          continue;
        }
        const drainFlag: boolean = isDrainSegment(els, el);
        if (!drainFlag) continue;
        if (isVertical(el)) {
          // A stack (not this or another fixture's own tail) that goes on up as a vent: a stack vent.
          // Reaching the stack from its outlet doesn't mean this fixture drains into its vented portion.
          let fixtures = stackVentFixtures.get(el.id);
          if (fixtures === undefined) {
            const stack = verticalDrainStack(els, el.id);
            fixtures = !isFixtureTail(els, stack.ids, stack.segs) && stackContinuesAsFullSizeVent(els, stack.segs)
              ? fixturesDrainingIntoStack(els, stack.ids, stack.segs)
              : null;
            for (const s of stack.segs) stackVentFixtures.set(s.id, fixtures);
          }
          if (fixtures) {
            if (fixtures.has(part.id)) {
              if ([...fixtures.values()].every((l) => l === part.levelId)) hasSingleStoryStackVent = true;
              else joinedMultiStoryStack = true;
            }
            continue; // What lies beyond the stack is not this fixture's branch.
          }
          const riseMm = Math.abs(el.end.z - el.start.z);
          if (riseMm >= STACK_MIN_RISE_MM) {
            joinedMultiStoryStack = true;
            continue; // Do NOT cross into another story's fixtures!
          }
        }
      } else if (el.kind !== "run_fitting") {
        continue;
      } else if (isVentTakeoffBelowCenterline(els, el)) {
        // A vent taken off the side or bottom of a horizontal drain doesn't protect the trap (IPC 905.3).
        continue;
      }
      for (const nb of runNeighbours(els, node)) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        queue.push(nb);
      }
    }

    // Direct branch / circuit vent tapping this horizontal branch
    if (hasBranchVent) continue;

    // IPC 912 horizontal wet venting: bathroom-group fixture (WC, urinal, shower/tub, FD) sharing
    // the SAME horizontal branch on the SAME floor with a dry-vented lavatory!
    const words = readPartText(def, part);
    const isBathroomWetVentCandidate = BATHROOM_GROUP_WET_VENT_RE.test(words);
    if (isBathroomWetVentCandidate) {
      const hasSameFloorVentedLav = sameBranchFixtures.some((other) => {
        if (other.levelId !== part.levelId) return false;
        if (!fixtureHasOwnVent(els, other)) return false;
        const oDef = partDefOf(els, other);
        return oDef ? WET_VENT_SOURCE_RE.test(readPartText(oDef, other)) : false;
      });
      if (hasSameFloorVentedLav) continue;
    }

    // IPC 913 single-story waste stack vent (only when not on a multi-story unvented stack)
    if (hasSingleStoryStackVent && !joinedMultiStoryStack) continue;

    const partName = part.mark.trim() || part.id;
    findings.push({
      kind: "trap_vent",
      code: "unvented_fixture_trap",
      severity: "error",
      elementIds: [part.id],
      anchorId: part.id,
      message: `${partName} drains to sanitary/waste with no vent branch, horizontal wet vent (IPC 912), or circuit vent protecting its trap (${code} / IPC 901.2 / 909.1)`,
      cite: `${code} / IPC 901.2`,
      fixHint: `connect ${partName}'s vent port to a branch vent header tied into the vent stack (VTR), or wet-vent via a dry-vented lavatory on the same horizontal bathroom-group branch`,
    });
  }

  return findings;
}

// ------------------------------------------------------------------ 5. Vent connections to drains (IPC 905.3)

/** Check where a dry vent leaves a horizontal drain. The layout check handles air admittance valves (IPC 918). */
export function checkVentConnections(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  return scanVentConnections(model.elements, rulesOverride);
}

/** A vent takeoff hosted on the side or bottom of a horizontal drain, not above its centreline (IPC 905.3). Takeoffs on upright stacks are not judged. */
export function isVentTakeoffBelowCenterline(els: Elements, fitting: BimElement | undefined): boolean {
  if (fitting?.kind !== "run_fitting" || !fitting.host || fitting.host.face === "top") return false;
  const ventSystem = els[fitting.systemId];
  if (ventSystem?.kind !== "mep_system" || serviceOf(ventSystem.systemKind) !== "vent") return false;
  const host = els[fitting.host.segmentId];
  return isVentedDrain(els, host) && !isVertical(host);
}

/** A drain a vent may be taken off: one whose service counts in drainage fixture units (sanitary, grease waste, indirect waste). */
function isVentedDrain(els: Elements, el: BimElement | undefined): el is RunSegment {
  if (el?.kind !== "run_segment" || el.domain !== "pipe") return false;
  const sys = els[el.systemId];
  return sys?.kind === "mep_system" && primaryQuantity(sys.systemKind) === "dfu";
}

function scanVentConnections(els: Elements, rulesOverride: ResolvedPlumbingCodeRules | undefined): readonly VentingFinding[] {
  const code = codeRulesFor(els, rulesOverride).codeBasis;
  const findings: VentingFinding[] = [];
  for (const fitting of elementsOfKind(els, "run_fitting")) {
    if (!isVentTakeoffBelowCenterline(els, fitting) || !fitting.host) continue;
    const host = els[fitting.host.segmentId] as RunSegment;
    const where = fitting.host.face === "bottom" ? "bottom" : "side";
    findings.push({
      kind: "vent_connection",
      code: "vent_takeoff_below_centerline",
      severity: "warning",
      elementIds: [fitting.id, host.id],
      anchorId: fitting.id,
      message: `The vent leaves ${runLabel(els, host)} from its ${where}. A dry vent joins a horizontal drain above the drain's centreline (${code} / IPC 905.3)`,
      cite: `${code} / IPC 905.3`,
      fixHint: "take the vent off the top of the drain with routes.branch({ face: \"top\" }), then turn it where it needs to go",
    });
  }
  return findings;
}

export function checkAllPlumbingVenting(model: Pick<ModelState, "elements">, rulesOverride?: ResolvedPlumbingCodeRules): readonly VentingFinding[] {
  const rules = codeRulesFor(model.elements, rulesOverride);
  return [
    ...checkCircuitVenting(model, rules),
    ...checkIslandVenting(model, rules),
    ...checkStackVenting(model, rules),
    ...checkTrapVenting(model, rules),
    ...checkVentConnections(model, rules),
  ];
}
