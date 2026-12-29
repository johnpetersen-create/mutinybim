/**
 * @jest-environment node
 *
 * Showcase G-470 (#2320): a dry run of a follow-up CSV on the G-467 markers.
 * Each line's status is printed, lines 2 and 3 are ready, and nothing was
 * written: the markers keep the values the G-467 fill left.
 */
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { checkScheduleCsv, openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { CSV_FILL_VIEW, SHOWCASE_CSV_FILL_SCHEDULE } from "../src/seed/showcase-csv-fill";
import { CSV_DRY_RUN_SHEET, CSV_DRY_RUN_VIEW, SHOWCASE_CSV_DRY_RUN_SPEC } from "../src/seed/showcase-csv-dry-run";

const values = (model: ModelState, id: string) => {
  const el = model.elements[id];
  return el?.kind === "part" ? el.values : undefined;
};

describe("Showcase G-470 CSV dry run", () => {
  const model = createShowcaseDemoModel("showcase-g470");

  it("writes nothing: the markers keep what the G-467 fill left", () => {
    expect(values(model, "csv-1")).toMatchObject({ run_length: 2500, supplier_note: "Checked on site" });
    expect(values(model, "csv-2")).toMatchObject({ supplier_note: "Length to follow" });
    expect(values(model, "csv-2")).not.toHaveProperty("run_length");
    expect(values(model, "csv-4")).not.toHaveProperty("run_length");
    expect(values(model, "csv-4")).not.toHaveProperty("supplier_note");
  });

  it("finds lines 2 and 3 ready and says why the others are not", () => {
    const session = openScheduleWithFallback(model, SHOWCASE_CSV_FILL_SCHEDULE, { viewId: CSV_FILL_VIEW, revision: model.revision });
    const check = checkScheduleCsv(session, SHOWCASE_CSV_DRY_RUN_SPEC);
    expect(check.lines.map((l) => [l.line, l.key, l.status])).toEqual([
      [2, "CSV-2", "ready"],
      [3, "CSV-4", "ready"],
      [4, "CSV-1", "invalid"],
      [5, "CSV-8", "no_row"],
      [6, "", "blank_key"],
      [7, "CSV-3", "nothing_to_apply"],
    ]);
    expect(check.ready).toEqual([2, 3]);
  });

  it("prints the CSV, each line's status and the ready lines beside the unchanged schedule", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, CSV_DRY_RUN_SHEET, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ").replace(/&#39;|&apos;/g, "'");
    for (const text of ["CSV DRY RUN", "A CSV DRY RUN BEFORE CHOOSING LINES", "EQUIPMENT, UNCHANGED BY THE DRY RUN", "CSV-8,1,m,No such mark", "Line 2, CSV-2: READY TO APPLY.", "Line 5, CSV-8: NO ROW WITH THIS MARK.", "Line 6, no mark: NO MARK.", "Line 7, CSV-3: ALL BLANK.", "Ready to apply: lines 2 and 3."]) {
      expect(svg).toContain(text);
    }
    expect(svg).toMatch(/Line 4, CSV-1: NOT READABLE\. Say which unit/);
    expect(model.elements[CSV_DRY_RUN_VIEW]?.kind).toBe("view");
  });

  it("fits the note and the schedule inside the drawing area in each unit system", () => {
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    for (const drawing of [model, metric.model]) {
      const proof = sheetProof(drawing, CSV_DRY_RUN_SHEET, { projectName: "MutinyBIM Showcase" });
      expect(proof.findings.filter((item) => item.kind !== "tight")).toEqual([]);
    }
  });
});
