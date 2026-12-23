// SPDX-License-Identifier: Apache-2.0
import { defineCalc, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { catalogElementId } from "@permitzip/bim-kernel";
import { z } from "zod";
import type { VentilationCite } from "../kernel-seam";
import { designOfRecord, IAQ_DESIGN_TYPE, iaqDesignSchema, type IaqDesign } from "./design";
import { evaluateIaq, iaqFigure, type IaqResult } from "./evaluate";
import { iaqSystemOf } from "./model";
import { indoorAirQualityTables, type IaqTables } from "./tables";
import { CONCENTRATION_LABEL } from "./units";

/**
 * The engineered-ventilation calculation on the calc plugin interface: a
 * contaminant mass balance over the zones of one unit, and two tests that are
 * reported apart. A unit in the model gives its zones and airflows, or the
 * zones are stated by hand; the design itself is stated or read from its saved
 * record.
 */

export const IAQ_CALC_VERSION = "1.0.0";

const input = z
  .strictObject({
    design: iaqDesignSchema.optional().describe("The contaminants, air cleaners and airflows to test."),
    saved: z.string().trim().min(1).max(80).optional().describe("The name of an indoor air quality design saved in the model."),
  })
  .refine((v) => (v.design === undefined) !== (v.saved === undefined), { message: "Give design, or saved with the name of a saved one, not both" });

const asCitation = (c: VentilationCite): Citation => ({ source: "code", code: c.code, edition: c.edition, clause: c.clause, text: c.text });

export interface IaqCalcDetail extends IaqResult {
  readonly tables: IaqTables;
}

/** Runs a design on the unit it names or on its own zones. */
export function indoorAirQualityOf(elements: Parameters<typeof iaqSystemOf>[0], design: IaqDesign): IaqCalcDetail {
  const { system, issues } = iaqSystemOf(elements, design);
  const result = evaluateIaq(design, system);
  const all = { ...result, issues: [...issues, ...result.issues] };
  return { ...all, tables: indoorAirQualityTables(all) };
}

const refused = (message: string): { values: CalcValue[]; steps: CalcStep[]; issues: CalcIssue[]; detail: IaqCalcDetail | null } => ({ values: [], steps: [], issues: [{ severity: "error", message, cite: [] }], detail: null });

export const indoorAirQualityCalc = defineCalc({
  id: "mech.indoor_air_quality",
  version: IAQ_CALC_VERSION,
  domain: "mechanical",
  title: "Engineered ventilation: contaminant mass balance and tests",
  summary:
    "Steady-state contaminant balance over the zones of one recirculating unit, for any number of contaminants, with outdoor air, recirculated air, exhaust, Ez and air cleaners that have test data. Reports two tests apart: IMC 403.2's exception (no contaminant's highest zone above what the 403.3 outdoor air gives with no cleaning, and the least outdoor air that passes) and the ASHRAE 62.1 Indoor Air Quality Procedure limits and mixtures of a stated edition. Emission rates and outdoor levels are inputs with their sources. A cleaner with no test for a contaminant gets no credit.",
  codeFamily: null,
  needsModel: true,
  input,
  example: {
    design: {
      system: "RTU-1",
      zones: [{ id: "z1", name: "Classroom", people: 25, areaFt2: 1000, supplyCfm: 1000 }],
      codeOutdoorAirCfm: 370,
      outdoorAirCfm: 185,
      contaminants: [{ id: "formaldehyde", outdoor: { value: 3.71, source: "Trane IAQ-WPR001B-EN, Table 3" }, perArea: { value: 59.2, unit: "ug/h/m2", source: "Trane IAQ-WPR001B-EN, Table 3" } }],
    },
  },
  run: (args, ctx) => {
    const elements = ctx.model?.elements ?? null;
    let design = args.design;
    if (args.saved !== undefined) {
      const record = elements?.[catalogElementId(IAQ_DESIGN_TYPE, args.saved)];
      if (record?.kind !== "service_catalog") return refused(`No indoor air quality design named "${args.saved}" is saved in this model. Save it with mechanical.saveIndoorAirQualityDesign. In a script, include "service_catalog" in reads.kinds.`);
      const read = designOfRecord(record.entry);
      if (typeof read === "string") return refused(`The saved design "${args.saved}" can't be read: ${read}`);
      design = read;
    }
    if (!design) return refused("Give a design.");
    const detail = indoorAirQualityOf(elements, design);
    const { equivalence: eq, iaqProcedure: iaqp } = detail;
    const eqCite = [asCitation(eq.cite)];
    const iaqCite = (iaqp?.cites ?? []).map(asCitation);
    const flow = (key: string, label: string, v: number | null, cite: readonly Citation[]): CalcValue => ({ key, label, value: v === null ? null : round(v, 1), unit: "cfm", cite });
    const values: CalcValue[] = [
      { key: "equivalence", label: "Equivalence to the 403.3 rate", value: eq.outcome, unit: null, cite: eqCite },
      { key: "iaq_procedure", label: "ASHRAE 62.1 IAQ procedure limits", value: iaqp?.outcome ?? null, unit: null, cite: iaqCite },
      flow("code_oa_cfm", "Outdoor air by the 403.3 rates", eq.codeOutdoorAirCfm, eqCite),
      flow("proposed_oa_cfm", "Proposed outdoor air", eq.proposedOutdoorAirCfm, []),
      flow("lowest_oa_cfm", "Least outdoor air that passes the equivalence test", eq.lowestOutdoorAirCfm, eqCite),
      { key: "set_by", label: "Set by", value: eq.setBy, unit: null, cite: [] },
    ];
    const steps: CalcStep[] = [
      { label: "Test 1: equivalence", detail: eq.text, cite: eqCite },
      ...(iaqp ? [{ label: "Test 2: IAQ procedure", detail: iaqp.text, cite: iaqCite }] : []),
      ...detail.contaminants.flatMap((c): CalcStep[] => {
        const u = CONCENTRATION_LABEL[c.unit];
        return c.atCodeRate && c.atProposed ? [{ label: c.name, detail: `Outdoors ${iaqFigure(c.outdoor ?? 0)} ${u}. Highest zone ${iaqFigure(c.atCodeRate.peak)} ${u} (${c.atCodeRate.peakZone}) at the 403.3 rate and ${iaqFigure(c.atProposed.peak)} ${u} (${c.atProposed.peakZone}) as proposed.`, cite: [] }] : [];
      }),
      ...detail.notes.map((note) => ({ label: "Note", detail: note, cite: [] })),
    ];
    return { values, steps, issues: detail.issues.map((i) => ({ severity: i.severity, message: i.message, cite: i.cite.map(asCitation) })), detail };
  },
});

export const INDOOR_AIR_QUALITY_CALCS = [indoorAirQualityCalc] as const;
