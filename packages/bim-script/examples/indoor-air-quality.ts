// SPDX-License-Identifier: Apache-2.0
/**
 * Test a lower outdoor airflow against the code's rate by contaminant balance.
 *
 * Two classrooms on one unit need 666 cfm by IMC 403.3: 25 people × 10 cfm +
 * 1,000 ft² × 0.12 cfm in one, and 20 × 10 + 800 × 0.12 in the other. Both take
 * the same share of their supply air, so the system efficiency Ev is 1. The
 * design proposes 333 cfm, half of it, with an air cleaner.
 *
 * 1. With a sorbent bed tested on every contaminant on the list, the test
 *    passes with these inputs.
 * 2. With an ionizer that only claims to remove them, it does not. A claim with
 *    no test gets no credit, so the result is the same as with no cleaner.
 *
 * `mechanical.indoorAirQuality` reports two tests apart. `equivalence` is IMC
 * 403.2's exception: no contaminant higher than the 403.3 rate gives.
 * `iaqProcedure` is ASHRAE 62.1's own procedure: under the limits of the
 * edition you name. Neither stands in for the other, and the code official has
 * to accept an engineered design either way.
 *
 * Only outdoor air lowers CO2 here, so it rises. It is reported beside the
 * tests as an indicator and isn't counted unless you give it `role: "test"`.
 *
 * MutinyBIM has no default emission rate, outdoor level or cleaner efficiency.
 * The room emissions and outdoor levels below are a published worked example's
 * (Trane IAQ-WPR001B-EN, May 2026, Table 3) and the CO2 rate is NIST's. The two
 * cleaners are made up. Use your own building's numbers, each with its source.
 *
 * With `unit_id`, the zones, people, areas, airflows and the 403.3 rate come
 * from that unit in the model instead.
 *
 * Run it: `npm run example -- indoor-air-quality`.
 */
import { defineScript, documents, mechanical, units, type AirCleanerSpec, type IndoorAirQualitySpec, type IndoorContaminantSpec } from "@permitzip/bim-script";

const mm = units.mm;
const PAPER = "Trane IAQ-WPR001B-EN (May 2026), Table 3";
const MADE_UP = "Made up for this example, not a product";

/** Outdoor level, µg/h given off per m² of floor, and the share the made-up bed removes when new. */
const LISTED: readonly (readonly [IndoorContaminantSpec["id"], number, number, number])[] = [
  ["acetaldehyde", 1.77, 16.5, 0.45],
  ["acetone", 5.7, 37.7, 0.45],
  ["benzene", 3.83, 0.21, 0.8],
  ["dichloromethane", 0, 1.18, 0.55],
  ["formaldehyde", 3.71, 59.2, 0.6],
  ["naphthalene", 2.1, 0.38, 0.55],
  ["phenol", 2.31, 6.25, 0.55],
  ["tetrachloroethylene", 4.07, 0.14, 0.55],
  ["toluene", 4.15, 3.84, 0.8],
  ["xylene", 2.61, 3.13, 0.25],
  ["carbon_monoxide", 0.001, 0, 0.25],
  ["pm25", 5.7, 0, 0.1],
  ["ozone", 1.2, 0, 0.25],
];
const contaminants: IndoorContaminantSpec[] = [
  ...LISTED.map(([id, outdoor, perM2]): IndoorContaminantSpec => ({ id, outdoor: { value: outdoor, source: PAPER }, perArea: { value: perM2, unit: "ug/h/m2", source: PAPER } })),
  { id: "co2", outdoor: { value: 425, source: "Assumed for this example" }, perPerson: { value: 0.003, unit: "L/s", source: "Persily and de Jonge (NIST), Healthy Buildings 2017 Europe, Table 2: boys 6 to 10 at 1.2 met" } },
];

const bed: AirCleanerSpec = {
  id: "bed",
  name: "Sorbent bed",
  position: "supply",
  removal: LISTED.map(([contaminant, , , fraction]) => ({ contaminant, fraction, ...(contaminant === "formaldehyde" ? { endOfLife: 0.2 } : {}), test: { method: "ASHRAE 145.2", conditions: "Full airflow", source: MADE_UP } })),
  ozone: { mgPerHour: 0, source: MADE_UP },
};
const ionizer: AirCleanerSpec = { id: "ionizer", name: "Ionizer", position: "supply", removal: LISTED.map(([contaminant]) => ({ contaminant, fraction: 0.9 })) };

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Test half the code's outdoor air for two classrooms by contaminant balance, with a tested cleaner and with an untested one, and print the inputs, the balance and both tests." },
  reads: { all: true, calc: ["mech.indoor_air_quality"] },
  parameters: {
    outdoor_air: { type: "number", label: "Proposed outdoor air, cfm", default: 333 },
    unit_id: { type: "text", label: "Unit in the model (empty: the two classrooms)", default: "" },
  },
  run(ctx, { outdoor_air, unit_id }) {
    const place: Pick<IndoorAirQualitySpec, "unitId" | "system" | "zones" | "codeOutdoorAirCfm"> = unit_id
      ? { unitId: unit_id }
      : {
          system: "RTU-Q1",
          zones: [
            { id: "q101", name: "Classroom Q101", people: 25, areaFt2: 1000, supplyCfm: 1000 },
            { id: "q102", name: "Classroom Q102", people: 20, areaFt2: 800, supplyCfm: 800 },
          ],
          codeOutdoorAirCfm: 666,
        };
    const design = (cleaner: AirCleanerSpec): IndoorAirQualitySpec => ({ ...place, outdoorAirCfm: outdoor_air, contaminants, cleaners: [cleaner], iaqProcedure: { edition: "ashrae_62_1_2025" } });

    const tested = mechanical.indoorAirQuality(ctx, design(bed));
    const untested = mechanical.indoorAirQuality(ctx, design(ionizer));
    if (!tested.tables || !untested.tables) throw new Error([...tested.issues, ...untested.issues].map((i) => i.message).join(" "));
    for (const [name, r] of [["Tested sorbent bed", tested], ["Untested ionizer", untested]] as const) {
      ctx.report(name, {
        equivalence: r.equivalence?.text,
        leastOutdoorAir: r.equivalence?.leastText,
        iaqProcedure: r.iaqProcedure?.text,
        co2: r.contaminants.filter((c) => c.id === "co2").map((c) => ({ atCodeRate: c.atCodeRate?.peak, atProposed: c.atProposed?.peak })),
        issues: r.issues.map((i) => i.message),
      });
    }
    ctx.report("Beside either result", tested.notes);
    // Keep the design with the model: `mechanical.indoorAirQuality(ctx, { saved: "RTU-Q1" })` runs it again.
    mechanical.saveIndoorAirQualityDesign(ctx, "RTU-Q1", design(bed));

    const print = (number: string, name: string, tables: readonly (typeof tested.tables.system | null)[]): void => {
      const sheet = documents.sheet(ctx, { number, name });
      let top = 30;
      for (const table of tables) {
        if (!table) continue;
        const view = documents.staticTable(ctx, table);
        const size = documents.printedSize(ctx, view);
        documents.place(ctx, sheet, view, { x: mm(40 + size.widthMm / 2), y: mm(top + size.heightMm / 2) });
        top += size.heightMm + 18;
      }
    };
    const t = tested.tables;
    // View names are unique in a model, so the second case's table gets its own.
    const second = { ...untested.tables.equivalence, name: `${untested.tables.equivalence.name}, UNTESTED IONIZER` };
    print("M-Q1", "INDOOR AIR QUALITY INPUTS", [t.system, t.contaminants, t.cleaners]);
    print("M-Q2", "INDOOR AIR QUALITY BALANCE", [t.balance, second]);
    print("M-Q3", "INDOOR AIR QUALITY TESTS", [t.equivalence, t.iaqProcedure]);
    ctx.label(`${outdoor_air} cfm of outdoor air: ${tested.equivalence?.outcome} with the tested bed, ${untested.equivalence?.outcome} with the untested ionizer`);
  },
});
