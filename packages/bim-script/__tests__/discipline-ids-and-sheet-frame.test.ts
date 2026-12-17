/**
 * @jest-environment node
 *
 * Two script mistakes found on a live sheet set, said and documented truthfully.
 *
 * 1. Discipline ids. The kit's sheet docs listed `"structural"`, but the id is
 *    `structure`: `documents.planView(..., { discipline: "structural" })`
 *    passed `bim_check_output` and was refused in the run with no hint, and
 *    `documents.sheet` stored the same word without a check. Now the check
 *    warns before the run, the refusal names `structure`, and a sheet takes
 *    the same ids as a view.
 * 2. The sheet frame. `documents.place` said its point was "from the sheet's
 *    lower-left corner", but every sheet position (viewport centres, notes,
 *    standard notes, `inspectSheetLayout` boxes, `renderSheet` regions) is
 *    paper mm from the TOP-left corner, y down. The behaviour was already one
 *    frame; this pins it so the documented frame stays true.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { KIT_ENTRIES, defineScript, documents, drafting, kitUseWarnings, runScript, sliceModel, units, type SheetLayoutInspection } from "../src";

const ALL_FEATURES: readonly string[] = Object.values(PROTOCOL_FEATURES);

function baseModel(): ModelState {
  return {
    modelId: "discipline-ids-sheet-frame",
    revision: 0 as Revision,
    elements: {
      L1: { id: "L1" as ModelState["elements"][string]["id"], version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

const source = (imports: string, body: string) => [`import { ${imports} } from "@permitzip/bim-script";`, 'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {', body, "} });", ""].join("\n");

async function refusalOf(run: Parameters<typeof defineScript>[0]["run"]): Promise<string> {
  const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run });
  const m = baseModel();
  try {
    const out = await runScript(script, { slice: sliceModel(m, script.manifest.reads, [], ALL_FEATURES), values: {}, scriptHash: "sha256:discipline-ids" });
    return `no refusal (${out.kind})`;
  } catch (e) {
    return (e as Error).message;
  }
}

describe("discipline ids in scripts", () => {
  it("the check warns about `structural` on a plan view and a sheet, with its line and `structure`, before any run", () => {
    const warnings = kitUseWarnings(
      source(
        "defineScript, documents",
        '  documents.planView(ctx, { level: "Level 1", name: "Framing", discipline: "structural" });\n  const s = documents.sheet(ctx, {\n    number: "S-101",\n    name: "Framing plan",\n    discipline: "structural",\n  });',
      ),
    );
    expect(warnings.map((w) => w.line)).toEqual([3, 7]);
    expect(warnings[0]?.message).toContain('documents.planView the discipline "structural"');
    expect(warnings[0]?.message).toContain('Did you mean "structure"?');
    expect(warnings[1]?.message).toContain('documents.sheet the discipline "structural"');
  });

  it("the check reads raw commands too, and leaves known ids, firm and add-on ids, other discipline fields and comments alone", () => {
    const raw = kitUseWarnings(source("defineScript", '  ctx.edit({ type: "create_sheet", sheetId: "s1", number: "A-1", name: "Plan", discipline: "architectural" });'));
    expect(raw).toHaveLength(1);
    expect(raw[0]?.message).toContain('the create_sheet command the discipline "architectural"');
    expect(raw[0]?.message).toContain('Did you mean "architecture"?');
    expect(
      kitUseWarnings(
        source(
          "defineScript, documents",
          [
            '  documents.planView(ctx, { level: "Level 1", name: "Framing", discipline: "structure" });',
            '  documents.sheet(ctx, { number: "E-1", name: "Power", discipline: "firm:low_voltage" });',
            '  documents.planView(ctx, { level: "Level 1", name: "Hoist", discipline: "vt.elevators" });',
            '  documents.codeReferences(ctx, { discipline: "building" });',
            '  // documents.sheet(ctx, { number: "S-1", name: "x", discipline: "structural" });',
            '  ctx.edit({ type: "add_local_rule", rule: { discipline: "structural" } });',
          ].join("\n"),
        ),
      ),
    ).toEqual([]);
  });

  it("a run that writes `structural` is refused naming `structure`, for a plan view and now for a sheet too", async () => {
    const view = await refusalOf((ctx) => {
      documents.planView(ctx, { level: "Level 1", name: "Framing", discipline: "structural" });
    });
    expect(view).toMatch(/create_view\) was refused: Structural \("structural"\) isn't a discipline this model knows\. Did you mean "structure"\? Disciplines here: architecture, structure, /);
    const sheet = await refusalOf((ctx) => {
      documents.sheet(ctx, { number: "S-101", name: "Framing plan", discipline: "structural" });
    });
    expect(sheet).toMatch(/create_sheet\) was refused: Structural \("structural"\) isn't a discipline this model knows\. Did you mean "structure"\?/);
    expect(await refusalOf((ctx) => void documents.sheet(ctx, { number: "S-101", name: "Framing plan", discipline: "structure" }))).toBe("no refusal (edits)");
  });

  it("only checks direct literal fields, including raw view props, outside comments and strings", () => {
    const warnings = kitUseWarnings(source("defineScript, documents", [
      '  documents.sheet(ctx, { /* discipline: "structural" */ discipline: " structure ", fields: { discipline: "structural" } });',
      '  documents.sheet(ctx, { name: "discipline: \'structural\'", discipline: "struc" + "ture" });',
      '  const label = \'documents.sheet(ctx, { discipline: "structural" })\';',
      '  ctx.edit({ type: "create_sheet", fields: { discipline: "structural" } });',
      '  ctx.edit({ props: { nested: { discipline: "structural" }, discipline: "structural" }, type: "create_view" });',
      '  documents.planView(ctx, { /* comment */ discipline: /* literal */ "architectural" });',
    ].join("\n")));
    expect(warnings.map((w) => w.line)).toEqual([7, 8]);
    expect(warnings[0]?.message).toContain("the create_view command");
    expect(warnings[1]?.message).toContain("documents.planView");
  });

  it("the kit documents `structure`, never `structural`, as a view or sheet discipline", () => {
    for (const name of ["documents.sheet", "documents.planView"]) {
      const entry = KIT_ENTRIES.find((e) => e.name === name);
      expect(entry?.summary).toContain("structure");
    }
  });
});

describe("the sheet frame: paper mm from the top-left corner, y down", () => {
  it("documents.place, documents.placeStandardNotes, drafting.note and inspectSheetLayout agree", async () => {
    let layout: SheetLayoutInspection | null = null;
    const ids = { vp: "", notes: "", note: "" };
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "G-001", name: "General notes", discipline: "general" });
        const plan = documents.planView(ctx, { level: "Level 1", name: "Key plan", scale: 96, crop: { from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(9600), y: units.mm(4800) } } });
        ids.vp = documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(200) }, 96, "none");
        ids.notes = documents.placeStandardNotes(ctx, sheet, documents.listStandardNoteSets()[0]!.id, { x: units.mm(60), y: units.mm(160) });
        ids.note = drafting.note(ctx, { view: sheet, at: { x: units.mm(520), y: units.mm(100) }, text: "KEY PLAN NOT TO SCALE" });
        layout = documents.inspectSheetLayout(ctx, sheet);
      },
    });
    const m = baseModel();
    const out = await runScript(script, { slice: sliceModel(m, script.manifest.reads, [], ALL_FEATURES), values: {}, scriptHash: "sha256:sheet-frame" });
    expect(out.kind).toBe("edits");
    const report = layout as SheetLayoutInspection | null;
    if (!report) throw new Error("no layout");
    // ARCH D landscape: measured from the bottom, y = 160 would read 449.6.
    expect(report.paper.heightMm).toBeCloseTo(609.6, 1);
    const box = (id: string) => report.items.find((i) => i.id === id)?.box;
    const vp = box(ids.vp);
    expect(vp).toBeDefined();
    expect((vp?.xMm ?? 0) + (vp?.widthMm ?? 0) / 2).toBeCloseTo(300, 1);
    expect((vp?.yMm ?? 0) + (vp?.heightMm ?? 0) / 2).toBeCloseTo(200, 1);
    expect(box(ids.notes)?.xMm).toBeCloseTo(60, 0);
    expect(box(ids.notes)?.yMm).toBeCloseTo(160, 0);
    expect(box(ids.note)?.xMm).toBeCloseTo(520, 0);
    expect(box(ids.note)?.yMm).toBeCloseTo(100, 0);
  });

  it("the reference says top-left wherever a sheet point is taken or reported", () => {
    for (const name of ["documents.place", "documents.placeStandardNotes", "documents.inspectSheetLayout", "documents.renderSheet", "drafting.note"]) {
      const summary = KIT_ENTRIES.find((e) => e.name === name)?.summary ?? "";
      expect({ name, topLeft: summary.includes("top-left") }).toEqual({ name, topLeft: true });
      expect(summary).not.toContain("lower-left");
    }
  });
});
