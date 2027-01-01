// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { LPD_COMPLIANCE_CALC_ID, LPD_COMPLIANCE_CALC_VERSION } from "./lpd-compliance-id";
import {
  isLpdBuildingType,
  isLpdSpaceType,
  LPD_BUILDING_AREA_TABLE,
  LPD_BUILDING_TYPES,
  LPD_CODE_EDITIONS,
  LPD_EDITION_META,
  LPD_SPACE_TYPE_TABLE,
  LPD_SPACE_TYPES,
  lpdCodeCite,
  lpdOverrideCite,
  MAX_PAF_FACTOR,
  type LpdBuildingType,
  type LpdCodeEdition,
  type LpdSpaceType,
} from "./lpd-compliance-tables";
import { LPD_COMPLIANCE_REFERENCES } from "./lpd-compliance-references";

export { LPD_COMPLIANCE_CALC_ID, LPD_COMPLIANCE_CALC_VERSION } from "./lpd-compliance-id";

export const LPD_ADDITIONAL_CATEGORIES = [
  "retail_display",
  "decorative",
  "videoconferencing",
  "rcr_adjustment",
  "other",
] as const;
export type LpdAdditionalAllowanceCategory = (typeof LPD_ADDITIONAL_CATEGORIES)[number];

const nonEmptySource = z
  .string()
  .trim()
  .min(1, "Give a non-empty source naming the code table, amendment, or basis.")
  .max(240);

const fixtureItemSchema = z
  .object({
    label: z.string().trim().min(1, "Give a luminaire label.").max(120),
    count: z.number().int().min(1, "Fixture count must be a positive integer.").max(100_000),
    watts_each: z.number().finite().min(0, "Fixture wattage cannot be negative.").max(100_000),
  })
  .strict();

const allowanceOverrideSchema = z
  .object({
    value: z.number().finite().positive("Allowance override must be greater than zero (W/ft²).").max(20),
    source: nonEmptySource,
  })
  .strict();

const additionalAllowanceSchema = z
  .object({
    value: z.number().finite().min(0, "Additional lighting power allowance cannot be negative.").max(1e7),
    source: nonEmptySource,
    category: z.enum(LPD_ADDITIONAL_CATEGORIES),
  })
  .strict();

const spaceTypeSchema = z
  .string()
  .trim()
  .min(1, "Give a space_type.")
  .transform((val, ctx): LpdSpaceType => {
    if (isLpdSpaceType(val)) return val;
    ctx.addIssue({
      code: "custom",
      message: `Unknown space_type "${val}". Supported space types: ${LPD_SPACE_TYPES.join(", ")}`,
    });
    return z.NEVER;
  });

const buildingTypeSchema = z
  .string()
  .trim()
  .min(1, "Give a building_type.")
  .transform((val, ctx): LpdBuildingType => {
    if (isLpdBuildingType(val)) return val;
    ctx.addIssue({
      code: "custom",
      message: `Unknown building_type "${val}". Supported building types: ${LPD_BUILDING_TYPES.join(", ")}`,
    });
    return z.NEVER;
  });

const lpdSpaceInputSchema = z
  .object({
    id: z.string().trim().min(1, "Give a non-empty space id.").max(80),
    name: z.string().trim().min(1, "Give a non-empty space name.").max(120),
    space_type: spaceTypeSchema,
    area_sqft: z.number().finite().positive("Space area_sqft must be greater than zero.").max(1e8),
    connected_watts: z.number().finite().min(0, "connected_watts cannot be negative.").max(1e8).optional(),
    fixtures: z.array(fixtureItemSchema).min(1, "fixtures must contain at least one entry when supplied.").max(500).optional(),
    allowance_override: allowanceOverrideSchema.optional(),
    rcr: z.number().finite().positive("Room Cavity Ratio (rcr) must be greater than zero.").max(50).optional(),
    additional_allowance_w: additionalAllowanceSchema.optional(),
  })
  .strict()
  .superRefine((space, ctx) => {
    const hasWatts = space.connected_watts !== undefined;
    const hasFixtures = space.fixtures !== undefined;
    if (!hasWatts && !hasFixtures) {
      ctx.addIssue({
        code: "custom",
        path: ["connected_watts"],
        message: `Space "${space.id}" needs either connected_watts or an itemized fixtures list.`,
      });
    } else if (hasWatts && hasFixtures) {
      ctx.addIssue({
        code: "custom",
        path: ["fixtures"],
        message: `Space "${space.id}" specifies both connected_watts and fixtures; give one or the other so connected power is unambiguous.`,
      });
    }
  });

const pafCreditInputSchema = z
  .object({
    space_id: z.string().trim().min(1, "Give the space_id receiving this control PAF credit.").max(80),
    factor: z
      .number()
      .finite()
      .positive("PAF factor must be greater than zero.")
      .max(MAX_PAF_FACTOR, `PAF factor cannot exceed ${MAX_PAF_FACTOR} (conservative ASHRAE 90.1 Table 9.6.3 cap).`),
    control_type: z.string().trim().min(1, "Give a control_type describing the lighting control.").max(120),
    source: nonEmptySource,
    controlled_watts: z.number().finite().min(0, "controlled_watts cannot be negative.").max(1e8).optional(),
  })
  .strict();

export const lpdComplianceInputSchema = z
  .object({
    edition: z.enum(LPD_CODE_EDITIONS, {
      message: `Specify edition: one of ${LPD_CODE_EDITIONS.join(", ")}.`,
    }),
    method: z.enum(["building_area", "space_by_space"], {
      message: 'Specify method: "building_area" or "space_by_space".',
    }),
    project_name: z.string().trim().min(1).max(160).optional(),
    // Building-area method fields
    building_type: buildingTypeSchema.optional(),
    area_sqft: z.number().finite().positive("area_sqft must be greater than zero.").max(1e8).optional(),
    connected_watts: z.number().finite().min(0, "connected_watts cannot be negative.").max(1e8).optional(),
    fixtures: z.array(fixtureItemSchema).min(1, "fixtures must contain at least one entry when supplied.").max(500).optional(),
    allowance_override: allowanceOverrideSchema.optional(),
    // Space-by-space method fields
    spaces: z.array(lpdSpaceInputSchema).min(1, "Provide at least one space for space_by_space method.").max(200).optional(),
    paf_credits: z.array(pafCreditInputSchema).max(200).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.method === "building_area") {
      if (data.spaces !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["spaces"],
          message: 'Mixed method inputs: "spaces" is only valid with method "space_by_space", not "building_area".',
        });
      }
      if (data.paf_credits !== undefined && data.paf_credits.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["paf_credits"],
          message: 'Control PAF credits apply under the Space-by-Space Method ("space_by_space"), not "building_area".',
        });
      }
      if (data.building_type === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["building_type"],
          message: `Building-Area Method requires building_type. Supported building types: ${LPD_BUILDING_TYPES.join(", ")}`,
        });
      }
      if (data.area_sqft === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["area_sqft"],
          message: "Building-Area Method requires positive area_sqft.",
        });
      }
      const hasWatts = data.connected_watts !== undefined;
      const hasFixtures = data.fixtures !== undefined;
      if (!hasWatts && !hasFixtures) {
        ctx.addIssue({
          code: "custom",
          path: ["connected_watts"],
          message: "Building-Area Method requires either connected_watts or an itemized fixtures list.",
        });
      } else if (hasWatts && hasFixtures) {
        ctx.addIssue({
          code: "custom",
          path: ["fixtures"],
          message: "Specify either connected_watts or fixtures for building_area, not both.",
        });
      }
      return;
    }

    // Space-by-space method checks
    for (const forbidden of ["building_type", "area_sqft", "connected_watts", "fixtures", "allowance_override"] as const) {
      if (data[forbidden] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [forbidden],
          message: `Mixed method inputs: "${forbidden}" is only valid with method "building_area", not "space_by_space".`,
        });
      }
    }
    if (!data.spaces || data.spaces.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["spaces"],
        message: 'Space-by-Space Method requires a non-empty "spaces" array.',
      });
      return;
    }
    const seenSpaceIds = new Set<string>();
    const spaceConnectedMap = new Map<string, number>();
    for (const [idx, sp] of data.spaces.entries()) {
      if (seenSpaceIds.has(sp.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["spaces", idx, "id"],
          message: `Duplicate space id "${sp.id}". Every space must have a unique id.`,
        });
      }
      seenSpaceIds.add(sp.id);
      const cw = sp.connected_watts ?? (sp.fixtures ?? []).reduce((acc, f) => acc + f.count * f.watts_each, 0);
      spaceConnectedMap.set(sp.id, cw);
    }
    if (data.paf_credits) {
      const seenPafSpaces = new Set<string>();
      for (const [idx, credit] of data.paf_credits.entries()) {
        if (!seenSpaceIds.has(credit.space_id)) {
          ctx.addIssue({
            code: "custom",
            path: ["paf_credits", idx, "space_id"],
            message: `PAF credit references unknown space_id "${credit.space_id}". Known spaces: ${[...seenSpaceIds].join(", ")}.`,
          });
          continue;
        }
        if (seenPafSpaces.has(credit.space_id)) {
          ctx.addIssue({
            code: "custom",
            path: ["paf_credits", idx, "space_id"],
            message: `Duplicate PAF credit for space_id "${credit.space_id}". Supply at most one consolidated PAF credit per space.`,
          });
        }
        seenPafSpaces.add(credit.space_id);
        const spaceW = spaceConnectedMap.get(credit.space_id) ?? 0;
        if (credit.controlled_watts !== undefined && credit.controlled_watts > spaceW) {
          ctx.addIssue({
            code: "custom",
            path: ["paf_credits", idx, "controlled_watts"],
            message: `PAF controlled_watts (${credit.controlled_watts} W) exceeds space "${credit.space_id}" connected lighting power (${spaceW} W).`,
          });
        }
      }
    }
  });

export type LpdComplianceInput = z.input<typeof lpdComplianceInputSchema>;
export type LpdComplianceParsedInput = z.output<typeof lpdComplianceInputSchema>;

export interface LpdMetric {
  readonly value: number;
  readonly unit: string;
  readonly basis: string;
}

export interface LpdFixtureSummary {
  readonly label: string;
  readonly count: number;
  readonly watts_each: number;
  readonly total_watts: number;
}

export interface LpdSpaceEvaluation {
  readonly id: string;
  readonly name: string;
  readonly space_type: LpdSpaceType | LpdBuildingType;
  readonly space_type_label: string;
  readonly area_sqft: number;
  readonly allowance_w_sqft: number;
  readonly allowance_basis: string;
  readonly base_allowed_w: number;
  readonly additional_allowance_w: number;
  readonly additional_allowance_category: LpdAdditionalAllowanceCategory | null;
  readonly additional_allowance_source: string | null;
  readonly allowed_w: number;
  readonly connected_w: number;
  readonly paf_credit_w: number;
  readonly paf_control_type: string | null;
  readonly paf_factor: number | null;
  readonly paf_source: string | null;
  readonly effective_connected_w: number;
  readonly actual_lpd_w_sqft: number;
  readonly effective_lpd_w_sqft: number;
  readonly delta_w: number;
  readonly utilization: number;
  readonly over_space_budget: boolean;
  readonly status: "PASS" | "OVER_SPACE_ALLOWANCE";
  readonly rcr: number | null;
  readonly rcr_threshold: number | null;
  readonly rcr_exceeds_threshold: boolean;
  readonly fixtures: readonly LpdFixtureSummary[];
  readonly unit: "W";
  readonly basis: string;
}

export interface LpdOverBudgetSpace {
  readonly id: string;
  readonly name: string;
  readonly space_type: string;
  readonly allowed_w: number;
  readonly effective_connected_w: number;
  readonly excess_w: number;
  readonly utilization: number;
}

export interface LpdComplianceResult {
  readonly edition: LpdCodeEdition;
  readonly edition_label: string;
  readonly method: "building_area" | "space_by_space";
  readonly project_name: string | null;
  readonly status: "PASS" | "FAIL";
  readonly status_basis: string;
  readonly spaces: readonly LpdSpaceEvaluation[];
  readonly over_budget_spaces: readonly LpdOverBudgetSpace[];
  readonly warnings: readonly string[];
  readonly total_area_sqft: number;
  readonly total_connected_w: number;
  readonly total_paf_credit_w: number;
  readonly total_effective_connected_w: number;
  readonly total_additional_allowance_w: number;
  readonly total_allowed_w: number;
  readonly overall_actual_lpd_w_sqft: number;
  readonly overall_effective_lpd_w_sqft: number;
  readonly overall_allowed_lpd_w_sqft: number;
  readonly power_margin_w: number;
  readonly percent_below_code: number;
  readonly utilization: number;
  readonly metrics: {
    readonly total_area: LpdMetric;
    readonly total_connected_power: LpdMetric;
    readonly total_paf_credit: LpdMetric;
    readonly total_effective_connected_power: LpdMetric;
    readonly total_allowed_power: LpdMetric;
    readonly overall_actual_lpd: LpdMetric;
    readonly overall_effective_lpd: LpdMetric;
    readonly overall_allowed_lpd: LpdMetric;
    readonly power_margin: LpdMetric;
    readonly percent_below_code: LpdMetric;
    readonly utilization: LpdMetric;
  };
}

const PASS_EPSILON_W = 1e-9;

function resolveConnectedWatts(
  connectedWatts: number | undefined,
  fixtures: readonly { readonly label: string; readonly count: number; readonly watts_each: number }[] | undefined,
): { readonly connectedW: number; readonly fixtureRows: readonly LpdFixtureSummary[] } {
  if (connectedWatts !== undefined) {
    return { connectedW: connectedWatts, fixtureRows: [] };
  }
  const fixtureRows = (fixtures ?? []).map((f) => ({
    label: f.label,
    count: f.count,
    watts_each: f.watts_each,
    total_watts: f.count * f.watts_each,
  }));
  const connectedW = fixtureRows.reduce((sum, f) => sum + f.total_watts, 0);
  return { connectedW, fixtureRows };
}

/** Deterministic ASHRAE 90.1 / IECC interior lighting power density compliance engine. */
export function evaluateLpdCompliance(input: LpdComplianceParsedInput): LpdComplianceResult {
  const meta = LPD_EDITION_META[input.edition];
  const warnings: string[] = [];
  const spaces: LpdSpaceEvaluation[] = [];

  if (input.method === "building_area") {
    const bType = input.building_type;
    const areaSqft = input.area_sqft;
    if (bType === undefined || areaSqft === undefined) {
      throw new Error("Building-Area Method requires building_type and area_sqft.");
    }
    const row = LPD_BUILDING_AREA_TABLE[bType];
    const allowanceWPerSqft = input.allowance_override?.value ?? row.lpd[input.edition];
    const allowanceBasis = input.allowance_override
      ? `Override ${allowanceWPerSqft} W/ft² (${input.allowance_override.source})`
      : `${meta.label} ${meta.buildingAreaTable}, ${row.label} (${allowanceWPerSqft} W/ft²)`;
    const { connectedW, fixtureRows } = resolveConnectedWatts(input.connected_watts, input.fixtures);
    const allowedW = allowanceWPerSqft * areaSqft;
    const actualLpd = connectedW / areaSqft;
    const deltaW = allowedW - connectedW;
    const utilization = connectedW / allowedW;
    const over = connectedW > allowedW + PASS_EPSILON_W;

    spaces.push({
      id: "building",
      name: input.project_name ?? row.label,
      space_type: bType,
      space_type_label: row.label,
      area_sqft: areaSqft,
      allowance_w_sqft: allowanceWPerSqft,
      allowance_basis: allowanceBasis,
      base_allowed_w: allowedW,
      additional_allowance_w: 0,
      additional_allowance_category: null,
      additional_allowance_source: null,
      allowed_w: allowedW,
      connected_w: connectedW,
      paf_credit_w: 0,
      paf_control_type: null,
      paf_factor: null,
      paf_source: null,
      effective_connected_w: connectedW,
      actual_lpd_w_sqft: actualLpd,
      effective_lpd_w_sqft: actualLpd,
      delta_w: deltaW,
      utilization,
      over_space_budget: over,
      status: over ? "OVER_SPACE_ALLOWANCE" : "PASS",
      rcr: null,
      rcr_threshold: null,
      rcr_exceeds_threshold: false,
      fixtures: fixtureRows,
      unit: "W",
      basis: allowanceBasis,
    });
  } else {
    const pafBySpace = new Map((input.paf_credits ?? []).map((c) => [c.space_id, c]));
    for (const sp of input.spaces ?? []) {
      const row = LPD_SPACE_TYPE_TABLE[sp.space_type];
      const allowanceWPerSqft = sp.allowance_override?.value ?? row.lpd[input.edition];
      const allowanceBasis = sp.allowance_override
        ? `Override ${allowanceWPerSqft} W/ft² (${sp.allowance_override.source})`
        : `${meta.label} ${meta.spaceBySpaceTable}, ${row.label} (${allowanceWPerSqft} W/ft²)`;
      const { connectedW, fixtureRows } = resolveConnectedWatts(sp.connected_watts, sp.fixtures);
      const baseAllowedW = allowanceWPerSqft * sp.area_sqft;
      const addW = sp.additional_allowance_w?.value ?? 0;
      const allowedW = baseAllowedW + addW;
      const paf = pafBySpace.get(sp.id);
      const controlledW = paf ? (paf.controlled_watts ?? connectedW) : 0;
      const pafCreditW = paf ? controlledW * paf.factor : 0;
      const effectiveConnectedW = connectedW - pafCreditW;
      const actualLpd = connectedW / sp.area_sqft;
      const effectiveLpd = effectiveConnectedW / sp.area_sqft;
      const deltaW = allowedW - effectiveConnectedW;
      const utilization = effectiveConnectedW / allowedW;
      const over = effectiveConnectedW > allowedW + PASS_EPSILON_W;
      const rcrVal = sp.rcr;
      const rcrExceeds = rcrVal !== undefined && row.rcrThreshold !== null && rcrVal > row.rcrThreshold;

      if (rcrExceeds && rcrVal !== undefined) {
        warnings.push(
          `Space "${sp.id}" (${sp.name}): RCR ${round(rcrVal, 2)} exceeds ${meta.label} ${meta.spaceBySpaceTable} threshold ${row.rcrThreshold}. If permitted by the adopted code, supply an explicit additional_allowance_w with source; no RCR bonus is auto-added.`,
        );
      }

      const basisParts = [allowanceBasis];
      if (sp.additional_allowance_w && addW > 0) {
        basisParts.push(`+${round(addW, 2)} W ${sp.additional_allowance_w.category} (${sp.additional_allowance_w.source})`);
      }
      if (paf) {
        basisParts.push(`PAF -${round(pafCreditW, 2)} W (${paf.control_type}, factor ${paf.factor}, ${paf.source})`);
      }

      spaces.push({
        id: sp.id,
        name: sp.name,
        space_type: sp.space_type,
        space_type_label: row.label,
        area_sqft: sp.area_sqft,
        allowance_w_sqft: allowanceWPerSqft,
        allowance_basis: allowanceBasis,
        base_allowed_w: baseAllowedW,
        additional_allowance_w: addW,
        additional_allowance_category: sp.additional_allowance_w?.category ?? null,
        additional_allowance_source: sp.additional_allowance_w?.source ?? null,
        allowed_w: allowedW,
        connected_w: connectedW,
        paf_credit_w: pafCreditW,
        paf_control_type: paf?.control_type ?? null,
        paf_factor: paf?.factor ?? null,
        paf_source: paf?.source ?? null,
        effective_connected_w: effectiveConnectedW,
        actual_lpd_w_sqft: actualLpd,
        effective_lpd_w_sqft: effectiveLpd,
        delta_w: deltaW,
        utilization,
        over_space_budget: over,
        status: over ? "OVER_SPACE_ALLOWANCE" : "PASS",
        rcr: sp.rcr ?? null,
        rcr_threshold: row.rcrThreshold,
        rcr_exceeds_threshold: rcrExceeds,
        fixtures: fixtureRows,
        unit: "W",
        basis: basisParts.join("; "),
      });
    }
  }

  const totalAreaSqft = spaces.reduce((s, r) => s + r.area_sqft, 0);
  const totalConnectedW = spaces.reduce((s, r) => s + r.connected_w, 0);
  const totalPafCreditW = spaces.reduce((s, r) => s + r.paf_credit_w, 0);
  const totalEffectiveConnectedW = spaces.reduce((s, r) => s + r.effective_connected_w, 0);
  const totalAdditionalW = spaces.reduce((s, r) => s + r.additional_allowance_w, 0);
  const totalAllowedW = spaces.reduce((s, r) => s + r.allowed_w, 0);
  const overallActualLpd = totalConnectedW / totalAreaSqft;
  const overallEffectiveLpd = totalEffectiveConnectedW / totalAreaSqft;
  const overallAllowedLpd = totalAllowedW / totalAreaSqft;
  const powerMarginW = totalAllowedW - totalEffectiveConnectedW;
  const utilization = totalEffectiveConnectedW / totalAllowedW;
  const percentBelowCode = (1 - utilization) * 100;
  const pass = totalEffectiveConnectedW <= totalAllowedW + PASS_EPSILON_W;
  const status: "PASS" | "FAIL" = pass ? "PASS" : "FAIL";

  const overBudgetSpaces: LpdOverBudgetSpace[] = spaces
    .filter((s) => s.over_space_budget)
    .map((s) => ({
      id: s.id,
      name: s.name,
      space_type: s.space_type,
      allowed_w: round(s.allowed_w, 2),
      effective_connected_w: round(s.effective_connected_w, 2),
      excess_w: round(s.effective_connected_w - s.allowed_w, 2),
      utilization: round(s.utilization, 4),
    }));

  if (input.method === "space_by_space" && overBudgetSpaces.length > 0) {
    const names = overBudgetSpaces.map((s) => `${s.id} (${s.name}: +${s.excess_w} W over ${s.allowed_w} W)`).join(", ");
    if (pass) {
      warnings.push(
        `${meta.label} ${meta.tradeOffClause} space-by-space trade-off active: ${overBudgetSpaces.length} space(s) exceed individual space allowance (${names}), offset by under-budget spaces in the building total (+${round(powerMarginW, 2)} W net margin).`,
      );
    } else {
      warnings.push(
        `Building exceeds allowed interior lighting power by ${round(-powerMarginW, 2)} W (utilization ${round(utilization * 100, 2)}%). Over-allowance space(s): ${names}.`,
      );
    }
  } else if (!pass) {
    warnings.push(
      `Building connected lighting power (${round(totalEffectiveConnectedW, 2)} W) exceeds ${meta.label} ${meta.buildingAreaTable} allowance (${round(totalAllowedW, 2)} W) by ${round(-powerMarginW, 2)} W.`,
    );
  }

  const tableLabel = input.method === "building_area" ? meta.buildingAreaTable : meta.spaceBySpaceTable;
  const methodBasis = `${meta.label} ${tableLabel} (${input.method === "building_area" ? "Building-Area Method" : "Space-by-Space Method"})`;
  const statusBasis = pass
    ? `${round(totalEffectiveConnectedW, 2)} W <= ${round(totalAllowedW, 2)} W (${round(percentBelowCode, 2)}% below ${methodBasis})`
    : `${round(totalEffectiveConnectedW, 2)} W > ${round(totalAllowedW, 2)} W (${round(-powerMarginW, 2)} W over ${methodBasis})`;

  return {
    edition: input.edition,
    edition_label: meta.label,
    method: input.method,
    project_name: input.project_name ?? null,
    status,
    status_basis: statusBasis,
    spaces,
    over_budget_spaces: overBudgetSpaces,
    warnings,
    total_area_sqft: totalAreaSqft,
    total_connected_w: totalConnectedW,
    total_paf_credit_w: totalPafCreditW,
    total_effective_connected_w: totalEffectiveConnectedW,
    total_additional_allowance_w: totalAdditionalW,
    total_allowed_w: totalAllowedW,
    overall_actual_lpd_w_sqft: overallActualLpd,
    overall_effective_lpd_w_sqft: overallEffectiveLpd,
    overall_allowed_lpd_w_sqft: overallAllowedLpd,
    power_margin_w: powerMarginW,
    percent_below_code: percentBelowCode,
    utilization,
    metrics: {
      total_area: { value: round(totalAreaSqft, 2), unit: "ft2", basis: "Sum of evaluated gross/space lighted floor areas" },
      total_connected_power: { value: round(totalConnectedW, 2), unit: "W", basis: "Sum of declared connected luminaire input wattage before control PAF credits" },
      total_paf_credit: { value: round(totalPafCreditW, 2), unit: "W", basis: totalPafCreditW > 0 ? `${meta.label} ${meta.pafTable} explicit control PAF credits` : "No control PAF credits claimed" },
      total_effective_connected_power: { value: round(totalEffectiveConnectedW, 2), unit: "W", basis: "Connected luminaire power minus explicit control PAF credits" },
      total_allowed_power: { value: round(totalAllowedW, 2), unit: "W", basis: `${methodBasis}${totalAdditionalW > 0 ? ` plus ${round(totalAdditionalW, 2)} W explicit additional allowance` : ""}` },
      overall_actual_lpd: { value: round(overallActualLpd, 3), unit: "W/ft2", basis: "Total connected watts divided by total evaluated area" },
      overall_effective_lpd: { value: round(overallEffectiveLpd, 3), unit: "W/ft2", basis: "Effective connected watts (after PAF) divided by total evaluated area" },
      overall_allowed_lpd: { value: round(overallAllowedLpd, 3), unit: "W/ft2", basis: `Total allowed watts divided by total evaluated area (${methodBasis})` },
      power_margin: { value: round(powerMarginW, 2), unit: "W", basis: "Total allowed watts minus effective connected watts (positive = spare budget)" },
      percent_below_code: { value: round(percentBelowCode, 2), unit: "%", basis: "(1 - effective connected watts / allowed watts) x 100" },
      utilization: { value: round(utilization, 4), unit: "ratio", basis: "Effective connected watts / allowed watts (<= 1.000 complies)" },
    },
  };
}

export function runLpdCompliance(input: LpdComplianceParsedInput): CalcOutput<LpdComplianceResult> {
  const detail = evaluateLpdCompliance(input);
  const meta = LPD_EDITION_META[input.edition];
  const tableClause = input.method === "building_area" ? meta.buildingAreaTable : meta.spaceBySpaceTable;
  const primaryCite = lpdCodeCite(
    input.edition,
    tableClause,
    input.method === "building_area" ? "Building-Area Method" : "Space-by-Space Method",
  );
  const tradeOffCite = lpdCodeCite(input.edition, meta.tradeOffClause, "Space-by-Space interior lighting power trade-off");
  const pafCite = lpdCodeCite(input.edition, meta.pafTable, "Control Power Adjustment Factors (PAF)");

  const overrideCites: Citation[] = [];
  if (input.method === "building_area" && input.allowance_override) {
    overrideCites.push(lpdOverrideCite("Building allowance override", input.allowance_override.source));
  } else if (input.method === "space_by_space") {
    for (const sp of input.spaces ?? []) {
      if (sp.allowance_override) overrideCites.push(lpdOverrideCite(`Space ${sp.id} allowance override`, sp.allowance_override.source));
      if (sp.additional_allowance_w) overrideCites.push(lpdOverrideCite(`Space ${sp.id} additional allowance (${sp.additional_allowance_w.category})`, sp.additional_allowance_w.source));
    }
    for (const c of input.paf_credits ?? []) {
      overrideCites.push(lpdOverrideCite(`Space ${c.space_id} PAF (${c.control_type})`, c.source));
    }
  }

  const allowanceCites = [primaryCite, ...overrideCites];
  const complianceCites = [
    primaryCite,
    ...(input.method === "space_by_space" ? [tradeOffCite] : []),
    ...(detail.total_paf_credit_w > 0 ? [pafCite] : []),
    ...overrideCites,
  ];

  const values: CalcValue[] = [
    { key: "total_area_sqft", label: "Total lighted floor area", value: round(detail.total_area_sqft, 2), unit: "ft2", cite: [primaryCite] },
    { key: "total_connected_w", label: "Total connected lighting power", value: round(detail.total_connected_w, 2), unit: "W", cite: [primaryCite] },
    { key: "total_paf_credit_w", label: "Control PAF power credit", value: round(detail.total_paf_credit_w, 2), unit: "W", cite: detail.total_paf_credit_w > 0 ? [pafCite, ...overrideCites] : [pafCite] },
    { key: "total_effective_connected_w", label: "Effective connected lighting power", value: round(detail.total_effective_connected_w, 2), unit: "W", cite: complianceCites },
    { key: "total_allowed_w", label: "Total allowed lighting power", value: round(detail.total_allowed_w, 2), unit: "W", cite: allowanceCites },
    { key: "overall_actual_lpd_w_sqft", label: "Overall actual LPD (connected)", value: round(detail.overall_actual_lpd_w_sqft, 3), unit: "W/ft2", cite: [primaryCite] },
    { key: "overall_effective_lpd_w_sqft", label: "Overall effective LPD (after PAF)", value: round(detail.overall_effective_lpd_w_sqft, 3), unit: "W/ft2", cite: complianceCites },
    { key: "overall_allowed_lpd_w_sqft", label: "Overall allowed LPD", value: round(detail.overall_allowed_lpd_w_sqft, 3), unit: "W/ft2", cite: allowanceCites },
    { key: "power_margin_w", label: "Power margin (allowed - effective)", value: round(detail.power_margin_w, 2), unit: "W", cite: complianceCites },
    { key: "percent_below_code", label: "Percent below code allowance", value: round(detail.percent_below_code, 2), unit: "%", cite: complianceCites },
    { key: "utilization", label: "Power budget utilization", value: round(detail.utilization, 4), unit: "ratio", cite: complianceCites },
    { key: "status", label: "LPD compliance status", value: detail.status, unit: null, cite: complianceCites },
  ];

  const steps: CalcStep[] = [
    ...detail.spaces.map((sp) => ({
      label: `${sp.id} — ${sp.name}`,
      detail:
        `${round(sp.area_sqft, 1)} ft² × ${sp.allowance_w_sqft} W/ft²` +
        `${sp.additional_allowance_w > 0 ? ` + ${round(sp.additional_allowance_w, 1)} W add'l` : ""} = ${round(sp.allowed_w, 2)} W allowed; ` +
        `connected ${round(sp.connected_w, 2)} W` +
        `${sp.paf_credit_w > 0 ? ` - ${round(sp.paf_credit_w, 2)} W PAF = ${round(sp.effective_connected_w, 2)} W effective` : ""} ` +
        `(actual ${round(sp.actual_lpd_w_sqft, 3)} W/ft², Δ ${round(sp.delta_w, 2)} W, ${sp.status}).`,
      cite: [primaryCite],
    })),
    {
      label: "Building LPD compliance total",
      detail:
        `Effective connected ${round(detail.total_effective_connected_w, 2)} W vs allowed ${round(detail.total_allowed_w, 2)} W ` +
        `across ${round(detail.total_area_sqft, 1)} ft² ` +
        `(${round(detail.overall_effective_lpd_w_sqft, 3)} vs ${round(detail.overall_allowed_lpd_w_sqft, 3)} W/ft², ` +
        `margin ${round(detail.power_margin_w, 2)} W, ${round(detail.percent_below_code, 2)}% below code) → ${detail.status}.`,
      cite: complianceCites,
    },
  ];

  const issues: CalcIssue[] = detail.warnings.map((message) => ({
    severity: "warning",
    message,
    cite: complianceCites,
  }));
  issues.push({
    severity: "info",
    message: `Interior LPD power budget check only under ${meta.label} ${tableClause}; mandatory lighting controls (occupant sensors, daylight responsiveness, automatic shutoff) and exterior lighting power must be verified separately against the adopted energy code.`,
    cite: [primaryCite],
  });

  return { values, steps, issues, detail };
}

export const LPD_COMPLIANCE_EXAMPLE: LpdComplianceInput = {
  edition: "ashrae_90_1_2022",
  method: "space_by_space",
  project_name: "North Office Suite",
  spaces: [
    {
      id: "S-101",
      name: "Open Office",
      space_type: "office_open_plan",
      area_sqft: 2000,
      fixtures: [{ label: "2x4 LED Troffer", count: 30, watts_each: 32 }],
    },
    {
      id: "S-102",
      name: "Conference Room",
      space_type: "conference_meeting",
      area_sqft: 400,
      fixtures: [
        { label: "Linear Pendant", count: 6, watts_each: 45 },
        { label: "6-in Downlight", count: 10, watts_each: 12 },
      ],
    },
    {
      id: "S-103",
      name: "Corridor",
      space_type: "corridor",
      area_sqft: 500,
      fixtures: [{ label: "LED Downlight", count: 12, watts_each: 14 }],
    },
    {
      id: "S-104",
      name: "Lobby",
      space_type: "lobby",
      area_sqft: 300,
      connected_watts: 210,
    },
  ],
};

export const lpdComplianceCalc = defineCalc({
  id: LPD_COMPLIANCE_CALC_ID,
  version: LPD_COMPLIANCE_CALC_VERSION,
  domain: "electrical",
  title: "Interior Lighting Power Density (LPD) compliance (ASHRAE 90.1 / IECC)",
  summary:
    "Deterministic ASHRAE 90.1-2022 / 90.1-2019 / IECC 2021 Interior Lighting Power Density (LPD) compliance calculation for Building-Area Method (Table 9.5.1 / C405.3.2(1)) and Space-by-Space Method (Table 9.5.2.1-1 / 9.6.1 / C405.3.2(2)), including itemized luminaire wattage, explicit additional interior lighting power allowances, space-by-space trade-off accounting, RCR threshold review flags, and optional Control Power Adjustment Factor (PAF) credits.",
  codeFamily: null,
  needsModel: false,
  input: lpdComplianceInputSchema,
  example: LPD_COMPLIANCE_EXAMPLE,
  references: LPD_COMPLIANCE_REFERENCES,
  run: (input) => runLpdCompliance(input),
});
