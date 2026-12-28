// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { iaqDesignSchema, iaqFigure, indoorAirQualityOf, type IaqCalcDetail, type IaqDesignInput } from "@permitzip/bim-pack-mechanical";
import { SCHOOL_VENTILATION, schoolVentilationStudy, type SeedRunner } from "./showcase-school-ventilation";
import { showcaseTable } from "./showcase-table";

/**
 * M-314: the school wing of M-306 with less outdoor air than IMC 403.3 asks
 * for, tested by contaminant balance. The zones, people, areas, airflows and
 * the 403.3 rate are read from the three rooms and RTU-S1; the contaminants
 * and cleaners are stated below. One case has a cleaner with test data and the
 * other an ionizer with a claim and no test.
 *
 * Outdoor levels and emission rates are a published worked example's (Trane
 * IAQ-WPR001B-EN, May 2026, Table 3) and the CO2 rate is NIST's. The cleaners
 * are made up. As on M-306, the rooms are drawn in a copy that isn't saved.
 */
export const SCHOOL_AIR_QUALITY = { sheetId: "sheet-m314-indoor-air-quality", outdoorAirCfm: 1600 } as const;
const { sheetId } = SCHOOL_AIR_QUALITY;

const PAPER = "Trane IAQ-WPR001B-EN (May 2026), Table 3";
const MADE_UP = "Made up for the Showcase, not a product";
/** Id, outdoor level, µg/h given off per m² and the share the made-up bed removes in one pass when new. */
const LISTED = [
  ["acetaldehyde", 1.77, 16.5, 0.45],
  ["acetone", 5.7, 37.7, 0.45],
  ["benzene", 3.83, 0.21, 0.8],
  ["dichloromethane", 0, 1.18, 0.55],
  ["formaldehyde", 3.71, 59.2, 0.4],
  ["naphthalene", 2.1, 0.38, 0.55],
  ["phenol", 2.31, 6.25, 0.55],
  ["tetrachloroethylene", 4.07, 0.14, 0.55],
  ["toluene", 4.15, 3.84, 0.8],
  ["xylene", 2.61, 3.13, 0.25],
  ["carbon_monoxide", 0.001, 0, 0.25],
  ["pm25", 5.7, 0, 0.1],
  ["ozone", 1.2, 0, 0.25],
] as const;

const CLEANERS = {
  bed: {
    id: "bed", name: "Sorbent bed", position: "supply",
    removal: LISTED.map(([contaminant, , , fraction]) => ({ contaminant, fraction, ...(contaminant === "formaldehyde" ? { endOfLife: 0.15 } : {}), test: { method: "ASHRAE 145.2", conditions: "Full airflow", source: MADE_UP } })),
    ozone: { mgPerHour: 0, source: MADE_UP },
  },
  ionizer: { id: "ionizer", name: "Ionizer", position: "supply", removal: LISTED.map(([contaminant]) => ({ contaminant, fraction: 0.9 })) },
} satisfies Record<string, NonNullable<IaqDesignInput["cleaners"]>[number]>;

const design = (cleaner: keyof typeof CLEANERS): IaqDesignInput => ({
  unitId: SCHOOL_VENTILATION.unitId,
  outdoorAirCfm: SCHOOL_AIR_QUALITY.outdoorAirCfm,
  contaminants: [
    ...LISTED.map(([id, value, perM2]) => ({ id, outdoor: { value, source: PAPER }, perArea: { value: perM2, unit: "ug/h/m2" as const, source: PAPER } })),
    { id: "co2", outdoor: { value: 425, source: "Assumed" }, perPerson: { value: 0.003, unit: "L/s", source: "Persily and de Jonge (NIST), 2017, Table 2" } },
  ],
  cleaners: [CLEANERS[cleaner]],
  iaqProcedure: { edition: "ashrae_62_1_2025" },
});

/** Both cases on M-306's rooms, with the art room's fan at 900 cfm. */
export function schoolAirQualityStudy(model: ModelState, run: SeedRunner): { readonly tested: IaqCalcDetail; readonly untested: IaqCalcDetail } {
  const { elements } = schoolVentilationStudy(model, run).fanRaised;
  const of = (cleaner: keyof typeof CLEANERS): IaqCalcDetail => indoorAirQualityOf(elements, iaqDesignSchema.parse(design(cleaner)));
  return { tested: of("bed"), untested: of("ionizer") };
}

type Table = NonNullable<IaqCalcDetail["tables"]["iaqProcedure"]>;
const lines = (heads: readonly string[], rows: readonly (readonly string[])[]): string[] => [heads.join(" | "), ...rows.map((r) => r.map((c) => c || "—").join(" | "))];
const pick = (t: Table, keys: readonly string[]): string[][] => t.rows.map((r) => keys.map((k) => r[k] ?? ""));

/** The sheet: inputs and the balance on the left, the two tests on the right. */
export function showcaseIndoorAirQualitySheet(model: ModelState, run: SeedRunner): readonly Command[] {
  const { tested, untested } = schoolAirQualityStudy(model, run);
  const { tables: t } = tested;
  if (!t.iaqProcedure) throw new Error("The indoor air quality study asks for an edition of ASHRAE 62.1");
  const note = (key: string, x: number, y: number, width: number, title: string, body: readonly string[]): Command => ({
    type: "create_text_note", itemId: `note-m314-${key}`, ownerId: sheetId, at: { x, y }, width, textSize: 3,
    paragraphs: [{ runs: [{ text: title, bold: true }] }, ...body.filter((line) => line !== "").map((line) => ({ runs: [{ text: line }] }))],
  });
  const table = (key: string, x: number, y: number, width: number, title: string, body: readonly string[]): Command => showcaseTable(sheetId, `note-m314-${key}`, 2.6, x, y, width, title, body);
  const shown = new Set(["formaldehyde", "co2"]);
  const balance = tested.contaminants.filter((c) => shown.has(c.id)).flatMap((c) => tested.system.zones.map((z, i) => [c.name, UNIT[c.unit], z.name, ...[c.atCodeRate, c.atProposed].map((s) => fmt(s?.zones[i]?.value)), fmt(c.atProposed?.supply), fmt(c.atProposed?.return)]));
  const claims = new Map(untested.contaminants.map((c) => [c.name, c] as const));
  const test1 = t.equivalence.rows.map((r) => {
    const other = claims.get(r.contaminant ?? "");
    return [r.contaminant ?? "", r.unit ?? "", r.code ?? "", r.proposed ?? "", r.least ?? "", r.result ?? "", fmt(other?.atProposed?.peak), other?.equivalence === null ? "Not counted" : other?.equivalence === "fails" ? "Does not pass" : other?.equivalence === "passes" ? "Passes" : "Can't be shown"];
  });
  const L = 45;
  const R = 440;
  return [
    { type: "create_sheet", sheetId, number: "M-314", name: "INDOOR AIR QUALITY STUDY", discipline: "mechanical", group: "Mechanical", sortOrder: 424 },
    note("basis", L, 34, 750, "LESS OUTDOOR AIR THAN IMC 403.3, TESTED BY CONTAMINANT BALANCE", [
      `RTU-S1 of M-306 needs ${fmt(tested.equivalence.codeOutdoorAirCfm)} cfm of outdoor air by the 403.3 rates. This study proposes ${fmt(tested.equivalence.proposedOutdoorAirCfm)} cfm. IMC 403.2's exception allows less where an engineered system keeps contaminants no higher than the 403.3 rate would. ASHRAE 62.1's IAQ procedure is a separate test against its own limits. Passing one says nothing about the other.`,
      "Zones, people, areas, airflows and the 403.3 rate are read from the rooms. Emission rates, outdoor levels and test data are inputs, each with a source. The cleaners here are made up. Run the indoor-air-quality example to test your own.",
    ]),
    table("zones", L, 64, 370, "ZONES AND AIRFLOWS", lines(["Zone", "People", "Area ft²", "Supply cfm", "Exhaust cfm", "Ez"], pick(t.system, ["zone", "people", "area", "supply", "exhaust", "ez"]))),
    table("inputs", L, 108, 370, "CONTAMINANTS AND TESTED REMOVAL", lines(["Contaminant", "Outdoors", "Given off indoors", "Bed removes, tested", "Ionizer, claim only"], tested.contaminants.map((c) => {
      const of = (r: IaqCalcDetail) => r.cleaners.find((x) => x.contaminantId === c.id);
      const mine = of(tested);
      return [c.name, `${fmt(c.outdoor)} ${UNIT[c.unit]}`, c.emissionText, mine?.test === "—" ? "No test" : (mine?.claimed ?? ""), of(untested)?.claimed === "None" ? "None" : `${of(untested)?.claimed}, no credit`];
    }))),
    table("balance", L, 212, 370, "BALANCE BY ZONE WITH THE SORBENT BED", lines(["Contaminant", "Unit", "Zone", "At 403.3 rate, no cleaning", "Proposed", "Supply air", "Return air"], balance)),
    note("sources", L, 268, 370, "WHERE THE INPUTS COME FROM", [
      `Outdoor levels and room emissions: ${PAPER}, a classroom, used here for all three rooms. CO2: 0.003 L/s per person from Persily and de Jonge (NIST), 2017, Table 2; 425 ppm outdoors is assumed.`,
      `Limits: ${tested.iaqProcedure?.limitsSource}. Not verified against the standard itself.`,
      tested.notes[2] ?? "",
    ]),
    table("test1", R, 64, 355, "TEST 1: EQUIVALENCE TO THE 403.3 RATE (HIGHEST ZONE)", lines(["Contaminant", "Unit", "At 403.3 rate", "With tested bed", "Least OA cfm", "Result", "With ionizer", "Result"], test1.map((r) => r.map((c) => c.replace("Passes the test with these inputs", "Passes").replace("Indicator, not counted", "Not counted"))))),
    note("test1-result", R, 166, 355, "TEST 1 RESULT", [
      `Sorbent bed: ${tested.equivalence.text}. ${tested.equivalence.leastText}`,
      `Ionizer: it claims 90% but gives no test, so it gets no credit. Does not pass: ${untested.contaminants.filter((c) => c.equivalence === "fails").length} contaminants rise. The ozone it gives off isn't stated either.`,
      tested.issues.find((i) => i.message.startsWith("Carbon dioxide rises"))?.message ?? "",
    ]),
    table("test2", R, 202, 355, "TEST 2: ASHRAE 62.1-2025 IAQ PROCEDURE, WITH THE SORBENT BED", lines(["Contaminant or mixture", "Highest zone", "Limit", "Result"], pick(t.iaqProcedure, ["item", "peak", "limit", "result"]).map((r) => r.map((c) => c.replace("Passes the test with these inputs", "Passes"))))),
    note("test2-result", R, 316, 355, "TEST 2 RESULT", [`Sorbent bed: ${tested.iaqProcedure?.text}.`, `Ionizer: ${untested.iaqProcedure?.text}`]),
    note("accept", L, 300, 370, "BEFORE THE OUTDOOR AIR IS REDUCED", tested.notes.slice(0, 2)),
  ];
}

const UNIT = { "ug/m3": "µg/m³", ppm: "ppm", ppb: "ppb" } as const;
const fmt = (v: number | null | undefined): string => (v == null ? "—" : iaqFigure(v));
