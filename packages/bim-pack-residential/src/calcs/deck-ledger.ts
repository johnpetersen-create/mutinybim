// SPDX-License-Identifier: Apache-2.0
import { defineCalc } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { RESIDENTIAL_CALC, RESIDENTIAL_PACK_ID } from "../ids";
import { resolveResidentialThresholds } from "../provisions/thresholds";
import { deckGravity } from "../decks/gravity";
import { round2 } from "../shared";

/**
 * Pure statics check for a residential wood deck ledger: computes tributary
 * linear reaction and required fastener spacing directly from **stated**
 * single-fastener shear capacity, loads, and span. No span or fastener tables
 * are copied here; supply allowable capacities and optional span limits from
 * your adopted code or manufacturer documentation.
 */
export const deckLedgerInput = z.strictObject({
  deck_joist_span_ft: z.number().positive(),
  fastener_capacity_lbf: z.number().positive(),
  fastener_label: z.string().min(1).max(80).default("stated fastener"),
  live_load_psf: z.number().positive().optional(),
  snow_load_psf: z.number().nonnegative().optional().describe("Ground snow load for the site, psf (IRC R507.1)."),
  dead_load_psf: z.number().nonnegative().optional(),
  max_joist_span_ft: z.number().positive().optional(),
  max_fastener_spacing_in: z.number().positive().optional(),
  /** The closest spacing the fastener's own documentation allows. */
  min_fastener_spacing_in: z.number().positive().optional(),
  ledger_band_depth_in: z.number().positive().optional(),
  ledger_length_ft: z.number().positive().optional(),
  end_edge_distance_in: z.number().min(0).default(2),
});

export type DeckLedgerInput = z.output<typeof deckLedgerInput>;

export const DECK_LEDGER_EXAMPLE: z.input<typeof deckLedgerInput> = {
  deck_joist_span_ft: 10,
  fastener_capacity_lbf: 625,
  fastener_label: "1/2 in. through-bolt (stated)",
  max_joist_span_ft: 14,
  max_fastener_spacing_in: 36,
  ledger_band_depth_in: 9.25,
  ledger_length_ft: 16,
};

export interface DeckLedgerDetail {
  readonly status: "pass" | "fail";
  readonly governingLiveOrSnowPsf: number;
  readonly totalLoadPsf: number;
  readonly tributaryWidthFt: number;
  readonly ledgerLineLoadPlf: number;
  readonly requiredSpacingIn: number;
  readonly designSpacingIn: number;
  readonly demandPerFastenerLbf: number;
  readonly minFastenerCount: number | null;
  readonly spanOk: boolean;
  /** The stated capacity carries the load at a whole-inch spacing. */
  readonly capacityOk: boolean;
  /** The design spacing is no closer than the stated minimum. */
  readonly minSpacingOk: boolean;
  readonly bandDepthOk: boolean;
  readonly provisionSetId: string;
}

export const DECK_LEDGER_CALC = defineCalc({
  id: RESIDENTIAL_CALC.deckLedgerPrescriptive,
  version: "2.2.0",
  domain: RESIDENTIAL_PACK_ID,
  title: "Wood deck ledger reaction & fastener spacing (stated capacity)",
  summary:
    "Computes deck ledger tributary linear load, required fastener spacing, and minimum fastener count from stated single-fastener allowable shear capacity and loads. No code tables are embedded; verify capacities and local amendments for permit work.",
  codeFamily: null,
  needsModel: false,
  // A model it is given only says which code and place apply.
  readsGivenModel: true,
  modelKinds: ["determination"],
  input: deckLedgerInput,
  example: DECK_LEDGER_EXAMPLE,
  run(raw, ctx) {
    const input = deckLedgerInput.parse(raw);
    const thresholds = resolveResidentialThresholds(ctx.model);
    const livePsf = input.live_load_psf ?? thresholds.deckLedger.defaultLiveLoadPsf;
    const deadPsf = input.dead_load_psf ?? thresholds.deckLedger.defaultDeadLoadPsf;
    const { governingLiveOrSnowPsf, totalLoadPsf: totalPsf } = deckGravity(livePsf, deadPsf, input.snow_load_psf);

    const tributaryWidthFt = input.deck_joist_span_ft / 2;
    const linePlf = totalPsf * tributaryWidthFt;
    const capacitySpacingIn = (input.fastener_capacity_lbf / linePlf) * 12;
    const ledgerLineLoadPlf = round2(linePlf);
    const requiredSpacingIn = round2(capacitySpacingIn);
    const designSpacingIn = Math.floor(Math.min(capacitySpacingIn, input.max_fastener_spacing_in ?? Infinity) + 1e-9);

    const spanOk =
      input.max_joist_span_ft === undefined || input.deck_joist_span_ft <= input.max_joist_span_ft + 1e-6;
    const bandDepthOk =
      input.ledger_band_depth_in === undefined ||
      input.ledger_band_depth_in + 1e-6 >= thresholds.deckLedger.minLedgerDepthIn;

    const clearLedgerIn =
      input.ledger_length_ft !== undefined
        ? Math.max(0, input.ledger_length_ft * 12 - 2 * input.end_edge_distance_in)
        : null;
    const minFastenerCount =
      clearLedgerIn !== null && designSpacingIn > 0
        ? Math.max(2, Math.ceil(clearLedgerIn / designSpacingIn - 1e-9) + 1)
        : null;

    // Even spacing between the specified ends. Each end fastener also carries
    // the portion outside the first/last fastener. Group capacity can hide that overload.
    const pitchIn = clearLedgerIn !== null && minFastenerCount !== null ? clearLedgerIn / (minFastenerCount - 1) : designSpacingIn;
    const minSpacingOk = input.min_fastener_spacing_in === undefined || pitchIn + 1e-6 >= input.min_fastener_spacing_in;
    const endWidthIn = clearLedgerIn === null ? 0 : input.end_edge_distance_in + pitchIn / 2;
    const demand = linePlf * Math.max(minFastenerCount === 2 ? 0 : pitchIn, endWidthIn) / 12;
    const demandPerFastenerLbf = round2(designSpacingIn > 0 ? demand : input.fastener_capacity_lbf);
    const totalDemand = linePlf * (input.ledger_length_ft ?? 0);
    const groupCapacity = (minFastenerCount ?? 0) * input.fastener_capacity_lbf;
    const capacityOk = designSpacingIn > 0 && groupCapacity + 1e-6 >= totalDemand && clearLedgerIn !== 0 && demand <= input.fastener_capacity_lbf + 1e-6;

    const cite = {
      source: "method" as const,
      code: "Simple-span tributary statics (IRC R507 defaults)",
      edition: "2021",
      clause: "R507.9.1 (screening)",
      detail: thresholds.notice,
      text: `Simple-span deck ledger tributary reaction using stated fastener capacity — ${thresholds.notice}`,
    };

    const issues: {
      readonly severity: "error" | "warning" | "info";
      readonly message: string;
      readonly cite: readonly typeof cite[];
    }[] = [];

    if (!spanOk) {
      issues.push({
        severity: "error",
        message: `Deck joist span ${input.deck_joist_span_ft} ft exceeds the stated maximum joist span ${input.max_joist_span_ft} ft; check the joist sizing in a separate calculation.`,
        cite: [cite],
      });
    }
    if (!capacityOk && designSpacingIn > 0) {
      issues.push({
        severity: "error",
        message: clearLedgerIn === 0
          ? "The stated end distances leave no length for fasteners."
          : groupCapacity + 1e-6 >= totalDemand
            ? `End fastener demand ${demandPerFastenerLbf} lbf exceeds ${input.fastener_capacity_lbf} lbf at the stated end distance. Verify the end layout or increase capacity.`
            : `${minFastenerCount} fasteners carry ${groupCapacity} lbf combined, below the ${totalDemand} lbf ledger demand. Reduce spacing or increase capacity.`,
        cite: [cite],
      });
    }
    if (designSpacingIn <= 0 || !minSpacingOk) {
      const needs = `${input.fastener_label} (${input.fastener_capacity_lbf} lbf each) at ${ledgerLineLoadPlf} plf needs a spacing of ${requiredSpacingIn.toFixed(2)} in. o.c. or closer`;
      const limit = designSpacingIn <= 0 ? "less than 1 in." : `and the design spacing of ${round2(pitchIn)} in. is closer than the stated minimum of ${input.min_fastener_spacing_in} in.`;
      issues.push({
        severity: "error",
        message: `${needs}, ${limit} Use a fastener with more capacity or a shorter joist span, and check the connection in a separate calculation.`,
        cite: [cite],
      });
    }
    if (!bandDepthOk) {
      issues.push({
        severity: "error",
        message: `Ledger/band depth ${input.ledger_band_depth_in} in. is below minimum screening depth ${thresholds.deckLedger.minLedgerDepthIn} in.`,
        cite: [cite],
      });
    }

    const status: DeckLedgerDetail["status"] = spanOk && capacityOk && minSpacingOk && bandDepthOk ? "pass" : "fail";

    return {
      values: [
        { key: "status", label: "Vertical fastener check only", value: status, unit: null, cite: [cite] },
        { key: "ledger_line_load", label: "Ledger tributary line load", value: ledgerLineLoadPlf, unit: "plf" as const, cite: [cite] },
        { key: "required_spacing", label: "Max spacing from stated capacity", value: requiredSpacingIn, unit: "in" as const, cite: [cite] },
        { key: "design_spacing", label: "Whole-inch spacing limit", value: designSpacingIn, unit: "in" as const, cite: [cite] },
        { key: "fastener_demand", label: "Governing fastener demand", value: demandPerFastenerLbf, unit: "lbf" as const, cite: [cite] },
        ...(minFastenerCount !== null
          ? [{ key: "min_fastener_count", label: "Minimum fasteners along ledger", value: minFastenerCount, unit: "ea" as const, cite: [cite] }]
          : []),
      ],
      steps: [
        {
          label: "Separate lateral load path (IRC R507.9.2)",
          detail: "Vertical shear does not establish lateral restraint. Verify the lateral connection to the primary structure or a load path to ground." +
            (input.snow_load_psf === undefined ? " Ground snow load not checked. Enter the site value before using this spacing." : ""),
          cite: [{ ...cite, clause: "R507.9.2" }],
        },
        {
          label: "Tributary line load (IRC R507.1)",
          detail: `w = (max(${livePsf} live, ${input.snow_load_psf ?? "unstated"} ground snow) + ${deadPsf} dead) psf × (${input.deck_joist_span_ft} / 2) ft = ${ledgerLineLoadPlf} plf.`,
          cite: [cite],
        },
        {
          label: "Fastener spacing",
          detail: `s_req = (${input.fastener_capacity_lbf} lbf / ${ledgerLineLoadPlf} plf) × 12 in/ft = ${requiredSpacingIn.toFixed(2)} in. o.c. (whole-inch limit ${designSpacingIn} in. o.c., layout pitch ${round2(pitchIn)} in., governing demand ${demandPerFastenerLbf} lbf per fastener).`,
          cite: [cite],
        },
      ],
      issues,
      detail: {
        status,
        governingLiveOrSnowPsf,
        totalLoadPsf: totalPsf,
        tributaryWidthFt,
        ledgerLineLoadPlf,
        requiredSpacingIn,
        designSpacingIn,
        demandPerFastenerLbf,
        minFastenerCount,
        spanOk,
        capacityOk,
        minSpacingOk,
        bandDepthOk,
        provisionSetId: thresholds.provisionSetId,
      },
    };
  },
});
