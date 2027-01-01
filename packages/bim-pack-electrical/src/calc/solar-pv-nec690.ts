// SPDX-License-Identifier: Apache-2.0
import {
  defineCalc,
  necTables,
  round,
  SQRT3,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
  type Citation,
} from "@permitzip/bim-calc";
import { z } from "zod";
import { SOLAR_PV_CALC_ID, SOLAR_PV_CALC_VERSION } from "./solar-pv-nec690-id";
import { SOLAR_PV_NEC690_REFERENCES } from "./solar-pv-nec690-references";

/**
 * `electrical.solar_pv_nec690`: NEC 2023 Articles 690 & 705 commercial solar PV
 * array string voltage window, DC/AC circuit sizing, and interconnection busbar
 * compliance calculation.
 *
 * Covers:
 * - Cold-temperature maximum string open-circuit voltage (NEC 690.7(A)(1)) and
 *   maximum permissible modules per string for the inverter DC voltage rating.
 * - Hot-cell minimum and cold-ambient maximum string operating voltages against
 *   the inverter MPPT window, plus minimum modules per string.
 * - Array DC/AC power totals and inverter loading ratio (ILR) advisory flags.
 * - DC source and combined output circuit maximum current (1.25 x Isc, NEC
 *   690.8(A)(1)(a)(1)), continuous-duty minimum ampacity & OCPD rating
 *   (1.5625 x Isc, NEC 690.8(B)(1) & 690.9(B)), NEC Table 240.6(A) next
 *   standard OCPD size, and 3+ parallel string fusing check against
 *   `module_max_series_fuse_a` (NEC 690.9(A)).
 * - Inverter AC output current and continuous-duty conductor/OCPD sizing at
 *   125% (NEC 690.8(A)(3) & 705.28).
 * - Optional load-side 120% opposite-end busbar rule (NEC 705.12(B)(3)(2)),
 *   sum-of-breakers rule (NEC 705.12(B)(3)(1)), or supply-side tap (NEC 705.11).
 */

export { SOLAR_PV_CALC_ID, SOLAR_PV_CALC_VERSION } from "./solar-pv-nec690-id";

export const SOLAR_PV_INPUTS_NOTE =
  "Module STC parameters, temperature coefficients, site ambient extremes, inverter ratings, array stringing, and panelboard ratings are supplied by the designer from equipment datasheets and local weather records. Verify all nameplate and AHJ values before permit submission.";

export const SOLAR_PV_SCOPE_NOTE =
  "Covers NEC 2023 690.7(A)(1) string voltage window, 690.8/690.9 DC circuit currents and OCPD sizing, 690.8(A)(3)/705.28 AC output circuit sizing, and 705.12(B)(3)/705.11 interconnection busbar/service limits. Outside this check: conductor insulation/conduit ambient derating and voltage drop (use nec.size_circuit), rapid shutdown (690.12), ground-fault/arc-fault protection, bifacial rear-side gain factors, structural wind/snow racking loads, and utility interconnection studies.";

export type SolarPvInterconnectionMethod = "120_pct_opposite_end" | "sum_of_breakers" | "supply_side_tap";
export type SolarPvStatus = "PASS" | "FAIL";
export type SolarPvInterconnectionStatus = "PASS" | "FAIL" | "NOT_EVALUATED";

export const solarPvInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    /** Module STC maximum power Pmax, W. */
    module_pmax_w: z.number().finite().positive().max(5000),
    /** Module STC open-circuit voltage Voc (at 25 C), V. */
    module_voc_v: z.number().finite().positive().max(250),
    /** Module STC maximum power voltage Vmp (at 25 C), V. */
    module_vmp_v: z.number().finite().positive().max(250),
    /** Module STC short-circuit current Isc, A. */
    module_isc_a: z.number().finite().positive().max(100),
    /** Module STC maximum power current Imp, A. */
    module_imp_a: z.number().finite().positive().max(100),
    /** Module Voc temperature coefficient, %/C (negative, e.g. -0.27). */
    voc_temp_coeff_pct_per_c: z.number().finite().min(-1.5).max(-0.01),
    /** Module Vmp temperature coefficient, %/C (negative, default -0.35). */
    vmp_temp_coeff_pct_per_c: z.number().finite().min(-1.5).max(-0.01).default(-0.35),
    /** Optional module maximum series fuse rating (UL 61730 nameplate), A. */
    module_max_series_fuse_a: z.number().finite().positive().max(200).optional(),
    /** Site design minimum ambient temperature for NEC 690.7(A)(1), C. */
    min_ambient_temp_c: z.number().finite().min(-60).max(40),
    /** Site design maximum ambient temperature, C. */
    max_ambient_temp_c: z.number().finite().min(-20).max(65),
    /** Cell temperature rise above ambient at peak irradiance, C (default 30 rooftop, 25 ground-mount). */
    cell_temp_rise_c: z.number().finite().min(0).max(50).default(30),
    /** Inverter maximum permitted DC input voltage, V (e.g. 600, 1000, 1500). */
    inverter_max_dc_v: z.number().finite().min(50).max(2000),
    /** Inverter MPPT minimum operating DC voltage, V. */
    mppt_min_v: z.number().finite().positive().max(1800),
    /** Inverter MPPT maximum operating DC voltage, V. */
    mppt_max_v: z.number().finite().positive().max(2000),
    /** Single inverter rated continuous AC output power, kW. */
    inverter_ac_kw: z.number().finite().positive().max(5000),
    /** Nominal AC interconnection voltage (L-L for 3-phase, L-L/L-N for 1-phase), V. */
    inverter_ac_voltage_v: z.number().finite().min(100).max(35_000),
    /** AC phases (1 or 3). */
    inverter_phases: z.union([z.literal(1), z.literal(3)]),
    /** Optional nameplate maximum continuous AC output current per inverter, A. */
    inverter_max_ac_output_a: z.number().finite().positive().max(10_000).optional(),
    /** Number of identical inverters in the system (default 1). */
    inverter_count: z.number().int().min(1).max(500).default(1),
    /** Number of PV modules wired in series per string. */
    modules_per_string: z.number().int().min(1).max(100),
    /** Number of parallel strings connected per inverter. */
    parallel_strings_per_inverter: z.number().int().min(1).max(200),
    /** Optional panelboard busbar ampere rating for load-side interconnection, A. */
    panel_busbar_rating_a: z.number().finite().positive().max(10_000).optional(),
    /** Optional main overcurrent device rating for load-side interconnection, A. */
    main_breaker_rating_a: z.number().finite().positive().max(10_000).optional(),
    /** Optional service ampere rating for supply-side tap verification (NEC 705.11), A. */
    service_rating_a: z.number().finite().positive().max(10_000).optional(),
    /** Optional interconnection compliance method per NEC 705.12(B)(3) or 705.11. */
    interconnection_method: z.enum(["120_pct_opposite_end", "sum_of_breakers", "supply_side_tap"]).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.module_vmp_v >= i.module_voc_v) {
      ctx.addIssue({
        code: "custom",
        path: ["module_vmp_v"],
        message: "module_vmp_v must be less than module_voc_v",
      });
    }
    if (i.module_imp_a > i.module_isc_a) {
      ctx.addIssue({
        code: "custom",
        path: ["module_imp_a"],
        message: "module_imp_a must not exceed module_isc_a",
      });
    }
    if (i.max_ambient_temp_c <= i.min_ambient_temp_c) {
      ctx.addIssue({
        code: "custom",
        path: ["max_ambient_temp_c"],
        message: "max_ambient_temp_c must be greater than min_ambient_temp_c",
      });
    }
    if (i.mppt_min_v >= i.mppt_max_v) {
      ctx.addIssue({
        code: "custom",
        path: ["mppt_min_v"],
        message: "mppt_min_v must be less than mppt_max_v",
      });
    }
    if (i.mppt_max_v > i.inverter_max_dc_v) {
      ctx.addIssue({
        code: "custom",
        path: ["mppt_max_v"],
        message: "mppt_max_v must not exceed inverter_max_dc_v",
      });
    }
    const isLoadSide = i.interconnection_method === "120_pct_opposite_end" || i.interconnection_method === "sum_of_breakers";
    if (isLoadSide) {
      if (i.panel_busbar_rating_a === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["panel_busbar_rating_a"],
          message: `panel_busbar_rating_a is required when interconnection_method is "${i.interconnection_method}"`,
        });
      }
      if (i.main_breaker_rating_a === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["main_breaker_rating_a"],
          message: `main_breaker_rating_a is required when interconnection_method is "${i.interconnection_method}"`,
        });
      }
      if (
        i.panel_busbar_rating_a !== undefined &&
        i.main_breaker_rating_a !== undefined &&
        i.main_breaker_rating_a > i.panel_busbar_rating_a
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["main_breaker_rating_a"],
          message: "main_breaker_rating_a cannot exceed panel_busbar_rating_a",
        });
      }
    }
    if (i.interconnection_method === undefined && (i.panel_busbar_rating_a !== undefined || i.main_breaker_rating_a !== undefined || i.service_rating_a !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["interconnection_method"],
        message: 'Specify interconnection_method ("120_pct_opposite_end", "sum_of_breakers", or "supply_side_tap") when providing panel or service ratings',
      });
    }
    if (i.service_rating_a !== undefined && i.interconnection_method !== "supply_side_tap") {
      ctx.addIssue({
        code: "custom",
        path: ["service_rating_a"],
        message: 'service_rating_a applies only when interconnection_method is "supply_side_tap"',
      });
    }
  });

export type SolarPvInput = z.input<typeof solarPvInputSchema>;
export type SolarPvParsedInput = z.output<typeof solarPvInputSchema>;

export interface SolarPvResult {
  readonly status: SolarPvStatus;
  readonly failedChecks: readonly string[];
  readonly mark: string | null;
  // String voltage window (NEC 690.7(A)(1))
  readonly vocColdV: number;
  readonly stringVocMaxV: number;
  readonly inverterMaxDcV: number;
  readonly maxModulesPerString: number;
  readonly stringVocOk: boolean;
  readonly cellTempHotC: number;
  readonly vmpHotV: number;
  readonly stringVmpHotV: number;
  readonly mpptMinV: number;
  readonly minModulesPerString: number;
  readonly stringMpptMinOk: boolean;
  readonly vmpColdV: number;
  readonly stringVmpColdV: number;
  readonly mpptMaxV: number;
  readonly stringMpptMaxOk: boolean;
  readonly stringWindowFeasible: boolean;
  // Array power & DC/AC ratio
  readonly modulesPerString: number;
  readonly parallelStringsPerInverter: number;
  readonly inverterCount: number;
  readonly totalModules: number;
  readonly dcCapacityKw: number;
  readonly acCapacityKw: number;
  readonly dcAcRatio: number;
  // DC circuit sizing (NEC 690.8 & 690.9)
  readonly stringMaxCurrentA: number;
  readonly stringMinAmpacityA: number;
  readonly stringOcpdA: number | null;
  readonly stringFusingRequired: boolean;
  readonly moduleMaxSeriesFuseA: number | null;
  readonly stringFuseOk: boolean;
  readonly combinedDcMaxCurrentA: number;
  readonly combinedDcMinAmpacityA: number;
  readonly combinedDcOcpdA: number | null;
  // AC inverter output circuit (NEC 690.8(A)(3) & 705.28)
  readonly inverterAcOutputA: number;
  readonly inverterAcMinAmpacityA: number;
  readonly inverterAcOcpdA: number | null;
  readonly totalAcOutputA: number;
  readonly pvAcMinAmpacityA: number;
  readonly pvAcOcpdA: number | null;
  // Interconnection compliance (NEC 705.12(B)(3) / 705.11)
  readonly interconnectionMethod: SolarPvInterconnectionMethod | null;
  readonly interconnectionStatus: SolarPvInterconnectionStatus;
  readonly panelBusbarRatingA: number | null;
  readonly mainBreakerRatingA: number | null;
  readonly serviceRatingA: number | null;
  readonly busbarLimitA: number | null;
  readonly combinedOcpdA: number | null;
  readonly maxPvBreakerA: number | null;
  readonly busbarUtilization: number | null;
  readonly interconnectionOk: boolean | null;
}

function nec2023(clause: string, detail?: string): Citation {
  return {
    source: "code",
    code: "NEC",
    edition: "2023",
    clause,
    ...(detail ? { detail } : {}),
    text: detail ? `NEC 2023 ${clause}, ${detail}` : `NEC 2023 ${clause}`,
  };
}

function methodCite(clause: string, detail?: string): Citation {
  return {
    source: "method",
    code: "PV Engineering",
    edition: null,
    clause,
    ...(detail ? { detail } : {}),
    text: detail ? `PV Engineering ${clause}, ${detail}` : `PV Engineering ${clause}`,
  };
}

/** Smallest NEC Table 240.6(A) standard ampere rating at or above `amps`, or null above 6000 A. */
export function nextStandardOcpdRating(amps: number): number | null {
  return necTables.STANDARD_OCPD_RATINGS.find((rating) => rating >= amps - 1e-9) ?? null;
}

export function runSolarPvNec690(input: SolarPvParsedInput): CalcOutput<SolarPvResult> {
  const citeVoc = nec2023("690.7(A)(1)", "maximum PV system DC voltage at lowest expected ambient temperature");
  const citeMppt = methodCite("Inverter MPPT window", "hot-cell minimum Vmp and cold-ambient maximum Vmp");
  const citeArray = methodCite("STC array sizing", "DC capacity and DC/AC inverter loading ratio");
  const citeDcMax = nec2023("690.8(A)(1)(a)(1)", "125% of module Isc maximum circuit current");
  const citeDcCont = nec2023("690.8(B)(1)", "125% of maximum current (1.5625 x Isc) continuous duty");
  const citeDcOcpd = nec2023("690.9(B)", "overcurrent device rating not less than 125% of maximum current");
  const citeStringFuse = nec2023("690.9(A)", "overcurrent protection required for 3 or more parallel strings");
  const citeTable240 = nec2023("Table 240.6(A)", "standard ampere ratings for fuses and circuit breakers");
  const citeAcMax = nec2023("690.8(A)(3)", "inverter continuous AC output current");
  const citeAcCircuit = nec2023("705.28", "interconnected power production source output circuit sizing at 125%");

  // 1. String voltage window (NEC 690.7(A)(1))
  const vocColdV = input.module_voc_v * (1 + (input.min_ambient_temp_c - 25) * (input.voc_temp_coeff_pct_per_c / 100));
  if (!(vocColdV > 0)) {
    throw new RangeError(`Cold-temperature Voc is non-positive (${vocColdV} V); check min_ambient_temp_c and voc_temp_coeff_pct_per_c.`);
  }
  const stringVocMaxV = input.modules_per_string * vocColdV;
  const maxModulesPerString = Math.floor(input.inverter_max_dc_v / vocColdV);
  const stringVocOk = stringVocMaxV <= input.inverter_max_dc_v + 1e-9;

  const cellTempHotC = input.max_ambient_temp_c + input.cell_temp_rise_c;
  const vmpHotV = input.module_vmp_v * (1 + (cellTempHotC - 25) * (input.vmp_temp_coeff_pct_per_c / 100));
  if (!(vmpHotV > 0)) {
    throw new RangeError(`Hot-cell Vmp is non-positive (${vmpHotV} V at ${cellTempHotC} C); check temperatures and vmp_temp_coeff_pct_per_c.`);
  }
  const stringVmpHotV = input.modules_per_string * vmpHotV;
  const minModulesPerString = Math.ceil(input.mppt_min_v / vmpHotV);
  const stringMpptMinOk = stringVmpHotV >= input.mppt_min_v - 1e-9;

  const vmpColdV = input.module_vmp_v * (1 + (input.min_ambient_temp_c - 25) * (input.vmp_temp_coeff_pct_per_c / 100));
  const stringVmpColdV = input.modules_per_string * vmpColdV;
  const stringMpptMaxOk = stringVmpColdV <= input.mppt_max_v + 1e-9;
  const stringWindowFeasible = minModulesPerString <= maxModulesPerString;

  // 2. Array DC/AC capacity & ILR
  const totalModules = input.modules_per_string * input.parallel_strings_per_inverter * input.inverter_count;
  const dcCapacityKw = (totalModules * input.module_pmax_w) / 1000;
  const acCapacityKw = input.inverter_count * input.inverter_ac_kw;
  const dcAcRatio = dcCapacityKw / acCapacityKw;

  // 3. DC source & combined output circuits (NEC 690.8 & 690.9)
  const stringMaxCurrentA = 1.25 * input.module_isc_a;
  const stringMinAmpacityA = 1.25 * stringMaxCurrentA;
  const stringOcpdA = nextStandardOcpdRating(stringMinAmpacityA);
  const stringFusingRequired = input.parallel_strings_per_inverter >= 3;
  const moduleMaxSeriesFuseA = input.module_max_series_fuse_a ?? null;
  const stringFuseOk =
    !stringFusingRequired ||
    moduleMaxSeriesFuseA === null ||
    (stringOcpdA !== null && stringOcpdA <= moduleMaxSeriesFuseA + 1e-9);

  const combinedDcMaxCurrentA = stringMaxCurrentA * input.parallel_strings_per_inverter;
  const combinedDcMinAmpacityA = stringMinAmpacityA * input.parallel_strings_per_inverter;
  const combinedDcOcpdA = nextStandardOcpdRating(combinedDcMinAmpacityA);

  // 4. Inverter AC output circuit (NEC 690.8(A)(3) & 705.28)
  const inverterAcOutputA =
    input.inverter_max_ac_output_a ??
    (input.inverter_ac_kw * 1000) / (input.inverter_ac_voltage_v * (input.inverter_phases === 3 ? SQRT3 : 1));
  const inverterAcMinAmpacityA = 1.25 * inverterAcOutputA;
  const inverterAcOcpdA = nextStandardOcpdRating(inverterAcMinAmpacityA);

  const totalAcOutputA = input.inverter_count * inverterAcOutputA;
  const pvAcMinAmpacityA = 1.25 * totalAcOutputA;
  const pvAcOcpdA = nextStandardOcpdRating(pvAcMinAmpacityA);

  // 5. Interconnection compliance (NEC 705.12(B)(3) / 705.11)
  const method = input.interconnection_method ?? null;
  let busbarLimitA: number | null = null;
  let combinedOcpdA: number | null = null;
  let maxPvBreakerA: number | null = null;
  let busbarUtilization: number | null = null;
  let interconnectionOk: boolean | null = null;
  let interconnectionCite: Citation | null = null;

  if (method === "120_pct_opposite_end") {
    const bus = input.panel_busbar_rating_a as number;
    const main = input.main_breaker_rating_a as number;
    interconnectionCite = nec2023("705.12(B)(3)(2)", "120% busbar rule with PV breaker at opposite end from primary source");
    busbarLimitA = 1.2 * bus;
    maxPvBreakerA = Math.floor(busbarLimitA - main);
    if (pvAcOcpdA !== null) {
      combinedOcpdA = main + pvAcOcpdA;
      busbarUtilization = combinedOcpdA / busbarLimitA;
      interconnectionOk = combinedOcpdA <= busbarLimitA + 1e-9;
    } else {
      interconnectionOk = false;
    }
  } else if (method === "sum_of_breakers") {
    const bus = input.panel_busbar_rating_a as number;
    const main = input.main_breaker_rating_a as number;
    interconnectionCite = nec2023("705.12(B)(3)(1)", "100% sum-of-breakers busbar rule (any breaker position)");
    busbarLimitA = bus;
    maxPvBreakerA = Math.floor(bus - main);
    if (pvAcOcpdA !== null) {
      combinedOcpdA = main + pvAcOcpdA;
      busbarUtilization = combinedOcpdA / busbarLimitA;
      interconnectionOk = combinedOcpdA <= busbarLimitA + 1e-9;
    } else {
      interconnectionOk = false;
    }
  } else if (method === "supply_side_tap") {
    interconnectionCite = nec2023("705.11", "supply-side source connection ahead of service disconnecting means");
    if (input.service_rating_a !== undefined) {
      busbarLimitA = input.service_rating_a;
      maxPvBreakerA = Math.floor(input.service_rating_a);
      if (pvAcOcpdA !== null) {
        combinedOcpdA = pvAcOcpdA;
        busbarUtilization = pvAcOcpdA / input.service_rating_a;
        interconnectionOk = pvAcOcpdA <= input.service_rating_a + 1e-9;
      } else {
        interconnectionOk = false;
      }
    } else {
      interconnectionOk = pvAcOcpdA !== null;
    }
  }

  const interconnectionStatus: SolarPvInterconnectionStatus =
    interconnectionOk === null ? "NOT_EVALUATED" : interconnectionOk ? "PASS" : "FAIL";

  // 6. Issues & governing status
  const failedChecks: string[] = [];
  const issues: CalcIssue[] = [];

  if (!stringWindowFeasible) {
    issues.push({
      severity: "error",
      message: `No string length satisfies both MPPT minimum (${minModulesPerString} modules min) and inverter max DC voltage (${maxModulesPerString} modules max).`,
      cite: [citeVoc, citeMppt],
    });
  }
  if (!stringVocOk) {
    failedChecks.push("string_max_voc");
    issues.push({
      severity: "error",
      message: `Cold-temperature string Voc (${round(stringVocMaxV, 2)} V at ${input.min_ambient_temp_c} C) exceeds inverter max DC rating (${input.inverter_max_dc_v} V); maximum allowed is ${maxModulesPerString} modules/string.`,
      cite: [citeVoc],
    });
  }
  if (!stringMpptMinOk) {
    failedChecks.push("string_mppt_min");
    issues.push({
      severity: "error",
      message: `Hot-cell string Vmp (${round(stringVmpHotV, 2)} V at ${cellTempHotC} C cell temp) falls below inverter MPPT minimum (${input.mppt_min_v} V); minimum required is ${minModulesPerString} modules/string.`,
      cite: [citeMppt],
    });
  }
  if (!stringMpptMaxOk) {
    failedChecks.push("string_mppt_max");
    issues.push({
      severity: "error",
      message: `Cold-ambient string Vmp (${round(stringVmpColdV, 2)} V at ${input.min_ambient_temp_c} C) exceeds inverter MPPT maximum (${input.mppt_max_v} V).`,
      cite: [citeMppt],
    });
  }
  if (stringOcpdA === null || combinedDcOcpdA === null) {
    failedChecks.push("dc_ocpd_range");
    issues.push({
      severity: "error",
      message: "Calculated DC overcurrent protection exceeds NEC Table 240.6(A) standard ratings (6000 A max); subdivide into multiple combiner circuits.",
      cite: [citeDcOcpd, citeTable240],
    });
  }
  if (!stringFuseOk) {
    failedChecks.push("string_max_series_fuse");
    issues.push({
      severity: "error",
      message: `Required string OCPD (${stringOcpdA} A for 1.5625 x Isc = ${round(stringMinAmpacityA, 2)} A) exceeds module maximum series fuse rating (${moduleMaxSeriesFuseA} A) with ${input.parallel_strings_per_inverter} parallel strings.`,
      cite: [citeStringFuse, citeDcOcpd],
    });
  } else if (stringFusingRequired && moduleMaxSeriesFuseA === null) {
    issues.push({
      severity: "info",
      message: `${input.parallel_strings_per_inverter} parallel strings per inverter require string overcurrent protection (${stringOcpdA ?? "—"} A) per NEC 690.9(A); verify rating does not exceed module maximum series fuse rating.`,
      cite: [citeStringFuse],
    });
  }
  if (inverterAcOcpdA === null || pvAcOcpdA === null) {
    failedChecks.push("ac_ocpd_range");
    issues.push({
      severity: "error",
      message: "Calculated AC overcurrent protection exceeds NEC Table 240.6(A) standard ratings (6000 A max).",
      cite: [citeAcCircuit, citeTable240],
    });
  }
  if (interconnectionOk === false && interconnectionCite !== null) {
    failedChecks.push("busbar_interconnection");
    if (method === "supply_side_tap") {
      issues.push({
        severity: "error",
        message: `PV AC OCPD (${pvAcOcpdA ?? "—"} A) exceeds service rating (${input.service_rating_a} A) on supply-side tap.`,
        cite: [interconnectionCite],
      });
    } else {
      issues.push({
        severity: "error",
        message: `Main (${input.main_breaker_rating_a} A) + PV OCPD (${pvAcOcpdA ?? "—"} A) = ${combinedOcpdA ?? "—"} A exceeds ${method === "120_pct_opposite_end" ? "120%" : "100%"} busbar limit (${round(busbarLimitA ?? 0, 1)} A on ${input.panel_busbar_rating_a} A bus); maximum PV breaker is ${maxPvBreakerA} A.`,
        cite: [interconnectionCite],
      });
    }
  } else if (method === "supply_side_tap" && input.service_rating_a === undefined && interconnectionCite !== null) {
    issues.push({
      severity: "info",
      message: `Supply-side tap bypasses load-side busbar limits; verify PV disconnect (${pvAcOcpdA ?? "—"} A) does not exceed service rating per NEC 705.11.`,
      cite: [interconnectionCite],
    });
  }

  // Advisory DC/AC ratio warnings (non-failing)
  if (dcAcRatio > 1.35) {
    issues.push({
      severity: "warning",
      message: `DC/AC inverter loading ratio (${round(dcAcRatio, 3)}) exceeds 1.35; expect midday inverter clipping and verify inverter maximum DC input current limit.`,
      cite: [citeArray],
    });
  } else if (dcAcRatio < 1.0) {
    issues.push({
      severity: "warning",
      message: `DC/AC inverter loading ratio (${round(dcAcRatio, 3)}) is below 1.00; inverter AC capacity is under-utilized.`,
      cite: [citeArray],
    });
  }

  const status: SolarPvStatus = failedChecks.length === 0 ? "PASS" : "FAIL";

  const detail: SolarPvResult = {
    status,
    failedChecks,
    mark: input.mark ?? null,
    vocColdV: round(vocColdV, 4),
    stringVocMaxV: round(stringVocMaxV, 2),
    inverterMaxDcV: input.inverter_max_dc_v,
    maxModulesPerString,
    stringVocOk,
    cellTempHotC: round(cellTempHotC, 2),
    vmpHotV: round(vmpHotV, 4),
    stringVmpHotV: round(stringVmpHotV, 2),
    mpptMinV: input.mppt_min_v,
    minModulesPerString,
    stringMpptMinOk,
    vmpColdV: round(vmpColdV, 4),
    stringVmpColdV: round(stringVmpColdV, 2),
    mpptMaxV: input.mppt_max_v,
    stringMpptMaxOk,
    stringWindowFeasible,
    modulesPerString: input.modules_per_string,
    parallelStringsPerInverter: input.parallel_strings_per_inverter,
    inverterCount: input.inverter_count,
    totalModules,
    dcCapacityKw: round(dcCapacityKw, 3),
    acCapacityKw: round(acCapacityKw, 3),
    dcAcRatio: round(dcAcRatio, 3),
    stringMaxCurrentA: round(stringMaxCurrentA, 3),
    stringMinAmpacityA: round(stringMinAmpacityA, 3),
    stringOcpdA,
    stringFusingRequired,
    moduleMaxSeriesFuseA,
    stringFuseOk,
    combinedDcMaxCurrentA: round(combinedDcMaxCurrentA, 3),
    combinedDcMinAmpacityA: round(combinedDcMinAmpacityA, 3),
    combinedDcOcpdA,
    inverterAcOutputA: round(inverterAcOutputA, 3),
    inverterAcMinAmpacityA: round(inverterAcMinAmpacityA, 3),
    inverterAcOcpdA,
    totalAcOutputA: round(totalAcOutputA, 3),
    pvAcMinAmpacityA: round(pvAcMinAmpacityA, 3),
    pvAcOcpdA,
    interconnectionMethod: method,
    interconnectionStatus,
    panelBusbarRatingA: input.panel_busbar_rating_a ?? null,
    mainBreakerRatingA: input.main_breaker_rating_a ?? null,
    serviceRatingA: input.service_rating_a ?? null,
    busbarLimitA: busbarLimitA === null ? null : round(busbarLimitA, 2),
    combinedOcpdA,
    maxPvBreakerA,
    busbarUtilization: busbarUtilization === null ? null : round(busbarUtilization, 3),
    interconnectionOk,
  };

  const values: CalcValue[] = [
    { key: "voc_cold_v", label: "Module cold Voc", value: round(vocColdV, 2), unit: "V", cite: [citeVoc] },
    { key: "string_voc_max_v", label: "Max string Voc (cold)", value: round(stringVocMaxV, 2), unit: "V", cite: [citeVoc] },
    { key: "max_modules_per_string", label: "Max modules per string", value: maxModulesPerString, unit: "ea", cite: [citeVoc] },
    { key: "vmp_hot_v", label: "Module hot Vmp", value: round(vmpHotV, 2), unit: "V", cite: [citeMppt] },
    { key: "string_vmp_hot_v", label: "Min string Vmp (hot)", value: round(stringVmpHotV, 2), unit: "V", cite: [citeMppt] },
    { key: "min_modules_per_string", label: "Min modules per string", value: minModulesPerString, unit: "ea", cite: [citeMppt] },
    { key: "string_vmp_cold_v", label: "Max string Vmp (cold)", value: round(stringVmpColdV, 2), unit: "V", cite: [citeMppt] },
    { key: "total_modules", label: "Total modules", value: totalModules, unit: "ea", cite: [citeArray] },
    { key: "dc_capacity_kw", label: "Array DC capacity", value: round(dcCapacityKw, 2), unit: "kW", cite: [citeArray] },
    { key: "ac_capacity_kw", label: "Inverter AC capacity", value: round(acCapacityKw, 2), unit: "kW", cite: [citeArray] },
    { key: "dc_ac_ratio", label: "DC/AC loading ratio (ILR)", value: round(dcAcRatio, 3), unit: "ratio", cite: [citeArray] },
    { key: "string_max_current_a", label: "String max current (1.25 x Isc)", value: round(stringMaxCurrentA, 2), unit: "A", cite: [citeDcMax] },
    { key: "string_min_ampacity_a", label: "String min ampacity (1.5625 x Isc)", value: round(stringMinAmpacityA, 2), unit: "A", cite: [citeDcCont] },
    { key: "string_ocpd_a", label: "String OCPD rating", value: stringOcpdA, unit: "A", cite: [citeDcOcpd, citeTable240] },
    { key: "string_fusing_required", label: "String fusing required (3+ strings)", value: stringFusingRequired, unit: null, cite: [citeStringFuse] },
    { key: "combined_dc_max_current_a", label: "Combined DC max current", value: round(combinedDcMaxCurrentA, 2), unit: "A", cite: [citeDcMax] },
    { key: "combined_dc_min_ampacity_a", label: "Combined DC min ampacity", value: round(combinedDcMinAmpacityA, 2), unit: "A", cite: [citeDcCont] },
    { key: "combined_dc_ocpd_a", label: "Combined DC OCPD rating", value: combinedDcOcpdA, unit: "A", cite: [citeDcOcpd, citeTable240] },
    { key: "inverter_ac_output_a", label: "Per-inverter AC output current", value: round(inverterAcOutputA, 2), unit: "A", cite: [citeAcMax] },
    { key: "total_ac_output_a", label: "Total PV AC output current", value: round(totalAcOutputA, 2), unit: "A", cite: [citeAcMax] },
    { key: "pv_ac_min_ampacity_a", label: "PV AC min conductor ampacity (125%)", value: round(pvAcMinAmpacityA, 2), unit: "A", cite: [citeAcCircuit] },
    { key: "pv_ac_ocpd_a", label: "PV AC OCPD rating", value: pvAcOcpdA, unit: "A", cite: [citeAcCircuit, citeTable240] },
    ...(interconnectionCite
      ? [
          { key: "busbar_limit_a", label: "Interconnection ampere limit", value: busbarLimitA === null ? null : round(busbarLimitA, 1), unit: "A" as const, cite: [interconnectionCite] },
          { key: "max_pv_breaker_a", label: "Max allowed PV breaker", value: maxPvBreakerA, unit: "A" as const, cite: [interconnectionCite] },
          { key: "busbar_utilization", label: "Interconnection utilization", value: busbarUtilization === null ? null : round(busbarUtilization, 3), unit: "ratio" as const, cite: [interconnectionCite] },
        ]
      : []),
    {
      key: "status",
      label: "Compliance status",
      value: status,
      unit: null,
      cite: interconnectionCite ? [citeVoc, citeDcOcpd, citeAcCircuit, interconnectionCite] : [citeVoc, citeDcOcpd, citeAcCircuit],
    },
  ];

  const steps: CalcStep[] = [
    {
      label: "Cold string Voc (NEC 690.7(A)(1))",
      detail: `Voc_cold = ${input.module_voc_v} V x (1 + (${input.min_ambient_temp_c} - 25) x ${input.voc_temp_coeff_pct_per_c}%) = ${round(vocColdV, 2)} V; ${input.modules_per_string} modules = ${round(stringVocMaxV, 2)} V vs ${input.inverter_max_dc_v} V max (max ${maxModulesPerString} modules/string)`,
      cite: [citeVoc],
    },
    {
      label: "MPPT voltage window",
      detail: `Hot cell ${cellTempHotC} C: Vmp_hot = ${round(vmpHotV, 2)} V -> ${round(stringVmpHotV, 2)} V vs ${input.mppt_min_v} V min (min ${minModulesPerString} modules/string); cold Vmp = ${round(stringVmpColdV, 2)} V vs ${input.mppt_max_v} V max`,
      cite: [citeMppt],
    },
    {
      label: "Array power & DC/AC ratio",
      detail: `${totalModules} modules x ${input.module_pmax_w} W = ${round(dcCapacityKw, 2)} kW DC / ${round(acCapacityKw, 2)} kW AC -> ILR = ${round(dcAcRatio, 3)}`,
      cite: [citeArray],
    },
    {
      label: "DC source & combined circuits (NEC 690.8 / 690.9)",
      detail: `String Imax = 1.25 x ${input.module_isc_a} = ${round(stringMaxCurrentA, 2)} A; continuous 1.5625 x Isc = ${round(stringMinAmpacityA, 2)} A -> ${stringOcpdA ?? "—"} A OCPD (${stringFusingRequired ? "fusing required" : "fusing not required for < 3 strings"}); combined (${input.parallel_strings_per_inverter} strings) = ${round(combinedDcMinAmpacityA, 2)} A -> ${combinedDcOcpdA ?? "—"} A OCPD`,
      cite: [citeDcMax, citeDcCont, citeDcOcpd, citeStringFuse, citeTable240],
    },
    {
      label: "AC inverter output circuit (NEC 690.8(A)(3) & 705.28)",
      detail: `Iac = ${round(inverterAcOutputA, 2)} A/inverter x ${input.inverter_count} = ${round(totalAcOutputA, 2)} A; 125% = ${round(pvAcMinAmpacityA, 2)} A -> ${pvAcOcpdA ?? "—"} A OCPD`,
      cite: [citeAcMax, citeAcCircuit, citeTable240],
    },
    ...(interconnectionCite
      ? [
          {
            label: `Interconnection (${method})`,
            detail:
              method === "supply_side_tap"
                ? `Supply-side tap: PV OCPD ${pvAcOcpdA ?? "—"} A${input.service_rating_a !== undefined ? ` vs ${input.service_rating_a} A service rating (utilization ${round(busbarUtilization ?? 0, 3)})` : " (service rating not provided)"} -> ${interconnectionStatus}`
                : `${input.main_breaker_rating_a} A main + ${pvAcOcpdA ?? "—"} A PV = ${combinedOcpdA ?? "—"} A vs ${round(busbarLimitA ?? 0, 1)} A limit (max PV breaker ${maxPvBreakerA} A, utilization ${round(busbarUtilization ?? 0, 3)}) -> ${interconnectionStatus}`,
            cite: [interconnectionCite],
          },
        ]
      : []),
  ];

  return { values, steps, issues, detail };
}

export const solarPvNec690Calc = defineCalc({
  id: SOLAR_PV_CALC_ID,
  version: SOLAR_PV_CALC_VERSION,
  domain: "electrical",
  title: "Commercial Solar PV Array String Sizing & Interconnection (NEC 690 / 705)",
  summary:
    "Sizes a commercial solar PV array under NEC 2023 Articles 690 and 705: cold-temperature maximum string Voc and max modules/string (690.7(A)(1)), hot-cell and cold-ambient MPPT voltage window and min modules/string, DC/AC inverter loading ratio, DC string and combined output circuit ampacity and Table 240.6(A) OCPD sizing at 1.5625 x Isc with 3+ parallel string series-fuse check (690.8, 690.9), inverter AC output circuit sizing at 125% (690.8(A)(3), 705.28), and load-side 120% opposite-end / sum-of-breakers busbar or supply-side tap compliance (705.12(B)(3), 705.11).",
  codeFamily: null,
  needsModel: false,
  input: solarPvInputSchema,
  example: {
    mark: "PV-1",
    module_pmax_w: 450,
    module_voc_v: 49.5,
    module_vmp_v: 41.5,
    module_isc_a: 11.4,
    module_imp_a: 10.85,
    voc_temp_coeff_pct_per_c: -0.27,
    vmp_temp_coeff_pct_per_c: -0.35,
    module_max_series_fuse_a: 20,
    min_ambient_temp_c: -10,
    max_ambient_temp_c: 38,
    cell_temp_rise_c: 30,
    inverter_max_dc_v: 1000,
    mppt_min_v: 250,
    mppt_max_v: 850,
    inverter_ac_kw: 50,
    inverter_ac_voltage_v: 480,
    inverter_phases: 3,
    inverter_count: 1,
    modules_per_string: 16,
    parallel_strings_per_inverter: 8,
    panel_busbar_rating_a: 400,
    main_breaker_rating_a: 400,
    interconnection_method: "120_pct_opposite_end",
  },
  references: SOLAR_PV_NEC690_REFERENCES,
  run: (input) => runSolarPvNec690(input),
});
