import {
  convert,
  qty,
  to,
  type Quantity,
} from "@permitzip/bim-units";
import {
  orderedPartSections,
  elementsOfKind,
  isLiveElement,
  livePartType,
  paramValue,
  resolveConnectors,
  resolveField,
  spaceOf,
  spacesOfZone,
  zonesServedBy,
  type BimElement,
  type ElementId,
  type ParamValue,
  type PartInstance,
  type PartTypeDefinition,
  type Space,
  type Zone,
} from "@permitzip/bim-kernel";
import { cfmOfM3PerS, readHeatingOutdoorAirflow } from "@permitzip/bim-pack-thermal";
import { AIRFLOW_KEY } from "../../kinds";
import { OCCUPANT_DIVERSITY_KEY, storedOccupantDiversity } from "../../fields/ventilation-inputs";
import {
  registeredVentilationReader,
  VENTILATION_NOT_LOADED,
  type EzCaseId,
  type GoverningStandard,
  type SpaceStandardVentilation,
  type VentilationCite,
  type VentilationReader,
  type VentilationStandardId,
} from "./kernel-seam";
import { occupancyIssues } from "./occupancy-issues";
import { COUNTED_WHOLE, fedByOthers, systemZonesOf, type SystemZones } from "./system-zones";
import type { RecirculationCheck } from "./recirculation";
import { unitRecirculation } from "./recirculation-model";
import type { VentilationUseRow } from "./space";
import { EZ_RANGE, standardCite, ventilationCite, VENTILATION_STANDARDS } from "./standards";

/**
 * Multi-zone system ventilation efficiency (Ev) and required outdoor air
 * intake (Vot) per ASHRAE 62.1-2019 §6.2.5 / Normative Appendix A and
 * IMC 2021 403.3.1.1.2.3.3.
 *
 * Pure solver (`evaluateMultiZoneVentilation`) plus a model-backed adapter
 * (`evaluateMultiZoneSystemFromModel`) that gathers served zones, their
 * ventilation requirements (`Voz`, `Vbz`, `Ez`, `Rp·Pz`, `Ra·Az`), per-zone
 * primary airflows (`Vpz`), and serving unit outdoor-air / exhaust parameters.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type MultiZoneMethod = "simplified" | "appendix_a";
export type MultiZoneUnitComparison = "meets" | "short" | "unknown" | "insufficient_data";

/** ASHRAE 62.1-2019 §6.2.5.3.1 / Table 6-3 simplified method ceiling on max(Zpz). */
export const MULTI_ZONE_SIMPLIFIED_MAX_ZPZ = 0.55;

/** Unit parameters read as the serving unit's outdoor air, first found wins. */
export const UNIT_OUTDOOR_AIR_PARAMS = ["outdoor_cfm", "oa_cfm", "outdoor_air_cfm"] as const;

/** The first-party engine, which can say which use row a space reads. Another pack's reader can't. */
type EngineReader = VentilationReader & { readonly governing: GoverningStandard; useRowOf(space: Space): VentilationUseRow | null };
const isEngine = (reader: VentilationReader | null | undefined): reader is EngineReader => !!reader && "useRowOf" in reader && "governing" in reader;

/** Unit parameters read as stated minimum outdoor air, first found wins. */
export const UNIT_MIN_OUTDOOR_AIR_PARAMS = [
  "min_outdoor_cfm",
  "min_oa_cfm",
  "min_outdoor_air_cfm",
  "minimum_outdoor_cfm",
  "minimum_oa_cfm",
] as const;

/** Unit parameters read as exhaust airflow, first found wins. */
export const UNIT_EXHAUST_PARAMS = ["exhaust_cfm", "ea_cfm", "exhaust_air_cfm"] as const;

/** Unit parameters read as explicit system primary airflow Vps override, first found wins. */
export const UNIT_VPS_PARAMS = ["vps_cfm", "primary_airflow_cfm", "primary_cfm"] as const;

/** Scheduled values only. A maximum flow is not an operating point. */
const SCHEDULED_SUPPLY_PARAMS = [
  "supply_cfm",
  "primary_cfm",
  "total_cfm",
  "airflow",
  "design_airflow_cfm",
] as const;

/** Unit parameters read as supply airflow (single-zone Vpz fallback), first found wins. */
export const UNIT_SUPPLY_AIR_PARAMS = [...SCHEDULED_SUPPLY_PARAMS, "max_cfm"] as const;

/** Zone parameter keys checked for zone primary airflow Vpz (cfm), first found wins. */
export const ZONE_PRIMARY_AIRFLOW_PARAMS = [
  "primary_airflow_cfm",
  "vpz_cfm",
  "primary_cfm",
  "supply_cfm",
  "design_supply_cfm",
  "airflow_cfm",
  "airflow",
] as const;

/** Zone parameter keys checked for zone discharge airflow Vdz (cfm). */
export const ZONE_DISCHARGE_AIRFLOW_PARAMS = [
  "discharge_airflow_cfm",
  "vdz_cfm",
  "discharge_cfm",
] as const;

/** Zone parameter keys checked for primary air fraction Ep = Vpz / Vdz. */
export const ZONE_EP_PARAMS = ["primary_air_fraction", "ep"] as const;

/** Zone parameter keys checked for secondary recirculation fraction Er. */
export const ZONE_ER_PARAMS = ["local_recirculation_er", "secondary_recirculation_er", "er"] as const;

/** Air terminal parameter keys checked for supply airflow (cfm). */
export const TERMINAL_SUPPLY_AIRFLOW_PARAMS = ["airflow", "supply_cfm", "cfm", "airflow_cfm", "design_cfm", AIRFLOW_KEY] as const;

const ZONE_NAME_PARAMS = ["zone", "serves_zone", "serves"] as const;

export interface MultiZoneZoneInput {
  readonly zoneId: string;
  readonly name: string;
  /** Required zone outdoor airflow Voz = Vbz / Ez (cfm). */
  readonly vozCfm: number;
  /** Breathing-zone outdoor airflow Vbz = Rp·Pz + Ra·Az (cfm). Defaults to Voz × Ez when omitted. */
  readonly vbzCfm?: number;
  /** People outdoor airflow component Rp·Pz (cfm), for exact ASHRAE 62.1 Eq. 6-6 Vou = D·Σ(Rp·Pz) + Σ(Ra·Az). */
  readonly rpPzCfm?: number;
  /** Area outdoor airflow component Ra·Az (cfm), for exact ASHRAE 62.1 Eq. 6-6 Vou = D·Σ(Rp·Pz) + Σ(Ra·Az). */
  readonly raAzCfm?: number;
  /** Zone air distribution effectiveness Ez (default 1.0). */
  readonly ez?: number;
  /** Zone primary airflow delivered from the central air handler Vpz (cfm). */
  readonly primaryAirflowVpzCfm: number;
  /** Zone discharge airflow Vdz (cfm). Defaults to Vpz (or Vpz / Ep when Ep is provided). */
  readonly dischargeAirflowVdzCfm?: number;
  /**
   * ASHRAE 62.1 Normative Appendix A secondary recirculation fraction Er ∈ [0, 1]
   * (0 = local recirculation directly from the zone; >0..1 = fraction of secondary air
   * representative of average system return air / plenum). Default 0.
   */
  readonly localRecirculationEr?: number;
  /**
   * Primary air fraction Ep = Vpz / Vdz ∈ (0, 1].
   * Defaults to Vpz / Vdz when dischargeAirflowVdzCfm is supplied, else 1.0.
   */
  readonly primaryAirFractionEp?: number;
}

export interface MultiZoneVentilationInput {
  readonly systemLabel?: string;
  readonly standard?: VentilationStandardId;
  readonly method?: MultiZoneMethod;
  /** System occupant diversity D ∈ (0, 1] (default 1.0). */
  readonly occupantDiversityD?: number;
  /** System primary airflow Vps (cfm). Defaults to Σ Vpz across zones. */
  readonly systemPrimaryAirflowVpsCfm?: number;
  /** Serving unit scheduled/commanded outdoor air intake (cfm). */
  readonly unitOutdoorAirCfm?: number | null;
  /** Serving unit stated minimum outdoor air intake (cfm); surfaced as a conflict if > unitOutdoorAirCfm. */
  readonly unitMinOutdoorAirCfm?: number | null;
  /** Serving unit exhaust airflow (cfm). */
  readonly unitExhaustCfm?: number | null;
  readonly zones: readonly MultiZoneZoneInput[];
}

export interface MultiZoneIssue {
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly cite: readonly VentilationCite[];
  /** `unit_short`: the shortage of the unit's own outdoor air. `below_minimum`: it is under the minimum the unit states. */
  readonly code?: "unit_short" | "below_minimum" | "missing_splits" | "inconsistent_airflow";
}

export interface MultiZoneStep {
  readonly label: string;
  readonly detail: string;
  readonly cite: readonly VentilationCite[];
}

export interface MultiZoneZoneResult {
  readonly zoneId: string;
  readonly name: string;
  readonly vozCfm: number;
  readonly vbzCfm: number;
  readonly ez: number;
  readonly primaryAirflowVpzCfm: number;
  readonly dischargeAirflowVdzCfm: number;
  readonly primaryAirFractionEp: number;
  readonly localRecirculationEr: number;
  readonly zpz: number | null;
  readonly zdz: number | null;
  readonly fa: number | null;
  readonly fb: number | null;
  readonly fc: number | null;
  readonly evz: number | null;
  readonly isCritical: boolean;
  /** Model mode, for a room worked out as a ventilation zone of its own: the model zone it was drawn in. `zoneId` is then the room's. */
  readonly modelZoneId?: string;
}

export interface HeatingOutdoorCheck {
  readonly outdoorCfm: number;
  /** Null: not known, or only a least value is (`atLeastCfm`). */
  readonly votCfm: number | null;
  readonly atLeastCfm?: number;
  readonly comparison: MultiZoneUnitComparison;
  readonly marginCfm: number | null;
}

/** Model mode: what the unit's stated outdoor air was compared with, and why it wasn't when it couldn't be. */
export interface SystemUnitCheck {
  /** Vot with cool supply air, which the unit's stated outdoor air is compared with. Null: not known. */
  readonly coolVotCfm: number | null;
  /** Vot with warm supply air, when a room stores an Ez. */
  readonly warmVotCfm?: number | null;
  /** Only when the unit states an outdoor airflow for heating: that airflow against the need with warm supply air. */
  readonly heating?: HeatingOutdoorCheck;
  /** True: `coolVotCfm` is only the least the system can need (Vou), because Ev can't be worked out. */
  readonly atLeast?: true;
  /** Why the comparison is "unknown", in words. */
  readonly undecided: readonly string[];
}

export interface StoredOccupantDiversityUse {
  readonly stored: number;
  /** "" when none was given. */
  readonly reason: string;
  /** False when the run was given its own D, the stored one can't be used, or the system has one zone. */
  readonly used: boolean;
}

export interface SystemEzCase {
  readonly ev: number | null;
  readonly votCfm: number | null;
  readonly criticalZoneName: string | null;
}

export interface MultiZoneVentilationResult {
  readonly systemLabel: string;
  readonly standard: VentilationStandardId;
  readonly standardLabel: string;
  readonly method: MultiZoneMethod;
  readonly isSingleZone: boolean;
  readonly occupantDiversityD: number;
  /** Model mode, only when the unit stores a diversity: the stored value, its reason, and whether this run used it. */
  readonly occupantDiversity?: StoredOccupantDiversityUse;
  /** Model mode, only when a served space stores an Ez: the system worked out for cooling and for heating supply. The result is the one that needs more outdoor air. */
  readonly ezCases?: { readonly cooling: SystemEzCase; readonly heating: SystemEzCase; readonly governing: EzCaseId };
  readonly vouCfm: number;
  readonly vou: Quantity<"flow_air">;
  readonly sumVpzCfm: number;
  readonly vpsCfm: number;
  readonly vps: Quantity<"flow_air">;
  readonly xs: number | null;
  readonly ev: number | null;
  readonly votCfm: number | null;
  readonly vot: Quantity<"flow_air"> | null;
  readonly criticalZoneId: string | null;
  readonly criticalZoneName: string | null;
  readonly unitOutdoorAirCfm: number | null;
  readonly unitMinOutdoorAirCfm: number | null;
  readonly unitExhaustCfm: number | null;
  readonly unitComparison: MultiZoneUnitComparison;
  readonly unitMarginCfm: number | null;
  /** Model mode only: how the rooms were counted as ventilation zones, and shared rooms divided, in words. */
  readonly zoningNotes?: readonly string[];
  /** Model mode only. */
  readonly unitCheck?: SystemUnitCheck;
  /** Explicit schedule/design conflicts preserved without silently picking one figure. */
  readonly conflicts: readonly string[];
  /** Model mode only: whether air from rooms that must be exhausted can come back in this unit's supply beyond their use's limit. */
  readonly recirculation?: RecirculationCheck;
  readonly zones: readonly MultiZoneZoneResult[];
  readonly steps: readonly MultiZoneStep[];
  readonly issues: readonly MultiZoneIssue[];
  readonly cites: readonly VentilationCite[];
}

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;
const FMT_CFM = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const FMT_RATIO = new Intl.NumberFormat("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 4 });
const fmtCfm = (v: number): string => FMT_CFM.format(v);
const fmtRatio = (v: number | null): string => (v === null ? "—" : FMT_RATIO.format(v));
const finiteOrNull = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function multiZoneCitations(standard: VentilationStandardId, method: MultiZoneMethod, isSingleZone: boolean): {
  readonly primary: VentilationCite;
  readonly vou: VentilationCite;
  readonly vot: VentilationCite;
  readonly methodCite: VentilationCite;
} {
  const std = VENTILATION_STANDARDS[standard];
  const primary = standardCite(std, isSingleZone ? "singleZone" : "multiZone");
  const vou =
    standard === "ashrae_62_1"
      ? ventilationCite("ASHRAE 62.1", "2019", "6.2.5.3, Equation 6-6", false, "uncorrected outdoor air intake Vou")
      : ventilationCite("IMC", "2021", "403.3.1.1.2.3.3, Equation 4-6", false, "uncorrected outdoor air intake Vou");
  const vot =
    standard === "ashrae_62_1"
      ? ventilationCite("ASHRAE 62.1", "2019", "6.2.5.4, Equation 6-8", false, "outdoor air intake Vot = Vou / Ev")
      : ventilationCite("IMC", "2021", "403.3.1.1.2.3.3, Equation 4-8", false, "outdoor air intake Vot = Vou / Ev");
  const methodCite =
    method === "simplified"
      ? standard === "ashrae_62_1"
        ? ventilationCite("ASHRAE 62.1", "2019", "6.2.5.3.1 / Table 6-3", false, "simplified multi-zone system ventilation efficiency")
        : ventilationCite("IMC", "2021", "403.3.1.1.2.3.3 / Table 403.3.1.1.2.3.3", false, "simplified multi-zone system ventilation efficiency")
      : standard === "ashrae_62_1"
        ? ventilationCite("ASHRAE 62.1", "2019", "Normative Appendix A, Equations A-1 through A-3", false, "multiple-zone recirculating system ventilation efficiency")
        : ventilationCite("ASHRAE 62.1", "2019", "Normative Appendix A, Equations A-1 through A-3", false, "referenced from IMC 2021 403.3.1.1.2.3.3 for multi-zone Ev");
  return { primary, vou, vot, methodCite };
}

function dedupeCites(cites: readonly VentilationCite[]): VentilationCite[] {
  const seen = new Set<string>();
  const out: VentilationCite[] = [];
  for (const c of cites) {
    if (seen.has(c.text)) continue;
    seen.add(c.text);
    out.push(c);
  }
  return out;
}

const SINGLE_ZONE_LABEL = "Single-zone system";
const EZ_CASES_LABEL = "Cooling and heating supply";
const UNIT_CHECK_LABEL = "Serving unit outdoor air check";

interface UnitCheck {
  readonly comparison: "meets" | "short";
  readonly marginCfm: number;
  readonly step: MultiZoneStep;
  readonly issue: MultiZoneIssue | null;
}

/** A unit's outdoor air against the intake its system needs. Null when either is unknown. */
function compareUnit(unit: Pick<MultiZoneVentilationResult, "systemLabel" | "unitOutdoorAirCfm" | "unitMinOutdoorAirCfm" | "unitExhaustCfm">, votCfm: number | null, cite: VentilationCite, needs = "required Vot"): UnitCheck | null {
  const { systemLabel, unitOutdoorAirCfm, unitMinOutdoorAirCfm, unitExhaustCfm } = unit;
  if (unitOutdoorAirCfm === null || unitOutdoorAirCfm < 0 || votCfm === null) return null;
  const marginCfm = round6(unitOutdoorAirCfm - votCfm);
  const comparison = unitOutdoorAirCfm + 1e-6 >= votCfm ? "meets" : "short";
  const extras = [
    unitMinOutdoorAirCfm !== null ? `min OA ${fmtCfm(unitMinOutdoorAirCfm)} cfm` : null,
    unitExhaustCfm !== null ? `exhaust ${fmtCfm(unitExhaustCfm)} cfm` : null,
  ]
    .filter((t): t is string => t !== null)
    .join(", ");
  return {
    comparison,
    marginCfm,
    step: {
      label: UNIT_CHECK_LABEL,
      detail: `${systemLabel}: unit OA ${fmtCfm(unitOutdoorAirCfm)} cfm vs ${needs} ${fmtCfm(votCfm)} cfm → ${
        comparison === "meets" ? `meets (+${fmtCfm(Math.max(0, marginCfm))} cfm)` : `SHORT by ${fmtCfm(Math.abs(marginCfm))} cfm`
      }${extras ? ` (${extras})` : ""}`,
      cite: [cite],
    },
    issue: comparison === "short"
      ? { severity: "warning", code: "unit_short", message: `${systemLabel}: unit outdoor air (${fmtCfm(unitOutdoorAirCfm)} cfm) is short of ${needs} (${fmtCfm(votCfm)} cfm) by ${fmtCfm(Math.abs(marginCfm))} cfm.`, cite: [cite] }
      : null,
  };
}

/** What the unit's outdoor air and stated minimum are held to: the need, how to name it, and the most any supply case needs. Null: no verdict. */
interface JudgedNeed {
  readonly cfm: number;
  readonly name: string;
  readonly mostCfm: number;
}

/** The unit's outdoor air under its own stated minimum. Which of the two meets the need is said only from a settled verdict. */
function belowMinimum(unit: Pick<MultiZoneVentilationResult, "systemLabel" | "unitOutdoorAirCfm" | "unitMinOutdoorAirCfm">, need: JudgedNeed | null): string | null {
  const { systemLabel, unitOutdoorAirCfm: stated, unitMinOutdoorAirCfm: minimum } = unit;
  if (stated === null || minimum === null || stated + 1e-6 >= minimum) return null;
  const verdict = need !== null && stated + 1e-6 < need.cfm && minimum + 1e-6 >= need.mostCfm
    ? ` (commanded ${fmtCfm(stated)} cfm is short of ${need.name} ${fmtCfm(need.cfm)} cfm, whereas stated minimum ${fmtCfm(minimum)} cfm meets Vot)`
    : "";
  return `${systemLabel}: scheduled/commanded outdoor air (${fmtCfm(stated)} cfm) is below the unit's stated minimum outdoor air (${fmtCfm(minimum)} cfm)${verdict}; resolve the schedule conflict rather than silently adopting one value.`;
}

/** The conflict with the stated minimum, worded again for the verdict the result ends with. */
function withMinimumJudged(result: MultiZoneVentilationResult, need: JudgedNeed | null): MultiZoneVentilationResult {
  const before = result.issues.find((i) => i.code === "below_minimum")?.message;
  const now = belowMinimum(result, need);
  if (before === undefined || now === null || before === now) return result;
  return { ...result, conflicts: result.conflicts.map((c) => (c === before ? now : c)), issues: result.issues.map((i) => (i.code === "below_minimum" ? { ...i, message: now } : i)) };
}

/** Check Vbz before using it for either a full solve or a lower bound when supply airflow is missing. */
function zoneAirflows(z: MultiZoneZoneInput, standard: VentilationStandardId): { vbzCfm: number; conflict: MultiZoneIssue | null } {
  const fromZone = z.vozCfm * (z.ez ?? 1);
  const known = (z.rpPzCfm ?? 0) + (z.raAzCfm ?? 0);
  const complete = z.rpPzCfm != null && z.raAzCfm != null;
  const vbzCfm = z.vbzCfm ?? (complete ? known : fromZone);
  // Allow a thousandth of a cfm for sums of rounded room flows, plus
  // half a unit in the sixth decimal of the model's effective Ez.
  const flowTolerance = 0.001;
  const zoneMismatch = Math.abs(vbzCfm - fromZone) > flowTolerance + 0.5e-6 * z.vozCfm;
  const splitMismatch = complete ? Math.abs(known - vbzCfm) > flowTolerance : known > vbzCfm + flowTolerance;
  if (!zoneMismatch && !splitMismatch) return { vbzCfm, conflict: null };
  const std = VENTILATION_STANDARDS[standard];
  const conflict: MultiZoneIssue = {
    severity: "error",
    code: "inconsistent_airflow",
    message: zoneMismatch
      ? `${z.name}: check the outdoor air inputs. Vbz (${round6(vbzCfm)} cfm) must equal Voz × Ez (${round6(fromZone)} cfm) before diversity.`
      : `${z.name}: check the people and area flows. Their stated ${complete ? "total" : "portion"} is ${round6(known)} cfm. Together they must equal Vbz (${round6(vbzCfm)} cfm) before diversity.`,
    cite: [standardCite(std, "vbz"), standardCite(std, "voz")],
  };
  return { vbzCfm, conflict };
}

/**
 * Pure ASHRAE 62.1-2019 §6.2.5 / Normative Appendix A (and IMC 403.3.1.1.2.3.3)
 * multi-zone system ventilation efficiency (Ev) and outdoor air intake (Vot) solver.
 *
 * Appendix A Eq. A-2 mass-balance verification:
 *   Fa = Ep + (1 − Ep)·Er
 *   Fb = Ep
 *   Fc = 1 − (1 − Ez)·(1 − Er)·(1 − Ep)
 *   Evz = (Fa + Xs·Fb − Zdz·Fc) / Fa   (equivalently (Fa + Xs·Fb − Zpz·Ep·Fc) / Fa since Zdz = Voz/Vdz = Zpz·Ep)
 * When Ep = 1 and Er = 0 (single-path primary air with no zone secondary recirculation),
 * Fa = 1, Fb = 1, Fc = 1, Zdz = Zpz, and Evz reduces identically to 1 + Xs − Zpz.
 */
export function evaluateMultiZoneVentilation(input: MultiZoneVentilationInput): MultiZoneVentilationResult {
  const systemLabel = input.systemLabel?.trim() || "Multi-zone system";
  const standard: VentilationStandardId = input.standard ?? "ashrae_62_1";
  const std = VENTILATION_STANDARDS[standard];
  const method: MultiZoneMethod = input.method ?? "appendix_a";
  const isSingleZone = input.zones.length === 1;
  const citesMap = multiZoneCitations(standard, method, isSingleZone);
  const unitOutdoorAirCfm = finiteOrNull(input.unitOutdoorAirCfm);
  const unitMinOutdoorAirCfm = finiteOrNull(input.unitMinOutdoorAirCfm);
  const unitExhaustCfm = finiteOrNull(input.unitExhaustCfm);

  const issues: MultiZoneIssue[] = [];
  const steps: MultiZoneStep[] = [];
  const conflicts: string[] = [];

  const occupantDiversityD = input.occupantDiversityD ?? 1.0;
  let hasBlockingError = false;

  if (!Number.isFinite(occupantDiversityD) || occupantDiversityD <= 0 || occupantDiversityD > 1) {
    hasBlockingError = true;
    issues.push({
      severity: "error",
      message: `Occupant diversity D (${String(occupantDiversityD)}) must be in (0, 1].`,
      cite: [citesMap.vou],
    });
  }

  if (input.zones.length === 0) {
    issues.push({
      severity: "error",
      message: `${systemLabel}: at least one zone is required for multi-zone ventilation evaluation.`,
      cite: [citesMap.primary],
    });
    return {
      systemLabel,
      standard,
      standardLabel: std.label,
      method,
      isSingleZone: false,
      occupantDiversityD,
      vouCfm: 0,
      vou: qty("flow_air", 0, "cfm"),
      sumVpzCfm: 0,
      vpsCfm: 0,
      vps: qty("flow_air", 0, "cfm"),
      xs: null,
      ev: null,
      votCfm: null,
      vot: null,
      criticalZoneId: null,
      criticalZoneName: null,
      unitOutdoorAirCfm,
      unitMinOutdoorAirCfm,
      unitExhaustCfm,
      unitComparison: "unknown",
      unitMarginCfm: null,
      conflicts,
      zones: [],
      steps,
      issues,
      cites: [citesMap.primary],
    };
  }

  // Normalize and validate zone inputs.
  interface NormalizedZone {
    readonly zoneId: string;
    readonly name: string;
    readonly vozCfm: number;
    readonly vbzCfm: number;
    readonly rpPzCfm: number | null;
    readonly raAzCfm: number | null;
    readonly ez: number;
    readonly vpz: number;
    readonly vdz: number;
    readonly ep: number;
    readonly er: number;
    readonly hasExplicitVbz: boolean;
  }

  const normalized: NormalizedZone[] = [];
  for (const z of input.zones) {
    const ez = z.ez ?? 1;
    if (!Number.isFinite(ez) || ez <= 0) {
      hasBlockingError = true;
      issues.push({ severity: "error", message: `${z.name}: Ez (${String(ez)}) must be a positive number.`, cite: [citesMap.primary] });
    } else if (ez < EZ_RANGE.min || ez > EZ_RANGE.max) {
      issues.push({
        severity: "warning",
        message: `${z.name}: Ez (${ez}) is outside the standard table range ${EZ_RANGE.min}–${EZ_RANGE.max}.`,
        cite: [standardCite(std, "ez")],
      });
    }

    if (!Number.isFinite(z.vozCfm) || z.vozCfm < 0) {
      hasBlockingError = true;
      issues.push({ severity: "error", message: `${z.name}: Voz (${String(z.vozCfm)}) must be a non-negative number.`, cite: [citesMap.primary] });
    }

    const vpz = z.primaryAirflowVpzCfm;
    if (!Number.isFinite(vpz) || vpz <= 0) {
      hasBlockingError = true;
      issues.push({
        severity: "error",
        message: `${z.name}: primary airflow Vpz (${String(vpz)} cfm) must be greater than zero.`,
        cite: [citesMap.primary],
      });
    }

    const er = z.localRecirculationEr ?? 0;
    if (!Number.isFinite(er) || er < 0 || er > 1) {
      hasBlockingError = true;
      issues.push({
        severity: "error",
        message: `${z.name}: secondary recirculation fraction Er (${String(er)}) must be in [0, 1].`,
        cite: [citesMap.methodCite],
      });
    }

    let vdz = vpz;
    let ep = 1;
    if (z.dischargeAirflowVdzCfm !== undefined && z.primaryAirFractionEp !== undefined) {
      vdz = z.dischargeAirflowVdzCfm;
      ep = z.primaryAirFractionEp;
      if (!Number.isFinite(vdz) || vdz <= 0) {
        hasBlockingError = true;
        issues.push({ severity: "error", message: `${z.name}: discharge airflow Vdz (${String(vdz)} cfm) must be greater than zero.`, cite: [citesMap.methodCite] });
      } else if (Number.isFinite(vpz) && vdz + 1e-6 < vpz) {
        hasBlockingError = true;
        issues.push({ severity: "error", message: `${z.name}: discharge airflow Vdz (${fmtCfm(vdz)} cfm) cannot be less than primary airflow Vpz (${fmtCfm(vpz)} cfm).`, cite: [citesMap.methodCite] });
      }
      if (!Number.isFinite(ep) || ep <= 0 || ep > 1) {
        hasBlockingError = true;
        issues.push({ severity: "error", message: `${z.name}: primary air fraction Ep (${String(ep)}) must be in (0, 1].`, cite: [citesMap.methodCite] });
      } else if (Number.isFinite(vpz) && Number.isFinite(vdz) && vdz > 0 && Math.abs(ep - vpz / vdz) > 0.01) {
        issues.push({
          severity: "warning",
          message: `${z.name}: stated Ep (${fmtRatio(ep)}) differs from Vpz / Vdz (${fmtRatio(vpz / vdz)}); using Zdz = Voz / Vdz and stated Ep.`,
          cite: [citesMap.methodCite],
        });
      }
    } else if (z.dischargeAirflowVdzCfm !== undefined) {
      vdz = z.dischargeAirflowVdzCfm;
      if (!Number.isFinite(vdz) || vdz <= 0) {
        hasBlockingError = true;
        issues.push({ severity: "error", message: `${z.name}: discharge airflow Vdz (${String(vdz)} cfm) must be greater than zero.`, cite: [citesMap.methodCite] });
      } else if (Number.isFinite(vpz) && vdz + 1e-6 < vpz) {
        hasBlockingError = true;
        issues.push({ severity: "error", message: `${z.name}: discharge airflow Vdz (${fmtCfm(vdz)} cfm) cannot be less than primary airflow Vpz (${fmtCfm(vpz)} cfm).`, cite: [citesMap.methodCite] });
      } else if (Number.isFinite(vpz) && vpz > 0) {
        ep = Math.min(1, vpz / vdz);
      }
    } else if (z.primaryAirFractionEp !== undefined) {
      ep = z.primaryAirFractionEp;
      if (!Number.isFinite(ep) || ep <= 0 || ep > 1) {
        hasBlockingError = true;
        issues.push({ severity: "error", message: `${z.name}: primary air fraction Ep (${String(ep)}) must be in (0, 1].`, cite: [citesMap.methodCite] });
      } else if (Number.isFinite(vpz) && vpz > 0) {
        vdz = vpz / ep;
      }
    }

    // An omitted component is unknown. A real zero is supplied explicitly.
    const rpPzCfm = z.rpPzCfm ?? null;
    const raAzCfm = z.raAzCfm ?? null;
    if (rpPzCfm !== null && (!Number.isFinite(rpPzCfm) || rpPzCfm < 0)) {
      hasBlockingError = true;
      issues.push({ severity: "error", message: `${z.name}: Rp·Pz (${String(rpPzCfm)} cfm) must be non-negative.`, cite: [citesMap.vou] });
    }
    if (raAzCfm !== null && (!Number.isFinite(raAzCfm) || raAzCfm < 0)) {
      hasBlockingError = true;
      issues.push({ severity: "error", message: `${z.name}: Ra·Az (${String(raAzCfm)} cfm) must be non-negative.`, cite: [citesMap.vou] });
    }
    if (z.vbzCfm !== undefined && (!Number.isFinite(z.vbzCfm) || z.vbzCfm < 0)) {
      hasBlockingError = true;
      issues.push({ severity: "error", message: `${z.name}: Vbz (${String(z.vbzCfm)} cfm) must be non-negative.`, cite: [citesMap.vou] });
    }

    const { vbzCfm, conflict } = zoneAirflows(z, standard);
    if (conflict) {
      hasBlockingError = true;
      issues.push(conflict);
    }

    normalized.push({
      zoneId: z.zoneId,
      name: z.name,
      vozCfm: round6(z.vozCfm),
      vbzCfm: round6(vbzCfm),
      rpPzCfm,
      raAzCfm,
      ez,
      vpz: round6(vpz),
      vdz: round6(vdz),
      ep: round6(ep),
      er: round6(er),
      hasExplicitVbz: z.vbzCfm !== undefined,
    });
  }

  // Uncorrected outdoor air intake Vou.
  let vouSum = 0;
  let additionalAreaCfm = 0;
  const missingSplits: string[] = [];
  let sumRpPz = 0;
  let sumRaAz = 0;
  let sumVbz = 0;
  let allRpRa = true;
  let anyRpRa = false;
  let allEzOneAndNoDistinctVbz = true;

  for (const z of normalized) {
    sumVbz += z.vbzCfm;
    if (z.rpPzCfm !== null && z.raAzCfm !== null) {
      anyRpRa = true;
      sumRpPz += z.rpPzCfm;
      sumRaAz += z.raAzCfm;
      vouSum += occupantDiversityD * z.rpPzCfm + z.raAzCfm;
    } else {
      allRpRa = false;
      vouSum += occupantDiversityD * z.vbzCfm;
      if (!isSingleZone && occupantDiversityD < 1 && z.vbzCfm > 0) {
        missingSplits.push(z.name);
        additionalAreaCfm += (1 - occupantDiversityD) * z.vbzCfm;
      }
    }
    if (Math.abs(z.ez - 1) > 1e-9 || (z.hasExplicitVbz && Math.abs(z.vbzCfm - z.vozCfm) > 1e-6)) {
      allEzOneAndNoDistinctVbz = false;
    }
  }
  const vouCfm = round6(vouSum);

  if (allRpRa) {
    steps.push({
      label: "Uncorrected outdoor air (Vou)",
      detail: `Vou = D × Σ(Rp·Pz) + Σ(Ra·Az) = ${occupantDiversityD} × ${fmtCfm(sumRpPz)} + ${fmtCfm(sumRaAz)} = ${fmtCfm(vouCfm)} cfm`,
      cite: [citesMap.vou],
    });
  } else if (anyRpRa) {
    steps.push({
      label: "Uncorrected outdoor air (Vou)",
      detail: `Vou = Σ[D·(Rp·Pz) + (Ra·Az) where split, else D·Vbz] = ${fmtCfm(vouCfm)} cfm (D = ${occupantDiversityD})`,
      cite: [citesMap.vou],
    });
  } else if (Math.abs(occupantDiversityD - 1) <= 1e-9 && allEzOneAndNoDistinctVbz) {
    steps.push({
      label: "Uncorrected outdoor air (Vou)",
      detail: `Vou = Σ Voz = ${fmtCfm(vouCfm)} cfm (D = 1.0, Ez = 1.0 so Vbz = Voz)`,
      cite: [citesMap.vou],
    });
  } else {
    steps.push({
      label: "Uncorrected outdoor air (Vou)",
      detail: `Vou = D × Σ Vbz = ${occupantDiversityD} × ${fmtCfm(sumVbz)} = ${fmtCfm(vouCfm)} cfm`,
      cite: [citesMap.vou],
    });
  }

  // System primary airflow Vps and average outdoor air fraction Xs.
  const sumVpzCfm = round6(normalized.reduce((acc, z) => acc + (Number.isFinite(z.vpz) ? z.vpz : 0), 0));
  const specifiedVps = input.systemPrimaryAirflowVpsCfm;
  if (specifiedVps !== undefined && (!Number.isFinite(specifiedVps) || specifiedVps <= 0)) {
    hasBlockingError = true;
    issues.push({
      severity: "error",
      message: `${systemLabel}: system primary airflow Vps (${String(specifiedVps)} cfm) must be greater than zero.`,
      cite: [citesMap.primary],
    });
  }
  const vpsRaw = specifiedVps !== undefined && Number.isFinite(specifiedVps) ? specifiedVps : normalized.reduce((acc, z) => acc + (Number.isFinite(z.vpz) ? z.vpz : 0), 0);
  const vpsCfm = round6(vpsRaw);
  const xsRaw = vpsRaw > 0 && Number.isFinite(vouSum) ? vouSum / vpsRaw : null;
  const xs = xsRaw === null ? null : round6(xsRaw);

  steps.push({
    label: "System primary airflow & average OA fraction",
    detail: `Vps = ${fmtCfm(vpsCfm)} cfm${specifiedVps !== undefined ? ` (specified; Σ Vpz = ${fmtCfm(sumVpzCfm)} cfm)` : " (Σ Vpz)"}; Xs = Vou / Vps = ${fmtCfm(vouCfm)} / ${fmtCfm(vpsCfm)} = ${fmtRatio(xs)}`,
    cite: [citesMap.primary],
  });

  if (xs !== null && xs > 1 + 1e-9) {
    hasBlockingError = true;
    issues.push({
      severity: "error",
      message: `${systemLabel}: average outdoor air fraction Xs = ${fmtRatio(xs)} exceeds 1.0 (Vou ${fmtCfm(vouCfm)} cfm > Vps ${fmtCfm(vpsCfm)} cfm).`,
      cite: [citesMap.primary],
    });
  }

  // Single-zone special case: Ev = 1.0, Vot = Voz.
  let zoneResults: MultiZoneZoneResult[] = [];
  let ev: number | null = null;
  let votCfm: number | null = null;
  let insufficientData = false;
  let criticalZoneId: string | null = null;
  let criticalZoneName: string | null = null;

  if (isSingleZone) {
    const z = normalized[0] as NormalizedZone;
    const zpz = z.vpz > 0 ? round6(z.vozCfm / z.vpz) : null;
    const zdz = z.vdz > 0 ? round6(z.vozCfm / z.vdz) : null;
    if (zpz !== null && zpz > 1 + 1e-9) {
      hasBlockingError = true;
      issues.push({
        severity: "error",
        message: `${z.name}: zone outdoor air fraction Zpz = ${fmtRatio(zpz)} exceeds 1.0 (Voz ${fmtCfm(z.vozCfm)} cfm > Vpz ${fmtCfm(z.vpz)} cfm); increase primary airflow.`,
        cite: [citesMap.primary],
      });
    }
    if (zdz !== null && zdz > 1 + 1e-9 && Math.abs(z.vdz - z.vpz) > 1e-6) {
      hasBlockingError = true;
      issues.push({
        severity: "error",
        message: `${z.name}: zone discharge outdoor air fraction Zdz = ${fmtRatio(zdz)} exceeds 1.0 (Voz ${fmtCfm(z.vozCfm)} cfm > Vdz ${fmtCfm(z.vdz)} cfm).`,
        cite: [citesMap.primary],
      });
    }

    ev = hasBlockingError ? null : 1;
    votCfm = hasBlockingError ? null : round6(z.vozCfm);
    criticalZoneId = z.zoneId;
    criticalZoneName = z.name;

    zoneResults = [
      {
        zoneId: z.zoneId,
        name: z.name,
        vozCfm: z.vozCfm,
        vbzCfm: z.vbzCfm,
        ez: z.ez,
        primaryAirflowVpzCfm: z.vpz,
        dischargeAirflowVdzCfm: z.vdz,
        primaryAirFractionEp: z.ep,
        localRecirculationEr: z.er,
        zpz,
        zdz,
        fa: null,
        fb: null,
        fc: null,
        evz: ev,
        isCritical: true,
      },
    ];

    if (votCfm !== null) {
      steps.push({
        label: SINGLE_ZONE_LABEL,
        detail: `${z.name}: single-zone system (${std.code} ${std.edition} ${std.clauses.singleZone}) → Ev = 1.000, Vot = Voz = ${fmtCfm(votCfm)} cfm (Zpz = ${fmtRatio(zpz)})`,
        cite: [citesMap.primary],
      });
    }
  } else {
    // Multi-zone evaluation (ASHRAE 62.1-2019 §6.2.5.3.1 simplified or Normative Appendix A).
    // For omitted splits the two limits assign all unknown Vbz to people
    // or all to area. Each Evz is affine in Xs, so checking both limits
    // accounts for a change of critical zone without enumerating splits.
    let areaLimitEv = Infinity;
    const deltaXs = additionalAreaCfm / vpsRaw;
    const draftZones: Array<Omit<MultiZoneZoneResult, "isCritical"> & { readonly evzRaw: number | null }> = [];

    for (const z of normalized) {
      const zpzRaw = z.vpz > 0 ? z.vozCfm / z.vpz : null;
      const zdzRaw = z.vdz > 0 ? z.vozCfm / z.vdz : null;
      const zpz = zpzRaw !== null ? round6(zpzRaw) : null;
      const zdz = zdzRaw !== null ? round6(zdzRaw) : null;

      if (zpz !== null && zpz > 1 + 1e-9) {
        hasBlockingError = true;
        issues.push({
          severity: "error",
          message: `${z.name}: primary outdoor air fraction Zpz = ${fmtRatio(zpz)} exceeds 1.0 (Voz ${fmtCfm(z.vozCfm)} cfm > Vpz ${fmtCfm(z.vpz)} cfm); increase zone primary airflow.`,
          cite: [citesMap.methodCite],
        });
      }
      if (zdz !== null && zdz > 1 + 1e-9 && Math.abs(z.vdz - z.vpz) > 1e-6) {
        hasBlockingError = true;
        issues.push({
          severity: "error",
          message: `${z.name}: discharge outdoor air fraction Zdz = ${fmtRatio(zdz)} exceeds 1.0 (Voz ${fmtCfm(z.vozCfm)} cfm > Vdz ${fmtCfm(z.vdz)} cfm).`,
          cite: [citesMap.methodCite],
        });
      }

      let fa: number | null = null;
      let fb: number | null = null;
      let fc: number | null = null;
      let evzRaw: number | null = null;
      let evz: number | null = null;

      if (method === "simplified") {
        if (zpz !== null && zpz > MULTI_ZONE_SIMPLIFIED_MAX_ZPZ + 1e-9 && zpz <= 1 + 1e-9) {
          issues.push({
            severity: "warning",
            message: `${z.name}: Zpz = ${fmtRatio(zpz)} exceeds ${MULTI_ZONE_SIMPLIFIED_MAX_ZPZ}; ${std.label} simplified procedure requires Zpz ≤ ${MULTI_ZONE_SIMPLIFIED_MAX_ZPZ} — use Normative Appendix A.`,
            cite: [citesMap.methodCite],
          });
        }
        if (z.er > 1e-9 || z.ep < 1 - 1e-9) {
          issues.push({
            severity: "info",
            message: `${z.name}: simplified method evaluates Evz = 1 + Xs − Zpz and ignores Ep/Er secondary recirculation; select method "appendix_a" to include zone recirculation.`,
            cite: [citesMap.methodCite],
          });
        }
        evzRaw = xsRaw !== null && zpzRaw !== null ? 1 + xsRaw - zpzRaw : null;
        evz = evzRaw !== null ? round6(evzRaw) : null;
        steps.push({
          label: `Zone ${z.name}`,
          detail: `Voz = ${fmtCfm(z.vozCfm)} cfm, Vpz = ${fmtCfm(z.vpz)} cfm, Zpz = ${fmtRatio(zpz)}, Evz = 1 + ${fmtRatio(xs)} − ${fmtRatio(zpz)} = ${fmtRatio(evz)}`,
          cite: [citesMap.methodCite],
        });
      } else {
        const faRaw = z.ep + (1 - z.ep) * z.er;
        const fbRaw = z.ep;
        const fcRaw = 1 - (1 - z.ez) * (1 - z.er) * (1 - z.ep);
        fa = round6(faRaw);
        fb = round6(fbRaw);
        fc = round6(fcRaw);
        if (faRaw <= 0) {
          hasBlockingError = true;
          issues.push({
            severity: "error",
            message: `${z.name}: Appendix A factor Fa = ${fmtRatio(fa)} must be positive.`,
            cite: [citesMap.methodCite],
          });
        } else if (xsRaw !== null && zdzRaw !== null) {
          // Appendix A Eq. A-2: Evz = (Fa + Xs·Fb − Zdz·Fc) / Fa (where Zdz = Voz / Vdz = Zpz·Ep).
          evzRaw = (faRaw + xsRaw * fbRaw - zdzRaw * fcRaw) / faRaw;
          evz = round6(evzRaw);
        }
        const dischargePart = Math.abs(z.vdz - z.vpz) > 1e-6 ? `, Vdz = ${fmtCfm(z.vdz)} cfm, Zdz = ${fmtRatio(zdz)}` : "";
        const appAPart =
          Math.abs(z.ep - 1) > 1e-9 || z.er > 1e-9 || Math.abs(z.ez - 1) > 1e-9
            ? `, Ep = ${fmtRatio(z.ep)}, Er = ${fmtRatio(z.er)}, Ez = ${fmtRatio(z.ez)}, Fa = ${fmtRatio(fa)}, Fb = ${fmtRatio(fb)}, Fc = ${fmtRatio(fc)}`
            : "";
        steps.push({
          label: `Zone ${z.name}`,
          detail: `Voz = ${fmtCfm(z.vozCfm)} cfm, Vpz = ${fmtCfm(z.vpz)} cfm${dischargePart}, Zpz = ${fmtRatio(zpz)}${appAPart}, Evz = ${fmtRatio(evz)}`,
          cite: [citesMap.methodCite],
        });
      }

      if (evzRaw !== null && additionalAreaCfm > 0) {
        const gain = method === "simplified" ? 1 : z.ep / (z.ep + (1 - z.ep) * z.er);
        areaLimitEv = Math.min(areaLimitEv, evzRaw + deltaXs * gain);
      }
      draftZones.push({
        zoneId: z.zoneId,
        name: z.name,
        vozCfm: z.vozCfm,
        vbzCfm: z.vbzCfm,
        ez: z.ez,
        primaryAirflowVpzCfm: z.vpz,
        dischargeAirflowVdzCfm: z.vdz,
        primaryAirFractionEp: z.ep,
        localRecirculationEr: z.er,
        zpz,
        zdz,
        fa,
        fb,
        fc,
        evz,
        evzRaw,
      });
    }

    // Critical zone: lowest Evz, tie-broken by highest Zpz then zoneId.
    let critical: (Omit<MultiZoneZoneResult, "isCritical"> & { readonly evzRaw: number | null }) | null = null;
    for (const z of draftZones) {
      if (z.evzRaw === null) continue;
      if (!critical || critical.evzRaw === null) {
        critical = z;
        continue;
      }
      if (z.evzRaw < critical.evzRaw - 1e-12) {
        critical = z;
      } else if (Math.abs(z.evzRaw - critical.evzRaw) <= 1e-12) {
        const zZpz = z.zpz ?? -Infinity;
        const cZpz = critical.zpz ?? -Infinity;
        if (zZpz > cZpz + 1e-12 || (Math.abs(zZpz - cZpz) <= 1e-12 && z.zoneId < critical.zoneId)) {
          critical = z;
        }
      }
    }

    let evRaw: number | null = null;
    if (critical && critical.evzRaw !== null && critical.evz !== null) {
      evRaw = critical.evzRaw;
      ev = critical.evz;
      criticalZoneId = critical.zoneId;
      criticalZoneName = critical.name;
    }

    zoneResults = draftZones.map(({ evzRaw: _raw, ...z }) => ({
      ...z,
      isCritical: criticalZoneId !== null && z.zoneId === criticalZoneId,
    }));

    if (evRaw !== null && evRaw <= 0) {
      hasBlockingError = true;
      issues.push({
        severity: "error",
        message: `${systemLabel}: system ventilation efficiency Ev = ${fmtRatio(ev)} ≤ 0 at critical zone "${criticalZoneName ?? ""}"; outdoor air intake Vot cannot be met at current primary airflows.`,
        cite: [citesMap.methodCite, citesMap.vot],
      });
    }

    if (!hasBlockingError && evRaw !== null && evRaw > 0) {
      votCfm = round6(vouSum / evRaw);
      if (missingSplits.length > 0) {
        const areaLimitVou = vouSum + additionalAreaCfm;
        const areaLimitVot = round6(areaLimitVou / areaLimitEv);
        // For a physical intake <= Vps, unitOA * Evz - Vou is nonincreasing
        // for every zone. A shortfall at the people limit is therefore certain.
        insufficientData = unitOutdoorAirCfm === null || unitOutdoorAirCfm > vpsRaw ||
          areaLimitVou > vpsRaw || (unitOutdoorAirCfm + 1e-6 >= votCfm && unitOutdoorAirCfm + 1e-6 < areaLimitVot);
        const reason = insufficientData ? "Insufficient data for the outdoor air check." : "The comparison holds at both limits.";
        const message = `${systemLabel}: ${reason} Supply both people (Rp·Pz) and area (Ra·Az) airflow splits for ${missingSplits.join(", ")} at D = ${occupantDiversityD}. The displayed calculation assumes all unsplit Vbz is people air.`;
        issues.push({ severity: "warning", code: "missing_splits", message, cite: [citesMap.vou] });
        steps.push({ label: "Missing zone airflow splits", detail: message, cite: [citesMap.vou] });
        if (insufficientData) votCfm = null;
      }
      if (votCfm !== null) steps.push({
        label: "System ventilation efficiency & outdoor air intake",
        detail: `Critical zone: ${criticalZoneName ?? criticalZoneId} (Ev = min(Evz) = ${fmtRatio(ev)}); Vot = Vou / Ev = ${fmtCfm(vouCfm)} / ${fmtRatio(ev)} = ${fmtCfm(votCfm)} cfm`,
        cite: [citesMap.methodCite, citesMap.vot],
      });
    }
  }

  // Unit comparison & schedule conflict surfacing.
  let unitComparison: MultiZoneUnitComparison = insufficientData ? "insufficient_data" : "unknown";
  let unitMarginCfm: number | null = null;

  if (unitOutdoorAirCfm !== null && unitOutdoorAirCfm < 0) {
    issues.push({
      severity: "error",
      message: `${systemLabel}: unit outdoor air (${fmtCfm(unitOutdoorAirCfm)} cfm) cannot be negative.`,
      cite: [],
    });
  }
  if (unitMinOutdoorAirCfm !== null && unitMinOutdoorAirCfm < 0) {
    issues.push({
      severity: "error",
      message: `${systemLabel}: unit minimum outdoor air (${fmtCfm(unitMinOutdoorAirCfm)} cfm) cannot be negative.`,
      cite: [],
    });
  }
  if (unitExhaustCfm !== null && unitExhaustCfm < 0) {
    issues.push({
      severity: "error",
      message: `${systemLabel}: unit exhaust (${fmtCfm(unitExhaustCfm)} cfm) cannot be negative.`,
      cite: [],
    });
  }

  // A definite shortfall for the command does not establish whether a different minimum meets both limits.
  const underMinimum = belowMinimum({ systemLabel, unitOutdoorAirCfm, unitMinOutdoorAirCfm }, missingSplits.length > 0 || votCfm === null ? null : { cfm: votCfm, name: "Vot", mostCfm: votCfm });
  if (underMinimum !== null) {
    conflicts.push(underMinimum);
    issues.push({ severity: "warning", code: "below_minimum", message: underMinimum, cite: [citesMap.vot] });
  }

  if (unitOutdoorAirCfm !== null && vpsCfm > 0 && unitOutdoorAirCfm > vpsCfm + 1e-6) {
    const msg = `${systemLabel}: scheduled unit outdoor air (${fmtCfm(unitOutdoorAirCfm)} cfm) exceeds system primary airflow Vps (${fmtCfm(vpsCfm)} cfm).`;
    conflicts.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [citesMap.primary] });
  }

  if (unitMinOutdoorAirCfm !== null && vpsCfm > 0 && unitMinOutdoorAirCfm > vpsCfm + 1e-6) {
    const msg = `${systemLabel}: stated minimum unit outdoor air (${fmtCfm(unitMinOutdoorAirCfm)} cfm) exceeds system primary airflow Vps (${fmtCfm(vpsCfm)} cfm).`;
    conflicts.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [citesMap.primary] });
  }

  if (unitExhaustCfm !== null && unitOutdoorAirCfm !== null && unitExhaustCfm > unitOutdoorAirCfm + 1e-6) {
    issues.push({
      severity: "warning",
      message: `${systemLabel}: unit exhaust (${fmtCfm(unitExhaustCfm)} cfm) exceeds unit outdoor air (${fmtCfm(unitOutdoorAirCfm)} cfm) by ${fmtCfm(unitExhaustCfm - unitOutdoorAirCfm)} cfm.`,
      cite: [],
    });
  }

  const check = compareUnit({ systemLabel, unitOutdoorAirCfm, unitMinOutdoorAirCfm, unitExhaustCfm }, votCfm, citesMap.vot);
  if (check) {
    unitComparison = check.comparison;
    unitMarginCfm = check.marginCfm;
    steps.push(check.step);
    if (check.issue) issues.push(check.issue);
  }

  const allCites = dedupeCites([
    citesMap.primary,
    ...steps.flatMap((s) => s.cite),
    ...issues.flatMap((i) => i.cite),
  ]);

  return {
    systemLabel,
    standard,
    standardLabel: std.label,
    method,
    isSingleZone,
    occupantDiversityD,
    vouCfm,
    vou: qty("flow_air", vouCfm, "cfm"),
    sumVpzCfm,
    vpsCfm,
    vps: qty("flow_air", vpsCfm, "cfm"),
    xs,
    ev,
    votCfm,
    vot: votCfm === null ? null : qty("flow_air", votCfm, "cfm"),
    criticalZoneId,
    criticalZoneName,
    unitOutdoorAirCfm,
    unitMinOutdoorAirCfm,
    unitExhaustCfm,
    unitComparison,
    unitMarginCfm,
    conflicts,
    zones: zoneResults,
    steps,
    issues,
    cites: allCites,
  };
}

// ------------------------------------------------------------------ model helper

export interface MultiZoneFromModelOptions {
  /** Explicit ventilation engine / reader (defaults to `registeredVentilationReader()`). */
  readonly engine?: VentilationReader;
  readonly standard?: VentilationStandardId;
  readonly method?: MultiZoneMethod;
  readonly occupantDiversityD?: number;
  readonly systemPrimaryAirflowVpsCfm?: number;
  /** Optional primary airflow Vpz overrides (cfm), keyed by the ElementId of a zone, or of a room worked out as a zone of its own. */
  readonly zoneAirflows?: Readonly<Record<string, number>>;
}

function readUnitNumber(elements: Elements, unit: BimElement, paramNames: readonly string[]): number | null {
  for (const name of paramNames) {
    const resolved = resolveField(elements, unit.id, `param.${name}`).value;
    if (typeof resolved === "number" && Number.isFinite(resolved)) return resolved;
    if ("values" in unit && unit.values && typeof unit.values === "object") {
      const raw = (unit.values as Readonly<Record<string, ParamValue>>)[name];
      if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    }
  }
  return null;
}

/** Both the printed coil scenario and the ventilation calculation use the
 * same scheduled flows. Leave absent values null for the caller to flag. */
export function scheduledUnitAirflows(elements: Elements, unit: BimElement) {
  const type = unit.kind === "part" ? livePartType(elements, unit) : undefined;
  const heating = unit.kind === "part" && type ? readHeatingOutdoorAirflow({ def: type.definition, values: unit.values, sections: orderedPartSections(type.definition.sections) }) : undefined;
  return {
    /** Null: the unit states none of its own for heating. */
    heatingOutdoorCfm: heating ? cfmOfM3PerS(heating.value) : null,
    supplyCfm: readUnitNumber(elements, unit, SCHEDULED_SUPPLY_PARAMS),
    outdoorCfm: readUnitNumber(elements, unit, UNIT_OUTDOOR_AIR_PARAMS),
    minimumOutdoorCfm: readUnitNumber(elements, unit, UNIT_MIN_OUTDOOR_AIR_PARAMS),
  };
}

function readZoneNumber(zone: Zone, paramNames: readonly string[]): number | null {
  const values = zone.values;
  if (!values) return null;
  for (const name of paramNames) {
    const raw = values[name];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  }
  return null;
}

function readPartText(def: PartTypeDefinition | null, part: PartInstance, name: string): string | null {
  if (def) {
    try {
      const v = paramValue(def, part.values, name);
      if (typeof v === "string" && v.trim() !== "") return v.trim();
    } catch {
      // fall through to instance values
    }
  }
  const raw = part.values[name];
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
}

function isSupplyAirTerminal(def: PartTypeDefinition | null, part: PartInstance): boolean {
  if (def) {
    if (def.category !== "air_terminal") return false;
    try {
      const ducts = resolveConnectors(def, part.values).filter((c) => c.domain === "duct");
      if (ducts.length > 0) return ducts.some((c) => c.systemKind === "supply_air");
    } catch {
      // fall through to connector definitions
    }
    const rawDucts = def.connectors.filter((c) => c.domain === "duct");
    if (rawDucts.length > 0) return rawDucts.some((c) => c.systemKind === "supply_air");
    return true;
  }
  // Minimal model without a PartTypeElement: recognise explicit supply_cfm/airflow when not exhaust/return.
  if (part.values.exhaust_cfm !== undefined || part.values.return_cfm !== undefined) return false;
  return part.values.supply_cfm !== undefined || part.values.airflow !== undefined;
}

function partBelongsToZone({ part, def, spaceId }: SupplyTerminal, zone: Zone, spaceIds: ReadonlySet<ElementId>): boolean {
  if (spaceId !== null && spaceIds.has(spaceId)) return true;
  const zoneNameLower = zone.name.trim().toLowerCase();
  const zoneIdLower = zone.id.toLowerCase();
  for (const key of ZONE_NAME_PARAMS) {
    const named = readPartText(def, part, key);
    if (!named) continue;
    const lowered = named.toLowerCase();
    if (lowered === zoneNameLower || lowered === zoneIdLower) return true;
  }
  return false;
}

interface SupplyTerminal {
  readonly part: PartInstance;
  readonly def: PartTypeDefinition | null;
  readonly spaceId: ElementId | null;
  readonly cfm: number | null;
}

/** Every supply diffuser, read once for a model state however many zones ask. */
const supplyTerminals = new WeakMap<Elements, readonly SupplyTerminal[]>();
function supplyTerminalsOf(elements: Elements): readonly SupplyTerminal[] {
  let found = supplyTerminals.get(elements);
  if (!found) {
    found = elementsOfKind(elements, "part").flatMap((part): SupplyTerminal[] => {
      const typeEl = elements[part.typeId];
      // Only a genuinely absent type gets the legacy fallback based on the instance.
      if (typeEl?.kind === "part_type" && !isLiveElement(typeEl)) return [];
      const def = typeEl?.kind === "part_type" ? typeEl.definition : null;
      if (!isSupplyAirTerminal(def, part)) return [];
      return [{ part, def, spaceId: spaceOf(elements, part.id)?.id ?? null, cfm: readUnitNumber(elements, part, TERMINAL_SUPPLY_AIRFLOW_PARAMS) }];
    });
    supplyTerminals.set(elements, found);
  }
  return found;
}

function sumZoneTerminalSupplyCfm(elements: Elements, zone: Zone, unitId: ElementId): number | null {
  const spaceIds = new Set<ElementId>(spacesOfZone(elements, zone.id).map((s) => s.id));
  const found = supplyTerminalsOf(elements).filter((t) => t.part.id !== unitId && t.cfm !== null && t.cfm > 0 && partBelongsToZone(t, zone, spaceIds) && !fedByOthers(elements, t.part.id, unitId));
  return found.length > 0 ? round6(found.reduce((a, t) => a + (t.cfm ?? 0), 0)) : null;
}

/** The diffusers standing in a room that no other unit's ducts feed, and their airflow. Null: one states none. */
function roomDiffusers(elements: Elements, spaceId: ElementId, unitId: ElementId): { readonly count: number; readonly cfm: number | null } {
  const found = supplyTerminalsOf(elements).filter((t) => t.spaceId === spaceId && !fedByOthers(elements, t.part.id, unitId));
  return { count: found.length, cfm: found.every((t) => t.cfm !== null && t.cfm > 0) ? round6(found.reduce((a, t) => a + (t.cfm ?? 0), 0)) : null };
}

/** A result's supply air by the model zones it was read from, with a zone's rooms put back together. */
export function modelZonesOf(results: readonly MultiZoneZoneResult[], zones: readonly Zone[]): readonly { readonly zone: Zone; readonly supplyCfm: number; readonly ez: number }[] {
  const idOf = (r: MultiZoneZoneResult): string => r.modelZoneId ?? r.zoneId;
  // In the results' order, critical zone first.
  return [...new Set(results.map(idOf))].flatMap((id) => {
    const zone = zones.find((z) => z.id === id);
    if (!zone) return [];
    const rows = results.filter((r) => idOf(r) === id);
    const sum = (of: (r: MultiZoneZoneResult) => number): number => rows.reduce((a, r) => a + of(r), 0);
    const voz = sum((r) => r.vozCfm);
    const [only, ...others] = rows;
    return [{ zone, supplyCfm: sum((r) => r.primaryAirflowVpzCfm), ez: only && others.length === 0 ? only.ez : voz > 0 ? round6(sum((r) => r.vbzCfm) / voz) : 1 }];
  });
}

/** The occupant diversity a run uses: the caller's own, else the unit's stored one when it has a reason and is in range, else 1.0. */
function occupantDiversityOf(unit: BimElement, mark: string, asked: number | undefined, singleZone: boolean, cite: VentilationCite): { readonly value: number; readonly use?: StoredOccupantDiversityUse; readonly step?: MultiZoneStep; readonly issue?: MultiZoneIssue } {
  const stored = storedOccupantDiversity(unit);
  if (!stored) return { value: asked ?? 1 };
  const { value, reason } = stored;
  const use = (used: boolean): StoredOccupantDiversityUse => ({ stored: value, reason, used });
  if (asked !== undefined) return { value: asked, use: use(false), issue: { severity: "info", message: `${mark}: this run was given D = ${asked}. The unit stores D = ${value} (${reason || "no reason given"}).`, cite: [cite] } };
  if (!(value > 0 && value <= 1)) return { value: 1, use: use(false), issue: { severity: "warning", message: `${mark}: its stored occupant diversity D = ${value} isn't above 0 and at most 1, so D = 1.0 is used. Correct ${OCCUPANT_DIVERSITY_KEY}.`, cite: [cite] } };
  if (reason === "") return { value: 1, use: use(false), issue: { severity: "warning", message: `${mark}: its stored occupant diversity D = ${value} has no reason, so D = 1.0 is used. Say how the system's peak population was found.`, cite: [cite] } };
  if (singleZone) return { value: 1, use: use(false), issue: { severity: "info", message: `${mark} serves one zone, so its stored occupant diversity D = ${value} doesn't apply.`, cite: [cite] } };
  return { value, use: use(true), step: { label: "Occupant diversity (D)", detail: `D = ${value}, stored on ${mark}: ${reason}`, cite: [cite] } };
}

const vozOf = (s: SpaceStandardVentilation, supply: EzCaseId): number | null => {
  const voz = s.ezCases ? s.ezCases[supply].voz : s.voz;
  return voz === null ? null : to(voz, "cfm");
};

function emptyErrorResult(
  systemLabel: string,
  standard: VentilationStandardId,
  method: MultiZoneMethod,
  occupantDiversityD: number,
  message: string,
): MultiZoneVentilationResult {
  const std = VENTILATION_STANDARDS[standard];
  const cite = standardCite(std, "multiZone");
  return {
    systemLabel,
    standard,
    standardLabel: std.label,
    method,
    isSingleZone: false,
    occupantDiversityD,
    vouCfm: 0,
    vou: qty("flow_air", 0, "cfm"),
    sumVpzCfm: 0,
    vpsCfm: 0,
    vps: qty("flow_air", 0, "cfm"),
    xs: null,
    ev: null,
    votCfm: null,
    vot: null,
    criticalZoneId: null,
    criticalZoneName: null,
    unitOutdoorAirCfm: null,
    unitMinOutdoorAirCfm: null,
    unitExhaustCfm: null,
    unitComparison: "unknown",
    unitMarginCfm: null,
    conflicts: [],
    zones: [],
    steps: [],
    issues: [{ severity: "error", message, cite: [cite] }],
    cites: [cite],
  };
}

/** A zone with another Voz for the same breathing-zone air, so its Ez follows. */
function withVoz(z: MultiZoneZoneInput, vozCfm: number): MultiZoneZoneInput {
  return { ...z, vozCfm, ez: vozCfm > 0 && z.vbzCfm !== undefined ? round6(z.vbzCfm / vozCfm) : 1 };
}

/**
 * The system with cool supply air and with warm supply air: the one that
 * needs more outdoor air governs, and a case that can't be met governs over
 * one that can. Both use the same zone primary airflows; the model keeps no
 * separate heating airflow.
 */
function governingSupply(cooling: MultiZoneVentilationResult, heating: MultiZoneVentilationResult, cite: VentilationCite): MultiZoneVentilationResult {
  const need = (r: MultiZoneVentilationResult): number => r.votCfm ?? Infinity;
  const governing: EzCaseId = need(heating) > need(cooling) ? "heating" : "cooling";
  const result = governing === "heating" ? heating : cooling;
  const one = (r: MultiZoneVentilationResult): SystemEzCase => ({ ev: r.ev, votCfm: r.votCfm, criticalZoneName: r.criticalZoneName });
  const said = (name: string, r: MultiZoneVentilationResult): string => `${name} supply ${r.unitComparison === "insufficient_data" ? "needs the missing airflow splits before it can be evaluated" : r.votCfm === null ? "can't be met at these airflows" : `needs ${fmtCfm(r.votCfm)} cfm (Ev ${fmtRatio(r.ev)}, critical zone ${r.criticalZoneName ?? "none"})`}`;
  return {
    ...result,
    ezCases: { cooling: one(cooling), heating: one(heating), governing },
    steps: [...result.steps, { label: EZ_CASES_LABEL, detail: `${said("Cooling", cooling)}; ${said("heating", heating)}. ${need(heating) === need(cooling) ? "Neither governs over the other" : `${governing === "heating" ? "Heating" : "Cooling"} supply governs`}. Both cases use the same zone primary airflows.`, cite: [cite] }],
  };
}

function withStoredInputs(result: MultiZoneVentilationResult, d: ReturnType<typeof occupantDiversityOf>): MultiZoneVentilationResult {
  if (!d.use) return result;
  return { ...result, occupantDiversity: d.use, steps: d.step ? [d.step, ...result.steps] : result.steps, issues: d.issue ? [...result.issues, d.issue] : result.issues };
}

/**
 * Evaluate multi-zone system ventilation efficiency (Ev) and required outdoor
 * air intake (Vot) for a serving unit in a BIM model.
 *
 * Reads:
 * - Served zones via `zonesServedBy(elements, unitId)`, split into the ventilation zones the code counts
 *   (`system-zones.ts`), with a room other units supply too counted by this unit's share of its supply air.
 * - Per-zone Voz, Vbz, Ez, Rp·Pz, and Ra·Az from `opts.engine` or `registeredVentilationReader()`.
 * - Ez stored on served spaces: the system is worked out for cooling and for heating supply, and the
 *   case needing more outdoor air is the result (`ezCases` keeps both).
 * - Occupant diversity D from `opts`, else the unit's `mechanical.occupant_diversity` with its reason, else 1.0.
 * - Per-zone primary airflow Vpz from (1) `opts.zoneAirflows[zoneId]`, (2) zone parameters
 *   (`zone.values`), (3) supply `air_terminal` parts located in or assigned to the zone, or
 *   (4) for a single-zone system, the serving unit's supply airflow parameter.
 * - Serving unit outdoor air (`UNIT_OUTDOOR_AIR_PARAMS`), stated minimum outdoor air
 *   (`UNIT_MIN_OUTDOOR_AIR_PARAMS`), and exhaust (`UNIT_EXHAUST_PARAMS`).
 */
export function evaluateMultiZoneSystemFromModel(
  elements: Elements,
  unitId: ElementId,
  opts: MultiZoneFromModelOptions = {},
): MultiZoneVentilationResult {
  const method: MultiZoneMethod = opts.method ?? "appendix_a";
  const fallbackD = opts.occupantDiversityD ?? 1.0;
  const reader = opts.engine ?? registeredVentilationReader();
  const fallbackStandard: VentilationStandardId =
    opts.standard ?? (isEngine(reader) ? reader.governing.standard : "ashrae_62_1");

  const unit = elements[unitId];
  if (!unit) {
    return emptyErrorResult(unitId, fallbackStandard, method, fallbackD, `Unit "${unitId}" was not found in the model.`);
  }

  const unitMark = "mark" in unit && typeof unit.mark === "string" && unit.mark.trim() !== "" ? unit.mark.trim() : unit.id;

  if (!reader) {
    return emptyErrorResult(unitMark, fallbackStandard, method, fallbackD, VENTILATION_NOT_LOADED);
  }

  const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
  const servedZones = [...zonesServedBy(elements, unitId)].sort(
    (a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const [firstZone] = servedZones;
  if (!firstZone) {
    return emptyErrorResult(
      unitMark,
      fallbackStandard,
      method,
      fallbackD,
      `${unitMark} serves no zones in the model. Assign zones to ${unitMark} (servedBy) before evaluating multi-zone ventilation.`,
    );
  }

  // Resolve standard from opts, else the ventilation reader's governing standard.
  const firstZoneRead = reader.zone(elements, firstZone.id);
  const standard: VentilationStandardId = opts.standard ?? firstZoneRead?.governing.standard ?? fallbackStandard;

  const zoning = (joinSimilar: boolean): SystemZones => systemZonesOf({
    elements, reader, standard, unitId, zones: servedZones, joinSimilar,
    statedCfm: (id) => statedAirflowCfm(elements, opts, id),
    roomDiffusers: (id) => roomDiffusers(elements, id, unitId),
    unitAirflows: (u) => scheduledUnitAirflows(elements, u),
    statesWholeZone: (z) => [ZONE_DISCHARGE_AIRFLOW_PARAMS, ZONE_EP_PARAMS, ZONE_ER_PARAMS].some((names) => readZoneNumber(z, names) !== null),
  });
  const zoned = zoning(false);
  const result = solveSystem(elements, unit, unitMark, reader, standard, method, servedZones, zoned, opts);
  // Rooms that differ only in airflow per floor area can still be one zone where the code says "similar". When that decides it, say so.
  if (!zoned.similarApart || result.unitComparison === "unknown" || result.unitComparison === "insufficient_data") return result;
  const joined = solveSystem(elements, unit, unitMark, reader, standard, method, servedZones, zoning(true), opts).unitComparison;
  if (joined === "unknown" || joined === result.unitComparison) return result;
  if (joined === "insufficient_data") return withoutVerdict(result, "Comparing these rooms as one zone needs their people and area airflow splits.");
  const [one, apart] = joined === "meets" ? ["meets the need", "it doesn't"] : ["doesn't meet the need", "it does"];
  return withoutVerdict(result, `The answer depends on whether rooms that differ only in supply airflow for their floor area count as one ventilation zone. As one zone the unit ${one}, and as separate zones ${apart}. An engineer has to decide.`);
}

/** The supply air stated for a zone or a room by itself: this run's figure, else the zone's own parameter. */
function statedAirflowCfm(elements: Elements, opts: MultiZoneFromModelOptions, id: ElementId): number | null {
  const el = elements[id];
  return opts.zoneAirflows?.[id] ?? (el?.kind === "zone" ? readZoneNumber(el, ZONE_PRIMARY_AIRFLOW_PARAMS) : null);
}

/** Takes back a verdict the model can't settle, and says why. `warn` false: an error already says it. */
function withoutVerdict(judged: MultiZoneVentilationResult, why: string, warn = true): MultiZoneVentilationResult {
  const result = withMinimumJudged(judged, null);
  const cite = result.cites[0];
  const said: readonly MultiZoneIssue[] = warn ? [{ severity: "warning", message: `${result.systemLabel}: its outdoor air isn't compared with the need. ${why}`, cite: cite ? [cite] : [] }] : [];
  return {
    ...result,
    unitComparison: "unknown",
    unitMarginCfm: null,
    unitCheck: { ...(result.unitCheck ?? { coolVotCfm: null }), undecided: [why] },
    steps: result.steps.filter((s) => s.label !== UNIT_CHECK_LABEL),
    issues: [...result.issues.filter((i) => i.code !== "unit_short"), ...said],
  };
}

/** The outdoor air a system needs with cool and with warm supply air, and the least it can need when Ev can't be worked out. */
interface SystemNeed {
  readonly coolCfm: number | null;
  /** Absent: no room stores an Ez and shared rooms divide the same way in both modes, so warm supply air changes nothing. */
  readonly warmCfm?: number | null;
  readonly leastCfm: number | null;
  readonly leastWarmCfm: number | null;
  /** Why `coolCfm` isn't known, in words. */
  readonly why: string;
  /** Only when zone splits are missing: Vot for the unit's airflow for heating, judged at both split limits. Null: the splits decide it. */
  readonly heatingVotCfm?: number | null;
  /** The missing-splits warning that goes with `heatingVotCfm`. */
  readonly heatingSplits?: string;
}

/** Compares the outdoor airflow the unit states for heating with the warm case, and makes one verdict of the two: short in either is short, and enough takes both. */
function withHeatingCheck(cooled: MultiZoneVentilationResult, heatingCfm: number, need: SystemNeed, zoned: SystemZones, cite: VentilationCite): MultiZoneVentilationResult {
  // When nothing differs while heating, warm supply air needs what cool supply air does.
  // With zone splits missing, the cooling Vot is only one limit, so the heating airflow is judged by its own solve.
  const splits = need.heatingSplits !== undefined && zoned.lumped === null;
  const vot = zoned.lumped !== null ? null : splits ? (need.heatingVotCfm ?? null) : (cooled.unitCheck?.coolVotCfm ?? null) === null ? null : need.warmCfm === undefined ? need.coolCfm : need.warmCfm;
  const least = vot === null && need.leastWarmCfm !== null && zoned.heatingCountedWhole === null && heatingCfm + 1e-6 < need.leastWarmCfm ? need.leastWarmCfm : null;
  const against = vot ?? least;
  const margin = against === null ? null : round6(heatingCfm - against);
  const short = margin !== null && margin < -1e-6;
  const unsure = short && zoned.heatingCountedWhole !== null;
  const comparison: MultiZoneUnitComparison = margin === null || unsure ? "unknown" : short ? "short" : "meets";
  const splitsDecide = splits && comparison === "unknown" && !unsure;
  const heating: HeatingOutdoorCheck = { outdoorCfm: heatingCfm, votCfm: vot, ...(least !== null ? { atLeastCfm: least } : {}), comparison, marginCfm: comparison === "unknown" ? null : margin };
  const cool = cooled.unitComparison;
  const unstated = cooled.unitOutdoorAirCfm === null;
  const reasons = [
    ...(unstated ? ["The unit states an outdoor airflow for heating only, so the need with cool supply air isn't compared."] : []),
    ...(comparison !== "unknown" ? [] : unsure ? [`For heating: ${zoned.heatingCountedWhole ?? COUNTED_WHOLE}`] : splitsDecide ? [`For heating: ${need.heatingSplits}`] : cool === "unknown" && !unstated ? [] : [`For heating: ${zoned.lumped ?? need.why}`]),
  ];
  const undecided: MultiZoneUnitComparison = cool === "insufficient_data" || (splitsDecide && cool !== "unknown") ? "insufficient_data" : "unknown";
  const both: MultiZoneUnitComparison = cool === "short" || comparison === "short" ? "short" : cool === "meets" && comparison === "meets" ? "meets" : undecided;
  // The need with cool supply air is met, so the reason is all there is to say.
  const base = both !== "meets" && both !== "short" && cool === "meets" ? withoutVerdict(cooled, `It is enough with cool supply air. ${reasons.join(" ")}`) : cooled;
  const what = least !== null ? "at least Vou" : "required Vot with warm supply air";
  const step: readonly MultiZoneStep[] = margin === null || unsure || (both !== "meets" && both !== "short") ? [] : [{
    label: UNIT_CHECK_LABEL,
    detail: `${cooled.systemLabel}: unit OA for heating ${fmtCfm(heatingCfm)} cfm vs ${what} ${fmtCfm(against ?? 0)} cfm → ${short ? `SHORT by ${fmtCfm(-margin)} cfm` : `meets (+${fmtCfm(Math.max(0, margin))} cfm)`}`,
    cite: [cite],
  }];
  const at = base.steps.findIndex((s) => s.label === EZ_CASES_LABEL);
  const place = at < 0 ? base.steps.length : at;
  const margins = [cooled.unitMarginCfm, heating.marginCfm].filter((m): m is number => m !== null);
  return {
    ...base,
    unitComparison: both,
    ...(both === "insufficient_data" ? { votCfm: null, vot: null } : {}),
    unitMarginCfm: (both !== "meets" && both !== "short") || margins.length === 0 ? null : Math.min(...margins),
    unitCheck: { ...(base.unitCheck ?? { coolVotCfm: null }), heating, undecided: base === cooled ? [...(cooled.unitCheck?.undecided ?? []), ...reasons] : (base.unitCheck?.undecided ?? []) },
    steps: [...base.steps.slice(0, place), ...step, ...base.steps.slice(place)],
    issues: comparison === "short"
      ? [...base.issues, { severity: "warning", code: "unit_short", message: `${cooled.systemLabel}: unit outdoor air for heating (${fmtCfm(heatingCfm)} cfm) is short of ${what} (${fmtCfm(against ?? 0)} cfm) by ${fmtCfm(-(margin ?? 0))} cfm.`, cite: [cite] }]
      : base.issues,
  };
}

/** Compares the outdoor air the unit states with the need: `outdoor_cfm` with cool supply air, and its own airflow for heating with warm. */
function withUnitCheck(from: MultiZoneVentilationResult, need: SystemNeed, zoned: SystemZones, cite: VentilationCite, heatingCfm: number | null): MultiZoneVentilationResult {
  // Contradictory inputs cannot establish even a lower bound for the unit.
  const conflict = from.issues.find((issue) => issue.code === "inconsistent_airflow");
  if (conflict) return { ...from, unitCheck: { coolVotCfm: null, undecided: [conflict.message] } };
  const cooled = withCoolingCheck(from, need, zoned, cite, heatingCfm !== null);
  return heatingCfm === null ? cooled : withHeatingCheck(cooled, heatingCfm, need, zoned, cite);
}

/** Compares the unit's stated outdoor air, a cooling airflow, with the cooling case. Withholds a verdict the inputs don't support. */
function withCoolingCheck(from: MultiZoneVentilationResult, need: SystemNeed, zoned: SystemZones, cite: VentilationCite, statesHeating: boolean): MultiZoneVentilationResult {
  // One mixed zone alone isn't the single-zone case, so Vot = Voz is not the answer.
  const mixedAlone = zoned.lumped !== null && from.zones.length === 1;
  const result = mixedAlone ? { ...from, isSingleZone: false, ev: null, votCfm: null, vot: null, criticalZoneId: null, criticalZoneName: null, steps: from.steps.filter((s) => s.label !== SINGLE_ZONE_LABEL && s.label !== EZ_CASES_LABEL) } : from;
  const cool = mixedAlone ? null : need.coolCfm;
  const warm = need.warmCfm === undefined ? {} : { warmVotCfm: mixedAlone ? null : need.warmCfm };
  const missing = result.issues.find((i) => i.code === "missing_splits");
  // A missing split can leave either supply case unsettled. Keep a definite cooling shortfall.
  if (result.unitComparison === "insufficient_data" && zoned.lumped === null && (cool === null || compareUnit(result, cool, cite)?.comparison !== "short")) {
    return {
      ...result,
      ...(zoned.notes.length > 0 ? { zoningNotes: zoned.notes } : {}),
      unitCheck: { coolVotCfm: cool, ...warm, undecided: [missing?.message ?? "Supply the missing people and area airflow splits."] },
    };
  }
  const against = (votCfm: number | null, atLeast: boolean): MultiZoneVentilationResult => {
    const check = compareUnit(result, votCfm, cite, atLeast ? "at least Vou" : need.warmCfm === undefined ? "required Vot" : "required Vot with cool supply air");
    const steps = result.steps.filter((s) => s.label !== UNIT_CHECK_LABEL);
    const at = steps.findIndex((s) => s.label === EZ_CASES_LABEL);
    if (check) steps.splice(at < 0 ? steps.length : at, 0, check.step);
    const issues = result.issues.filter((i) => i.code !== "unit_short");
    // A lower bound settles that the unit is short, not that its minimum is enough.
    const warmest = need.warmCfm === undefined ? votCfm : need.warmCfm;
    const judged = missing || atLeast || votCfm === null || warmest === null ? null : { cfm: votCfm, name: need.warmCfm === undefined ? "Vot" : "Vot with cool supply air", mostCfm: Math.max(votCfm, warmest) };
    return withMinimumJudged({
      ...result,
      ...(zoned.notes.length > 0 ? { zoningNotes: zoned.notes } : {}),
      unitCheck: { coolVotCfm: votCfm, ...warm, ...(atLeast ? { atLeast: true } : {}), undecided: [] },
      unitComparison: check?.comparison ?? "unknown",
      unitMarginCfm: check?.marginCfm ?? null,
      steps,
      issues: check?.issue ? [...issues, check.issue] : issues,
    }, judged);
  };
  const oa = result.unitOutdoorAirCfm;
  if (zoned.lumped !== null || cool === null) {
    const why = zoned.lumped ?? need.why;
    if (oa !== null && need.leastCfm !== null && !zoned.countedWhole && oa + 1e-6 < need.leastCfm) {
      const least = against(need.leastCfm, true);
      return { ...least, issues: [...least.issues, { severity: "warning", message: `${result.systemLabel}: ${why} It needs at least the uncorrected outdoor air Vou, ${fmtCfm(need.leastCfm)} cfm, whatever the answer is.`, cite: [cite] }] };
    }
    return withoutVerdict(against(cool, false), why, zoned.lumped !== null);
  }
  const compared = against(cool, false);
  if (compared.unitComparison === "short" && zoned.countedWhole) {
    return withoutVerdict(compared, COUNTED_WHOLE);
  }
  if (!statesHeating && compared.unitComparison === "meets" && need.warmCfm !== undefined && compareUnit(result, need.warmCfm, cite)?.comparison !== "meets") {
    return withoutVerdict(compared, "It is enough with cool supply air. Warm supply air needs more, and the model states no outdoor airflow for heating to compare with that.");
  }
  return compared;
}

function solveSystem(
  elements: Elements,
  unit: BimElement,
  unitMark: string,
  reader: VentilationReader,
  standard: VentilationStandardId,
  method: MultiZoneMethod,
  servedZones: readonly Zone[],
  zoned: SystemZones,
  opts: MultiZoneFromModelOptions,
): MultiZoneVentilationResult {
  const unitId = unit.id;
  const zonesOf = zoned.zones;
  const isSingle = zonesOf.length === 1;
  // Rooms left as one zone for want of data are still several zones to the code, so the stored diversity still applies.
  const diversity = occupantDiversityOf(unit, unitMark, opts.occupantDiversityD, isSingle && zoned.lumped === null, multiZoneCitations(standard, method, isSingle && zoned.lumped === null).vou);
  const occupantDiversityD = diversity.value;

  const { outdoorCfm: unitOutdoorAirCfm, minimumOutdoorCfm: unitMinOutdoorAirCfm, heatingOutdoorCfm, supplyCfm } = scheduledUnitAirflows(elements, unit);
  const unitExhaustCfm = readUnitNumber(elements, unit, UNIT_EXHAUST_PARAMS);
  const unitExplicitVpsCfm = readUnitNumber(elements, unit, UNIT_VPS_PARAMS);
  const unitSupplyCfm =
    supplyCfm ?? readUnitNumber(elements, unit, ["max_cfm"]) ??
    ("totalCfm" in unit && typeof unit.totalCfm === "number" && Number.isFinite(unit.totalCfm) && unit.totalCfm > 0 ? unit.totalCfm : null);

  const missingMessages: string[] = [];
  const zoneInputs: MultiZoneZoneInput[] = [];
  /** Each zone's needs with warm supply air, beside `zoneInputs`' cooling ones. Used only when a served space stores an Ez, or a shared room divides another way while heating. */
  const heatingInputs: MultiZoneZoneInput[] = [];
  let heatingDiffers = false;
  /** Vou before any airflow is known: D × Rp·Pz + Ra·Az over the rooms. Null once a room can't be calculated. */
  let vouSoFar: number | null = 0;
  let warmVouSoFar = 0;
  const need = { cooling: 0, heating: 0 };
  /** Ev can pass 1 with secondary recirculation or an Ez above 1, so Vou isn't the least the system needs. */
  let evAtMostOne = true;
  let warmEvAtMostOne = true;
  let airflowMissing = false;

  for (const vz of zonesOf) {
    const z = vz.modelZone;
    const isRoom = vz.id !== z.id;
    const zv = isRoom ? null : reader.zone(elements, z.id);
    const zStd = isRoom ? { voz: reader.space(elements, vz.id)?.standards[standard].voz ?? null, missing: [] } : (zv?.standards[standard] ?? null);
    if (!zStd || zStd.voz === null) {
      const detail =
        zStd && zStd.missing.length > 0
          ? zStd.missing.map((m) => `${m.label} (${m.reason})`).join("; ")
          : "no calculable spaces in zone";
      vouSoFar = null;
      missingMessages.push(`${vz.name}: zone outdoor air Voz is unavailable (${detail}).`);
      continue;
    }

    let vozCfm = round6(to(zStd.voz, "cfm"));
    let heatingVozCfm = vozCfm;

    // Gather per-space Vbz, Rp·Pz, and Ra·Az when available from the reader.
    const zoneSpaces = vz.rooms;
    const shared = zoneSpaces.some((r) => r.share !== 1 || r.heatingShare !== 1);
    const sums = { cooling: { vbz: 0, rpPz: 0, raAz: 0 }, heating: { vbz: 0, rpPz: 0, raAz: 0 } };
    let hasAllSpaces = zoneSpaces.length > 0;
    let hasAllComponents = zoneSpaces.length > 0;
    let zoneEzCases = false;
    const byCase = { cooling: 0, heating: 0 };

    for (const { space: sp, share, heatingShare } of zoneSpaces) {
      const sv = reader.space(elements, sp.id);
      const sStd = sv?.standards[standard];
      if (!sv || !sStd || sStd.vbz === null) {
        hasAllSpaces = false;
        hasAllComponents = false;
        break;
      }
      const vbz = to(sStd.vbz, "cfm");
      sums.cooling.vbz += share * vbz;
      sums.heating.vbz += heatingShare * vbz;
      if (heatingShare !== share) heatingDiffers = true;
      if (sStd.ezCases) zoneEzCases = true;
      const cooling = vozOf(sStd, "cooling") ?? 0;
      if (cooling + 1e-6 < vbz) evAtMostOne = false;
      byCase.cooling += share * cooling;
      const heating = vozOf(sStd, "heating") ?? 0;
      if (heating + 1e-6 < vbz) warmEvAtMostOne = false;
      byCase.heating += heatingShare * heating;
      if (sStd.status === "not_required") {
        continue;
      }
      const areaFt2 = sv.areaM2 === null ? null : convert(sv.areaM2, "m2", "ft2");
      if ((sStd.rp && sv.occupants === null) || (sStd.ra && areaFt2 === null)) {
        hasAllComponents = false;
      } else {
        const rpPz = sStd.rp && sv.occupants !== null ? to(sStd.rp.value, "cfm/occ") * sv.occupants : 0;
        const raAz = sStd.ra && areaFt2 !== null ? to(sStd.ra.value, "cfm/ft2") * areaFt2 : 0;
        sums.cooling.rpPz += share * rpPz;
        sums.cooling.raAz += share * raAz;
        sums.heating.rpPz += heatingShare * rpPz;
        sums.heating.raAz += heatingShare * raAz;
      }
    }

    if ((zoneEzCases || shared) && hasAllSpaces) {
      if (zoneEzCases) heatingDiffers = true;
      vozCfm = round6(byCase.cooling);
      heatingVozCfm = round6(byCase.heating);
    }

    need.cooling += vozCfm;
    need.heating += heatingVozCfm;
    const vouOf = (s: typeof sums.cooling): number => (hasAllComponents ? occupantDiversityD * s.rpPz + s.raAz : occupantDiversityD * (hasAllSpaces ? s.vbz : 0));
    if (vouSoFar !== null) vouSoFar += vouOf(sums.cooling);
    warmVouSoFar += vouOf(sums.heating);

    const partsOf = (s: typeof sums.cooling, voz: number) => ({
      vbzCfm: hasAllSpaces ? round6(s.vbz) : voz,
      ...(hasAllComponents ? { rpPzCfm: round6(s.rpPz), raAzCfm: round6(s.raAz) } : {}),
    });
    const vbzCfm = hasAllSpaces ? round6(sums.cooling.vbz) : vozCfm;
    const ez = vozCfm > 0 && hasAllSpaces ? round6(vbzCfm / vozCfm) : 1;

    // Resolve zone primary airflow Vpz: explicit override -> zone params -> supply air terminals -> single-zone unit fallback.
    const terminalVpz = vz.supplyCfm ?? (isRoom ? null : sumZoneTerminalSupplyCfm(elements, z, unitId));
    const singleZoneUnitVpz = isSingle ? unitSupplyCfm : null;
    const vpz = isRoom ? vz.supplyCfm : (statedAirflowCfm(elements, opts, z.id) ?? terminalVpz ?? singleZoneUnitVpz);

    if (vpz === null || !Number.isFinite(vpz) || vpz <= 0) {
      airflowMissing = true;
      missingMessages.push(
        `${vz.name}: zone primary airflow Vpz is missing. Set a supply/primary airflow parameter on the zone (${ZONE_PRIMARY_AIRFLOW_PARAMS[0]} / supply_cfm) or place supply air_terminal parts in its spaces.`,
      );
      // Keep this zone for the consistency check below. Missing supply prevents a full solve.
    }

    const vdz = isRoom ? null : readZoneNumber(z, ZONE_DISCHARGE_AIRFLOW_PARAMS);
    const ep = isRoom ? null : readZoneNumber(z, ZONE_EP_PARAMS);
    const er = isRoom ? null : readZoneNumber(z, ZONE_ER_PARAMS);
    if (vdz !== null || ep !== null || er !== null) evAtMostOne = false;

    const input: MultiZoneZoneInput = {
      zoneId: vz.id,
      name: vz.name,
      vozCfm,
      ...partsOf(sums.cooling, vozCfm),
      ez,
      primaryAirflowVpzCfm: vpz ?? 0,
      ...(vdz !== null ? { dischargeAirflowVdzCfm: vdz } : {}),
      ...(ep !== null ? { primaryAirFractionEp: ep } : {}),
      ...(er !== null ? { localRecirculationEr: er } : {}),
    };
    zoneInputs.push(input);
    heatingInputs.push(withVoz({ ...input, ...partsOf(sums.heating, heatingVozCfm) }, heatingVozCfm));
  }

  const oneZone = isSingle && zoned.lumped === null;
  const vpsOverride = opts.systemPrimaryAirflowVpsCfm ?? unitExplicitVpsCfm ?? undefined;
  const leastCfm = vouSoFar === null ? null : oneZone ? need.cooling : evAtMostOne && vpsOverride === undefined ? round6(vouSoFar) : null;
  const leastWarmCfm = vouSoFar === null ? null : oneZone ? need.heating : evAtMostOne && warmEvAtMostOne && vpsOverride === undefined ? round6(warmVouSoFar) : null;
  const unitCite = multiZoneCitations(standard, method, oneZone).vot;

  if (missingMessages.length > 0) {
    // The lower bound uses every zone, including those without Vpz.
    const conflicts: MultiZoneIssue[] = [];
    for (const [index, zone] of zoneInputs.entries()) {
      const warm = heatingDiffers ? heatingInputs[index] : undefined;
      const conflict = zoneAirflows(zone, standard).conflict ?? (warm && zoneAirflows(warm, standard).conflict);
      if (conflict) conflicts.push(conflict);
    }
    // Vot = Voz for one zone, whatever its supply airflow is.
    const known = oneZone && vouSoFar !== null;
    const unitNeed: SystemNeed = {
      coolCfm: known ? need.cooling : null,
      ...(heatingDiffers ? { warmCfm: known ? need.heating : null } : {}),
      leastCfm,
      leastWarmCfm,
      why: airflowMissing && vouSoFar !== null ? "The supply airflow of some rooms isn't stated, so Ev can't be worked out." : "The outdoor air of some rooms can't be calculated, so there is no total.",
    };
    const std = VENTILATION_STANDARDS[standard];
    const cite = standardCite(std, isSingle ? "singleZone" : "multiZone");
    return withUnitCheck({
      systemLabel: unitMark,
      standard,
      standardLabel: std.label,
      method,
      isSingleZone: oneZone,
      occupantDiversityD,
      vouCfm: 0,
      vou: qty("flow_air", 0, "cfm"),
      sumVpzCfm: 0,
      vpsCfm: 0,
      vps: qty("flow_air", 0, "cfm"),
      xs: null,
      ev: null,
      votCfm: null,
      vot: null,
      criticalZoneId: null,
      criticalZoneName: null,
      unitOutdoorAirCfm,
      unitMinOutdoorAirCfm,
      unitExhaustCfm,
      unitComparison: "unknown",
      unitMarginCfm: null,
      conflicts: [],
      zones: [],
      steps: [],
      ...(diversity.use ? { occupantDiversity: diversity.use } : {}),
      issues: [...missingMessages.map((message): MultiZoneIssue => ({ severity: "error", message, cite: [cite] })), ...conflicts, ...(diversity.issue ? [diversity.issue] : [])],
      cites: [cite],
    }, unitNeed, zoned, unitCite, heatingOutdoorCfm);
  }

  const solve = (zones: readonly MultiZoneZoneInput[], outdoorCfm = unitOutdoorAirCfm): MultiZoneVentilationResult => evaluateMultiZoneVentilation({
    systemLabel: unitMark,
    standard,
    method,
    occupantDiversityD,
    ...(vpsOverride !== undefined ? { systemPrimaryAirflowVpsCfm: vpsOverride } : {}),
    unitOutdoorAirCfm: outdoorCfm,
    unitMinOutdoorAirCfm,
    unitExhaustCfm,
    zones,
  });
  const cites = multiZoneCitations(standard, method, oneZone);
  const cooling = solve(zoneInputs);
  const heating = heatingDiffers ? solve(heatingInputs) : null;
  // Missing zone splits make Vot a range, so a separate airflow for heating is judged at both limits by itself.
  const forHeating = heatingOutdoorCfm === null ? null : solve(heatingDiffers ? heatingInputs : zoneInputs, heatingOutdoorCfm);
  const heatingSplits = forHeating?.issues.find((i) => i.code === "missing_splits")?.message;
  const checked = withUnitCheck(
    heating ? governingSupply(cooling, heating, cites.primary) : cooling,
    {
      coolCfm: cooling.votCfm, ...(heating ? { warmCfm: heating.votCfm } : {}), leastCfm, leastWarmCfm, why: "The supply airflows can't carry the outdoor air the rooms need, so Vot can't be worked out.",
      ...(forHeating && heatingSplits !== undefined ? { heatingVotCfm: forHeating.votCfm, heatingSplits } : {}),
    },
    zoned,
    unitCite,
    heatingOutdoorCfm,
  );
  const modelZoneOf = new Map(zonesOf.map((z) => [z.id as string, z.modelZone.id] as const));
  const solved = withStoredInputs({ ...checked, zones: checked.zones.map((z) => { const drawnIn = modelZoneOf.get(z.zoneId); return drawnIn === undefined || drawnIn === z.zoneId ? z : { ...z, modelZoneId: drawnIn }; }) }, diversity);
  // One zone takes no diversity.
  const counts = occupancyIssues(elements, servedZones.flatMap((z) => spacesOfZone(elements, z.id)), oneZone ? 1 : occupantDiversityD, cites.vou);
  const result = counts.length > 0 ? { ...solved, issues: [...solved.issues, ...counts] } : solved;
  // The use rows (and so their recirculation limits) are the first-party engine's; another pack's reader has none to read.
  if (!isEngine(reader) || result.zones.length === 0) return result;
  const recirculation = unitRecirculation({
    elements, reader, standard, unit, unitMark, zones: servedZones, zoned,
    // The all-outdoor exemption must hold in both modes. A missing cooling rate proves neither.
    unitOutdoorAirCfm: unitOutdoorAirCfm === null || heatingOutdoorCfm === null ? unitOutdoorAirCfm : Math.min(unitOutdoorAirCfm, heatingOutdoorCfm),
    supplyCfm: new Map(result.zones.map((z) => [z.zoneId, z.primaryAirflowVpzCfm] as const)),
    // A zone's supply air added up from its diffusers leaves out a room whose diffusers state none.
    supplyUnstatedIn: (zone, space) => {
      if (statedAirflowCfm(elements, opts, zone.id) !== null || sumZoneTerminalSupplyCfm(elements, zone, unitId) === null) return false;
      const { cfm } = roomDiffusers(elements, space.id, unitId);
      return cfm === null || cfm <= 0;
    },
    systemSupplyCfm: result.vpsCfm,
  });
  if (!recirculation || (recirculation.steps.length === 0 && recirculation.issues.length === 0)) return result;
  return {
    ...result,
    recirculation,
    steps: [...result.steps, ...recirculation.steps],
    issues: [...result.issues, ...recirculation.issues],
    cites: dedupeCites([...result.cites, ...recirculation.steps.flatMap((s) => s.cite), ...recirculation.issues.flatMap((i) => i.cite)]),
  };
}
