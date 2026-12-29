/**
 * @jest-environment node
 *
 * Showcase G-467 (#2320): a supplier's CSV pasted into a schedule, matched by
 * mark. The three applied lines are in the model, the blank length stayed
 * blank, the inches were stored in the field's unit, the unknown mark and the
 * mark on two lines wrote nothing, and the sheet prints what each line did.
 */
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { CSV_FILL_PARTS, CSV_FILL_SHEET, CSV_FILL_VIEW } from "../src/seed/showcase-csv-fill";

const values = (model: ModelState, id: string) => {
  const el = model.elements[id];
  return el?.kind === "part" ? el.values : undefined;
};

describe("Showcase G-467 schedule cells from a pasted CSV", () => {
  const model = createShowcaseDemoModel("showcase-g467");

  it("writes the applied lines only, leaving the blank length and the duplicate mark alone", () => {
    expect(values(model, "csv-1")).toMatchObject({ run_length: 2500, supplier_note: "Checked on site" });
    expect(values(model, "csv-2")).toMatchObject({ supplier_note: "Length to follow" });
    expect(values(model, "csv-2")).not.toHaveProperty("run_length");
    expect(values(model, "csv-3")?.run_length).toBeCloseTo(2438.4, 6);
    expect(values(model, "csv-4")).not.toHaveProperty("run_length");
    expect(values(model, "csv-4")).not.toHaveProperty("supplier_note");
  });

  it("lists the proof markers on G-467 without adding equipment to the building quantities", () => {
    const markers = (id: string) => {
      const view = model.elements[id];
      if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("Missing schedule " + id);
      const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).rows();
      const ids = rows.rowElementIds?.flat() ?? rows.elementIds;
      expect(ids.length).toBeGreaterThan(0);
      return CSV_FILL_PARTS.filter((part) => ids.includes(part));
    };
    expect(markers(CSV_FILL_VIEW)).toEqual(CSV_FILL_PARTS);
    expect(markers("view-sched-campus-takeoff")).toEqual([]);
    expect(markers("view-quantity-handoff")).toEqual([]);
  });

  it("prints the CSV and every line's status on G-467", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, CSV_FILL_SHEET, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ").replace(/&#39;|&apos;/g, "'");
    for (const text of ["CSV SCHEDULE EDITS", "SCHEDULE CELLS FROM A PASTED CSV", "EQUIPMENT FROM THE SUPPLIER'S CSV", "CSV-9,1,m,NO SUCH MARK", "LINE 4, CSV-3: APPLIED (INCHES CONVERTED TO MILLIMETRES).", "LINE 5, CSV-9: NO ROW WITH THIS MARK.", "LINE 7, CSV-4: MARK ON TWO LINES, NOT WRITTEN.", "LINE 3, CSV-2: APPLIED (BLANK LENGTH LEFT AS IT WAS)."]) {
      expect(svg).toContain(text);
    }
  });

  it("fits the note and the schedule inside the drawing area in each unit system", () => {
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    for (const drawing of [model, metric.model]) {
      const proof = sheetProof(drawing, CSV_FILL_SHEET, { projectName: "MutinyBIM Showcase" });
      expect(proof.findings.filter((item) => item.kind !== "tight")).toEqual([]);
    }
  });
});
