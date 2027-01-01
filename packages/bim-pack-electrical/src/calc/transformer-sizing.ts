// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  CONDUCTOR_SIZES,
  SQRT3,
  defineCalc,
  isNecEdition,
  materialLabel,
  necCite,
  round,
  sizeIndex,
  sizeLabel,
  type CalcContext,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
  type Citation,
  type ConductorMaterial,
  type ConductorSize,
  type NecEdition,
} from "@permitzip/bim-calc";
import { conductorAmpacity, protection, sizeForCircularMils, type TempRating } from "./nec";
import { TRANSFORMER_SIZING_CALC_ID, TRANSFORMER_SIZING_CALC_VERSION } from "./transformer-sizing-id";
import { TRANSFORMER_SIZING_REFERENCES } from "./transformer-sizing-references";

/**
 * `electrical.transformer_sizing`: NEC Article 450 (Table 450.3(B)) transformer
 * overcurrent protection (primary & secondary OCPD), conductor sizing (Table
 * 310.16 & §240.4 / §240.21(C)), and separately derived system Grounding
 * Electrode Conductor (Table 250.66) & System Bonding Jumper (Table
 * 250.102(C)(1)) sizing for transformers 1000 V nominal or less.
 *
 * Reuses `bim-calc` NEC Table 310.16, §240.6(A) standard ratings, §240.4(D)
 * small-conductor caps, and Chapter 9 Table 8 circular mils. Never guesses
 * transformer impedance (%Z): when omitted, secondary bolted fault current is
 * reported as null / "Not checked".
 */

export { TRANSFORMER_SIZING_CALC_ID, TRANSFORMER_SIZING_CALC_VERSION } from "./transformer-sizing-id";

const MAX_TABLE_450_3B_VOLTAGE_V = 1000;

function necClauseCite(nec: NecEdition, clause: string, detail?: string): Citation {
  return {
    source: "code",
    code: "NEC",
    edition: nec.edition,
    clause,
    ...(detail ? { detail } : {}),
    text: `NEC ${nec.edition} ${clause}${detail ? `, ${detail}` : ""}`,
  };
}

// ------------------------------------------------------------------ Table 250.66 & Table 250.102(C)(1)

interface GroundingSizingRow {
  /** Upper bound of largest derived phase conductor (or equivalent parallel area) in circular mils. */
  readonly maxCopperCmil: number;
  readonly maxAluminumCmil: number;
  readonly copper: ConductorSize;
  readonly aluminum: ConductorSize;
}

/**
 * NEC 2020/2023 Table 250.66 & Table 250.102(C)(1) rows up to 1100 kcmil Cu / 1750 kcmil Al.
 * Above those thresholds:
 * - Table 250.66 GEC is capped at 3/0 Cu or 250 kcmil Al.
 * - Table 250.102(C)(1) Note 1 SBJ must have an area not less than 12.5% of the total
 *   ungrounded derived phase conductor area.
 */
export const GROUNDING_TABLE_250_66_ROWS: readonly GroundingSizingRow[] = [
  { maxCopperCmil: 66_360, maxAluminumCmil: 105_600, copper: "8", aluminum: "6" },
  { maxCopperCmil: 105_600, maxAluminumCmil: 167_800, copper: "6", aluminum: "4" },
  { maxCopperCmil: 167_800, maxAluminumCmil: 250_000, copper: "4", aluminum: "2" },
  { maxCopperCmil: 350_000, maxAluminumCmil: 500_000, copper: "2", aluminum: "1/0" },
  { maxCopperCmil: 600_000, maxAluminumCmil: 900_000, copper: "1/0", aluminum: "3/0" },
  { maxCopperCmil: 1_100_000, maxAluminumCmil: 1_750_000, copper: "2/0", aluminum: "4/0" },
];

export const GEC_CAP_SIZE: Readonly<Record<ConductorMaterial, ConductorSize>> = {
  copper: "3/0",
  aluminum: "250",
};

export const SBJ_OVER_THRESHOLD_FRACTION = 0.125;

export interface GroundingConductorPick {
  readonly size: ConductorSize | null;
  readonly capped: boolean;
  readonly usedPercentRule: boolean;
  readonly requiredCmil: number | null;
  readonly cite: readonly Citation[];
}

/** NEC Table 250.66 Grounding Electrode Conductor (GEC), capped at 3/0 Cu / 250 kcmil Al. */
export function sizeGroundingElectrodeConductor(
  nec: NecEdition,
  totalDerivedPhaseCmil: number,
  material: ConductorMaterial,
): GroundingConductorPick {
  for (const row of GROUNDING_TABLE_250_66_ROWS) {
    const limit = material === "copper" ? row.maxCopperCmil : row.maxAluminumCmil;
    if (totalDerivedPhaseCmil <= limit + 1e-6) {
      const size = material === "copper" ? row.copper : row.aluminum;
      return {
        size,
        capped: false,
        usedPercentRule: false,
        requiredCmil: null,
        cite: [necClauseCite(nec, "Table 250.66", `${sizeLabel(size)} ${materialLabel(material)} GEC for ${Math.round(totalDerivedPhaseCmil).toLocaleString("en-US")} cmil derived phase area`)],
      };
    }
  }
  const cap = GEC_CAP_SIZE[material];
  return {
    size: cap,
    capped: true,
    usedPercentRule: false,
    requiredCmil: null,
    cite: [
      necClauseCite(
        nec,
        "Table 250.66",
        `Over ${material === "copper" ? "1100 kcmil Cu" : "1750 kcmil Al"}: capped at ${sizeLabel(cap)} ${materialLabel(material)} GEC`,
      ),
    ],
  };
}

/**
 * NEC Table 250.102(C)(1) System Bonding Jumper (SBJ) for a separately derived system:
 * uses table rows up to 1100 kcmil Cu / 1750 kcmil Al, and the Note 1 12.5% area rule above.
 */
export function sizeSystemBondingJumper(
  nec: NecEdition,
  totalDerivedPhaseCmil: number,
  material: ConductorMaterial,
): GroundingConductorPick {
  for (const row of GROUNDING_TABLE_250_66_ROWS) {
    const limit = material === "copper" ? row.maxCopperCmil : row.maxAluminumCmil;
    if (totalDerivedPhaseCmil <= limit + 1e-6) {
      const size = material === "copper" ? row.copper : row.aluminum;
      return {
        size,
        capped: false,
        usedPercentRule: false,
        requiredCmil: null,
        cite: [
          necClauseCite(
            nec,
            "Table 250.102(C)(1)",
            `${sizeLabel(size)} ${materialLabel(material)} SBJ for ${Math.round(totalDerivedPhaseCmil).toLocaleString("en-US")} cmil derived phase area`,
          ),
        ],
      };
    }
  }
  const requiredCmil = totalDerivedPhaseCmil * SBJ_OVER_THRESHOLD_FRACTION;
  const size = sizeForCircularMils(nec, requiredCmil);
  return {
    size,
    capped: false,
    usedPercentRule: true,
    requiredCmil,
    cite: [
      necClauseCite(
        nec,
        "Table 250.102(C)(1) Note 1",
        `12.5% of ${Math.round(totalDerivedPhaseCmil).toLocaleString("en-US")} cmil = ${Math.round(requiredCmil).toLocaleString("en-US")} cmil${size ? ` → ${sizeLabel(size)} ${materialLabel(material)}` : " (exceeds 2000 kcmil)"}`,
      ),
      necCite(nec, "circular_mils"),
    ],
  };
}

// ------------------------------------------------------------------ §240.6(A) standard ratings helpers

/**
 * Standard §240.6(A) ratings ordered ascending: sub-15 A fuse ratings (1, 3, 6, 10 A)
 * followed by standard breaker/fuse ratings (15..6000 A). Excludes the 601 A Class L fuse step.
 */
function orderedStandardOcpdRatings(nec: NecEdition): readonly number[] {
  const smallFuses = nec.tables.ADDITIONAL_FUSE_RATINGS.filter((r) => r < 15);
  return [...smallFuses, ...nec.tables.STANDARD_OCPD_RATINGS].sort((a, b) => a - b);
}

/** Smallest §240.6(A) standard rating >= amps (used when Table 450.3(B) Note 1 permits next higher standard rating). */
export function nextStandardOcpdUp(nec: NecEdition, amps: number): { readonly ratingA: number | null; readonly fuseOnly: boolean } {
  const ratings = orderedStandardOcpdRatings(nec);
  const found = ratings.find((r) => r >= amps - 1e-9) ?? null;
  return { ratingA: found, fuseOnly: found !== null && found < 15 };
}

/** Largest §240.6(A) standard rating <= amps (used when Table 450.3(B) does NOT permit rounding up). */
export function prevStandardOcpdDown(nec: NecEdition, amps: number): { readonly ratingA: number | null; readonly fuseOnly: boolean } {
  const ratings = orderedStandardOcpdRatings(nec);
  let best: number | null = null;
  for (const r of ratings) {
    if (r <= amps + 1e-9) best = r;
    else break;
  }
  return { ratingA: best, fuseOnly: best !== null && best < 15 };
}

// ------------------------------------------------------------------ input schema & types

export const PROTECTION_METHODS = ["primary_only", "primary_and_secondary"] as const;
export type TransformerProtectionMethod = (typeof PROTECTION_METHODS)[number];

export const transformerSizingInputSchema = z
  .object({
    kva: z.number().finite().positive().max(10_000).describe("Transformer nameplate kVA rating (positive, up to 10,000 kVA)."),
    phases: z.union([z.literal(1), z.literal(3)]).default(3).describe("Phase count: 1 or 3 (default 3)."),
    primary_voltage_v: z
      .number()
      .finite()
      .positive()
      .max(MAX_TABLE_450_3B_VOLTAGE_V, `Primary voltage exceeds ${MAX_TABLE_450_3B_VOLTAGE_V} V nominal; NEC Table 450.3(B) covers transformers 1000 V or less (use Table 450.3(A) for > 1000 V).`)
      .describe("Primary line-to-line voltage in volts (<= 1000 V nominal per Table 450.3(B))."),
    secondary_voltage_v: z
      .number()
      .finite()
      .positive()
      .max(MAX_TABLE_450_3B_VOLTAGE_V, `Secondary voltage exceeds ${MAX_TABLE_450_3B_VOLTAGE_V} V nominal; NEC Table 450.3(B) covers transformers 1000 V or less (use Table 450.3(A) for > 1000 V).`)
      .describe("Secondary line-to-line voltage in volts (<= 1000 V nominal per Table 450.3(B))."),
    protection_method: z
      .enum(PROTECTION_METHODS)
      .default("primary_and_secondary")
      .describe('Overcurrent protection method per NEC Table 450.3(B): "primary_only" or "primary_and_secondary" (default).'),
    conductor_material: z.enum(["copper", "aluminum"]).default("copper").describe("Conductor material for primary, secondary, GEC and SBJ (default copper)."),
    insulation_temp_c: z
      .union([z.literal(60), z.literal(75), z.literal(90)])
      .default(75)
      .describe("Table 310.16 temperature column in °C (default 75 per NEC 110.14(C) termination ratings)."),
    primary_continuous_factor: z
      .number()
      .finite()
      .min(1.0)
      .max(1.5)
      .default(1.25)
      .describe("Continuous-load multiplier for primary conductor sizing (default 1.25; pass 1.0 for explicitly non-continuous loads)."),
    primary_conductor_sets: z
      .number()
      .int()
      .min(1)
      .max(12)
      .default(1)
      .describe("Parallel primary phase conductor sets (default 1; 1/0 AWG minimum per NEC 310.10(G) when > 1)."),
    secondary_conductor_sets: z
      .number()
      .int()
      .min(1)
      .max(12)
      .default(1)
      .describe("Parallel secondary phase conductor sets (default 1; 1/0 AWG minimum per NEC 310.10(G) when > 1)."),
    impedance_pct: z
      .number()
      .finite()
      .positive()
      .max(25)
      .optional()
      .describe("Optional transformer nameplate %Z impedance; when supplied, computes upper-bound infinite-bus bolted secondary fault current."),
  })
  .strict();

export type TransformerSizingInput = z.input<typeof transformerSizingInputSchema>;
export type TransformerSizingParsed = z.output<typeof transformerSizingInputSchema>;

export interface ConductorSelection {
  readonly size: ConductorSize;
  readonly label: string;
  readonly sets: number;
  readonly perSetAmpacityA: number;
  readonly totalAmpacityA: number;
  readonly protectionReason: string;
  readonly cite: readonly Citation[];
}

export interface TransformerSizingResult {
  readonly kva: number;
  readonly phases: 1 | 3;
  readonly primaryVoltageV: number;
  readonly secondaryVoltageV: number;
  readonly protectionMethod: TransformerProtectionMethod;
  readonly conductorMaterial: ConductorMaterial;
  readonly insulationTempC: TempRating;
  readonly primaryContinuousFactor: number;
  readonly primaryFlaA: number;
  readonly secondaryFlaA: number;
  readonly primaryOcpdPct: number;
  readonly primaryOcpdNote1Applied: boolean;
  readonly primaryOcpdCeilingA: number;
  readonly maxPrimaryOcpdA: number | null;
  readonly maxPrimaryOcpdFuseOnly: boolean;
  /** Recommended 125% minimum primary OCPD to avoid magnetizing inrush trips (primary_and_secondary only). */
  readonly recommendedMinPrimaryOcpdA: number | null;
  /** Primary OCPD rating used to verify primary conductor §240.4 protection. */
  readonly primaryConductorDesignOcpdA: number | null;
  readonly secondaryOcpdPct: number | null;
  readonly secondaryOcpdNote1Applied: boolean;
  readonly secondaryOcpdCeilingA: number | null;
  readonly maxSecondaryOcpdA: number | null;
  readonly maxSecondaryOcpdFuseOnly: boolean;
  readonly primaryRequiredAmpacityA: number;
  readonly primaryConductor: ConductorSelection | null;
  readonly secondaryRequiredAmpacityA: number;
  readonly secondaryConductorSets: number;
  readonly secondaryConductor: ConductorSelection | null;
  readonly derivedPhaseAreaCmil: number | null;
  readonly gec: GroundingConductorPick | null;
  readonly sbj: GroundingConductorPick | null;
  readonly impedancePct: number | null;
  /** Upper-bound bolted secondary available fault current assuming an infinite primary bus (A); null when %Z omitted. */
  readonly secondaryFaultCurrentA: number | null;
}

// ------------------------------------------------------------------ core calculation

function pickPrimaryConductor(
  nec: NecEdition,
  requiredAmpacityA: number,
  designOcpdA: number | null,
  material: ConductorMaterial,
  tempC: TempRating,
  sets: number,
): ConductorSelection | null {
  const minSize: ConductorSize = material === "aluminum" ? "12" : "14";
  const parallelMin: ConductorSize = nec.tables.PARALLEL_MIN_SIZE as ConductorSize;
  const startIndex = sets > 1 ? Math.max(sizeIndex(minSize), sizeIndex(parallelMin)) : sizeIndex(minSize);

  for (let idx = startIndex; idx < CONDUCTOR_SIZES.length; idx++) {
    const size = CONDUCTOR_SIZES[idx];
    if (!size) continue;
    const amp = conductorAmpacity(nec, {
      size,
      material,
      insulationTempC: tempC,
      terminalTempC: tempC,
      ambientC: 30,
      currentCarrying: 3,
    });
    if (amp.allowable === null) continue;
    const totalA = amp.allowable * sets;
    if (totalA + 1e-9 < requiredAmpacityA) continue;
    if (designOcpdA !== null) {
      const prot = protection(nec, size, material, totalA, designOcpdA, false);
      if (!prot.ok) continue;
      return {
        size,
        label: sizeLabel(size),
        sets,
        perSetAmpacityA: amp.allowable,
        totalAmpacityA: totalA,
        protectionReason: prot.reason,
        cite: [
          ...amp.cite,
          ...prot.cite,
          ...(sets > 1 ? [necCite(nec, "parallel", `${sets} parallel sets, 1/0 AWG minimum`)] : []),
        ],
      };
    }
    return {
      size,
      label: sizeLabel(size),
      sets,
      perSetAmpacityA: amp.allowable,
      totalAmpacityA: totalA,
      protectionReason: `${round(totalA, 1)} A ≥ ${round(requiredAmpacityA, 2)} A required`,
      cite: [...amp.cite, ...(sets > 1 ? [necCite(nec, "parallel", `${sets} parallel sets, 1/0 AWG minimum`)] : [])],
    };
  }
  return null;
}

function pickSecondaryConductor(
  nec: NecEdition,
  requiredTotalAmpacityA: number,
  secondaryOcpdA: number | null,
  material: ConductorMaterial,
  tempC: TempRating,
  sets: number,
): ConductorSelection | null {
  const minSize: ConductorSize = material === "aluminum" ? "12" : "14";
  const parallelMin: ConductorSize = nec.tables.PARALLEL_MIN_SIZE as ConductorSize;
  const startIndex = sets > 1 ? Math.max(sizeIndex(minSize), sizeIndex(parallelMin)) : sizeIndex(minSize);
  const perSetRequiredA = requiredTotalAmpacityA / sets;

  for (let idx = startIndex; idx < CONDUCTOR_SIZES.length; idx++) {
    const size = CONDUCTOR_SIZES[idx];
    if (!size) continue;
    const amp = conductorAmpacity(nec, {
      size,
      material,
      insulationTempC: tempC,
      terminalTempC: tempC,
      ambientC: 30,
      currentCarrying: 3,
    });
    if (amp.allowable === null) continue;
    if (amp.allowable + 1e-9 < perSetRequiredA) continue;
    const totalA = amp.allowable * sets;
    if (secondaryOcpdA !== null) {
      // NEC 240.21(C): transformer secondary conductors must have ampacity >= secondary OCPD (no 240.4(B) next-size-up)
      // AND still respect 240.4(D) small-conductor OCPD limits when single set.
      const cap = sets === 1 ? nec.tables.SMALL_CONDUCTOR_MAX_OCPD[material][size] : undefined;
      if (cap !== undefined && secondaryOcpdA > cap) continue;
      if (totalA + 1e-9 < secondaryOcpdA) continue;
    }
    const reason =
      secondaryOcpdA !== null
        ? `${round(totalA, 1)} A total (${sets > 1 ? `${sets} × ${amp.allowable} A` : `${amp.allowable} A`}) ≥ max(125% FLA, ${secondaryOcpdA} A secondary OCPD)`
        : `${round(totalA, 1)} A total (${sets > 1 ? `${sets} × ${amp.allowable} A` : `${amp.allowable} A`}) ≥ ${round(requiredTotalAmpacityA, 2)} A required`;
    return {
      size,
      label: sizeLabel(size),
      sets,
      perSetAmpacityA: amp.allowable,
      totalAmpacityA: totalA,
      protectionReason: reason,
      cite: [
        ...amp.cite,
        necClauseCite(nec, "240.21(C)", "transformer secondary conductor ampacity not less than secondary OCPD rating"),
        ...(sets > 1 ? [necCite(nec, "parallel", `${sets} parallel sets, 1/0 AWG minimum`)] : []),
      ],
    };
  }
  return null;
}

export function sizeTransformer(nec: NecEdition, input: TransformerSizingParsed): TransformerSizingResult {
  const denomFactor = input.phases === 3 ? SQRT3 : 1;
  const primaryFlaA = (input.kva * 1000) / (denomFactor * input.primary_voltage_v);
  const secondaryFlaA = (input.kva * 1000) / (denomFactor * input.secondary_voltage_v);

  // 1. Primary & Secondary OCPD per NEC Table 450.3(B)
  let primaryOcpdPct: number;
  let primaryOcpdNote1Applied = false;
  let primaryOcpdCeilingA: number;
  let maxPrimaryOcpdA: number | null;
  let maxPrimaryOcpdFuseOnly = false;
  let recommendedMinPrimaryOcpdA: number | null = null;
  let secondaryOcpdPct: number | null = null;
  let secondaryOcpdNote1Applied = false;
  let secondaryOcpdCeilingA: number | null = null;
  let maxSecondaryOcpdA: number | null = null;
  let maxSecondaryOcpdFuseOnly = false;

  if (input.protection_method === "primary_only") {
    if (primaryFlaA >= 9) {
      primaryOcpdPct = 125;
      primaryOcpdCeilingA = 1.25 * primaryFlaA;
      const pick = nextStandardOcpdUp(nec, primaryOcpdCeilingA);
      maxPrimaryOcpdA = pick.ratingA;
      maxPrimaryOcpdFuseOnly = pick.fuseOnly;
      primaryOcpdNote1Applied = pick.ratingA !== null && pick.ratingA > primaryOcpdCeilingA + 1e-9;
    } else if (primaryFlaA >= 2) {
      primaryOcpdPct = 167;
      primaryOcpdCeilingA = 1.67 * primaryFlaA;
      const pick = prevStandardOcpdDown(nec, primaryOcpdCeilingA);
      maxPrimaryOcpdA = pick.ratingA;
      maxPrimaryOcpdFuseOnly = pick.fuseOnly;
    } else {
      primaryOcpdPct = 300;
      primaryOcpdCeilingA = 3.0 * primaryFlaA;
      const pick = prevStandardOcpdDown(nec, primaryOcpdCeilingA);
      maxPrimaryOcpdA = pick.ratingA;
      maxPrimaryOcpdFuseOnly = pick.fuseOnly;
    }
  } else {
    // primary_and_secondary: primary strictly <= 250% (no Note 1 round-up)
    primaryOcpdPct = 250;
    primaryOcpdCeilingA = 2.5 * primaryFlaA;
    const priPick = prevStandardOcpdDown(nec, primaryOcpdCeilingA);
    maxPrimaryOcpdA = priPick.ratingA;
    maxPrimaryOcpdFuseOnly = priPick.fuseOnly;

    const rawMinPri = nextStandardOcpdUp(nec, 1.25 * primaryFlaA).ratingA;
    if (rawMinPri !== null && maxPrimaryOcpdA !== null) {
      recommendedMinPrimaryOcpdA = Math.min(rawMinPri, maxPrimaryOcpdA);
    } else {
      recommendedMinPrimaryOcpdA = maxPrimaryOcpdA;
    }

    if (secondaryFlaA >= 9) {
      secondaryOcpdPct = 125;
      secondaryOcpdCeilingA = 1.25 * secondaryFlaA;
      const secPick = nextStandardOcpdUp(nec, secondaryOcpdCeilingA);
      maxSecondaryOcpdA = secPick.ratingA;
      maxSecondaryOcpdFuseOnly = secPick.fuseOnly;
      secondaryOcpdNote1Applied = secPick.ratingA !== null && secPick.ratingA > secondaryOcpdCeilingA + 1e-9;
    } else {
      secondaryOcpdPct = 167;
      secondaryOcpdCeilingA = 1.67 * secondaryFlaA;
      const secPick = prevStandardOcpdDown(nec, secondaryOcpdCeilingA);
      maxSecondaryOcpdA = secPick.ratingA;
      maxSecondaryOcpdFuseOnly = secPick.fuseOnly;
    }
  }

  // 2. Primary conductor sizing (Table 310.16 & §240.4(B)/(C)/(D))
  const primaryRequiredAmpacityA = input.primary_continuous_factor * primaryFlaA;
  const primaryConductorDesignOcpdA =
    input.protection_method === "primary_and_secondary" ? recommendedMinPrimaryOcpdA : maxPrimaryOcpdA;
  const primaryConductor = pickPrimaryConductor(
    nec,
    primaryRequiredAmpacityA,
    primaryConductorDesignOcpdA,
    input.conductor_material,
    input.insulation_temp_c,
    input.primary_conductor_sets,
  );

  // 3. Secondary conductor sizing (Table 310.16 & §240.21(C))
  const secondaryRequiredAmpacityA =
    maxSecondaryOcpdA !== null ? Math.max(1.25 * secondaryFlaA, maxSecondaryOcpdA) : 1.25 * secondaryFlaA;
  const secondaryConductor = pickSecondaryConductor(
    nec,
    secondaryRequiredAmpacityA,
    maxSecondaryOcpdA,
    input.conductor_material,
    input.insulation_temp_c,
    input.secondary_conductor_sets,
  );

  // 4. GEC (Table 250.66) & SBJ (Table 250.102(C)(1)) from equivalent derived phase conductor area
  const derivedPhaseAreaCmil = secondaryConductor
    ? nec.tables.CIRCULAR_MILS[secondaryConductor.size] * input.secondary_conductor_sets
    : null;
  const gec =
    derivedPhaseAreaCmil !== null
      ? sizeGroundingElectrodeConductor(nec, derivedPhaseAreaCmil, input.conductor_material)
      : null;
  const sbj =
    derivedPhaseAreaCmil !== null
      ? sizeSystemBondingJumper(nec, derivedPhaseAreaCmil, input.conductor_material)
      : null;

  // 5. Optional bolted secondary available fault current (upper-bound infinite-bus estimate)
  const secondaryFaultCurrentA =
    input.impedance_pct !== undefined ? secondaryFlaA / (input.impedance_pct / 100) : null;

  return {
    kva: input.kva,
    phases: input.phases,
    primaryVoltageV: input.primary_voltage_v,
    secondaryVoltageV: input.secondary_voltage_v,
    protectionMethod: input.protection_method,
    conductorMaterial: input.conductor_material,
    insulationTempC: input.insulation_temp_c,
    primaryContinuousFactor: input.primary_continuous_factor,
    primaryFlaA,
    secondaryFlaA,
    primaryOcpdPct,
    primaryOcpdNote1Applied,
    primaryOcpdCeilingA,
    maxPrimaryOcpdA,
    maxPrimaryOcpdFuseOnly,
    recommendedMinPrimaryOcpdA,
    primaryConductorDesignOcpdA,
    secondaryOcpdPct,
    secondaryOcpdNote1Applied,
    secondaryOcpdCeilingA,
    maxSecondaryOcpdA,
    maxSecondaryOcpdFuseOnly,
    primaryRequiredAmpacityA,
    primaryConductor,
    secondaryRequiredAmpacityA,
    secondaryConductorSets: input.secondary_conductor_sets,
    secondaryConductor,
    derivedPhaseAreaCmil,
    gec,
    sbj,
    impedancePct: input.impedance_pct ?? null,
    secondaryFaultCurrentA,
  };
}

export function runTransformerSizing(nec: NecEdition, input: TransformerSizingParsed): CalcOutput<TransformerSizingResult> {
  const r = sizeTransformer(nec, input);
  const table450 = necClauseCite(nec, "Table 450.3(B)", "transformers 1000 V nominal or less");
  const std240 = necCite(nec, "standard_ratings");
  const table310 = necCite(nec, "ampacity_table", `${r.conductorMaterial} ${r.insulationTempC}°C column`);
  const term110 = necCite(nec, "terminal_rating", `${r.insulationTempC}°C temperature column`);
  const matLbl = materialLabel(r.conductorMaterial);

  const values: CalcValue[] = [
    { key: "primary_fla_a", label: "Primary full-load current", value: round(r.primaryFlaA, 2), unit: "A", cite: [table450] },
    { key: "secondary_fla_a", label: "Secondary full-load current", value: round(r.secondaryFlaA, 2), unit: "A", cite: [table450] },
    { key: "primary_ocpd_pct", label: "Primary OCPD maximum percentage", value: r.primaryOcpdPct, unit: "pct", cite: [table450] },
    { key: "primary_ocpd_ceiling_a", label: "Primary OCPD raw limit", value: round(r.primaryOcpdCeilingA, 2), unit: "A", cite: [table450] },
    { key: "max_primary_ocpd_a", label: "Maximum primary OCPD", value: r.maxPrimaryOcpdA, unit: "A", cite: [table450, std240] },
    {
      key: "recommended_min_primary_ocpd_a",
      label: "Recommended minimum primary OCPD (125% inrush allowance)",
      value: r.recommendedMinPrimaryOcpdA,
      unit: "A",
      cite: [table450, std240],
    },
    {
      key: "secondary_ocpd_pct",
      label: "Secondary OCPD maximum percentage",
      value: r.secondaryOcpdPct,
      unit: "pct",
      cite: [table450],
    },
    {
      key: "secondary_ocpd_ceiling_a",
      label: "Secondary OCPD raw limit",
      value: r.secondaryOcpdCeilingA === null ? null : round(r.secondaryOcpdCeilingA, 2),
      unit: "A",
      cite: [table450],
    },
    {
      key: "max_secondary_ocpd_a",
      label: "Maximum secondary OCPD",
      value: r.maxSecondaryOcpdA,
      unit: "A",
      cite: [table450, std240],
    },
    { key: "primary_required_ampacity_a", label: "Primary required conductor ampacity", value: round(r.primaryRequiredAmpacityA, 2), unit: "A", cite: [table310] },
    {
      key: "primary_conductor",
      label: "Primary phase conductor",
      value: r.primaryConductor ? r.primaryConductor.label : null,
      unit: null,
      cite: r.primaryConductor ? r.primaryConductor.cite : [table310],
    },
    {
      key: "primary_conductor_ampacity_a",
      label: "Primary conductor allowable ampacity",
      value: r.primaryConductor ? round(r.primaryConductor.totalAmpacityA, 1) : null,
      unit: "A",
      cite: r.primaryConductor ? r.primaryConductor.cite : [table310],
    },
    { key: "secondary_required_ampacity_a", label: "Secondary required conductor ampacity", value: round(r.secondaryRequiredAmpacityA, 2), unit: "A", cite: [table310] },
    {
      key: "secondary_conductor_sets",
      label: "Secondary parallel sets",
      value: r.secondaryConductorSets,
      unit: null,
      cite: [r.secondaryConductorSets > 1 ? necCite(nec, "parallel") : table310],
    },
    {
      key: "secondary_conductor",
      label: "Secondary phase conductor (per set)",
      value: r.secondaryConductor ? r.secondaryConductor.label : null,
      unit: null,
      cite: r.secondaryConductor ? r.secondaryConductor.cite : [table310],
    },
    {
      key: "secondary_conductor_ampacity_a",
      label: "Secondary conductor total allowable ampacity",
      value: r.secondaryConductor ? round(r.secondaryConductor.totalAmpacityA, 1) : null,
      unit: "A",
      cite: r.secondaryConductor ? r.secondaryConductor.cite : [table310],
    },
    {
      key: "derived_phase_area_cmil",
      label: "Equivalent derived secondary phase area",
      value: r.derivedPhaseAreaCmil,
      unit: "cmil",
      cite: [necCite(nec, "circular_mils")],
    },
    {
      key: "gec_size",
      label: "Grounding electrode conductor (GEC)",
      value: r.gec?.size ? sizeLabel(r.gec.size) : null,
      unit: null,
      cite: r.gec ? r.gec.cite : [necClauseCite(nec, "Table 250.66")],
    },
    {
      key: "sbj_size",
      label: "System bonding jumper (SBJ)",
      value: r.sbj?.size ? sizeLabel(r.sbj.size) : null,
      unit: null,
      cite: r.sbj ? r.sbj.cite : [necClauseCite(nec, "Table 250.102(C)(1)")],
    },
    {
      key: "secondary_fault_current_a",
      label: "Upper-bound bolted secondary fault current (infinite primary bus)",
      value: r.secondaryFaultCurrentA === null ? null : Math.round(r.secondaryFaultCurrentA),
      unit: "A",
      cite: [
        necCite(
          nec,
          "interrupting_rating",
          r.secondaryFaultCurrentA !== null ? "infinite primary bus upper-bound estimate" : "impedance_pct not supplied; not checked",
        ),
      ],
    },
  ];

  const flaFormula = r.phases === 3 ? "kVA × 1000 / (√3 × V)" : "kVA × 1000 / V";
  const steps: CalcStep[] = [
    {
      label: "Full-load currents",
      detail: `${r.kva} kVA ${r.phases}-phase (${flaFormula}): I_pri = ${round(r.primaryFlaA, 2)} A at ${r.primaryVoltageV} V; I_sec = ${round(r.secondaryFlaA, 2)} A at ${r.secondaryVoltageV} V`,
      cite: [table450],
    },
    {
      label: "Primary OCPD",
      detail:
        r.protectionMethod === "primary_only"
          ? `Primary-only (${r.primaryOcpdPct}%): ${r.primaryOcpdPct}% × ${round(r.primaryFlaA, 2)} A = ${round(r.primaryOcpdCeilingA, 2)} A → max ${r.maxPrimaryOcpdA ?? "none (fractional fuse)"} A${r.primaryOcpdNote1Applied ? " (Table 450.3(B) Note 1 next higher standard rating)" : " (strict ceiling; Note 1 does not permit rounding up)"}${r.maxPrimaryOcpdFuseOnly ? " [§240.6(A) fuse rating]" : ""}`
          : `Primary & secondary (250% max, no round-up): 250% × ${round(r.primaryFlaA, 2)} A = ${round(r.primaryOcpdCeilingA, 2)} A → max ${r.maxPrimaryOcpdA ?? "none (fractional fuse)"} A${r.maxPrimaryOcpdFuseOnly ? " [§240.6(A) fuse rating]" : ""}; recommended min (125% inrush allowance) = ${r.recommendedMinPrimaryOcpdA ?? "—"} A`,
      cite: [table450, std240],
    },
    {
      label: "Secondary OCPD",
      detail:
        r.protectionMethod === "primary_only"
          ? "Not required by Table 450.3(B) (primary-only protection); verify secondary conductor protection under NEC 240.21(C)."
          : `${r.secondaryOcpdPct}% × ${round(r.secondaryFlaA, 2)} A = ${round(r.secondaryOcpdCeilingA ?? 0, 2)} A → max ${r.maxSecondaryOcpdA ?? "none (fractional fuse)"} A${r.secondaryOcpdNote1Applied ? " (Table 450.3(B) Note 1 next higher standard rating)" : " (strict ceiling; no round-up)"}${r.maxSecondaryOcpdFuseOnly ? " [§240.6(A) fuse rating]" : ""}`,
      cite: r.protectionMethod === "primary_only" ? [table450, necClauseCite(nec, "240.21(C)(1)")] : [table450, std240],
    },
    {
      label: "Primary conductor",
      detail: r.primaryConductor
        ? `Required ${r.primaryContinuousFactor} × ${round(r.primaryFlaA, 2)} A = ${round(r.primaryRequiredAmpacityA, 2)} A → ${r.primaryConductor.sets > 1 ? `${r.primaryConductor.sets} sets of ` : ""}${r.primaryConductor.label} ${matLbl} (${r.insulationTempC}°C: ${r.primaryConductor.totalAmpacityA} A); ${r.primaryConductor.protectionReason}`
        : `No ${input.primary_conductor_sets > 1 ? `${input.primary_conductor_sets} parallel sets of ` : ""}${r.conductorMaterial} conductor up to 2000 kcmil (${r.insulationTempC}°C) meets ${round(r.primaryRequiredAmpacityA, 2)} A and OCPD protection.`,
      cite: r.primaryConductor ? r.primaryConductor.cite : [table310, term110],
    },
    {
      label: "Secondary conductor",
      detail: r.secondaryConductor
        ? `Required ${round(r.secondaryRequiredAmpacityA, 2)} A${r.secondaryConductorSets > 1 ? ` / ${r.secondaryConductorSets} sets = ${round(r.secondaryRequiredAmpacityA / r.secondaryConductorSets, 2)} A/set` : ""} → ${r.secondaryConductorSets > 1 ? `${r.secondaryConductorSets} sets of ` : ""}${r.secondaryConductor.label} ${matLbl} (${r.insulationTempC}°C: ${r.secondaryConductor.totalAmpacityA} A total)`
        : `No ${r.secondaryConductorSets > 1 ? `${r.secondaryConductorSets} parallel sets of ` : ""}${r.conductorMaterial} conductor up to 2000 kcmil (${r.insulationTempC}°C) meets ${round(r.secondaryRequiredAmpacityA, 2)} A.`,
      cite: r.secondaryConductor ? r.secondaryConductor.cite : [table310, term110],
    },
    {
      label: "GEC & SBJ",
      detail:
        r.derivedPhaseAreaCmil !== null && r.gec && r.sbj
          ? `Derived secondary phase area = ${r.secondaryConductorSets > 1 ? `${r.secondaryConductorSets} × ` : ""}${r.secondaryConductor?.label} = ${Math.round(r.derivedPhaseAreaCmil).toLocaleString("en-US")} cmil → GEC ${r.gec.size ? sizeLabel(r.gec.size) : "—"} ${matLbl}${r.gec.capped ? " (Table 250.66 cap)" : ""}; SBJ ${r.sbj.size ? sizeLabel(r.sbj.size) : "—"} ${matLbl}${r.sbj.usedPercentRule ? ` (12.5% = ${Math.round(r.sbj.requiredCmil ?? 0).toLocaleString("en-US")} cmil per Table 250.102(C)(1) Note 1)` : ""}`
          : "Cannot size GEC or SBJ without a resolved secondary phase conductor.",
      cite: [...(r.gec?.cite ?? [necClauseCite(nec, "Table 250.66")]), ...(r.sbj?.cite ?? [necClauseCite(nec, "Table 250.102(C)(1)")])],
    },
    {
      label: "Bolted secondary fault current",
      detail:
        r.secondaryFaultCurrentA !== null && r.impedancePct !== null
          ? `Infinite-bus upper-bound estimate: ${round(r.secondaryFlaA, 2)} A ÷ (${r.impedancePct}% / 100) = ${Math.round(r.secondaryFaultCurrentA).toLocaleString("en-US")} A (${round(r.secondaryFaultCurrentA / 1000, 2)} kA)`
          : "Not checked: impedance_pct (%Z) was not supplied.",
      cite: r.secondaryFaultCurrentA !== null ? [necCite(nec, "interrupting_rating")] : [],
    },
  ];

  const issues: CalcIssue[] = [];

  if (r.protectionMethod === "primary_only") {
    issues.push({
      severity: "warning",
      message:
        r.phases === 3
          ? "Primary-only OCPD does NOT protect secondary conductors on 3-phase 4-wire (delta-wye) or multi-wire secondaries per NEC 240.21(C)(1). Secondary overcurrent protection per 240.21(C)(2)-(6) is required unless the transformer is a 2-wire single-phase or 3-wire delta-delta system meeting 240.21(C)(1)."
          : "Primary-only OCPD protects secondary conductors only for 2-wire single-phase secondaries per NEC 240.21(C)(1); multi-wire (e.g. 120/240 V 3-wire) secondaries require secondary overcurrent protection per 240.21(C)(2)-(6).",
      cite: [necClauseCite(nec, "240.21(C)(1)")],
    });
  } else if (
    r.recommendedMinPrimaryOcpdA !== null &&
    r.maxPrimaryOcpdA !== null &&
    r.maxPrimaryOcpdA > r.recommendedMinPrimaryOcpdA &&
    r.primaryConductor !== null
  ) {
    issues.push({
      severity: "info",
      message: `Primary conductor ${r.primaryConductor.sets > 1 ? `${r.primaryConductor.sets}× ` : ""}${r.primaryConductor.label} ${matLbl} is sized for ${r.primaryContinuousFactor}× FLA and protected by the recommended ${r.recommendedMinPrimaryOcpdA} A primary OCPD. If a larger primary OCPD up to the ${r.maxPrimaryOcpdA} A Table 450.3(B) maximum is installed, verify or upsize the primary conductor per NEC 240.4.`,
      cite: [table450, necCite(nec, "next_size_up")],
    });
  }

  if (r.maxPrimaryOcpdA === null) {
    issues.push({
      severity: "error",
      message: `Primary OCPD ceiling (${round(r.primaryOcpdCeilingA, 2)} A) is outside NEC 240.6(A) standard ratings (1 A to 6000 A); use a listed fractional-ampere fuse (or parallel transformer / split design) complying with Table 450.3(B).`,
      cite: [table450, std240],
    });
  } else if (r.maxPrimaryOcpdFuseOnly) {
    issues.push({
      severity: "info",
      message: `Maximum primary OCPD (${r.maxPrimaryOcpdA} A) is below 15 A and corresponds to an NEC 240.6(A) standard fuse rating (standard inverse-time circuit breaker ratings start at 15 A).`,
      cite: [std240],
    });
  }

  if (r.protectionMethod === "primary_and_secondary" && r.maxSecondaryOcpdA === null) {
    issues.push({
      severity: "error",
      message: `Secondary OCPD ceiling (${round(r.secondaryOcpdCeilingA ?? 0, 2)} A) is outside NEC 240.6(A) standard ratings (1 A to 6000 A).`,
      cite: [table450, std240],
    });
  } else if (r.maxSecondaryOcpdFuseOnly && r.maxSecondaryOcpdA !== null) {
    issues.push({
      severity: "info",
      message: `Maximum secondary OCPD (${r.maxSecondaryOcpdA} A) is below 15 A and corresponds to an NEC 240.6(A) standard fuse rating.`,
      cite: [std240],
    });
  }

  if (r.primaryConductor === null) {
    issues.push({
      severity: "error",
      message: `No ${input.primary_conductor_sets > 1 ? `${input.primary_conductor_sets} parallel sets of ` : ""}${r.conductorMaterial} conductor up to 2000 kcmil (${r.insulationTempC}°C) carries ${round(r.primaryRequiredAmpacityA, 2)} A under NEC 240.4; increase primary_conductor_sets.`,
      cite: [table310],
    });
  }

  if (r.secondaryConductor === null) {
    issues.push({
      severity: "error",
      message: `No ${r.secondaryConductorSets > 1 ? `${r.secondaryConductorSets} parallel sets of ` : ""}${r.conductorMaterial} conductor up to 2000 kcmil (${r.insulationTempC}°C) carries ${round(r.secondaryRequiredAmpacityA, 2)} A; increase secondary_conductor_sets.`,
      cite: [table310],
    });
  }

  if (r.sbj && r.sbj.size === null && r.sbj.requiredCmil !== null) {
    issues.push({
      severity: "error",
      message: `Required SBJ area (${Math.round(r.sbj.requiredCmil).toLocaleString("en-US")} cmil, 12.5% of derived phase area) exceeds a single 2000 kcmil conductor; use parallel bonding jumpers or bus bar sized per NEC 250.102(C)(2).`,
      cite: r.sbj.cite,
    });
  }

  if (r.insulationTempC === 90) {
    issues.push({
      severity: "warning",
      message: "90°C Table 310.16 column selected: per NEC 110.14(C), equipment terminations are typically listed for 60°C (≤ 100 A) or 75°C (> 100 A). Confirm all terminations are listed and marked for 90°C, or use insulation_temp_c: 75.",
      cite: [term110],
    });
  }

  if (r.primaryContinuousFactor < 1.25) {
    issues.push({
      severity: "info",
      message: `Primary continuous-load factor explicitly set to ${r.primaryContinuousFactor} (non-continuous basis); verify no continuous load portion requires 125% per NEC 215.2(A)(1).`,
      cite: [necCite(nec, "feeder_conductor")],
    });
  }

  if (r.secondaryFaultCurrentA === null) {
    issues.push({
      severity: "info",
      message: "Not checked: bolted secondary available fault current was not calculated because impedance_pct (%Z) was omitted. Supply impedance_pct from the transformer nameplate for an upper-bound infinite-bus estimate.",
      cite: [],
    });
  } else {
    issues.push({
      severity: "info",
      message: `Secondary fault current (${Math.round(r.secondaryFaultCurrentA).toLocaleString("en-US")} A) is an upper-bound infinite primary bus estimate (I_FLA,sec / (%Z / 100)) that neglects primary source impedance, feeder impedance, X/R ratio, and motor contribution.`,
      cite: [necCite(nec, "interrupting_rating")],
    });
  }

  return { values, steps, issues, detail: r };
}

export const TRANSFORMER_SIZING_EXAMPLE: TransformerSizingInput = {
  kva: 75,
  phases: 3,
  primary_voltage_v: 480,
  secondary_voltage_v: 208,
  protection_method: "primary_and_secondary",
  conductor_material: "copper",
  insulation_temp_c: 75,
};

function necFromContext(ctx: CalcContext): NecEdition {
  if (!isNecEdition(ctx.code)) {
    throw new Error("electrical.transformer_sizing needs the NEC code pack; the registry resolves it before running.");
  }
  return ctx.code;
}

export const TRANSFORMER_SIZING_CALC = defineCalc({
  id: TRANSFORMER_SIZING_CALC_ID,
  version: TRANSFORMER_SIZING_CALC_VERSION,
  domain: "electrical",
  title: "Transformer OCPD, conductor, GEC & SBJ sizing (NEC Article 450)",
  summary:
    "For dry-type or liquid-filled transformers 1000 V nominal or less (NEC Table 450.3(B)): primary and secondary full-load currents, maximum primary and secondary overcurrent protection (240.6(A), Table 450.3(B) Note 1 round-up rules vs strict ceilings, plus 125% primary inrush allowance and 240.21(C)(1) primary-only secondary warning), Table 310.16 primary and secondary conductors (including parallel sets per 310.10(G)), Grounding Electrode Conductor (Table 250.66) and System Bonding Jumper (Table 250.102(C)(1) including the 12.5% rule), and optional upper-bound infinite-bus bolted secondary fault current when %Z is supplied.",
  codeFamily: "nec",
  needsModel: false,
  input: transformerSizingInputSchema,
  example: TRANSFORMER_SIZING_EXAMPLE,
  references: TRANSFORMER_SIZING_REFERENCES,
  run: (input, ctx) => runTransformerSizing(necFromContext(ctx), input),
});
