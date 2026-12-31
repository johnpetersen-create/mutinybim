// SPDX-License-Identifier: Apache-2.0
import { defineCalc } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { RESIDENTIAL_PACK_ID } from "../ids";
import { round2, round4 } from "../shared";
import {
  ROOF_FOUNDATION_CALC,
  ROOF_FOUNDATION_VERIFY_NOTICE,
} from "./parameters";

export const crawlspaceVentilationInput = z.strictObject({
  crawlspace_area_ft2: z.number().positive(),
  class_1_vapor_retarder: z.boolean().default(false),
  vent_net_free_area_in2: z.number().positive(),
  vent_count_installed: z.number().int().nonnegative().optional(),
  has_mechanical_ventilation: z.boolean().default(false),
  unvented_conditioned: z.boolean().default(false),
});

export type CrawlspaceVentilationInput = z.output<typeof crawlspaceVentilationInput>;

export interface CrawlspaceVentilationResult {
  readonly governingRatio: "1:150" | "1:1500" | "exempt";
  readonly ratioDenominator: 150 | 1500 | null;
  readonly codeSection: "IRC R408.1" | "IRC R408.2" | "IRC R408.3";
  readonly requiredNfaFt2: number;
  readonly requiredNfaIn2: number;
  readonly minVentCountByArea: number;
  readonly minVentCount: number;
  readonly ventNetFreeAreaIn2: number;
  readonly installedVentCount: number | null;
  readonly installedNfaIn2: number | null;
  readonly crossVentilationMet: boolean | null;
  readonly areaMet: boolean | null;
  readonly status: "pass" | "fail";
}

export function computeCrawlspaceVentilationR408(
  input: CrawlspaceVentilationInput,
): CrawlspaceVentilationResult {
  if (input.unvented_conditioned || input.has_mechanical_ventilation) {
    return {
      governingRatio: "exempt",
      ratioDenominator: null,
      codeSection: "IRC R408.3",
      requiredNfaFt2: 0,
      requiredNfaIn2: 0,
      minVentCountByArea: 0,
      minVentCount: 0,
      ventNetFreeAreaIn2: round2(input.vent_net_free_area_in2),
      installedVentCount: input.vent_count_installed ?? null,
      installedNfaIn2:
        input.vent_count_installed !== undefined
          ? round2(input.vent_count_installed * input.vent_net_free_area_in2)
          : null,
      crossVentilationMet: true,
      areaMet: true,
      status: "pass",
    };
  }

  const ratioDenominator: 150 | 1500 = input.class_1_vapor_retarder ? 1500 : 150;
  const governingRatio: "1:150" | "1:1500" = input.class_1_vapor_retarder ? "1:1500" : "1:150";
  const codeSection: "IRC R408.1" | "IRC R408.2" = input.class_1_vapor_retarder ? "IRC R408.2" : "IRC R408.1";

  const rawRequiredFt2 = input.crawlspace_area_ft2 / ratioDenominator;
  const rawRequiredIn2 = rawRequiredFt2 * 144;
  const minVentCountByArea = Math.ceil(rawRequiredIn2 / input.vent_net_free_area_in2 - 1e-9);
  const minVentCount = rawRequiredIn2 > 0 ? Math.max(2, minVentCountByArea) : 0;

  const installedVentCount = input.vent_count_installed ?? null;
  const installedNfaIn2 =
    installedVentCount !== null ? installedVentCount * input.vent_net_free_area_in2 : null;
  const areaMet = installedNfaIn2 !== null ? installedNfaIn2 + 1e-6 >= rawRequiredIn2 : null;
  const crossVentilationMet =
    installedVentCount !== null ? installedVentCount >= Math.min(2, minVentCount) : null;
  const status: "pass" | "fail" =
    installedVentCount === null || (areaMet === true && crossVentilationMet === true) ? "pass" : "fail";

  return {
    governingRatio,
    ratioDenominator,
    codeSection,
    requiredNfaFt2: round4(rawRequiredFt2),
    requiredNfaIn2: round2(rawRequiredIn2),
    minVentCountByArea,
    minVentCount,
    ventNetFreeAreaIn2: round2(input.vent_net_free_area_in2),
    installedVentCount,
    installedNfaIn2: installedNfaIn2 !== null ? round2(installedNfaIn2) : null,
    crossVentilationMet,
    areaMet,
    status,
  };
}

export const CRAWLSPACE_VENTILATION_EXAMPLE: z.input<typeof crawlspaceVentilationInput> = {
  crawlspace_area_ft2: 672,
  class_1_vapor_retarder: true,
  vent_net_free_area_in2: 50,
  vent_count_installed: 2,
};

export const CRAWLSPACE_VENTILATION_R408_CALC = defineCalc({
  id: ROOF_FOUNDATION_CALC.crawlspaceVentilationR408,
  version: "1.0.0",
  domain: RESIDENTIAL_PACK_ID,
  title: "Crawlspace under-floor ventilation (IRC R408.1 / R408.2)",
  summary:
    "Computes required net free ventilating area and minimum vent unit count for unconditioned crawlspaces using IRC R408.1 (1:150) or R408.2 (1:1500 with Class I vapor retarder), including the 2-vent cross-ventilation minimum.",
  codeFamily: null,
  needsModel: false,
  input: crawlspaceVentilationInput,
  example: CRAWLSPACE_VENTILATION_EXAMPLE,
  run(raw) {
    const input = crawlspaceVentilationInput.parse(raw);
    const result = computeCrawlspaceVentilationR408(input);
    const cite = {
      source: "method" as const,
      code: result.codeSection,
      edition: "2021",
      clause: result.codeSection.replace("IRC ", ""),
      detail: ROOF_FOUNDATION_VERIFY_NOTICE,
      text: `${result.codeSection} under-floor ventilation screening (${result.governingRatio}) — ${ROOF_FOUNDATION_VERIFY_NOTICE}`,
    };

    const issues: {
      readonly severity: "error" | "warning" | "info";
      readonly message: string;
      readonly cite: readonly typeof cite[];
    }[] = [];

    if (result.installedVentCount !== null && result.areaMet === false && result.installedNfaIn2 !== null) {
      issues.push({
        severity: "error",
        message: `Installed vent net free area (${result.installedNfaIn2.toFixed(2)} in²) is below required ${result.requiredNfaIn2.toFixed(2)} in² under ${result.codeSection} (${result.governingRatio}).`,
        cite: [cite],
      });
    }
    if (result.installedVentCount !== null && result.crossVentilationMet === false) {
      issues.push({
        severity: "error",
        message: `Only ${result.installedVentCount} crawlspace vent provided; minimum 2 vents are required for cross-ventilation under ${result.codeSection}.`,
        cite: [cite],
      });
    }

    return {
      values: [
        { key: "status", label: "Screening status", value: result.status, unit: null, cite: [cite] },
        { key: "governing_ratio", label: "Governing ventilation ratio", value: result.governingRatio, unit: null, cite: [cite] },
        { key: "required_nfa_ft2", label: "Required net free area (ft²)", value: result.requiredNfaFt2, unit: "ft2" as const, cite: [cite] },
        { key: "required_nfa_in2", label: "Required net free area (in²)", value: result.requiredNfaIn2, unit: "in2" as const, cite: [cite] },
        { key: "min_vent_count", label: "Minimum vent count", value: result.minVentCount, unit: "ea" as const, cite: [cite] },
        ...(result.installedNfaIn2 !== null
          ? [{ key: "installed_nfa_in2", label: "Installed net free area (in²)", value: result.installedNfaIn2, unit: "in2" as const, cite: [cite] }]
          : []),
      ],
      steps: [
        {
          label: "Ratio selection",
          detail:
            result.governingRatio === "exempt"
              ? "Conditioned/unvented or mechanically ventilated crawlspace is exempt from passive vent area sizing (IRC R408.3)."
              : `${result.codeSection} governs at ${result.governingRatio} (${input.class_1_vapor_retarder ? "Class I vapor retarder present" : "no Class I vapor retarder"}).`,
          cite: [cite],
        },
        {
          label: "Required area and unit count",
          detail:
            result.governingRatio === "exempt"
              ? "0 in² passive venting required."
              : `A_req = ${input.crawlspace_area_ft2} / ${result.ratioDenominator} = ${result.requiredNfaFt2.toFixed(4)} ft² = ${result.requiredNfaIn2.toFixed(2)} in²; at ${result.ventNetFreeAreaIn2.toFixed(2)} in²/vent → ${result.minVentCountByArea} by area, ${result.minVentCount} minimum with cross-ventilation.`,
          cite: [cite],
        },
      ],
      issues,
      detail: result,
    };
  },
});

export const ROOF_FOUNDATION_CALCS = [CRAWLSPACE_VENTILATION_R408_CALC] as const;
