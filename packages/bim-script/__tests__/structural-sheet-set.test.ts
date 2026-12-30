/** @jest-environment node */
import { asRevision, categoryLook, CATEGORY_OVERRIDES_FEATURE, DEFAULT_SETTINGS, executeCommand, leftOutOfDisciplineView, sheetViewportOverhangs, viewElementDisplay, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { installedFirstPartyPacks } from "@permitzip/bim-pack";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { planStructuralSheetSet, structureOnlyCategoryOverrides, structurePlanCategoryOverrides } from "@permitzip/bim-pack-structural";
import { defineScript, documents, drafting, units, runScript, sliceModel, structural, type ScriptContext, type StructuralSheetSetSpec } from "../src";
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
  // A level with no structure on it gets no sheets.
  for (const level of levels) {
    model = { ...model, elements: { ...model.elements, [`col-${level.id}`]: { id: `col-${level.id}`, version: 1, authoredRev: {}, kind: "column", material: "steel", position: { x: 0, y: 0 }, size: { x: 300, y: 300 }, height: 3000, partition: { level: level.name, zone: "Z1", discipline: "structure" } } as unknown as BimElement } };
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
  it("reads notes, 3D, plans upward in tens, elevations, foundations, masonry, CFS, then steel from the base up", () => {
    const set = planStructuralSheetSet({ levels, materials: ["steel", "cfs", "cmu"] });
    expect(set.map((s) => `${s.number} ${s.name}`)).toEqual([
      "S-001 GENERAL NOTES",
      "S-002 OVERALL 3D VIEW",
      "S-100 FOUNDATION PLAN",
      "S-110 LEVEL 2 FRAMING PLAN",
      "S-120 ROOF FRAMING PLAN",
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

  it("gives a level's plan areas the numbers within its ten", () => {
    const plans = planStructuralSheetSet({ levels, materials: [], areas: ["Area A", "Area B"] }).filter((sheet) => sheet.kind === "plan");
    expect(plans.map((sheet) => sheet.number)).toEqual(["S-100", "S-101", "S-110", "S-111", "S-120", "S-121"]);
  });

  it("numbers extra general notes before the 3D view, and a tall building's plans one after another", () => {
    const tall = Array.from({ length: 12 }, (_, i) => ({ id: `l${i}`, name: `Level ${i + 1}`, elevationMm: i * 4000 }));
    const set = planStructuralSheetSet({ levels: tall, materials: [], generalNotesSheets: 3 });
    expect(set.slice(0, 4).map((s) => s.number)).toEqual(["S-001", "S-002", "S-003", "S-004"]);
    expect(set.filter((s) => s.kind === "plan").map((s) => s.number)).toEqual(Array.from({ length: 12 }, (_, i) => `S-${100 + i}`));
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

  it("does not reveal a background trade after a typo", async () => {
    await expect(request({ background: { mepp: "hidden" } })).rejects.toThrow(/mepp/);
    await expect(request({ background: { architecture: "hide" } })).rejects.toThrow(/halftone or hidden/);
    await expect(request({ background: "hidden" })).rejects.toThrow(/background/);
  });

  it("does not put a plan over a sheet note or return an unrelated existing view", async () => {
    const result = await request({}, ctx => {
      const sheet = documents.sheet(ctx, { number: "S-100", name: "FOUNDATION PLAN", discipline: "structure" });
      const occupied = documents.sheet(ctx, { number: "S-110", name: "SITE PLAN", discipline: "architecture" });
      const plan = documents.planView(ctx, { name: "Site", level: "f", discipline: "architecture" });
      documents.place(ctx, occupied, plan, { x: units.mm(350), y: units.mm(270) });
      drafting.note(ctx, { view: sheet, at: { x: units.mm(230), y: units.mm(180) }, width: units.mm(120), text: "Field sketch reserved" });
    });
    const set = result.report?.[0]?.value;
    if (!set || typeof set !== "object" || !("sheets" in set) || !Array.isArray(set.sheets)) throw new Error("Missing set");
    const foundation = set.sheets.find((s: { number: string }) => s.number === "S-100");
    expect(foundation).toMatchObject({ created: false });
    expect(foundation).not.toHaveProperty("viewId");
    const site = set.sheets.find((s: { number: string }) => s.number === "S-110");
    expect(site).toMatchObject({ created: false, name: "SITE PLAN" });
    expect(site).not.toHaveProperty("viewId");
  });

  it("refuses blank and repeated plan segments and respects the plan series limit", () => {
    for (const areas of [[" "], ["North", " north "], ["Area A", "AREA A"], new Array<string>(1)]) {
      expect(() => planStructuralSheetSet({ levels, materials: [], areas })).toThrow(/area/i);
    }
    expect(() => planStructuralSheetSet({ levels, materials: [], areas: Array.from({ length: 34 }, (_, n) => String(n)) })).toThrow(/don't fit/);
  });

  it("uses exact level ids or unique normalized names, and reports the saved sheet title on repeated runs", async () => {
    const read = await request({ levels: ["LEVEL 01", "l2"] }, (ctx) => {
      documents.sheet(ctx, { number: "s-100", name: "SITE SURVEY", discipline: "structure" });
    });
    const set = read.report?.[0]?.value;
    expect(set).toMatchObject({ sheets: expect.arrayContaining([
      expect.objectContaining({ number: "s-100", name: "SITE SURVEY", created: false }),
      expect.objectContaining({ number: "S-110", name: "LEVEL 2 FRAMING PLAN", levelId: "l2", created: true }),
    ]) });
  });

  it("leaves an empty structural plan in an independent numbering scope alone", async () => {
    const result = await request({ levels: ["f"] }, ctx => {
      documents.sheet(ctx, { id: "red", number: "S-100", name: "FOUNDATION PLAN", numberingScope: "Red" });
    });
    expect(result.report?.[0]?.value).toMatchObject({ sheets: expect.arrayContaining([
      expect.objectContaining({ number: "S-100", created: true, sheetId: expect.not.stringMatching(/^red$/) }),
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

  const level = (id: string, name: string, elevationMm: number) => ({ id, version: 1, authoredRev: {}, kind: "level", name, elevationMm }) as unknown as BimElement;
  const FEATURES = [...SERVER_FEATURES, CATEGORY_OVERRIDES_FEATURE];
  const apply = (model: ModelState, commands: readonly unknown[]) => {
    let next = model;
    for (const command of commands) {
      const result = withUpgradePolicy(() => true, () => executeCommand(next, command as Parameters<typeof executeCommand>[1]));
      if (!result.ok) throw new Error(result.error.message);
      next = result.model;
    }
    return next;
  };
  const run = async (script: typeof example, model: ModelState) => {
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:sheet-set", packs: PackSet.create([...installedFirstPartyPacks()]) });
    if (output.kind !== "edits") throw new Error(output.kind);
    return { output, model: apply(model, output.batches) };
  };
  const blank: ModelState = { modelId: "m-sheet-set", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

  it("fits the shared crop to an ANSI B foundation and ARCH D roof and retains both on repeat", async () => {
    const start = apply(blank, [{ type: "create_sheet", sheetId: "small", number: "S-100", name: "FOUNDATION PLAN", discipline: "structure", titleBlock: "ansi_b_mutinybim" }]);
    const { model } = await run(example, start);
    const plans = Object.values(model.elements).filter((e): e is Extract<BimElement, { kind: "viewport" }> => {
      if (e.kind !== "viewport") return false;
      const v = model.elements[e.viewId];
      return v?.kind === "view" && v.viewType === "floor_plan";
    });
    expect(plans).toHaveLength(2);
    expect(plans.some(v => v.sheetId === "small")).toBe(true);
    expect(plans[0]?.scale).toBeGreaterThan(48);
    expect(plans[0]?.scale).toBe(plans[1]?.scale);
    for (const v of plans) expect(sheetViewportOverhangs(model, v.sheetId)).toEqual([]);

    const again = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      ctx.report("repeat", structural.sheetSet(ctx));
    } });
    const result = await runScript(again, { slice: sliceModel(model, again.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:repeat", packs: PackSet.create([...installedFirstPartyPacks()]) });
    expect(result.report?.[0]?.value).toMatchObject({ sheets: expect.arrayContaining(plans.map(v =>
      expect.objectContaining({ sheetId: v.sheetId, viewId: v.viewId, created: false }))) });
    if (result.kind === "edits") expect(result.batches).toEqual([]);
  });

  it.each([["structure", "architecture"], ["architecture", "structure"]] as const)("uses the template discipline %s over %s when identifying a placed plan", async (effective, local) => {
    const model = apply(source(), [
      { type: "create_view_template", viewTemplateId: "t1", name: "Drawing standard", locks: ["discipline"], props: { discipline: effective } },
      { type: "create_view", viewId: "existing", viewType: "floor_plan", name: "Plan", props: { discipline: local, level: "Level 1", viewTemplateId: "t1" } },
      { type: "create_sheet", sheetId: "occupied", number: "S-100", name: "FOUNDATION PLAN" },
      { type: "place_viewport", viewportId: "existing-vp", sheetId: "occupied", viewId: "existing", center: { x: 320, y: 270 } },
    ]);
    const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      ctx.report("set", structural.sheetSet(ctx, { levels: ["f"] }));
    } });
    const { output } = await run(script, model);
    const report = output.report?.[0]?.value;
    if (!report || typeof report !== "object" || !("sheets" in report) || !Array.isArray(report.sheets)) throw new Error("Missing set");
    const plan = report.sheets.find((s: { number: string }) => s.number === "S-100");
    expect(plan).toMatchObject({ sheetId: "occupied", created: false });
    if (effective === "structure") expect(plan).toHaveProperty("viewId", "existing");
    else expect(plan).not.toHaveProperty("viewId");
  });

  it("puts a structure plan on each level that has structure, and the 3D view on its sheet", async () => {
    const start: ModelState = { ...blank, elements: { top: level("top", "Top of parapet", 20000) } };
    const { output, model } = await run(example, start);
    const all = Object.values(model.elements);
    const sheets = all.filter((e): e is Extract<BimElement, { kind: "sheet" }> => e.kind === "sheet");
    // The parapet level carries nothing, so it gets no plan.
    expect(sheets.map((s) => s.number)).toEqual(expect.arrayContaining(["S-100", "S-110", "S-521"]));
    expect(sheets.map((s) => s.number)).not.toContain("S-120");
    expect(JSON.stringify(output.report)).not.toContain("PARAPET FRAMING");
    const views = all.filter((e): e is Extract<BimElement, { kind: "view" }> => e.kind === "view");
    const plans = views.filter((v) => v.viewType === "floor_plan");
    expect(plans.map((v) => v.name).sort()).toEqual(["FOUNDATION PLAN", "SHEET SET ROOF FRAMING PLAN"]);
    expect(plans.every((v) => v.props?.discipline === "structure")).toBe(true);
    for (const plan of plans) {
      const dimensions = all.filter(e => e.kind === "drawing_item" && e.ownerId === plan.id && e.shape === "dimension");
      expect(dimensions.length).toBeGreaterThanOrEqual(2);
      expect(plan.props?.showClearanceLabels).toBe(false);
    }
    // The foundation reaches down for its footings; the floor above stops just under its own framing.
    expect(plans.map((v) => Math.round((v.props?.viewBottomMm ?? 0) / 304.8)).sort((a, b) => a - b)).toEqual([-40, -2]);
    expect(new Set(all.filter((e): e is Extract<BimElement, { kind: "viewport" }> => e.kind === "viewport" && plans.some((v) => v.id === e.viewId)).map((v) => v.scale)).size).toBe(1);
    const view = views.find((v) => v.viewType === "three_d");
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

  it("sets architecture and MEP apart", () => {
    const both = structurePlanCategoryOverrides();
    const noArchitecture = structurePlanCategoryOverrides({ architecture: "hidden" });
    expect([both.walls, both.duct]).toEqual([{ halftone: true }, { halftone: true }]);
    expect([noArchitecture.walls, noArchitecture.duct]).toEqual([{ visible: false }, { halftone: true }]);
  });

  it("frames the building on the grids, not a member standing far off", async () => {
    const column = (id: string, x: number) => ({ id, version: 1, authoredRev: {}, kind: "column", material: "steel", position: { x, y: 0 }, size: { x: 300, y: 300 }, height: 3000, partition: { level: "Level 1", zone: "Z1", discipline: "structure" } }) as unknown as BimElement;
    const all = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      const set = structural.sheetSet(ctx);
      ctx.report("notes", set.notes.join(" "));
    } });
    const { output, model } = await run(all, { ...blank, elements: { l: level("l", "Level 1", 0), near: column("near", 0), far: column("far", 900_000) } });
    const plan = Object.values(model.elements).find((e): e is Extract<BimElement, { kind: "view" }> => e.kind === "view" && e.viewType === "floor_plan");
    expect((plan?.cropMax.x ?? 0) - (plan?.cropMin.x ?? 0)).toBeLessThan(20_000);
    expect(JSON.stringify(output.report)).toContain("1 structural elements stand more than 50 ft");
  });

  it("keeps other trades' runs on a structural plan, in halftone", () => {
    const duct = { id: "d", version: 1, authoredRev: {}, kind: "run_segment", profile: { shape: "rect", widthMm: 300, heightMm: 200 }, partition: { level: "Level 1", zone: "Z1", discipline: "mechanical" } } as unknown as BimElement;
    const elements = { d: duct };
    const plain = { props: { discipline: "structure" as const } };
    const structural = { props: { discipline: "structure" as const, categoryOverrides: structurePlanCategoryOverrides() } };
    const bare = { props: { discipline: "structure" as const, categoryOverrides: structurePlanCategoryOverrides({ mep: "hidden" }) } };
    expect(viewElementDisplay({ elements, connections: [] }, null, bare)(duct).visible).toBe(false);
    expect(leftOutOfDisciplineView(plain, duct, elements)).toBe(true);
    expect(leftOutOfDisciplineView(structural, duct, elements)).toBe(false);
    expect(viewElementDisplay({ elements, connections: [] }, null, structural)(duct)).toMatchObject({ visible: true, halftone: true });
  });

  const column = (id: string, levelName: string) => ({ id, version: 1, authoredRev: {}, kind: "column", material: "steel", position: { x: 0, y: 0 }, size: { x: 300, y: 300 }, height: 3000, partition: { level: levelName, zone: "Z1", discipline: "structure" } }) as unknown as BimElement;

  it("frames the requested level even when another building has more structure", async () => {
    const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      structural.sheetSet(ctx, { levels: ["r"] });
    } });
    const roof = column("r1", "Roof");
    if (roof.kind !== "column") throw new Error("Missing roof column");
    const far = { ...roof, position: { x: 500_000, y: 0 } };
    const { model } = await run(script, { ...blank, elements: {
      f: level("f", "Foundation", 0), r: level("r", "Roof", 4000), c1: column("c1", "Foundation"), c2: column("c2", "Foundation"), r1: far,
    } });
    const plan = Object.values(model.elements).find(e => e.kind === "view" && e.viewType === "floor_plan");
    if (plan?.kind !== "view") throw new Error("Missing plan");
    expect(plan.cropMin.x).toBeGreaterThan(450_000);
    expect(plan.cropMax.x).toBeGreaterThan(500_000);
  });

  describe("refuses before changing the model", () => {
    const model: ModelState = {
      modelId: "m-sheet-set-refusals", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
      // The grid is here so that a read without it is a partial one.
      elements: { f: level("f", "Foundation", 0), r: level("r", "Roof", 4000), g: { id: "g", version: 1, authoredRev: {}, kind: "grid", label: "A", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } } as unknown as BimElement },
    };
    /** What the script caught, and how many edits it left behind. */
    const attempt = async (spec: StructuralSheetSetSpec, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, on: ModelState = model) => {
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
      const output = await runScript(script, { slice: sliceModel(on, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:sheet-set-refusal", packs: PackSet.create([...installedFirstPartyPacks()]) });
      return { report: JSON.stringify(output.report), edits: "batches" in output ? output.batches.flatMap((b) => b.commands).length : 0 };
    };

    it("an unknown level", async () => {
      const result = await attempt({ levels: ["Foundtion", "Roof"] });
      expect(result.report).toContain('No level \\"Foundtion\\"');
      expect(result.edits).toBe(0);
    });

    it("a title refused after the first sheets were staged", async () => {
      // The roof's own name makes its sheet title too long, after the sheets before it were staged.
      const long = "R".repeat(201);
      const tooLong: ModelState = { ...model, elements: { ...model.elements, r: level("r", long, 4000), c: column("c", "Foundation"), c2: column("c2", long) } };
      const result = await attempt({}, undefined, tooLong);
      expect(result.report).toContain("Sheet name");
      expect(result.edits).toBe(0);
    });

    it("a partial read, which can't show which sheet numbers are taken", async () => {
      const result = await attempt({}, { levels: true });
      expect(result.report).toContain("needs a complete working model");
      expect(result.edits).toBe(0);
    });
  });
});
