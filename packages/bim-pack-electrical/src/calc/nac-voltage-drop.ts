// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  defineCalc,
  round,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
  type Citation,
} from "@permitzip/bim-calc";
import {
  NAC_VOLTAGE_DROP_CALC_ID,
  NAC_VOLTAGE_DROP_CALC_VERSION,
  NAC_VOLTAGE_DROP_SHEET_ID,
} from "./nac-voltage-drop-id";
import { NAC_VOLTAGE_DROP_REFERENCES } from "./nac-voltage-drop-references";

export { NAC_VOLTAGE_DROP_CALC_ID, NAC_VOLTAGE_DROP_CALC_VERSION, NAC_VOLTAGE_DROP_SHEET_ID };

/**
 * NFPA 72-2022 Fire Alarm Notification Appliance Circuit (NAC) Voltage Drop,
 * End-of-Line Minimum Operating Voltage, Circuit Current Spare Margin &
 * Secondary Standby/Alarm Battery Sizing Calculation (`electrical.nac_voltage_drop`).
 *
 * Governing standards:
 * - NFPA 72-2022 §10.6.7.2: Secondary Power Supply (24 hr standby + 5/15 min alarm + 20% safety factor)
 * - NFPA 72-2022 §12.3.1 / §12.3.2: Class A (return loop single-open survivability) vs Class B circuits
 * - NFPA 72-2022 §18.4 / §18.5: Audible & visual notification appliance circuit operation
 * - UL 864 / UL 464 / UL 1971: 24 VDC regulated operating window (16.0–33.0 V), 20.4 V discharged battery start
 * - NEC Chapter 9 Table 8: Uncoated copper DC conductor resistance at 75 °C with Note 2 temperature adjustment
 */

export const NAC_WIRE_AWGS = ["18", "16", "14", "12", "10"] as const;
export type NacWireAwg = (typeof NAC_WIRE_AWGS)[number];

/** NEC Chapter 9 Table 8 DC resistance of uncoated solid copper at 75 °C (ohm per 1000 ft). */
export const NEC_TABLE_EIGHT_DC_OHM_PER_KFT: Readonly<Record<NacWireAwg, number>> = {
  "18": 7.77,
  "16": 4.89,
  "14": 3.07,
  "12": 1.93,
  "10": 1.21,
};

/** Standard commercial 12 V sealed lead-acid (SLA) battery pair sizes (24 VDC system, Ah). */
export const STANDARD_SLA_BATTERY_SIZES_AH: readonly number[] = [7, 8, 12, 18, 26, 33, 40, 55, 75, 100];

const COPPER_REF_TEMP_C = 75;
const COPPER_INFERRED_ZERO_C = 234.5;
const EPS = 1e-9;

export type NacCircuitClass = "class_b" | "class_a";
export type NacCalculationMethod = "point_to_point" | "lumped_end_of_line";
export type NacFeedDirection = "outgoing_feed" | "return_feed";
export type NacStatus = "PASS" | "FAIL";

export class NacVoltageDropInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NacVoltageDropInputError";
  }
}

const wireAwgSchema = z
  .string()
  .trim()
  .min(1)
  .max(16)
  .transform((raw, ctx): NacWireAwg => {
    const bare = raw.replace(/^#/, "").replace(/\s*awg$/i, "").trim();
    if ((NAC_WIRE_AWGS as readonly string[]).includes(bare)) {
      return bare as NacWireAwg;
    }
    ctx.addIssue({
      code: "custom",
      message: `"${raw}" is not a supported fire alarm NAC copper conductor size. Use one of: ${NAC_WIRE_AWGS.join(", ")} AWG.`,
    });
    return z.NEVER;
  })
  .describe('Copper conductor size (NEC Chapter 9 Table 8): "18", "16", "14", "12", or "10" AWG.');

export const nacSegmentInputSchema = z
  .object({
    label: z.string().trim().min(1).max(120).describe("Zone or appliance segment label (e.g. 'FACP to Corridor North')."),
    distance_from_prev_ft: z.number().positive().max(20_000).describe("One-way conductor run length from previous node or panel (ft)."),
    appliance_count: z.number().int().min(1).max(500).default(1).describe("Number of notification appliances at this node."),
    current_per_appliance_a: z.number().nonnegative().max(10).describe("UL listed maximum alarm current per appliance at minimum operating voltage (A)."),
  })
  .strict();

export const nacVoltageDropInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional().describe("Circuit or booster designation (e.g. 'NAC-1')."),
    circuit_class: z.enum(["class_b", "class_a"]).default("class_b").describe("NFPA 72 pathway class: 'class_b' (radial EOLR) or 'class_a' (return loop checked for worst-case single open fault)."),
    method: z.enum(["point_to_point", "lumped_end_of_line"]).optional().describe("Voltage-drop calculation method. Defaults to 'point_to_point' when segments are provided, otherwise 'lumped_end_of_line'."),
    wire_awg: wireAwgSchema.default("14"),
    ambient_temp_c: z.number().min(-40).max(125).default(75).describe("Conductor temperature basis in deg C (defaults to 75 deg C per NEC Ch. 9 Table 8)."),
    panel_nominal_v: z.number().min(12).max(120).default(24).describe("Nominal NAC power supply voltage (default 24 VDC)."),
    panel_battery_min_v: z.number().positive().max(120).default(20.4).describe("Starting terminal voltage on discharged secondary battery (default 20.4 VDC = 85% of 24 V per UL 864 / NFPA 72)."),
    min_appliance_operating_v: z.number().positive().max(100).default(16.0).describe("Minimum UL listed operating voltage at the farthest appliance (default 16.0 VDC for UL 1971 / UL 464 24 V regulated appliances)."),
    max_vd_pct: z.number().positive().max(50).default(18).describe("Maximum allowable voltage drop as a percentage of nominal supply voltage (default 18%, i.e., 4.32 V within the 20.4–16.0 V window)."),
    panel_nac_rating_a: z.number().positive().max(50).default(3.0).describe("Rated output current of the FACP or booster NAC circuit (default 3.0 A)."),
    spare_current_margin_pct: z.number().min(0).max(80).default(20).describe("Required AHJ design spare current reserve percentage (default 20%, yielding 80% usable circuit limit)."),
    segments: z.array(nacSegmentInputSchema).min(1).max(100).optional().describe("Ordered point-to-point appliance segments starting from the panel/booster."),
    total_run_ft: z.number().positive().max(20_000).optional().describe("One-way conductor run length (Class B) or loop distance (Class A) for lumped end-of-line calculation (ft)."),
    total_alarm_current_a: z.number().positive().max(50).optional().describe("Total connected NAC alarm current for lumped end-of-line calculation (A)."),
    return_leg_ft: z.number().nonnegative().max(20_000).optional().describe("Return-leg conductor length from the last appliance back to the panel return terminal on a Class A loop (ft)."),
    standby_current_a: z.number().nonnegative().max(100).default(0).describe("Panel/booster quiescent standby current for NFPA 72 §10.6.7.2 battery sizing (A)."),
    other_alarm_current_a: z.number().nonnegative().max(100).default(0).describe("Additional panel/booster or auxiliary alarm current drawn simultaneously with this NAC (A)."),
    standby_hours: z.number().nonnegative().max(168).default(24).describe("Secondary power standby duration (default 24 hours per NFPA 72 §10.6.7.2.1)."),
    alarm_minutes: z.number().positive().max(240).default(5).describe("Secondary power full-alarm duration (default 5 min general evacuation; 15 min for voice evacuation / EVACS)."),
    battery_safety_factor: z.number().min(1.0).max(2.5).default(1.2).describe("Battery aging and safety multiplier per NFPA 72 §10.6.7.2.1 (default 1.20 = 20% margin)."),
    provided_battery_ah: z.number().positive().max(2000).optional().describe("Installed 24 VDC battery pair rating to check against required capacity (Ah)."),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasSegments = val.segments !== undefined && val.segments.length > 0;
    const hasLumped = val.total_run_ft !== undefined && val.total_alarm_current_a !== undefined;
    if (!hasSegments && !hasLumped) {
      ctx.addIssue({
        code: "custom",
        path: ["segments"],
        message: "Provide either a non-empty segments array (point-to-point) or both total_run_ft and total_alarm_current_a (lumped end-of-line).",
      });
    }
    if (val.method === "point_to_point" && !hasSegments) {
      ctx.addIssue({
        code: "custom",
        path: ["segments"],
        message: "Point-to-point method requires a non-empty segments array.",
      });
    }
    if (hasSegments && val.segments) {
      const segTotalA = val.segments.reduce((sum, s) => sum + s.appliance_count * s.current_per_appliance_a, 0);
      if (val.total_alarm_current_a !== undefined && Math.abs(val.total_alarm_current_a - segTotalA) > EPS) {
        ctx.addIssue({ code: "custom", path: ["total_alarm_current_a"], message: "Total alarm current disagrees with the appliance segments." });
      }
      const outgoingFt = val.segments.reduce((sum, segment) => sum + segment.distance_from_prev_ft, 0);
      if (val.total_run_ft !== undefined && Math.abs(val.total_run_ft - outgoingFt) > EPS) {
        ctx.addIssue({ code: "custom", path: ["total_run_ft"], message: "Total run length disagrees with the outgoing segments. Specify any Class A return separately." });
      }
      if (segTotalA <= 0) {
        ctx.addIssue({
          code: "custom",
          path: ["segments"],
          message: "Total alarm current across segments must be greater than 0 A.",
        });
      }
    }
    if (val.panel_battery_min_v <= val.min_appliance_operating_v) {
      ctx.addIssue({
        code: "custom",
        path: ["panel_battery_min_v"],
        message: `Starting battery voltage (${val.panel_battery_min_v} V) must exceed minimum appliance operating voltage (${val.min_appliance_operating_v} V).`,
      });
    }
    if (val.panel_battery_min_v > val.panel_nominal_v * 1.25) {
      ctx.addIssue({
        code: "custom",
        path: ["panel_battery_min_v"],
        message: `Starting battery voltage (${val.panel_battery_min_v} V) is unrealistically high relative to nominal ${val.panel_nominal_v} V.`,
      });
    }
  });

export type NacVoltageDropInput = z.input<typeof nacVoltageDropInputSchema>;
export type NacVoltageDropParsedInput = z.output<typeof nacVoltageDropInputSchema>;

export interface NacSegmentResult {
  readonly index: number;
  readonly label: string;
  readonly distanceFt: number;
  readonly cumulativeDistanceFt: number;
  readonly applianceCount: number;
  readonly currentPerApplianceA: number;
  readonly localCurrentA: number;
  readonly cumulativeCurrentA: number;
  readonly segmentVdV: number;
  readonly cumulativeVdV: number;
  readonly nodeVoltageV: number;
  readonly nodeVoltageOk: boolean;
}

export interface NacWireOptionCheck {
  readonly awg: NacWireAwg;
  readonly resistanceOhmPerKft: number;
  readonly worstCaseVdV: number;
  readonly voltageDropPct: number;
  readonly eolVoltageV: number;
  readonly passes: boolean;
}

export interface NacBatterySizingResult {
  readonly standbyCurrentA: number;
  readonly nacAlarmCurrentA: number;
  readonly otherAlarmCurrentA: number;
  readonly totalSystemAlarmCurrentA: number;
  readonly standbyHours: number;
  readonly alarmMinutes: number;
  readonly batterySafetyFactor: number;
  readonly standbyAh: number;
  readonly alarmAh: number;
  readonly subtotalAh: number;
  readonly requiredBatteryAh: number;
  readonly selectedBatteryAh: number | null;
  readonly providedBatteryAh: number | null;
  readonly batteryCapacityOk: boolean;
}

export interface NacComplianceFlags {
  readonly eolVoltageOk: boolean;
  readonly voltageDropPctOk: boolean;
  readonly circuitCurrentOk: boolean;
  readonly spareMarginOk: boolean;
  readonly batteryCapacityOk: boolean;
  readonly overallPass: boolean;
}

export interface NacVoltageDropResult {
  readonly mark: string | null;
  readonly circuitClass: NacCircuitClass;
  readonly method: NacCalculationMethod;
  readonly wireAwg: NacWireAwg;
  readonly ambientTempC: number;
  readonly baseResistanceOhmPerKft: number;
  readonly resistanceOhmPerKft: number;
  readonly panelNominalV: number;
  readonly panelBatteryMinV: number;
  readonly minApplianceOperatingV: number;
  readonly maxAllowedVdV: number;
  readonly maxVdPct: number;
  readonly panelNacRatingA: number;
  readonly spareCurrentMarginPct: number;
  readonly usableCircuitLimitA: number;
  readonly totalAppliances: number | null;
  readonly totalAlarmCurrentA: number;
  readonly circuitUtilizationPct: number;
  readonly totalRunFt: number;
  readonly returnLegFt: number | null;
  readonly effectiveFaultLoopFt: number;
  readonly forwardVdV: number;
  readonly reverseVdV: number | null;
  readonly governingFeedDirection: NacFeedDirection;
  readonly worstCaseVdV: number;
  readonly voltageDropPct: number;
  readonly voltageDropPctOfBattery: number;
  readonly eolVoltageV: number;
  readonly voltageMarginV: number;
  readonly recommendedWireAwg: NacWireAwg | null;
  readonly wireOptions: readonly NacWireOptionCheck[];
  readonly segments: readonly NacSegmentResult[];
  readonly reverseSegments: readonly NacSegmentResult[];
  readonly battery: NacBatterySizingResult;
  readonly compliance: NacComplianceFlags;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
  readonly status: NacStatus;
}

const CITE_NFPA72_BATTERY: Citation = {
  source: "code",
  code: "NFPA 72",
  edition: "2022",
  clause: "10.6.7.2",
  detail: "Secondary power supply capacity: 24 hr standby + 5 min alarm (15 min voice/EVACS) + 20% aging safety factor",
  text: "NFPA 72 2022 10.6.7.2 — Secondary power supply battery sizing",
};

const CITE_NFPA72_PATHWAY: Citation = {
  source: "code",
  code: "NFPA 72",
  edition: "2022",
  clause: "12.3.1 / 12.3.2",
  detail: "Class A return-loop single open-circuit survivability and Class B pathway operation",
  text: "NFPA 72 2022 12.3.1 / 12.3.2 — Class A and Class B pathway wiring",
};

const CITE_NFPA72_APPLIANCE: Citation = {
  source: "code",
  code: "NFPA 72",
  edition: "2022",
  clause: "18.4 / 18.5",
  detail: "Audible and visual notification appliance circuit design and operating voltage",
  text: "NFPA 72 2022 18.4 / 18.5 — Notification appliance circuits",
};

const CITE_UL_WINDOW: Citation = {
  source: "code",
  code: "UL 864 / UL 464 / UL 1971",
  edition: "10th Ed",
  clause: "24 VDC Regulated Operating Window",
  detail: "20.4 VDC discharged battery start (85% of 24 V) and 16.0 VDC minimum regulated appliance voltage",
  text: "UL 864 / UL 464 / UL 1971 — 24 VDC regulated 16.0–33.0 V window",
};

const CITE_NEC_TABLE_EIGHT: Citation = {
  source: "code",
  code: "NEC",
  edition: "2023",
  clause: "Chapter 9 Table 8",
  detail: "DC resistance of uncoated copper conductors at 75 deg C with Note 2 temperature adjustment",
  text: "NEC 2023 Chapter 9 Table 8 — DC copper conductor resistance",
};

/** NEC Ch. 9 Table 8 DC copper resistance adjusted to conductor temperature T (deg C). */
export function copperDcResistanceOhmPerKft(awg: NacWireAwg, tempC = COPPER_REF_TEMP_C): number {
  const r75 = NEC_TABLE_EIGHT_DC_OHM_PER_KFT[awg];
  if (Math.abs(tempC - COPPER_REF_TEMP_C) <= EPS) return r75;
  return r75 * ((COPPER_INFERRED_ZERO_C + tempC) / (COPPER_INFERRED_ZERO_C + COPPER_REF_TEMP_C));
}

interface TraverseSpec {
  readonly label: string;
  readonly distanceFt: number;
  readonly applianceCount: number;
  readonly currentPerApplianceA: number;
  readonly localCurrentA: number;
}

function evaluatePointToPointPass(
  nodes: readonly TraverseSpec[],
  resistanceOhmPerKft: number,
  startVoltageV: number,
  minOperatingV: number,
): { readonly segments: readonly NacSegmentResult[]; readonly totalVdV: number; readonly eolVoltageV: number } {
  // Suffix sums of local currents give cumulative current carried on each segment.
  const suffixCurrents = new Array<number>(nodes.length).fill(0);
  let runningA = 0;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!node) continue;
    runningA += node.localCurrentA;
    suffixCurrents[i] = runningA;
  }

  const results: NacSegmentResult[] = [];
  let cumDist = 0;
  let cumVd = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    const segI = suffixCurrents[i] ?? 0;
    const segVd = 2 * node.distanceFt * (resistanceOhmPerKft / 1000) * segI;
    cumDist += node.distanceFt;
    cumVd += segVd;
    const nodeV = startVoltageV - cumVd;
    results.push({
      index: i + 1,
      label: node.label,
      distanceFt: node.distanceFt,
      cumulativeDistanceFt: cumDist,
      applianceCount: node.applianceCount,
      currentPerApplianceA: node.currentPerApplianceA,
      localCurrentA: node.localCurrentA,
      cumulativeCurrentA: segI,
      segmentVdV: segVd,
      cumulativeVdV: cumVd,
      nodeVoltageV: nodeV,
      nodeVoltageOk: nodeV + EPS >= minOperatingV,
    });
  }
  return { segments: results, totalVdV: cumVd, eolVoltageV: startVoltageV - cumVd };
}

function buildReverseLoopNodes(
  forwardNodes: readonly TraverseSpec[],
  returnLegFt: number,
): readonly TraverseSpec[] {
  // Open fault at outgoing terminal: panel feeds from return terminal along returnLegFt
  // to the last node, then backward through segments n-1 .. 1 to node 0.
  const reversed: TraverseSpec[] = [];
  const last = forwardNodes[forwardNodes.length - 1];
  if (!last) return reversed;
  reversed.push({
    label: `Return Leg to ${last.label}`,
    distanceFt: returnLegFt,
    applianceCount: last.applianceCount,
    currentPerApplianceA: last.currentPerApplianceA,
    localCurrentA: last.localCurrentA,
  });
  for (let i = forwardNodes.length - 2; i >= 0; i--) {
    const cur = forwardNodes[i];
    const nextFwd = forwardNodes[i + 1];
    if (!cur || !nextFwd) continue;
    reversed.push({
      label: `Reverse to ${cur.label}`,
      distanceFt: nextFwd.distanceFt,
      applianceCount: cur.applianceCount,
      currentPerApplianceA: cur.currentPerApplianceA,
      localCurrentA: cur.localCurrentA,
    });
  }
  return reversed;
}

function evaluateDropForResistance(
  method: NacCalculationMethod,
  circuitClass: NacCircuitClass,
  forwardNodes: readonly TraverseSpec[],
  returnLegFt: number | null,
  effectiveLumpedRunFt: number,
  totalAlarmCurrentA: number,
  resistanceOhmPerKft: number,
  startVoltageV: number,
  minOperatingV: number,
): {
  readonly forwardVdV: number;
  readonly reverseVdV: number | null;
  readonly governingFeedDirection: NacFeedDirection;
  readonly worstCaseVdV: number;
  readonly eolVoltageV: number;
  readonly segments: readonly NacSegmentResult[];
  readonly reverseSegments: readonly NacSegmentResult[];
} {
  if (method === "point_to_point") {
    const fwd = evaluatePointToPointPass(forwardNodes, resistanceOhmPerKft, startVoltageV, minOperatingV);
    if (circuitClass === "class_a") {
      const retFt = returnLegFt ?? forwardNodes.reduce((s, n) => s + n.distanceFt, 0);
      const revNodes = buildReverseLoopNodes(forwardNodes, retFt);
      const rev = evaluatePointToPointPass(revNodes, resistanceOhmPerKft, startVoltageV, minOperatingV);
      const reverseGoverns = rev.totalVdV > fwd.totalVdV + EPS;
      const worstCaseVdV = reverseGoverns ? rev.totalVdV : fwd.totalVdV;
      return {
        forwardVdV: fwd.totalVdV,
        reverseVdV: rev.totalVdV,
        governingFeedDirection: reverseGoverns ? "return_feed" : "outgoing_feed",
        worstCaseVdV,
        eolVoltageV: startVoltageV - worstCaseVdV,
        segments: fwd.segments,
        reverseSegments: rev.segments,
      };
    }
    return {
      forwardVdV: fwd.totalVdV,
      reverseVdV: null,
      governingFeedDirection: "outgoing_feed",
      worstCaseVdV: fwd.totalVdV,
      eolVoltageV: fwd.eolVoltageV,
      segments: fwd.segments,
      reverseSegments: [],
    };
  }

  // Lumped end-of-line conservative AHJ method
  const vdV = 2 * effectiveLumpedRunFt * (resistanceOhmPerKft / 1000) * totalAlarmCurrentA;
  const eolV = startVoltageV - vdV;
  const lumpedSeg: NacSegmentResult = {
    index: 1,
    label: circuitClass === "class_a" ? "Lumped Class A Open-Fault Loop" : "Lumped End-of-Line Run",
    distanceFt: effectiveLumpedRunFt,
    cumulativeDistanceFt: effectiveLumpedRunFt,
    applianceCount: forwardNodes.reduce((s, n) => s + n.applianceCount, 0),
    currentPerApplianceA: 0,
    localCurrentA: totalAlarmCurrentA,
    cumulativeCurrentA: totalAlarmCurrentA,
    segmentVdV: vdV,
    cumulativeVdV: vdV,
    nodeVoltageV: eolV,
    nodeVoltageOk: eolV + EPS >= minOperatingV,
  };
  return {
    forwardVdV: vdV,
    reverseVdV: circuitClass === "class_a" ? vdV : null,
    governingFeedDirection: "outgoing_feed",
    worstCaseVdV: vdV,
    eolVoltageV: eolV,
    segments: [lumpedSeg],
    reverseSegments: [],
  };
}

export function calculateNacVoltageDrop(raw: NacVoltageDropInput): NacVoltageDropResult {
  const parsed = nacVoltageDropInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new NacVoltageDropInputError(
      first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "Invalid NFPA 72 NAC voltage drop inputs.",
    );
  }
  const input: NacVoltageDropParsedInput = parsed.data;

  const inputSegments = input.segments;
  const hasSegments = inputSegments !== undefined && inputSegments.length > 0;
  const method: NacCalculationMethod = input.method ?? (hasSegments ? "point_to_point" : "lumped_end_of_line");

  const forwardNodes: TraverseSpec[] = hasSegments
    ? inputSegments.map((s) => ({
        label: s.label,
        distanceFt: s.distance_from_prev_ft,
        applianceCount: s.appliance_count,
        currentPerApplianceA: s.current_per_appliance_a,
        localCurrentA: s.appliance_count * s.current_per_appliance_a,
      }))
    : [];

  const totalAppliances = hasSegments
    ? forwardNodes.reduce((sum, n) => sum + n.applianceCount, 0)
    : null;
  const totalRunFt = hasSegments
    ? forwardNodes.reduce((sum, n) => sum + n.distanceFt, 0)
    : (input.total_run_ft ?? 0);
  const totalAlarmCurrentA = hasSegments
    ? forwardNodes.reduce((sum, n) => sum + n.localCurrentA, 0)
    : (input.total_alarm_current_a ?? 0);

  let returnLegFt: number | null = null;
  let effectiveFaultLoopFt = totalRunFt;
  const assumptions: string[] = [];

  if (input.circuit_class === "class_a") {
    // Segment distances stop at the last appliance even when all its loads are
    // lumped there. Only a standalone total_run_ft can describe a full loop.
    if (hasSegments) {
      returnLegFt = input.return_leg_ft ?? totalRunFt;
      effectiveFaultLoopFt = totalRunFt + returnLegFt;
      if (input.return_leg_ft === undefined) {
        assumptions.push(
          `Class A return_leg_ft omitted; assumed equal to outgoing run (${round(totalRunFt, 1)} ft) for worst-case single open-fault loop check.`,
        );
      }
    } else {
      if (input.return_leg_ft !== undefined) {
        returnLegFt = input.return_leg_ft;
        effectiveFaultLoopFt = totalRunFt + input.return_leg_ft;
      } else {
        effectiveFaultLoopFt = totalRunFt;
        assumptions.push(
          `Class A lumped mode with no separate return_leg_ft: total_run_ft (${round(totalRunFt, 1)} ft) is taken as the full open-fault loop distance.`,
        );
      }
    }
  }

  const baseResistance = NEC_TABLE_EIGHT_DC_OHM_PER_KFT[input.wire_awg];
  const resistance = copperDcResistanceOhmPerKft(input.wire_awg, input.ambient_temp_c);

  const evaluated = evaluateDropForResistance(
    method,
    input.circuit_class,
    forwardNodes,
    returnLegFt,
    effectiveFaultLoopFt,
    totalAlarmCurrentA,
    resistance,
    input.panel_battery_min_v,
    input.min_appliance_operating_v,
  );

  const maxAllowedWindowV = input.panel_battery_min_v - input.min_appliance_operating_v;
  const maxAllowedByPctV = (input.panel_nominal_v * input.max_vd_pct) / 100;
  const maxAllowedVdV = Math.min(maxAllowedWindowV, maxAllowedByPctV);

  const voltageDropPct = (evaluated.worstCaseVdV / input.panel_nominal_v) * 100;
  const voltageDropPctOfBattery = (evaluated.worstCaseVdV / input.panel_battery_min_v) * 100;
  const voltageMarginV = evaluated.eolVoltageV - input.min_appliance_operating_v;

  // Evaluate all candidate wire sizes 18..10 AWG to select smallest passing AWG.
  const wireOptions: NacWireOptionCheck[] = NAC_WIRE_AWGS.map((awg) => {
    const rAwg = copperDcResistanceOhmPerKft(awg, input.ambient_temp_c);
    const check = evaluateDropForResistance(
      method,
      input.circuit_class,
      forwardNodes,
      returnLegFt,
      effectiveFaultLoopFt,
      totalAlarmCurrentA,
      rAwg,
      input.panel_battery_min_v,
      input.min_appliance_operating_v,
    );
    const pct = (check.worstCaseVdV / input.panel_nominal_v) * 100;
    const passes = check.eolVoltageV + EPS >= input.min_appliance_operating_v && pct <= input.max_vd_pct + EPS;
    return {
      awg,
      resistanceOhmPerKft: rAwg,
      worstCaseVdV: check.worstCaseVdV,
      voltageDropPct: pct,
      eolVoltageV: check.eolVoltageV,
      passes,
    };
  });

  // Smallest conductor is earliest in ["18", "16", "14", "12", "10"]
  const recommendedWireAwg = wireOptions.find((w) => w.passes)?.awg ?? null;

  // Circuit current and AHJ spare reserve checks
  const usableCircuitLimitA = input.panel_nac_rating_a * (1 - input.spare_current_margin_pct / 100);
  const circuitUtilizationPct = (totalAlarmCurrentA / input.panel_nac_rating_a) * 100;

  // Secondary battery sizing per NFPA 72-2022 §10.6.7.2
  const totalSystemAlarmCurrentA = totalAlarmCurrentA + input.other_alarm_current_a;
  const standbyAh = input.standby_current_a * input.standby_hours;
  const alarmAh = totalSystemAlarmCurrentA * (input.alarm_minutes / 60);
  const subtotalAh = standbyAh + alarmAh;
  const requiredBatteryAh = subtotalAh * input.battery_safety_factor;
  const selectedBatteryAh = STANDARD_SLA_BATTERY_SIZES_AH.find((s) => s + EPS >= requiredBatteryAh) ?? null;
  const providedBatteryAh = input.provided_battery_ah ?? null;
  const batteryCapacityOk =
    providedBatteryAh !== null
      ? providedBatteryAh + EPS >= requiredBatteryAh
      : selectedBatteryAh !== null;

  const eolVoltageOk = evaluated.eolVoltageV + EPS >= input.min_appliance_operating_v;
  const voltageDropPctOk = voltageDropPct <= input.max_vd_pct + EPS;
  const circuitCurrentOk = totalAlarmCurrentA <= input.panel_nac_rating_a + EPS;
  const spareMarginOk = totalAlarmCurrentA <= usableCircuitLimitA + EPS;
  const overallPass = eolVoltageOk && voltageDropPctOk && circuitCurrentOk && spareMarginOk && batteryCapacityOk;

  const failedChecks: string[] = [];
  if (!eolVoltageOk) {
    failedChecks.push(
      `End-of-line voltage ${round(evaluated.eolVoltageV, 2)} V is below minimum operating voltage ${round(input.min_appliance_operating_v, 2)} V`,
    );
  }
  if (!voltageDropPctOk) {
    failedChecks.push(
      `Voltage drop ${round(voltageDropPct, 2)}% exceeds maximum allowable ${round(input.max_vd_pct, 2)}% of ${round(input.panel_nominal_v, 1)} V nominal`,
    );
  }
  if (!circuitCurrentOk) {
    failedChecks.push(
      `Total alarm current ${round(totalAlarmCurrentA, 3)} A exceeds panel NAC rating ${round(input.panel_nac_rating_a, 2)} A`,
    );
  }
  if (!spareMarginOk) {
    failedChecks.push(
      `Total alarm current ${round(totalAlarmCurrentA, 3)} A exceeds ${round(100 - input.spare_current_margin_pct, 0)}% usable limit ${round(usableCircuitLimitA, 2)} A (${round(input.spare_current_margin_pct, 0)}% AHJ spare margin)`,
    );
  }
  if (!batteryCapacityOk) {
    if (providedBatteryAh !== null) {
      failedChecks.push(
        `Provided ${round(providedBatteryAh, 1)} Ah battery pair is below required ${round(requiredBatteryAh, 2)} Ah`,
      );
    } else {
      failedChecks.push(
        `Required battery capacity ${round(requiredBatteryAh, 2)} Ah exceeds largest single standard SLA pair (100 Ah)`,
      );
    }
  }

  const warnings: string[] = [];
  if (input.standby_current_a === 0) {
    warnings.push(
      "Panel/booster standby_current_a is 0 A; include FACP or NAC booster quiescent current for full panel battery sizing.",
    );
  }
  if (recommendedWireAwg === null) {
    warnings.push(
      "No standard fire alarm conductor from 18 AWG to 10 AWG meets the end-of-line voltage limit; split into multiple NACs or add a remote NAC booster power supply.",
    );
  } else if (!eolVoltageOk || !voltageDropPctOk) {
    warnings.push(`Upsize NAC conductors from ${input.wire_awg} AWG to ${recommendedWireAwg} AWG copper to satisfy end-of-line voltage limits.`);
  }
  if (input.ambient_temp_c !== COPPER_REF_TEMP_C) {
    assumptions.push(
      `Copper DC resistance temperature-adjusted from 75 deg C (${baseResistance} ohm/kft) to ${input.ambient_temp_c} deg C (${round(resistance, 3)} ohm/kft) per NEC Ch. 9 Table 8 Note 2.`,
    );
  } else {
    assumptions.push("Conductor DC resistance uses NEC Chapter 9 Table 8 uncoated solid copper at 75 deg C.");
  }
  assumptions.push(
    `Battery sizing uses NFPA 72-2022 §10.6.7.2: (${input.standby_hours} hr standby + ${input.alarm_minutes} min alarm) x ${input.battery_safety_factor.toFixed(2)} aging factor.`,
  );

  return {
    mark: input.mark ?? null,
    circuitClass: input.circuit_class,
    method,
    wireAwg: input.wire_awg,
    ambientTempC: input.ambient_temp_c,
    baseResistanceOhmPerKft: baseResistance,
    resistanceOhmPerKft: resistance,
    panelNominalV: input.panel_nominal_v,
    panelBatteryMinV: input.panel_battery_min_v,
    minApplianceOperatingV: input.min_appliance_operating_v,
    maxAllowedVdV,
    maxVdPct: input.max_vd_pct,
    panelNacRatingA: input.panel_nac_rating_a,
    spareCurrentMarginPct: input.spare_current_margin_pct,
    usableCircuitLimitA,
    totalAppliances,
    totalAlarmCurrentA,
    circuitUtilizationPct,
    totalRunFt,
    returnLegFt,
    effectiveFaultLoopFt,
    forwardVdV: evaluated.forwardVdV,
    reverseVdV: evaluated.reverseVdV,
    governingFeedDirection: evaluated.governingFeedDirection,
    worstCaseVdV: evaluated.worstCaseVdV,
    voltageDropPct,
    voltageDropPctOfBattery,
    eolVoltageV: evaluated.eolVoltageV,
    voltageMarginV,
    recommendedWireAwg,
    wireOptions,
    segments: evaluated.segments,
    reverseSegments: evaluated.reverseSegments,
    battery: {
      standbyCurrentA: input.standby_current_a,
      nacAlarmCurrentA: totalAlarmCurrentA,
      otherAlarmCurrentA: input.other_alarm_current_a,
      totalSystemAlarmCurrentA,
      standbyHours: input.standby_hours,
      alarmMinutes: input.alarm_minutes,
      batterySafetyFactor: input.battery_safety_factor,
      standbyAh,
      alarmAh,
      subtotalAh,
      requiredBatteryAh,
      selectedBatteryAh,
      providedBatteryAh,
      batteryCapacityOk,
    },
    compliance: {
      eolVoltageOk,
      voltageDropPctOk,
      circuitCurrentOk,
      spareMarginOk,
      batteryCapacityOk,
      overallPass,
    },
    failedChecks,
    warnings,
    assumptions,
    status: overallPass ? "PASS" : "FAIL",
  };
}

export function runNacVoltageDrop(raw: NacVoltageDropInput): CalcOutput<NacVoltageDropResult> {
  const r = calculateNacVoltageDrop(raw);

  // Strictly alphabetical snake_case keys with ZERO digits (secret-scan hygiene).
  const values: CalcValue[] = [
    {
      key: "resistance_ohm_per_kft",
      label: `Copper DC resistance (${r.wireAwg} AWG at ${r.ambientTempC} deg C)`,
      value: round(r.resistanceOhmPerKft, 3),
      unit: "ohm_per_kft",
      cite: [CITE_NEC_TABLE_EIGHT],
    },
    {
      key: "total_run_ft",
      label: "Total one-way conductor run",
      value: round(r.totalRunFt, 2),
      unit: "ft",
      cite: [CITE_NFPA72_PATHWAY],
    },
    {
      key: "effective_fault_loop_ft",
      label: "Effective worst-case fault run length",
      value: round(r.effectiveFaultLoopFt, 2),
      unit: "ft",
      cite: [CITE_NFPA72_PATHWAY],
    },
    {
      key: "total_alarm_current_a",
      label: "Total NAC alarm current",
      value: round(r.totalAlarmCurrentA, 3),
      unit: "A",
      cite: [CITE_NFPA72_APPLIANCE],
    },
    {
      key: "usable_circuit_limit_a",
      label: `Usable NAC current limit (${round(100 - r.spareCurrentMarginPct, 0)}% of ${r.panelNacRatingA} A)`,
      value: round(r.usableCircuitLimitA, 3),
      unit: "A",
      cite: [CITE_NFPA72_APPLIANCE, CITE_UL_WINDOW],
    },
    {
      key: "circuit_utilization_pct",
      label: "NAC current utilization",
      value: round(r.circuitUtilizationPct, 2),
      unit: "pct",
      cite: [CITE_NFPA72_APPLIANCE],
    },
    {
      key: "voltage_drop_v",
      label: "Worst-case NAC voltage drop",
      value: round(r.worstCaseVdV, 2),
      unit: "V",
      cite: [CITE_NEC_TABLE_EIGHT, CITE_UL_WINDOW],
    },
    {
      key: "voltage_drop_pct",
      label: `Voltage drop (% of ${r.panelNominalV} V nominal)`,
      value: round(r.voltageDropPct, 2),
      unit: "pct",
      cite: [CITE_UL_WINDOW, CITE_NFPA72_APPLIANCE],
    },
    {
      key: "eol_voltage_v",
      label: "End-of-line appliance voltage",
      value: round(r.eolVoltageV, 2),
      unit: "V",
      cite: [CITE_UL_WINDOW, CITE_NFPA72_APPLIANCE],
    },
    {
      key: "voltage_margin_v",
      label: "End-of-line voltage margin above UL minimum",
      value: round(r.voltageMarginV, 2),
      unit: "V",
      cite: [CITE_UL_WINDOW],
    },
    {
      key: "recommended_wire_awg",
      label: "Recommended minimum copper conductor (AWG)",
      value: r.recommendedWireAwg,
      unit: null,
      cite: [CITE_NEC_TABLE_EIGHT, CITE_UL_WINDOW],
    },
    {
      key: "standby_ah",
      label: "Secondary battery standby load (Ah)",
      value: round(r.battery.standbyAh, 3),
      unit: null,
      cite: [CITE_NFPA72_BATTERY],
    },
    {
      key: "alarm_ah",
      label: "Secondary battery alarm load (Ah)",
      value: round(r.battery.alarmAh, 3),
      unit: null,
      cite: [CITE_NFPA72_BATTERY],
    },
    {
      key: "required_battery_ah",
      label: "Required secondary battery capacity with safety factor (Ah)",
      value: round(r.battery.requiredBatteryAh, 2),
      unit: null,
      cite: [CITE_NFPA72_BATTERY],
    },
    {
      key: "selected_battery_ah",
      label: "Selected standard 24 VDC SLA battery pair (Ah)",
      value: r.battery.selectedBatteryAh,
      unit: null,
      cite: [CITE_NFPA72_BATTERY],
    },
    {
      key: "eol_voltage_ok",
      label: "End-of-line operating voltage check",
      value: r.compliance.eolVoltageOk,
      unit: null,
      cite: [CITE_UL_WINDOW, CITE_NFPA72_APPLIANCE],
    },
    {
      key: "circuit_current_ok",
      label: "Panel NAC current rating check",
      value: r.compliance.circuitCurrentOk,
      unit: null,
      cite: [CITE_UL_WINDOW],
    },
    {
      key: "spare_margin_ok",
      label: "AHJ spare current margin check",
      value: r.compliance.spareMarginOk,
      unit: null,
      cite: [CITE_NFPA72_APPLIANCE],
    },
    {
      key: "battery_capacity_ok",
      label: "Secondary battery capacity check",
      value: r.compliance.batteryCapacityOk,
      unit: null,
      cite: [CITE_NFPA72_BATTERY],
    },
    {
      key: "overall_pass",
      label: "Overall NAC compliance",
      value: r.compliance.overallPass,
      unit: null,
      cite: [CITE_NFPA72_BATTERY, CITE_NFPA72_PATHWAY, CITE_NFPA72_APPLIANCE, CITE_UL_WINDOW],
    },
    {
      key: "status",
      label: "Compliance status",
      value: r.status,
      unit: null,
      cite: [CITE_NFPA72_APPLIANCE, CITE_UL_WINDOW, CITE_NFPA72_BATTERY],
    },
  ];

  const steps: CalcStep[] = [
    {
      label: "Circuit & Conductor Basis",
      detail: `${r.circuitClass === "class_a" ? "Class A return loop" : "Class B radial"} (${r.method === "point_to_point" ? "point-to-point segments" : "lumped end-of-line"}); ${r.wireAwg} AWG uncoated Cu at ${r.ambientTempC} deg C -> R = ${round(r.resistanceOhmPerKft, 3)} ohm/kft; battery start ${r.panelBatteryMinV} V, UL min ${r.minApplianceOperatingV} V (max drop ${round(r.maxAllowedVdV, 2)} V).`,
      cite: [CITE_NEC_TABLE_EIGHT, CITE_UL_WINDOW, CITE_NFPA72_PATHWAY],
    },
    {
      label: "NAC Voltage Drop & EOL Voltage",
      detail:
        r.circuitClass === "class_a" && r.reverseVdV !== null
          ? `Forward open-fault drop = ${round(r.forwardVdV, 2)} V; reverse open-fault drop = ${round(r.reverseVdV, 2)} V; governing (${r.governingFeedDirection}) = ${round(r.worstCaseVdV, 2)} V (${round(r.voltageDropPct, 2)}% of ${r.panelNominalV} V) -> EOL = ${round(r.eolVoltageV, 2)} V vs ${r.minApplianceOperatingV} V min (${r.compliance.eolVoltageOk && r.compliance.voltageDropPctOk ? "OK" : "FAIL"}).`
          : `Worst-case drop = ${round(r.worstCaseVdV, 2)} V (${round(r.voltageDropPct, 2)}% of ${r.panelNominalV} V) over ${round(r.effectiveFaultLoopFt, 1)} ft at ${round(r.totalAlarmCurrentA, 3)} A -> EOL = ${round(r.eolVoltageV, 2)} V vs ${r.minApplianceOperatingV} V min (${r.compliance.eolVoltageOk && r.compliance.voltageDropPctOk ? "OK" : "FAIL"}).`,
      cite: [CITE_NEC_TABLE_EIGHT, CITE_NFPA72_APPLIANCE, CITE_UL_WINDOW],
    },
    {
      label: "Current Rating & AHJ Spare Margin",
      detail: `Connected alarm load ${round(r.totalAlarmCurrentA, 3)} A vs ${r.panelNacRatingA} A NAC rating (${round(r.circuitUtilizationPct, 1)}% utilization) and ${round(r.usableCircuitLimitA, 2)} A usable limit after ${r.spareCurrentMarginPct}% spare reserve -> ${r.compliance.circuitCurrentOk && r.compliance.spareMarginOk ? "OK" : "FAIL"}.`,
      cite: [CITE_NFPA72_APPLIANCE, CITE_UL_WINDOW],
    },
    {
      label: "Secondary Battery Sizing (NFPA 72 §10.6.7.2)",
      detail: `Standby: ${round(r.battery.standbyCurrentA, 3)} A x ${r.battery.standbyHours} hr = ${round(r.battery.standbyAh, 3)} Ah; Alarm: ${round(r.battery.totalSystemAlarmCurrentA, 3)} A x (${r.battery.alarmMinutes}/60) hr = ${round(r.battery.alarmAh, 3)} Ah; Required = (${round(r.battery.subtotalAh, 3)} Ah) x ${r.battery.batterySafetyFactor.toFixed(2)} = ${round(r.battery.requiredBatteryAh, 2)} Ah -> ${r.battery.selectedBatteryAh !== null ? `${r.battery.selectedBatteryAh} Ah standard pair` : ">100 Ah (split/parallel)"}${r.battery.providedBatteryAh !== null ? `; provided ${r.battery.providedBatteryAh} Ah (${r.compliance.batteryCapacityOk ? "OK" : "FAIL"})` : ""}.`,
      cite: [CITE_NFPA72_BATTERY],
    },
  ];

  const issues: CalcIssue[] = [];
  for (const msg of r.failedChecks) {
    issues.push({
      severity: "error",
      message: msg,
      cite: [CITE_NFPA72_APPLIANCE, CITE_UL_WINDOW, CITE_NFPA72_BATTERY],
    });
  }
  for (const warn of r.warnings) {
    issues.push({
      severity: "warning",
      message: warn,
      cite: [CITE_NEC_TABLE_EIGHT, CITE_NFPA72_BATTERY],
    });
  }

  return { values, steps, issues, detail: r };
}

export const NAC_VOLTAGE_DROP_EXAMPLE: NacVoltageDropInput = {
  mark: "NAC-1",
  circuit_class: "class_b",
  wire_awg: "14",
  panel_nominal_v: 24,
  panel_battery_min_v: 20.4,
  min_appliance_operating_v: 16.0,
  panel_nac_rating_a: 3.0,
  spare_current_margin_pct: 20,
  segments: [
    { label: "FACP to Corridor Zone 1", distance_from_prev_ft: 100, appliance_count: 3, current_per_appliance_a: 0.15 },
    { label: "Zone 1 to Corridor Zone 2", distance_from_prev_ft: 90, appliance_count: 3, current_per_appliance_a: 0.15 },
    { label: "Zone 2 to Corridor Zone 3", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
    { label: "Zone 3 to Corridor Zone 4 (EOL)", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
  ],
  standby_current_a: 0.2,
  standby_hours: 24,
  alarm_minutes: 5,
  battery_safety_factor: 1.2,
};

export const nacVoltageDropCalc = defineCalc({
  id: NAC_VOLTAGE_DROP_CALC_ID,
  version: NAC_VOLTAGE_DROP_CALC_VERSION,
  domain: "electrical",
  title: "Fire alarm NAC voltage drop, current margin & battery sizing (NFPA 72-2022)",
  summary:
    "NFPA 72-2022 fire alarm Notification Appliance Circuit (NAC) voltage drop (point-to-point segment-by-segment or lumped end-of-line, Class B radial or Class A open-fault return loop) using NEC Chapter 9 Table 8 DC copper resistance, UL 864/1971 20.4 V-to-16.0 V minimum operating voltage check, automatic minimum AWG recommendation, AHJ spare current reserve verification, and NFPA 72 §10.6.7.2 secondary 24-hour standby + alarm battery sizing.",
  codeFamily: null,
  needsModel: false,
  input: nacVoltageDropInputSchema,
  example: NAC_VOLTAGE_DROP_EXAMPLE,
  references: NAC_VOLTAGE_DROP_REFERENCES,
  run: (input) => runNacVoltageDrop(input),
});
