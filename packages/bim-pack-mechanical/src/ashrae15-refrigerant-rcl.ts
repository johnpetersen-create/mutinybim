// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  defineCalc,
  methodCite,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
} from "@permitzip/bim-calc";
import {
  ASHRAE15_REFRIGERANT_RCL_CALC_ID,
  ASHRAE15_REFRIGERANT_RCL_VERSION,
} from "./ashrae15-refrigerant-rcl-id";
import { ASHRAE15_REFRIGERANT_RCL_REFERENCES } from "./ashrae15-refrigerant-rcl-references";

/**
 * ASHRAE Standard 15-2022 & ASHRAE Standard 34-2022 VRF / Direct-Expansion
 * Occupied Space Refrigerant Concentration Limit (RCL / EDVC) and Chiller
 * Machinery Room Emergency Exhaust Ventilation calculation
 * (`mech.ashrae15_refrigerant_rcl`).
 */

/** Exact unit conversion: 1 lb/1000 ft³ = 453.59237 g / (1000 * 0.028316846592 m³) = 16.018463374 g/m³. */
export const LB_PER_KCF_TO_G_PER_M3 = 16.018463373960138;

/** ASHRAE 15-2022 §7.2.1 institutional occupancy RCL multiplier (50% derating). */
export const INSTITUTIONAL_OCCUPANCY_FACTOR = 0.5;

/** Additional comfort-cooling A2L charge review trigger (lb). The equipment listing still governs. */
export const A2L_THRESHOLD_CHARGE_LB = 4.0;

/** ASHRAE 15-2022 §8.11.5 / IMC §1106.4.2 continuous normal machinery room ventilation rate (cfm/ft²). */
export const MACHINERY_NORMAL_VENT_CFM_PER_SF = 0.5;

/** ASHRAE 15-2022 §8.11.5 / IMC §1106.4.2 minimum normal machinery room ventilation per occupant (cfm/person). */
export const MACHINERY_NORMAL_VENT_CFM_PER_PERSON = 20;

/** Default maximum makeup air intake louver face velocity over free area (fpm). */
export const DEFAULT_MAX_LOUVER_VELOCITY_FPM = 500;

/** Upper air-change-rate reference in machinery rooms (ACH). */
export const MACHINERY_ADVISORY_ACH = 30;

export const ASHRAE34_SAFETY_GROUPS = ["A1", "A2L", "A2", "A3", "B1", "B2L", "B2", "B3"] as const;
export type Ashrae34SafetyGroup = (typeof ASHRAE34_SAFETY_GROUPS)[number];

export const ASHRAE15_APPLICATIONS = ["occupied_space", "machinery_room"] as const;
export type Ashrae15Application = (typeof ASHRAE15_APPLICATIONS)[number];

export const ASHRAE15_OCCUPANCY_CLASSES = [
  "commercial",
  "institutional",
  "public_assembly",
  "residential",
  "industrial",
] as const;
export type Ashrae15OccupancyClass = (typeof ASHRAE15_OCCUPANCY_CLASSES)[number];

export interface Ashrae34RefrigerantRecord {
  /** Canonical ASHRAE 34 designation (e.g. `"R-410A"`). */
  readonly id: string;
  /** ASHRAE 34-2022 safety classification group. */
  readonly safetyGroup: Ashrae34SafetyGroup;
  /** Refrigerant Concentration Limit (RCL) in lb/1000 ft³ (ASHRAE 34-2022 Table 4-1 / 4-2). */
  readonly rclLbPerKcf: number;
  /** Refrigerant Concentration Limit (RCL) in g/m³ (ASHRAE 34-2022 Table 4-1 / 4-2). */
  readonly rclGPerM3: number;
  /** Lower Flammability Limit (LFL) in lb/1000 ft³ for flammable/A2L refrigerants (`null` for non-flammable). */
  readonly lflLbPerKcf: number | null;
  /** Occupational Exposure Limit / TLV-TWA in ppm (v/v) per ASHRAE 34-2022. */
  readonly oelPpm: number;
  /** 100-year Global Warming Potential (IPCC AR4). */
  readonly gwpAr4: number;
  /** 100-year Global Warming Potential (IPCC AR5). */
  readonly gwpAr5: number;
  /** Typical HVAC application note. */
  readonly notes: string;
}

/**
 * Built-in ASHRAE Standard 34-2022 refrigerant safety library covering common
 * VRF, direct-expansion, and centrifugal/screw chiller refrigerants.
 */
export const ASHRAE34_REFRIGERANT_LIBRARY: readonly Ashrae34RefrigerantRecord[] = [
  {
    id: "R-410A",
    safetyGroup: "A1",
    rclLbPerKcf: 26,
    rclGPerM3: 420,
    lflLbPerKcf: null,
    oelPpm: 1000,
    gwpAr4: 2088,
    gwpAr5: 1924,
    notes: "Legacy VRF and unitary DX blend (HFC-32/125); non-flammable, lower toxicity.",
  },
  {
    id: "R-134a",
    safetyGroup: "A1",
    rclLbPerKcf: 13,
    rclGPerM3: 210,
    lflLbPerKcf: null,
    oelPpm: 1000,
    gwpAr4: 1430,
    gwpAr5: 1300,
    notes: "Medium-pressure chiller and DX refrigerant (HFC-134a); non-flammable, lower toxicity.",
  },
  {
    id: "R-407C",
    safetyGroup: "A1",
    rclLbPerKcf: 18,
    rclGPerM3: 290,
    lflLbPerKcf: null,
    oelPpm: 1000,
    gwpAr4: 1774,
    gwpAr5: 1624,
    notes: "Zeotropic HFC blend used in packaged DX and retrofit comfort cooling.",
  },
  {
    id: "R-513A",
    safetyGroup: "A1",
    rclLbPerKcf: 20,
    rclGPerM3: 320,
    lflLbPerKcf: null,
    oelPpm: 650,
    gwpAr4: 631,
    gwpAr5: 573,
    notes: "Azeotropic HFO/HFC lower-GWP A1 replacement for R-134a chillers.",
  },
  {
    id: "R-514A",
    safetyGroup: "B1",
    rclLbPerKcf: 0.86,
    rclGPerM3: 14,
    lflLbPerKcf: null,
    oelPpm: 323,
    gwpAr4: 2,
    gwpAr5: 2,
    notes: "Low-pressure centrifugal chiller HFO azeotrope; Group B1 higher toxicity (machinery room + toxic detector).",
  },
  {
    id: "R-123",
    safetyGroup: "B1",
    rclLbPerKcf: 3.5,
    rclGPerM3: 57,
    lflLbPerKcf: null,
    oelPpm: 50,
    gwpAr4: 77,
    gwpAr5: 79,
    notes: "Legacy low-pressure centrifugal chiller HCFC; Group B1 higher toxicity (machinery room + toxic detector).",
  },
  {
    id: "R-32",
    safetyGroup: "A2L",
    rclLbPerKcf: 2.2,
    rclGPerM3: 36,
    lflLbPerKcf: 19.1,
    oelPpm: 1000,
    gwpAr4: 675,
    gwpAr5: 677,
    notes: "Lower-GWP A2L single-component HFC for VRF and unitary DX; mildly flammable.",
  },
  {
    id: "R-454B",
    safetyGroup: "A2L",
    rclLbPerKcf: 4.6,
    rclGPerM3: 74,
    lflLbPerKcf: 18.5,
    oelPpm: 850,
    gwpAr4: 466,
    gwpAr5: 467,
    notes: "Lower-GWP A2L HFO/HFC replacement for R-410A VRF and packaged DX; mildly flammable.",
  },
  {
    id: "R-1234ze(E)",
    safetyGroup: "A2L",
    rclLbPerKcf: 4.7,
    rclGPerM3: 76,
    lflLbPerKcf: 18.9,
    oelPpm: 800,
    gwpAr4: 7,
    gwpAr5: 1,
    notes: "Ultra-low-GWP A2L HFO for medium-pressure chillers and heat pumps; mildly flammable.",
  },
  {
    id: "R-1233zd(E)",
    safetyGroup: "A1",
    rclLbPerKcf: 5.3,
    rclGPerM3: 85,
    lflLbPerKcf: null,
    oelPpm: 800,
    gwpAr4: 1,
    gwpAr5: 1,
    notes: "Ultra-low-GWP non-flammable A1 HFO for low-pressure centrifugal chillers.",
  },
] as const;

const REFRIGERANT_BY_KEY = new Map<string, Ashrae34RefrigerantRecord>(
  ASHRAE34_REFRIGERANT_LIBRARY.map((r) => [r.id.toLowerCase(), r]),
);

export function lookupAshrae34Refrigerant(name: string): Ashrae34RefrigerantRecord | undefined {
  return REFRIGERANT_BY_KEY.get(name.trim().toLowerCase());
}

const trimmedText = (max: number) => z.string().trim().min(1).max(max);
const VOLUME_CONSISTENCY_REL_TOL = 0.01;
const CHARGE_CONSISTENCY_REL_TOL = 0.001;

export const ashrae15RefrigerantRclInputSchema = z
  .object({
    application: z
      .enum(ASHRAE15_APPLICATIONS)
      .default("occupied_space")
      .describe('Calculation mode: "occupied_space" (ASHRAE 15 §7.2/§7.6 VRF/DX charge limit) or "machinery_room" (ASHRAE 15 §8.11.5 emergency exhaust).'),
    space_name: trimmedText(160)
      .optional()
      .describe("Optional occupied room or machinery room name/number for reporting."),
    system_name: trimmedText(160)
      .optional()
      .describe("Optional VRF circuit or chiller mark/tag for reporting."),
    basis: trimmedText(500)
      .optional()
      .describe("Optional project design basis note."),
    refrigerant: trimmedText(40).describe(
      'ASHRAE 34 refrigerant designation (built-in: R-410A, R-134a, R-407C, R-513A, R-514A, R-123, R-32, R-454B, R-1234ze(E), R-1233zd(E); or custom with custom_rcl_lb_per_1000ft3 and safety_group).',
    ),
    custom_rcl_lb_per_1000ft3: z
      .number()
      .finite()
      .positive("custom_rcl_lb_per_1000ft3 must be positive (lb/1000 ft³).")
      .optional()
      .describe("Optional explicit RCL override in lb/1000 ft³ (required for refrigerants outside the built-in ASHRAE 34 library)."),
    safety_group: z
      .enum(ASHRAE34_SAFETY_GROUPS)
      .optional()
      .describe("Optional ASHRAE 34 safety group override (A1, A2L, A2, A3, B1, B2L, B2, B3; required for custom refrigerants)."),
    a2l_mdef_lb: z.number().finite().positive().max(100000)
      .optional().describe("A2L high-probability equipment only. Mdef from adopted ASHRAE 15 Table 7-1 for actual dispersal volume and installation, lb."),
    a2l_lfl_factor: z.number().finite().positive().max(100)
      .optional().describe("Optional adopted Table 7-3 FLFL factor. Otherwise use Addendum h, or Eq. 7-9b for unlisted designations."),
    custom_lfl_lb_per_1000ft3: z
      .number()
      .finite()
      .positive("custom_lfl_lb_per_1000ft3 must be positive (lb/1000 ft³).")
      .optional()
      .describe("Optional explicit Lower Flammability Limit (LFL) in lb/1000 ft³ for custom flammable/A2L refrigerants."),
    occupancy_class: z
      .enum(ASHRAE15_OCCUPANCY_CLASSES)
      .default("commercial")
      .describe('ASHRAE 15 occupancy classification ("commercial", "institutional", "public_assembly", "residential", "industrial"). Institutional applies 50% RCL derating per §7.2.1.'),
    total_charge_lb: z
      .number()
      .finite()
      .positive("total_charge_lb must be positive (lb).")
      .optional()
      .describe("Largest independent refrigerant circuit total charge in lb (factory + field piping charge; required for occupied_space)."),
    largest_system_charge_lb: z
      .number()
      .finite()
      .positive("largest_system_charge_lb must be positive (lb).")
      .optional()
      .describe("Charge G in lb of the single largest independent refrigeration system in the machinery room (ASHRAE 15 §8.11.5)."),
    room_area_sf: z
      .number()
      .finite()
      .positive("room_area_sf must be positive (ft²).")
      .optional()
      .describe("Room floor area in ft² (paired with ceiling_height_ft, or required in machinery_room mode for 0.5 cfm/ft² normal ventilation)."),
    ceiling_height_ft: z
      .number()
      .finite()
      .positive("ceiling_height_ft must be positive (ft).")
      .optional()
      .describe("Room clear ceiling height in ft (paired with room_area_sf)."),
    effective_volume_ft3: z
      .number()
      .finite()
      .positive("effective_volume_ft3 must be positive (ft³).")
      .optional()
      .describe("Explicit room base effective volume in ft³ (alternative to room_area_sf × ceiling_height_ft)."),
    connected_volume_ft3: z
      .number()
      .finite()
      .nonnegative("connected_volume_ft3 must be >= 0 (ft³).")
      .default(0)
      .describe("Volume in ft³ of permanently connected spaces via transfer grilles or door undercuts (ASHRAE 15 §7.3.2)."),
    ducted_plenum_volume_ft3: z
      .number()
      .finite()
      .nonnegative("ducted_plenum_volume_ft3 must be >= 0 (ft³).")
      .default(0)
      .describe("Eligible ducted supply/return plenum dispersal volume in ft³ (ASHRAE 15 §7.3.3)."),
    ducted_system: z
      .boolean()
      .default(false)
      .describe("Whether the direct-expansion/VRF indoor unit is ducted (relevant for ASHRAE 15-2022 §7.6 A2L circulation/mitigation guidance)."),
    occupant_count: z
      .number()
      .int("occupant_count must be a whole number.")
      .nonnegative("occupant_count must be >= 0.")
      .default(0)
      .describe("Optional machinery room occupant count for IMC §1106.4.2 20 cfm/person normal ventilation check."),
    provided_emergency_exhaust_cfm: z
      .number()
      .finite()
      .positive("provided_emergency_exhaust_cfm must be positive (cfm).")
      .optional()
      .describe("Optional scheduled/provided emergency purge exhaust fan airflow in cfm (machinery_room mode)."),
    provided_normal_exhaust_cfm: z
      .number()
      .finite()
      .positive("provided_normal_exhaust_cfm must be positive (cfm).")
      .optional()
      .describe("Optional scheduled/provided continuous normal exhaust airflow in cfm (machinery_room mode)."),
    max_louver_velocity_fpm: z
      .number()
      .finite()
      .positive("max_louver_velocity_fpm must be positive (fpm).")
      .default(DEFAULT_MAX_LOUVER_VELOCITY_FPM)
      .describe("Maximum makeup air intake louver velocity across free area in fpm (default 500 fpm)."),
  })
  .strict()
  .superRefine((input, ctx) => {
    const known = lookupAshrae34Refrigerant(input.refrigerant);
    // A named chemical cannot silently lose its toxicity or flammability controls.
    if (known && input.safety_group !== undefined && input.safety_group !== known.safetyGroup) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["safety_group"],
        message: `${known.id} is Group ${known.safetyGroup}. Supply a distinct designation for a custom refrigerant.`,
      });
    }
    if (input.a2l_lfl_factor !== undefined || input.a2l_mdef_lb !== undefined) {
      if (input.application !== "occupied_space" || (known?.safetyGroup ?? input.safety_group) !== "A2L") {
        ctx.addIssue({ code: "custom", path: ["a2l_mdef_lb"], message: "A2L EDVC inputs require an occupied space and Group A2L refrigerant." });
      }
    }
    if (!known) {
      if (input.custom_rcl_lb_per_1000ft3 === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["custom_rcl_lb_per_1000ft3"],
          message: `Refrigerant "${input.refrigerant}" is not in the built-in ASHRAE 34-2022 library (${ASHRAE34_REFRIGERANT_LIBRARY.map((r) => r.id).join(", ")}). Provide custom_rcl_lb_per_1000ft3 and safety_group.`,
        });
      }
      if (input.safety_group === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["safety_group"],
          message: `Refrigerant "${input.refrigerant}" is not in the built-in ASHRAE 34-2022 library. Provide safety_group (e.g. A1, A2L, B1).`,
        });
      }
    }

    if (
      input.total_charge_lb !== undefined &&
      input.largest_system_charge_lb !== undefined &&
      Math.abs(input.total_charge_lb - input.largest_system_charge_lb) /
        Math.max(input.total_charge_lb, input.largest_system_charge_lb) >
        CHARGE_CONSISTENCY_REL_TOL
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["largest_system_charge_lb"],
        message: `Conflicting charge inputs: total_charge_lb (${input.total_charge_lb} lb) differs from largest_system_charge_lb (${input.largest_system_charge_lb} lb). Provide one or matching values.`,
      });
    }

    const chargeLb =
      input.application === "machinery_room"
        ? (input.largest_system_charge_lb ?? input.total_charge_lb)
        : (input.total_charge_lb ?? input.largest_system_charge_lb);

    if (chargeLb === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [input.application === "machinery_room" ? "largest_system_charge_lb" : "total_charge_lb"],
        message:
          input.application === "machinery_room"
            ? "Machinery room mode requires largest_system_charge_lb (G, lb of the single largest independent circuit)."
            : "Occupied space mode requires total_charge_lb (lb of the largest independent refrigerant circuit).",
      });
    }

    if (input.application === "machinery_room" && input.room_area_sf === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["room_area_sf"],
        message: "Machinery room mode requires room_area_sf (ft²) for the 0.5 cfm/ft² continuous normal ventilation calculation.",
      });
    }

    const hasAreaHeight = input.room_area_sf !== undefined && input.ceiling_height_ft !== undefined;
    const hasExplicitVol = input.effective_volume_ft3 !== undefined;

    if (!hasAreaHeight && !hasExplicitVol) {
      if (input.room_area_sf !== undefined && input.ceiling_height_ft === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ceiling_height_ft"],
          message: "Provide ceiling_height_ft (ft) alongside room_area_sf, or provide effective_volume_ft3 (ft³).",
        });
      } else if (input.ceiling_height_ft !== undefined && input.room_area_sf === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["room_area_sf"],
          message: "Provide room_area_sf (ft²) alongside ceiling_height_ft, or provide effective_volume_ft3 (ft³).",
        });
      } else {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["effective_volume_ft3"],
          message: "Provide either room_area_sf + ceiling_height_ft or effective_volume_ft3 (ft³).",
        });
      }
    } else if (
      input.room_area_sf !== undefined &&
      input.ceiling_height_ft !== undefined &&
      input.effective_volume_ft3 !== undefined
    ) {
      const fromDims = input.room_area_sf * input.ceiling_height_ft;
      const relErr =
        Math.abs(fromDims - input.effective_volume_ft3) /
        Math.max(fromDims, input.effective_volume_ft3);
      if (relErr > VOLUME_CONSISTENCY_REL_TOL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["effective_volume_ft3"],
          message: `effective_volume_ft3 (${input.effective_volume_ft3} ft³) conflicts with room_area_sf × ceiling_height_ft (${fromDims.toFixed(1)} ft³). Provide one or matching values.`,
        });
      }
    }
  });

export type Ashrae15RefrigerantRclInput = z.input<typeof ashrae15RefrigerantRclInputSchema>;
export type ParsedAshrae15RefrigerantRclInput = z.output<typeof ashrae15RefrigerantRclInputSchema>;

export interface A2lMitigationAdvisory {
  readonly applicable: boolean;
  readonly edvcLb: number | null;
  readonly mdefLb: number | null;
  readonly lflFactor: number | null;
  readonly thresholdChargeLb: number;
  readonly exceedsThreshold: boolean;
  readonly exceedsEdvc: boolean | null;
  readonly mitigationRequired: boolean | null;
  readonly lflLbPerKcf: number | null;
  readonly quarterLflLbPerKcf: number | null;
  readonly ductedSystem: boolean;
  readonly requirements: readonly string[];
}

export interface MachineryRoomVentilationResult {
  readonly largestSystemChargeLb: number;
  readonly roomAreaSf: number;
  readonly occupantCount: number;
  readonly emergencyExhaustCfm: number;
  readonly normalExhaustByAreaCfm: number;
  readonly normalExhaustByOccupantsCfm: number;
  readonly normalExhaustCfm: number;
  readonly emergencyAch: number;
  readonly ach30EquivalentCfm: number;
  readonly maxLouverVelocityFpm: number;
  readonly makeupLouverFreeAreaSf: number;
  readonly providedEmergencyExhaustCfm: number | null;
  readonly providedNormalExhaustCfm: number | null;
  readonly emergencyExhaustMarginCfm: number | null;
  readonly normalExhaustMarginCfm: number | null;
  readonly emergencyExhaustCompliant: boolean | null;
  readonly normalExhaustCompliant: boolean | null;
  readonly detectorRequirement: string;
  readonly alarmSetpointNote: string;
  readonly electricalClassificationNote: string;
}

export interface Ashrae15RefrigerantRclResult {
  readonly application: Ashrae15Application;
  readonly status: "pass" | "fail" | "review" | "not_checked";
  readonly spaceName: string | null;
  readonly systemName: string | null;
  readonly basis: string | null;
  readonly refrigerant: {
    readonly id: string;
    readonly fromLibrary: boolean;
    readonly safetyGroup: Ashrae34SafetyGroup;
    readonly rclBaseLbPerKcf: number;
    readonly rclBaseGPerM3: number;
    readonly lflLbPerKcf: number | null;
    readonly oelPpm: number | null;
    readonly gwpAr4: number | null;
    readonly gwpAr5: number | null;
    readonly notes: string;
  };
  readonly occupancy: {
    readonly occupancyClass: Ashrae15OccupancyClass;
    readonly occupancyFactor: number;
    readonly effectiveRclLbPerKcf: number;
    readonly effectiveRclGPerM3: number;
  };
  readonly volume: {
    readonly roomAreaSf: number | null;
    readonly ceilingHeightFt: number | null;
    readonly baseVolumeFt3: number;
    readonly connectedVolumeFt3: number;
    readonly ductedPlenumVolumeFt3: number;
    readonly effectiveVolumeFt3: number;
  };
  readonly chargeCheck: {
    readonly totalChargeLb: number;
    readonly maxAllowableChargeLb: number;
    readonly actualConcentrationLbPerKcf: number;
    readonly actualConcentrationGPerM3: number;
    readonly rclUtilization: number;
    readonly rclUtilizationPct: number;
    readonly minRequiredVolumeFt3: number;
    readonly chargeMarginLb: number;
    readonly withinRcl: boolean;
  };
  readonly a2lMitigation: A2lMitigationAdvisory | null;
  readonly machineryRoom: MachineryRoomVentilationResult | null;
  readonly safetyNotes: readonly string[];
  readonly assumptions: readonly string[];
}

const CITE_ASHRAE34 = [
  methodCite(
    "ASHRAE Standard 34-2022, Tables 4-1 & 4-2",
    "Designation and Safety Classification of Refrigerants (Safety Group, RCL, LFL, OEL)",
  ),
];
const CITE_ASHRAE15_OCCUPIED = [
  methodCite(
    "ASHRAE Standard 15-2022, §7.2 & §7.3",
    "Safety Standard for Refrigeration Systems — Refrigerant Concentration Limit, Institutional Occupancy 50% Factor (§7.2.1), and Effective Dispersal Volume (§7.3)",
  ),
];
const CITE_ASHRAE15_A2L = [
  methodCite(
    "ASHRAE Standard 15-2022, §7.6",
    "Group A2L Refrigerant Applications for Human Comfort — Effective Dispersal Volume Charge (EDVC), Leak Detection, Circulation/Mitigation Airflow, and Safety Shutoff Valves",
  ),
];
const CITE_ASHRAE15_MACHINERY = [
  methodCite(
    "ASHRAE Standard 15-2022, §8.11.2, §8.11.4, §8.11.5 & §8.11.6; IMC 2021 §1106.4",
    "Machinery Room Refrigerant Detection, Makeup Air, Emergency Mechanical Ventilation (Q = 100 × G^0.5), Continuous Normal Ventilation (0.5 cfm/ft² or 20 cfm/person), and Electrical Classification",
  ),
];

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isFlammableGroup(group: Ashrae34SafetyGroup): boolean {
  return group === "A2L" || group === "A2" || group === "A3" || group === "B2L" || group === "B2" || group === "B3";
}

function isToxicGroup(group: Ashrae34SafetyGroup): boolean {
  return group.startsWith("B");
}

/**
 * Pure deterministic solver shared by `CALC_POINT` and `CALC_SHEET_POINT`.
 */
// ASHRAE 15-2022 Addendum h, Table 7-3. Do not substitute RCL for Mdef.
// For unlisted designations use the LFL ratio in Eq. 7-9b in consistent units.
const A2L_LFL_FACTORS = new Map<string, number>([
  ["R-32", 1], ["R-452B", 1.02], ["R-454A", 0.92], ["R-454B", 0.97], ["R-454C", 0.95], ["R-457A", 0.71],
]);

function a2lLflFactor(id: string, lflLbPerKcf: number | null): number | null {
  const tabulated = A2L_LFL_FACTORS.get(id.toUpperCase());
  if (tabulated !== undefined) return tabulated;
  const reference = lookupAshrae34Refrigerant("R-32")?.lflLbPerKcf;
  return lflLbPerKcf && reference ? (lflLbPerKcf / reference) ** 1.25 : null;
}

export function solveAshrae15RefrigerantRcl(
  input: ParsedAshrae15RefrigerantRclInput,
): CalcOutput<Ashrae15RefrigerantRclResult> {
  input = ashrae15RefrigerantRclInputSchema.parse(input);
  const libraryEntry = lookupAshrae34Refrigerant(input.refrigerant);
  const hasOverride = input.custom_rcl_lb_per_1000ft3 !== undefined || input.custom_lfl_lb_per_1000ft3 !== undefined;
  const canonicalId = libraryEntry ? libraryEntry.id : input.refrigerant.trim();
  const safetyGroup: Ashrae34SafetyGroup = input.safety_group ?? libraryEntry?.safetyGroup ?? "A1";
  const rclBaseLbPerKcf = input.custom_rcl_lb_per_1000ft3 ?? libraryEntry?.rclLbPerKcf ?? 0;
  const rclBaseGPerM3 = roundTo(
    input.custom_rcl_lb_per_1000ft3 !== undefined
      ? input.custom_rcl_lb_per_1000ft3 * LB_PER_KCF_TO_G_PER_M3
      : (libraryEntry?.rclGPerM3 ?? rclBaseLbPerKcf * LB_PER_KCF_TO_G_PER_M3),
    1,
  );
  const lflLbPerKcf = input.custom_lfl_lb_per_1000ft3 ?? libraryEntry?.lflLbPerKcf ?? null;
  const oelPpm = libraryEntry?.oelPpm ?? null;
  const gwpAr4 = libraryEntry?.gwpAr4 ?? null;
  const gwpAr5 = libraryEntry?.gwpAr5 ?? null;

  const occupancyFactor =
    input.application === "occupied_space" && input.occupancy_class === "institutional"
      ? INSTITUTIONAL_OCCUPANCY_FACTOR
      : 1.0;

  // Keep the full precision through the limit comparison, including small custom limits.
  const effectiveRclLbPerKcf = rclBaseLbPerKcf * occupancyFactor;
  const effectiveRclGPerM3 = roundTo(effectiveRclLbPerKcf * LB_PER_KCF_TO_G_PER_M3, 2);

  const baseVolumeFt3 =
    input.effective_volume_ft3 ??
    (input.room_area_sf ?? 0) * (input.ceiling_height_ft ?? 0);
  const connectedVolumeFt3 = input.connected_volume_ft3 ?? 0;
  const ductedPlenumVolumeFt3 = input.ducted_plenum_volume_ft3 ?? 0;
  const effectiveVolumeFt3 = baseVolumeFt3 + connectedVolumeFt3 + ductedPlenumVolumeFt3;

  const totalChargeLb =
    input.application === "machinery_room"
      ? (input.largest_system_charge_lb ?? input.total_charge_lb ?? 0)
      : (input.total_charge_lb ?? input.largest_system_charge_lb ?? 0);

  const maxAllowableChargeLb = (effectiveRclLbPerKcf * effectiveVolumeFt3) / 1000;
  if (!(maxAllowableChargeLb > 0 && Number.isFinite(maxAllowableChargeLb) && Number.isFinite(totalChargeLb / maxAllowableChargeLb))) {
    throw new RangeError("Refrigerant concentration calculation outside numeric range.");
  }
  const actualConcentrationLbPerKcf = roundTo(totalChargeLb / (effectiveVolumeFt3 / 1000), 4);
  const actualConcentrationGPerM3 = roundTo(actualConcentrationLbPerKcf * LB_PER_KCF_TO_G_PER_M3, 2);
  const rclUtilization = roundTo(totalChargeLb / maxAllowableChargeLb, 4);
  const rclUtilizationPct = roundTo(rclUtilization * 100, 2);
  const minRequiredVolumeFt3 = (totalChargeLb * 1000) / effectiveRclLbPerKcf;
  const chargeMarginLb = roundTo(maxAllowableChargeLb - totalChargeLb, 4);
  const withinRcl = totalChargeLb <= maxAllowableChargeLb;

  const issues: CalcIssue[] = [];
  const safetyNotes: string[] = [];

  // A2L Mitigation Advisory (ASHRAE 15-2022 §7.6)
  let a2lMitigation: A2lMitigationAdvisory | null = null;
  if (safetyGroup === "A2L" && input.application === "occupied_space") {
    const mdefLb = input.a2l_mdef_lb ?? null;
    const lflFactor = input.a2l_lfl_factor ?? a2lLflFactor(canonicalId, lflLbPerKcf);
    const edvcLb = mdefLb !== null && lflFactor !== null ? mdefLb * lflFactor * occupancyFactor : null;
    const exceedsThreshold = totalChargeLb > A2L_THRESHOLD_CHARGE_LB;
    const exceedsEdvc = edvcLb !== null ? totalChargeLb > edvcLb : null;
    const mitigationRequired = exceedsEdvc ? true : null;
    const quarterLflLbPerKcf = lflLbPerKcf !== null ? 0.25 * lflLbPerKcf : null;
    const requirements: string[] = [
      "Confirm the applicable ASHRAE 15 §7.6 equipment path and listing. Verify Mdef against the actual installation and dispersal volume.",
      "Check listed detection, ignition-source controls and releasable charge. Meeting an EDVC does not waive equipment listing provisions.",
    ];
    if (edvcLb === null) {
      requirements.push("EDVC not checked. Provide the adopted table charge Mdef and a tabulated FLFL factor or LFL. RCL times volume is a separate concentration check.");
    } else if (exceedsEdvc) {
      requirements.push(
        `Charge exceeds EDVC (${edvcLb} lb). Reduce circuit charge or verify a listed mitigation path before accepting the system.`,
        input.ducted_system ? "Check ducted circulation, isolation controls and dispersal to each connected zone."
          : "Verify eligible permanent transfer openings and mitigation airflow for the affected room.",
      );
    }

    a2lMitigation = {
      applicable: true,
      mdefLb,
      lflFactor,
      edvcLb,
      thresholdChargeLb: A2L_THRESHOLD_CHARGE_LB,
      exceedsThreshold,
      exceedsEdvc,
      mitigationRequired,
      lflLbPerKcf,
      quarterLflLbPerKcf,
      ductedSystem: input.ducted_system,
      requirements,
    };
  }

  let machineryRoom: MachineryRoomVentilationResult | null = null;
  let status: Ashrae15RefrigerantRclResult["status"];

  if (input.application === "occupied_space") {
    // A successful concentration comparison cannot clear separate listing,
    // toxicity or ignition-source questions. Preserve the numeric comparison below.
    status = a2lMitigation
      ? (a2lMitigation.exceedsEdvc ? "fail" : "review")
      : !withinRcl ? "fail" : safetyGroup !== "A1" || hasOverride ? "review" : "pass";

    if (a2lMitigation) {
      issues.push({
        severity: a2lMitigation.exceedsEdvc ? "warning" : "info",
        message: a2lMitigation.edvcLb === null
          ? "EDVC not checked. Verify Section 7.6 applicability and supply Mdef and FLFL."
          : `A2L EDVC = ${a2lMitigation.edvcLb} lb. ${a2lMitigation.exceedsEdvc ? "Charge exceeds EDVC. Review listed mitigation." : "Verify the equipment listing."} RCL is shown separately.`,
        cite: CITE_ASHRAE15_A2L,
      });
      safetyNotes.push(...a2lMitigation.requirements);
    } else if (!withinRcl) {
      issues.push({
        severity: "error",
        message: `Refrigerant concentration limit exceeded (ASHRAE 15-2022 §7.2): ${canonicalId} (${safetyGroup}) charge ${totalChargeLb} lb in ${effectiveVolumeFt3.toFixed(0)} ft³ yields ${actualConcentrationLbPerKcf.toFixed(2)} lb/1000 ft³ vs effective RCL ${effectiveRclLbPerKcf.toFixed(2)} lb/1000 ft³ (M_max = ${maxAllowableChargeLb.toFixed(2)} lb, utilization ${(rclUtilization * 100).toFixed(1)}%). Increase dispersal volume to >= ${Math.ceil(minRequiredVolumeFt3)} ft³, reduce circuit charge, or apply ASHRAE 15 mitigation.`,
        cite: CITE_ASHRAE15_OCCUPIED,
      });
    } else if (rclUtilization >= 0.85) {
      issues.push({
        severity: "info",
        message: `RCL utilization is ${(rclUtilization * 100).toFixed(1)}% (${totalChargeLb} lb of ${maxAllowableChargeLb.toFixed(2)} lb max allowable charge); verify final field piping trim charge does not exceed M_max.`,
        cite: CITE_ASHRAE15_OCCUPIED,
      });
    }

    if (isToxicGroup(safetyGroup) || safetyGroup === "A2" || safetyGroup === "A3") {
      const msg = `Safety Group ${safetyGroup} refrigerant (${canonicalId}) in a direct-expansion occupied space is generally prohibited or strictly restricted by ASHRAE 15-2022 §7.4–§7.5; use an indirect system with a complying machinery room.`;
      issues.push({ severity: "warning", message: msg, cite: CITE_ASHRAE15_OCCUPIED });
      safetyNotes.push(msg);
    }

    if (input.occupancy_class === "institutional") {
      safetyNotes.push(
        `Institutional occupancy (ASHRAE 15-2022 §7.2.1): allowable RCL derated by 50% from ${rclBaseLbPerKcf} to ${effectiveRclLbPerKcf} lb/1000 ft³.`,
      );
    }
  } else {
    // Mode B — Chiller Machinery Room Emergency Exhaust & Relief Sizing (ASHRAE 15 §8.11.5)
    const roomAreaSf = input.room_area_sf ?? 0;
    const occupantCount = input.occupant_count ?? 0;
    const maxLouverVelocityFpm = input.max_louver_velocity_fpm ?? DEFAULT_MAX_LOUVER_VELOCITY_FPM;

    const emergencyExhaustCfm = 100 * Math.sqrt(totalChargeLb);
    const normalExhaustByAreaCfm = MACHINERY_NORMAL_VENT_CFM_PER_SF * roomAreaSf;
    const normalExhaustByOccupantsCfm = MACHINERY_NORMAL_VENT_CFM_PER_PERSON * occupantCount;
    const normalExhaustCfm = Math.max(normalExhaustByAreaCfm, normalExhaustByOccupantsCfm);
    const emergencyAch = roundTo((emergencyExhaustCfm * 60) / effectiveVolumeFt3, 3);
    const ach30EquivalentCfm = roundTo((MACHINERY_ADVISORY_ACH * effectiveVolumeFt3) / 60, 1);
    // One common makeup inlet must handle whichever mode requires more air.
    const makeupLouverFreeAreaSf = Math.max(emergencyExhaustCfm, normalExhaustCfm) / maxLouverVelocityFpm;

    const providedEmergency = input.provided_emergency_exhaust_cfm ?? null;
    const providedNormal = input.provided_normal_exhaust_cfm ?? null;
    const emergencyMargin =
      providedEmergency !== null ? roundTo(providedEmergency - emergencyExhaustCfm, 2) : null;
    const normalMargin =
      providedNormal !== null ? roundTo(providedNormal - normalExhaustCfm, 2) : null;
    const emergencyCompliant =
      providedEmergency !== null ? providedEmergency >= emergencyExhaustCfm : null;
    const normalCompliant =
      providedNormal !== null ? providedNormal >= normalExhaustCfm : null;

    const failedEmergency = emergencyCompliant === false;
    const failedNormal = normalCompliant === false;
    status = failedEmergency || failedNormal ? "fail"
      : emergencyCompliant === null || normalCompliant === null ? "not_checked" : "pass";

    let detectorRequirement: string;
    let alarmSetpointNote: string;
    let electricalClassificationNote: string;

    if (isToxicGroup(safetyGroup)) {
      detectorRequirement =
        `Refrigerant-specific leak detector REQUIRED for Group ${safetyGroup} (${canonicalId}) per ASHRAE 15-2022 §8.11.2.1 (oxygen deprivation sensor alone is NOT permitted for toxic Group B refrigerants). Provide visual and audible alarms inside and outside each machinery room entrance and manual emergency exhaust switch outside main door.`;
      alarmSetpointNote =
        oelPpm !== null
          ? `Alarm & emergency purge activation setpoint <= OEL / TLV-TWA (${oelPpm} ppm for ${canonicalId})${lflLbPerKcf !== null ? " and <= 25% LFL" : ""}.`
          : `Alarm & emergency purge activation setpoint <= published OEL / TLV-TWA for ${canonicalId}.`;
      electricalClassificationNote = isFlammableGroup(safetyGroup)
        ? `Group ${safetyGroup} flammable & toxic refrigerant: comply with NEC Class I, Division 2 hazardous location wiring per ASHRAE 15-2022 §8.11.6 / §8.12, tight-fitting self-closing fire-rated doors, and relief piping discharge to outdoors.`
        : `Group ${safetyGroup} non-flammable higher-toxicity refrigerant: Class I, Division 2 electrical classification is not required, but tight-fitting self-closing fire-rated doors, dedicated emergency exhaust discharge >= 15 ft above grade / 20 ft from intakes, and relief vent piping to outdoors per ASHRAE 15 §9.7 are mandatory.`;
    } else if (safetyGroup === "A2L") {
      const quarterLfl = lflLbPerKcf !== null ? roundTo(0.25 * lflLbPerKcf, 3) : null;
      detectorRequirement =
        `Listed A2L refrigerant leak detector REQUIRED for Group A2L (${canonicalId}) per ASHRAE 15-2022 §8.11.2.1 & §8.12 (oxygen deprivation sensor alone is NOT acceptable). Provide visual/audible alarms inside and outside each entrance and remote manual emergency exhaust switch.`;
      alarmSetpointNote =
        quarterLfl !== null
          ? `Alarm & emergency purge activation setpoint <= 25% LFL (${quarterLfl} lb/1000 ft³ for ${canonicalId}; LFL = ${lflLbPerKcf} lb/1000 ft³).`
          : `Alarm & emergency purge activation setpoint <= 25% LFL for ${canonicalId}.`;
      electricalClassificationNote =
        `Group A2L machinery room (ASHRAE 15-2022 §8.11.6 / §8.12): Class I, Division 2 (NEC Art. 500) electrical classification applies unless continuous ventilation or detector-actuated emergency mechanical ventilation and automatic de-energization of non-classified electrical equipment at <= 25% LFL are provided.`;
    } else if (isFlammableGroup(safetyGroup)) {
      detectorRequirement =
        `Flammable refrigerant leak detector REQUIRED for Group ${safetyGroup} (${canonicalId}) per ASHRAE 15-2022 §8.11.2.1 & §8.12, interlocked with emergency purge exhaust, alarms inside/outside entrances, and automatic power shunt-trip.`;
      alarmSetpointNote = `Alarm & emergency purge activation setpoint <= 25% LFL for ${canonicalId}.`;
      electricalClassificationNote = `Group ${safetyGroup} machinery room: NEC Class I, Division 2 hazardous location electrical wiring and explosion-proof exhaust fan construction are MANDATORY per ASHRAE 15-2022 §8.11.6 & §8.12.`;
    } else {
      // Group A1
      detectorRequirement =
        `Specify a refrigerant-specific detector for Group A1 (${canonicalId}), with emergency exhaust, alarms and manual controls. Confirm any alternative monitoring against the adopted code.`;
      alarmSetpointNote = oelPpm !== null
        ? `Check detector alarm and purge setpoints against the OEL (${oelPpm} ppm) and applicable listing. The room RCL is not an alarm setpoint.`
        : "Verify the refrigerant OEL, detector listing and alarm and purge setpoints.";
      electricalClassificationNote = "Review equipment classification, dedicated emergency exhaust discharge and outdoor relief piping under ASHRAE 15 and the adopted electrical code.";
    }

    machineryRoom = {
      largestSystemChargeLb: totalChargeLb,
      roomAreaSf,
      occupantCount,
      emergencyExhaustCfm,
      normalExhaustByAreaCfm,
      normalExhaustByOccupantsCfm,
      normalExhaustCfm,
      emergencyAch,
      ach30EquivalentCfm,
      maxLouverVelocityFpm,
      makeupLouverFreeAreaSf,
      providedEmergencyExhaustCfm: providedEmergency,
      providedNormalExhaustCfm: providedNormal,
      emergencyExhaustMarginCfm: emergencyMargin,
      normalExhaustMarginCfm: normalMargin,
      emergencyExhaustCompliant: emergencyCompliant,
      normalExhaustCompliant: normalCompliant,
      detectorRequirement,
      alarmSetpointNote,
      electricalClassificationNote,
    };

    if (failedEmergency && emergencyMargin !== null) {
      issues.push({
        severity: "error",
        message: `Provided machinery room emergency exhaust (${providedEmergency} cfm) is below ASHRAE 15-2022 §8.11.5 requirement (${emergencyExhaustCfm} cfm = 100 × sqrt(${totalChargeLb} lb)); shortfall = ${Math.abs(emergencyMargin).toFixed(1)} cfm.`,
        cite: CITE_ASHRAE15_MACHINERY,
      });
    }
    if (failedNormal && normalMargin !== null) {
      issues.push({
        severity: "error",
        message: `Provided machinery room continuous normal exhaust (${providedNormal} cfm) is below ASHRAE 15-2022 §8.11.5 / IMC §1106.4.2 requirement (${normalExhaustCfm} cfm); shortfall = ${Math.abs(normalMargin).toFixed(1)} cfm.`,
        cite: CITE_ASHRAE15_MACHINERY,
      });
    }
    if (providedEmergency === null) {
      issues.push({
        severity: "info",
        message: `Sizing mode: provided_emergency_exhaust_cfm not entered. Select emergency purge fan >= ${emergencyExhaustCfm} cfm and makeup air louver free area >= ${Math.ceil(makeupLouverFreeAreaSf * 100) / 100} ft² (at ${maxLouverVelocityFpm} fpm).`,
        cite: CITE_ASHRAE15_MACHINERY,
      });
    }
    if (emergencyAch > MACHINERY_ADVISORY_ACH) {
      issues.push({
        severity: "info",
        message: `Computed emergency purge rate (${emergencyAch.toFixed(1)} ACH) exceeds ${MACHINERY_ADVISORY_ACH} ACH (${ach30EquivalentCfm} cfm for ${effectiveVolumeFt3.toFixed(0)} ft³); confirm AHJ interpretation of ASHRAE 15-2022 §8.11.5 / IMC §1106.4.2 30 ACH cap and makeup air damper sizing.`,
        cite: CITE_ASHRAE15_MACHINERY,
      });
    }
    if (isToxicGroup(safetyGroup) || isFlammableGroup(safetyGroup)) {
      issues.push({
        severity: "warning",
        message: `Machinery room uses Group ${safetyGroup} refrigerant (${canonicalId}): ${alarmSetpointNote} ${electricalClassificationNote}`,
        cite: CITE_ASHRAE15_MACHINERY,
      });
    }

    safetyNotes.push(detectorRequirement, alarmSetpointNote, electricalClassificationNote);
  }

  const assumptions: string[] = [
    libraryEntry && !hasOverride
      ? `Refrigerant properties from ASHRAE Standard 34-2022 (${canonicalId}: Group ${safetyGroup}, base RCL = ${rclBaseLbPerKcf} lb/1000 ft³ / ${rclBaseGPerM3} g/m³${lflLbPerKcf !== null ? `, LFL = ${lflLbPerKcf} lb/1000 ft³` : ""}${gwpAr4 !== null ? `, GWP AR4 = ${gwpAr4} / AR5 = ${gwpAr5}` : ""}).`
      : `Custom refrigerant properties supplied by caller (${canonicalId}: Group ${safetyGroup}, base RCL = ${rclBaseLbPerKcf} lb/1000 ft³).`,
    "Assumes complete instantaneous release of the single largest independent refrigerant circuit charge (factory + field piping) into the effective dispersal volume.",
    input.application === "occupied_space"
      ? `Occupied-space check per ASHRAE 15-2022 §7.2–§7.3 (occupancy class: ${input.occupancy_class}, factor F_occ = ${occupancyFactor}). Verify connected spaces and ducted plenums meet ASHRAE 15 §7.3 permanent-opening / minimum-airflow eligibility criteria.`
      : `Machinery-room ventilation per ASHRAE 15-2022 §8.11.5 (Q_emerg = 100 × G^0.5, normal >= max(0.5 cfm/ft², 20 cfm/person), makeup louver free area at <= ${input.max_louver_velocity_fpm} fpm). Verify relief vent line sizing per ASHRAE 15 §9.7 and AHJ local amendments.`,
  ];

  const steps: CalcStep[] = [
    {
      label: "ASHRAE 34-2022 refrigerant classification and RCL",
      detail: `${canonicalId}: Safety Group ${safetyGroup}, base RCL = ${rclBaseLbPerKcf} lb/1000 ft³ (${rclBaseGPerM3} g/m³)${lflLbPerKcf !== null ? `, LFL = ${lflLbPerKcf} lb/1000 ft³` : ""}; occupancy factor F_occ = ${occupancyFactor} -> RCL_eff = ${effectiveRclLbPerKcf} lb/1000 ft³ (${effectiveRclGPerM3} g/m³).`,
      cite: CITE_ASHRAE34,
    },
    {
      label: "Effective dispersal volume (ASHRAE 15 §7.3)",
      detail: `V_base = ${baseVolumeFt3.toFixed(1)} ft³${connectedVolumeFt3 > 0 ? ` + V_conn = ${connectedVolumeFt3.toFixed(1)} ft³` : ""}${ductedPlenumVolumeFt3 > 0 ? ` + V_plenum = ${ductedPlenumVolumeFt3.toFixed(1)} ft³` : ""} -> V_eff = ${effectiveVolumeFt3.toFixed(1)} ft³.`,
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      label: "Refrigerant concentration and allowable charge check (ASHRAE 15 §7.2)",
      detail: `M_max = ${effectiveRclLbPerKcf} × (${effectiveVolumeFt3.toFixed(1)} / 1000) = ${maxAllowableChargeLb.toFixed(2)} lb; actual C = ${totalChargeLb} / (${effectiveVolumeFt3.toFixed(1)} / 1000) = ${actualConcentrationLbPerKcf.toFixed(2)} lb/1000 ft³; utilization = ${(rclUtilization * 100).toFixed(1)}%; V_min = ${minRequiredVolumeFt3.toFixed(1)} ft³.`,
      cite: CITE_ASHRAE15_OCCUPIED,
    },
  ];

  if (a2lMitigation) {
    steps.push({
      label: "A2L EDVC and mitigation check (ASHRAE 15-2022 §7.6)",
      detail: a2lMitigation.edvcLb === null
        ? "EDVC not checked. Obtain Mdef for the actual installation and verify FLFL."
        : `EDVC = Mdef × FLFL × Focc = ${a2lMitigation.mdefLb} × ${a2lMitigation.lflFactor} × ${occupancyFactor} = ${a2lMitigation.edvcLb} lb (ASHRAE 15-2022 Addenda h and l). Charge = ${totalChargeLb} lb.`,
      cite: CITE_ASHRAE15_A2L,
    });
  }

  if (machineryRoom) {
    steps.push({
      label: "Machinery room emergency & normal exhaust sizing (ASHRAE 15 §8.11.5)",
      detail: `Q_emerg = 100 × sqrt(${totalChargeLb}) = ${machineryRoom.emergencyExhaustCfm.toFixed(1)} cfm (${machineryRoom.emergencyAch.toFixed(2)} ACH); Q_normal = max(0.5 × ${machineryRoom.roomAreaSf}, 20 × ${machineryRoom.occupantCount}) = ${machineryRoom.normalExhaustCfm.toFixed(1)} cfm; makeup louver free area = ${machineryRoom.makeupLouverFreeAreaSf.toFixed(2)} ft² at ${machineryRoom.maxLouverVelocityFpm} fpm.`,
      cite: CITE_ASHRAE15_MACHINERY,
    });
  }

  // Strictly alphabetical-only snake_case keys (no digits) for clean, secret-scanner-safe CalcValues.
  const values: CalcValue[] = [
    {
      key: "status",
      label: input.application === "occupied_space" ? "Charge and safety review" : "Provided exhaust comparison",
      value: status,
      unit: null,
      cite: input.application === "machinery_room" ? CITE_ASHRAE15_MACHINERY : CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "application",
      label: "Application mode",
      value: input.application,
      unit: null,
      cite: input.application === "machinery_room" ? CITE_ASHRAE15_MACHINERY : CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "refrigerant",
      label: "Refrigerant designation",
      value: canonicalId,
      unit: null,
      cite: CITE_ASHRAE34,
    },
    {
      key: "safety_group",
      label: "ASHRAE 34 safety group",
      value: safetyGroup,
      unit: null,
      cite: CITE_ASHRAE34,
    },
    {
      key: "rcl_base_lb_per_kcf",
      label: "Base ASHRAE 34 RCL (lb/1000 ft³)",
      value: rclBaseLbPerKcf,
      unit: null,
      cite: CITE_ASHRAE34,
    },
    {
      key: "occupancy_factor",
      label: "Occupancy derating factor",
      value: occupancyFactor,
      unit: "1",
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "rcl_limit_lb_per_kcf",
      label: "Effective allowable RCL (lb/1000 ft³)",
      value: effectiveRclLbPerKcf,
      unit: null,
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "rcl_limit_g_per_cu_m",
      label: "Effective allowable RCL (g/m³)",
      value: effectiveRclGPerM3,
      unit: null,
      cite: CITE_ASHRAE34,
    },
    {
      key: "lfl_lb_per_kcf",
      label: "Lower flammability limit LFL (lb/1000 ft³)",
      value: lflLbPerKcf,
      unit: null,
      cite: CITE_ASHRAE34,
    },
    {
      key: "effective_volume_cf",
      label: "Effective dispersal volume",
      value: effectiveVolumeFt3,
      unit: "ft3",
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "total_charge_lb",
      label: "Largest independent circuit charge",
      value: totalChargeLb,
      unit: "lb",
      cite: input.application === "machinery_room" ? CITE_ASHRAE15_MACHINERY : CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "max_charge_lb",
      label: "Maximum allowable charge (M_max)",
      value: maxAllowableChargeLb,
      unit: "lb",
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "actual_conc_lb_per_kcf",
      label: "Actual leaked concentration (lb/1000 ft³)",
      value: actualConcentrationLbPerKcf,
      unit: null,
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "rcl_utilization",
      label: "RCL utilization ratio (charge / M_max)",
      value: rclUtilization,
      unit: "ratio",
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "min_volume_cf",
      label: "Minimum required dispersal volume",
      value: minRequiredVolumeFt3,
      unit: "ft3",
      cite: CITE_ASHRAE15_OCCUPIED,
    },
    {
      key: "edvc_lb",
      label: "A2L Effective Dispersal Volume Charge (EDVC)",
      value: a2lMitigation ? a2lMitigation.edvcLb : null,
      unit: a2lMitigation?.edvcLb != null ? "lb" : null,
      cite: CITE_ASHRAE15_A2L,
    },
    {
      key: "mitigation_required",
      label: "A2L charge exceeds EDVC and requires corrective review",
      value: a2lMitigation ? a2lMitigation.mitigationRequired : false,
      unit: null,
      cite: CITE_ASHRAE15_A2L,
    },
    {
      key: "emergency_exhaust_cfm",
      label: "Machinery room emergency purge exhaust (100 * sqrt(G))",
      value: machineryRoom ? machineryRoom.emergencyExhaustCfm : null,
      unit: machineryRoom ? "cfm" : null,
      cite: CITE_ASHRAE15_MACHINERY,
    },
    {
      key: "normal_exhaust_cfm",
      label: "Machinery room continuous normal ventilation",
      value: machineryRoom ? machineryRoom.normalExhaustCfm : null,
      unit: machineryRoom ? "cfm" : null,
      cite: CITE_ASHRAE15_MACHINERY,
    },
    {
      key: "emergency_ach",
      label: "Machinery room emergency air changes per hour",
      value: machineryRoom ? machineryRoom.emergencyAch : null,
      unit: machineryRoom ? "ACH" : null,
      cite: CITE_ASHRAE15_MACHINERY,
    },
    {
      key: "makeup_louver_free_area_sf",
      label: "Required makeup air louver free area",
      value: machineryRoom ? machineryRoom.makeupLouverFreeAreaSf : null,
      unit: machineryRoom ? "ft2" : null,
      cite: CITE_ASHRAE15_MACHINERY,
    },
    {
      key: "emergency_exhaust_margin_cfm",
      label: "Emergency exhaust margin (provided - required)",
      value: machineryRoom ? machineryRoom.emergencyExhaustMarginCfm : null,
      unit: machineryRoom && machineryRoom.emergencyExhaustMarginCfm !== null ? "cfm" : null,
      cite: CITE_ASHRAE15_MACHINERY,
    },
    {
      key: "normal_exhaust_margin_cfm",
      label: "Normal exhaust margin (provided - required)",
      value: machineryRoom ? machineryRoom.normalExhaustMarginCfm : null,
      unit: machineryRoom && machineryRoom.normalExhaustMarginCfm !== null ? "cfm" : null,
      cite: CITE_ASHRAE15_MACHINERY,
    },
  ];

  const detail: Ashrae15RefrigerantRclResult = {
    application: input.application,
    status,
    spaceName: input.space_name ?? null,
    systemName: input.system_name ?? null,
    basis: input.basis ?? null,
    refrigerant: {
      id: canonicalId,
      fromLibrary: libraryEntry !== undefined && !hasOverride,
      safetyGroup,
      rclBaseLbPerKcf,
      rclBaseGPerM3,
      lflLbPerKcf,
      oelPpm,
      gwpAr4,
      gwpAr5,
      notes:
        libraryEntry?.notes ??
        `Custom refrigerant ${canonicalId} (Group ${safetyGroup}, RCL = ${rclBaseLbPerKcf} lb/1000 ft³).`,
    },
    occupancy: {
      occupancyClass: input.occupancy_class,
      occupancyFactor,
      effectiveRclLbPerKcf,
      effectiveRclGPerM3,
    },
    volume: {
      roomAreaSf: input.room_area_sf ?? null,
      ceilingHeightFt: input.ceiling_height_ft ?? null,
      baseVolumeFt3,
      connectedVolumeFt3,
      ductedPlenumVolumeFt3,
      effectiveVolumeFt3,
    },
    chargeCheck: {
      totalChargeLb,
      maxAllowableChargeLb,
      actualConcentrationLbPerKcf,
      actualConcentrationGPerM3,
      rclUtilization,
      rclUtilizationPct,
      minRequiredVolumeFt3,
      chargeMarginLb,
      withinRcl,
    },
    a2lMitigation,
    machineryRoom,
    safetyNotes,
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const ashrae15RefrigerantRclCalc = defineCalc({
  id: ASHRAE15_REFRIGERANT_RCL_CALC_ID,
  version: ASHRAE15_REFRIGERANT_RCL_VERSION,
  domain: "mechanical",
  title: "ASHRAE 15 / 34 refrigerant concentration limit (RCL / EDVC) & machinery room emergency exhaust",
  summary:
    "ASHRAE Standard 15-2022 & ASHRAE Standard 34-2022 refrigerant safety compliance calculator with built-in refrigerant library (R-410A, R-134a, R-407C, R-513A, R-514A, R-123, R-32, R-454B, R-1234ze(E), R-1233zd(E)) and custom overrides: (A) occupied-space VRF / direct-expansion RCL and A2L EDVC check with institutional 50% derating, connected/plenum dispersal volume, and A2L leak-detection/mitigation advisory; (B) chiller machinery room emergency purge exhaust (Q = 100 * G^0.5), continuous normal ventilation (0.5 cfm/ft2 or 20 cfm/person), ACH, makeup air louver free area, and detector/electrical safety notes.",
  codeFamily: null,
  needsModel: false,
  input: ashrae15RefrigerantRclInputSchema,
  example: {
    application: "occupied_space",
    space_name: "Commercial VRF Office 101",
    system_name: "VRF-1",
    basis: "ASHRAE 15-2022 §7.2 commercial direct-expansion VRF charge check (R-410A, 200 sf x 10 ft)",
    refrigerant: "R-410A",
    occupancy_class: "commercial",
    total_charge_lb: 45,
    room_area_sf: 200,
    ceiling_height_ft: 10,
  },
  references: ASHRAE15_REFRIGERANT_RCL_REFERENCES,
  run(input) {
    return solveAshrae15RefrigerantRcl(input);
  },
});

export const ASHRAE15_REFRIGERANT_RCL_CALCS = [ashrae15RefrigerantRclCalc] as const;
