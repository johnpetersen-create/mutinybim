/** @jest-environment node */
import { asRevision, categoryLook, CATEGORY_OVERRIDES_FEATURE, DEFAULT_SETTINGS, executeCommand, sheetViewportOverhangs, viewElementDisplay, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { installedFirstPartyPacks } from "@permitzip/bim-pack";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { planStructuralSheetSet, structureOnlyCategoryOverrides } from "@permitzip/bim-pack-structural";
import { defineScript, documents, runScript, sliceModel, structural, type ScriptContext, type StructuralSheetSetSpec } from "../src";
import example from "../examples/structural-sheet-set";

const levels = [
  { id: "r", name: "Roof", elevationMm: 8000 },
  { id: "f", name: "Level 1", elevationMm: 0 },
  { id: "l2", name: "Level 2", elevationMm: 4000 },
];

const source = (): ModelState => {
  let model: ModelState = { modelId: "existing-structure", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const level of [...levels, { id: "other", name: "Level 02", elevationMm: 4600 }]) {
    const created = withUpgradePolicy(() => true, () => executeCommand(model, { type: "create_level", levelId: level.id, name: level.name, elevationMm: level.elevationMm }));
    if (!created.ok) throw new Error(created.error.message);
    model = created.model;
  }
  const known = withUpgradePolicy(() => true, () => executeCommand(model, { type: "create_sheet", sheetId: "other-sheet", number: "A-001", name: "ARCHITECTURE" }));
  if (!known.ok) throw new Error(known.error.message);
  return known.model;
};

function request(spec: unknown, setup?: (ctx: ScriptContext) => void, partial = false) {
  const script = defineScript({ kind: "layout", reads: partial ? { levels: true } : { all: true }, parameters: {}, run(ctx) {
    setup?.(ctx);
    ctx.report("set", structural.sheetSet(ctx, spec as StructuralSheetSetSpec));
  } });
  const slice = sliceModel(source(), script.manifest.reads, [], [...SERVER_FEATURES, CATEGORY_OVERRIDES_FEATURE]);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:sheet-set", packs: PackSet.create([...installedFirstPartyPacks()]) });
}

describe("structural sheet order", () => {
  it("reads notes, 3D, plans upward, elevations, foundations, masonry, CFS, then steel from the base up", () => {
    const set = planStructuralSheetSet({ levels, materials: ["steel", "cfs", "cmu"] });
    expect(set.map((s) => `${s.number} ${s.name}`)).toEqual([
      "S-001 GENERAL NOTES",
      "S-002 OVERALL 3D VIEW",
      "S-101 FOUNDATION PLAN",
      "S-102 LEVEL 2 FRAMING PLAN",
      "S-103 ROOF FRAMING PLAN",
      "S-201 FRAME ELEVATIONS",
      "S-301 TYPICAL FOUNDATION DETAILS",
      "S-302 FOUNDATION DETAILS AND SCHEDULES",
      "S-401 TYPICAL CMU DETAILS AND SCHEDULES",
      "S-421 TYPICAL COLD-FORMED STEEL DETAILS",
      "S-501 STEEL COLUMN DETAILS AND BASE PLATE SCHEDULE",
      "S-502 TYPICAL CONNECTION DETAILS",
      "S-521 LEVEL 2 FRAMING SECTIONS AND DETAILS",
      "S-522 ROOF FRAMING SECTIONS AND DETAILS",
    ]);
  });

  it("repeats each plan per segment and numbers extra general notes before the 3D view", () => {
    const set = planStructuralSheetSet({ levels: levels.slice(1, 2), materials: [], areas: ["Area A", "Area B"], generalNotesSheets: 3 });
    expect(set.slice(0, 6).map((s) => `${s.number} ${s.name}`)).toEqual([
      "S-001 GENERAL NOTES",
      "S-002 GENERAL NOTES",
      "S-003 GENERAL NOTES",
      "S-004 OVERALL 3D VIEW",
      "S-101 FOUNDATION PLAN - AREA A",
      "S-102 FOUNDATION PLAN - AREA B",
    ]);
  });

  it("refuses unknown, ambiguous or malformed level requests before placing any sheets", async () => {
    await expect(request({ levels: ["r", "unknown"] })).rejects.toThrow(/No level "unknown"/);
    await expect(request({ levels: ["LEVEL 002"] })).rejects.toThrow(/2 levels/);
    await expect(request({ levels: "Roof" })).rejects.toThrow(/levels/);
    await expect(request({ levels: ["r", " "] })).rejects.toThrow(/level/i);
    await expect(request({ levels: ["r", "Roof"] })).rejects.toThrow(/twice/);
    await expect(request({ materials: "steel" })).rejects.toThrow(/materials/);
    await expect(request({}, undefined, true)).rejects.toThrow(/reads/);
  });

  it("refuses blank and repeated plan segments and respects the plan series limit", () => {
    for (const areas of [[" "], ["North", " north "], ["Area A", "AREA A"], new Array<string>(1)]) {
      expect(() => planStructuralSheetSet({ levels, materials: [], areas })).toThrow(/area/i);
    }
    expect(() => planStructuralSheetSet({ levels, materials: [], areas: Array.from({ length: 34 }, (_, n) => String(n)) })).toThrow(/don't fit/);
  });

  it("uses exact level ids or unique normalized names, and reports the saved sheet title on repeated runs", async () => {
    const read = await request({ levels: ["LEVEL 01", "l2"] }, (ctx) => {
      documents.sheet(ctx, { number: "s-101", name: "SITE SURVEY", discipline: "structure" });
    });
    const set = read.report?.[0]?.value;
    expect(set).toMatchObject({ sheets: expect.arrayContaining([
      expect.objectContaining({ number: "s-101", name: "SITE SURVEY", created: false }),
      expect.objectContaining({ number: "S-102", name: "LEVEL 2 FRAMING PLAN", levelId: "l2", created: true }),
    ]) });
  });

  it("creates a unique 3D view even when both preferred names are taken", async () => {
    const result = await request({ levels: ["r"] }, (ctx) => {
      for (const name of ["3d structural view", "3D Structural View (S-002)", "3D Structural View (S-002) 2"]) {
        documents.view3d(ctx, { name, projection: "orthographic", lookFrom: "south_west" });
      }
    });
    expect(result.report?.[0]?.value).toMatchObject({ view3dId: expect.any(String) });
  });

  it("retains the original sheet and view IDs on a second call", async () => {
    const result = await request({ levels: ["r"] }, (ctx) => {
      ctx.report("first", structural.sheetSet(ctx, { levels: ["r"] }));
    });
    const first = result.report?.[0]?.value;
    const second = result.report?.[1]?.value;
    expect(second).toMatchObject({ view3dId: null });
    if (!first || typeof first !== "object" || !("sheets" in first) || !Array.isArray(first.sheets)) throw new Error("Missing first set");
    expect(second).toMatchObject({ sheets: first.sheets.map((row: object) => ({ ...row, created: false })) });
  });

  it("keeps structural walls and decks visible under the model's category rules", () => {
    const overrides = structureOnlyCategoryOverrides();
    expect(overrides["arch.wall"]?.visible ?? overrides.walls?.visible).toBe(false);
    expect(overrides["struct.wall"]?.visible).toBe(true);
    expect(overrides.duct?.visible).toBe(false);
    expect(overrides["arch.slab"]?.visible).toBe(false);
    const view = { props: { categoryOverrides: overrides } };
    expect(categoryLook(view, "struct.floor_deck").visible).toBe(true);
    expect(categoryLook(view, "struct.roof_deck").visible).toBe(true);
    expect(overrides["struct.column"]?.visible).not.toBe(false);
    expect(Object.keys(overrides).length).toBeLessThanOrEqual(500);
  });

  it("creates the set once, with a structure-only 3D view on the overall sheet", async () => {
    const empty: ModelState = { modelId: "m-sheet-set", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const packs = PackSet.create([...installedFirstPartyPacks()]);
    const run = async (model: ModelState) => {
      const output = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], [...SERVER_FEATURES, CATEGORY_OVERRIDES_FEATURE]), values: {}, scriptHash: "sha256:sheet-set", packs });
      if (output.kind !== "edits") throw new Error(output.kind);
      let next = model;
      for (const batch of output.batches) {
        const result = withUpgradePolicy(() => true, () => executeCommand(next, batch));
        if (!result.ok) throw new Error(result.error.message);
        next = result.model;
      }
      return next;
    };
    const model = await run(empty);
    const all = Object.values(model.elements);
    const sheets = all.filter((e): e is Extract<BimElement, { kind: "sheet" }> => e.kind === "sheet");
    expect(sheets.map((s) => s.number)).toContain("S-521");
    const view = all.find((e): e is Extract<BimElement, { kind: "view" }> => e.kind === "view" && e.viewType === "three_d");
    expect(view?.name).toBe("3D Structural View");
    const column = all.find((e) => e.kind === "column");
    if (!view || !column) throw new Error("no 3D view or column");
    expect(viewElementDisplay(model, null, view)(column).visible).toBe(true);
    const overall = sheets.find((sheet) => sheet.number === "S-002");
    if (!overall) throw new Error("Missing overall sheet");
    expect(sheetViewportOverhangs(model, overall.id)).toEqual([]);
    expect(view.props?.hiddenElementIds ?? []).toEqual([]);
    const floor = all.find((e) => e.kind === "level");
    if (!floor) throw new Error("Missing foundation level");
    let later = model;
    for (const [id, classId] of [["ordinary", undefined], ["floor", "struct.floor_deck"], ["roof", "struct.roof_deck"]] as const) {
      const made = withUpgradePolicy(() => true, () => executeCommand(later, {
        type: "create_element", kind: "slab", elementId: id, levelId: floor.id, ...(classId ? { classId } : {}),
        placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 0, y: 3000 }] },
        size: { thicknessMm: 150 },
      }));
      if (!made.ok) throw new Error(made.error.message);
      later = made.model;
      const slab = later.elements[id];
      if (slab?.kind !== "slab") throw new Error("No slab");
      const { partition: _partition, ...unassigned } = slab;
      const display = viewElementDisplay(later, null, view);
      expect(display(slab).visible).toBe(classId !== undefined);
      expect(display(unassigned).visible).toBe(classId !== undefined);
    }
  });

  describe("refuses before changing the model", () => {
    const level = (id: string, name: string, elevationMm: number) => ({ id, version: 1, authoredRev: {}, kind: "level", name, elevationMm }) as unknown as BimElement;
    const model: ModelState = {
      modelId: "m-sheet-set-refusals", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
      // The grid is here so that a read without it is a partial one.
      elements: { f: level("f", "Foundation", 0), r: level("r", "Roof", 4000), g: { id: "g", version: 1, authoredRev: {}, kind: "grid", label: "A", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } } as unknown as BimElement },
    };
    /** What the script caught, and how many edits it left behind. */
    const attempt = async (spec: StructuralSheetSetSpec, reads: Parameters<typeof defineScript>[0]["reads"] = { levels: true, kinds: ["sheet", "view", "viewport"] }) => {
      const script = defineScript({
        kind: "layout",
        reads,
        parameters: {},
        run(ctx) {
          try {
            structural.sheetSet(ctx, spec);
          } catch (error) {
            ctx.report("refused", error instanceof Error ? error.message : String(error));
          }
        },
      });
      const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [...SERVER_FEATURES, CATEGORY_OVERRIDES_FEATURE]), values: {}, scriptHash: "sha256:sheet-set-refusal", packs: PackSet.create([...installedFirstPartyPacks()]) });
      return { report: JSON.stringify(output.report), edits: "batches" in output ? output.batches.flatMap((b) => b.commands).length : 0 };
    };

    it("an unknown level", async () => {
      const result = await attempt({ levels: ["Foundtion", "Roof"] });
      expect(result.report).toContain('No level \\"Foundtion\\"');
      expect(result.edits).toBe(0);
    });

    it("a title refused after the first sheets were staged", async () => {
      const result = await attempt({ areas: ["A".repeat(201)] });
      expect(result.report).toContain("Sheet name");
      expect(result.edits).toBe(0);
    });

    it("a read that can't show which sheet numbers are taken", async () => {
      const result = await attempt({}, { levels: true });
      expect(result.report).toContain("needs every sheet");
      expect(result.edits).toBe(0);
    });
  });
});
