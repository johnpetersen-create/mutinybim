import { buildSheetSceneFor, commandSchema, executeCommand, sheetBaseSceneStats, type ModelState } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { compareWithPrint, describePrintComparison, sheetDigests, type SetPrintRecord } from "../src/print-record";

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

const opts = { projectName: "7301 - Test", projectNumber: "7301", firmName: "PermitZIP" };

function base(): ModelState {
  let m = createDemoModel();
  m = run(m, { type: "create_sheet", sheetId: "s-g", number: "G-001", name: "Cover" });
  m = run(m, { type: "create_view", viewId: "v-list", name: "Sheet list", viewType: "schedule", props: { schedule: { category: "sheet_list", columns: [{ field: "number" }, { field: "name" }] } } });
  return run(m, { type: "place_viewport", viewportId: "vp-list", sheetId: "s-g", viewId: "v-list", center: { x: 200, y: 150 } });
}

const record = (m: ModelState): SetPrintRecord => ({ kind: "set_print", modelId: m.modelId, modelRevision: m.revision, pdfFile: "p.pdf", pdfSha256: "x", sheets: sheetDigests(m, ["s-g"], opts), printedBy: "u", printedAt: "2026-10-23T18:00:00.000Z" });

describe("set print records", () => {
  it("uses the printed scenes for unchanged sheets and gives the same digests as a fresh draw", () => {
    const m = run(base(), { type: "create_sheet", sheetId: "s-601", number: "M-601", name: "Schedules" });
    const ids = ["s-601", "s-g"];
    const fresh = sheetDigests({ ...m, elements: { ...m.elements } }, ids, opts);
    for (const id of ids) buildSheetSceneFor(m, id, opts);
    const before = sheetBaseSceneStats();
    expect(sheetDigests(m, ids, opts)).toEqual(fresh);
    expect(sheetBaseSceneStats()).toEqual({ builds: before.builds, hits: before.hits + ids.length });

    const row = { number: "1", date: "2026-10-23", description: "ISSUED FOR PERMIT" };
    const issued = run(m, { type: "set_sheet_properties", sheetId: "s-g", revisions: [row] });
    for (const id of ids) buildSheetSceneFor(issued, id, opts);
    const warm = sheetBaseSceneStats();
    expect(sheetDigests(issued, ids, opts)).toEqual(fresh);
    expect(sheetBaseSceneStats().builds).toBe(warm.builds + ids.length);
    expect(issued.elements["s-g"]).toMatchObject({ props: { revisions: [row] } });
  });

  it("a save elsewhere and the issue's own revision row are not changes to the sheet", () => {
    const m = base();
    const print = record(m);
    const later = run(run(m, { type: "set_sheet_properties", sheetId: "s-g", revisions: [{ number: "1", date: "2026-10-23", description: "ISSUED FOR PERMIT" }] }), { type: "create_view", viewId: "v-x", name: "Unplaced", viewType: "floor_plan", props: { level: "L1" } });
    expect(compareWithPrint(sheetDigests(later, ["s-g"], opts), print).status).toBe("matches_print");
  });

  it("a live schedule that changed is a change to its sheet, said in plain words", () => {
    const m = base();
    const print = record(m);
    const later = run(m, { type: "create_sheet", sheetId: "s-601", number: "M-601", name: "Schedules" });
    const c = compareWithPrint(sheetDigests(later, ["s-g", "s-601"], opts), print);
    expect(c).toMatchObject({ status: "changed_since_print", changed: ["G-001"], unprinted: ["M-601"] });
    expect(describePrintComparison(c)).toBe(`G-001 draws differently than in the set printed at Rev ${m.revision} (a schedule, tag or view changed); M-601 wasn't in that print. Print the set again and check it before issuing.`);
  });

  it("a printed receipt of the whole model is not a change to the sheet, and a new result is", () => {
    const m = createShowcaseDemoModel("receipt");
    const digest = (model: ModelState) => sheetDigests(model, ["sheet-fp606"], opts)[0]?.digest;
    expect(digest(run(m, { type: "create_view", viewId: "v-x", name: "Unplaced", viewType: "floor_plan", props: { level: "L1" } }))).toBe(digest(m));
    const resized = run(m, { type: "set_fitting_coefficient", fittingId: "t606-valve", role: "body", c: 4, by: "Synthetic", at: "2026-01-01T00:00:00Z" });
    expect(digest(resized)).not.toBe(digest(m));
  });

  it("no print at all", () => {
    const c = compareWithPrint(sheetDigests(base(), ["s-g"], opts), null);
    expect(c.status).toBe("not_printed");
    expect(describePrintComparison(c)).toMatch(/G-001 hasn't been printed as a set/);
  });
});
