/** @jest-environment node */
// Batch 18 (#437 review, Low): each script entry's worked example returns the value its reference documents, not just
// something. The batch 16 test checked only a length, which `null`, `undefined` or a wrong string also pass. Run on the
// Showcase model, as a host would after adding the sheet. All values are made up.
import { withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { OPENINGS_SCRIPT_ENTRIES, openings, openingsShowcaseCommands } from "../src";
import { apply, emptyModel, level, openingsSet } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("b18-examples"), [level]);
const model: ModelState = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
const run = (example: string): unknown => withPackSet(set, () => (new Function("openings", "model", example) as (o: typeof openings, m: ModelState) => unknown)(openings, model));

const EXPECTED: Record<string, unknown> = {
  "openings.check":
    "HOLD: requirement_unknown, set_unmapped, product_open, model_conflict, model_not_orderable, not_assignable, fire_assembly_review, fire_closer_unknown, fire_smoke_review, egress_review, compatibility_review",
  "openings.closureLabel": "rolling OP-5: 45-minute",
  "openings.checkDoor": ["WT-HM-EXT-NORMAL: the workbook row runs past its last column, so its assignment and procurement state is lost and assignability isn't checked"],
  "openings.doorRatingHandover": ["explicit_not_rated", "unannotated"],
  "openings.readPart":
    "L9 = the Schlage L Series, the office standard's Grade 1 mortise lock; 080 = the storeroom function, ANSI/BHMA F07 (storage, electrical, telecom, mechanical, custodial, records, service); P = a cylinder suffix; 06A = ?",
  "openings.ruleTiers": ["openings.door_rating_mismatch: life_safety", "openings.lib_model_conflict: coordination"],
  "openings.sortFindings": ["b life_safety", "a coordination"],
  "openings.records": ["WEATHERING_SETS: Normal exterior hollow-metal complete weathering parent"],
  // The model already holds the example tables, so the commands add none: the sets, doors, the plan-overlap demo (a
  // wall, its door and two cabinets), the rolling door OP-5, the working door's set on OP-6, view, sheet, viewport, the rating handover note and the card reader review note.
  "openings.showcaseCommands": ["create_element", "save_catalog_entry", "save_catalog_entry", "save_catalog_entry", "save_catalog_entry", "create_hosted", "create_hosted", "create_hosted", "create_element", "create_hosted", "create_element", "create_element", "create_hosted", "create_hosted", "create_view", "create_sheet", "place_viewport", "create_text_note", "create_text_note"],
  // Idea #371: the electrified office door has a card reader; the one level names only the stair door, which has none.
  "openings.accessGaps": ["OP-2 has a card reader but no access level"],
};

/** The batch 16 check, kept here to show what it let through. */
const smoke = (out: unknown) => (Array.isArray(out) ? out.length : String(out).length) > 0;

describe("worked examples return their documented values", () => {
  it("there is one expected value per entry, and no more", () => {
    expect(OPENINGS_SCRIPT_ENTRIES.map((e) => e.name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(OPENINGS_SCRIPT_ENTRIES.map((e) => [e.name, e.example] as const))("%s", (name, example) => {
    expect(run(example)).toStrictEqual(EXPECTED[name]);
  });

  it("a broken example passes the old length check and fails this one", () => {
    for (const broken of ["return null;", "return undefined;", 'return openings.readPart("L9080P 06A").segments.map((s) => s.txt).join("; ");']) {
      const out = run(broken);
      expect(smoke(out)).toBe(true);
      expect(Object.values(EXPECTED)).not.toContainEqual(out);
    }
  });
});
