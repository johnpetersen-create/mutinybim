/**
 * @jest-environment node
 *
 * #2288 in the kit: `documents.installSequence` reads an assembly's steps and
 * `documents.installSheet` makes one new sheet with the live block and one
 * picture per step. An existing sheet number is refused, never overwritten;
 * a partial slice and unknown options are refused in words.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, equipment, kitDeclarations, parts, routes, runScript, schedule, searchReference, sliceModel, units, type InstallSequence, type InstallSequenceProposal, type InstallSheetResult } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "install-sheet-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

function place(ctx: Ctx): { curb: string; unit: string; trap: string } {
  const box = (name: string, type: string, l: number) => {
    const p = parts.part(name, { category: "mechanical_equipment", type });
    p.box({ length: units.mm(l), width: units.mm(l), height: units.mm(400) });
    return p.build();
  };
  ctx.edit({ type: "save_part_types", types: [{ typeId: "t.curb", definition: box("Roof curb", "14 in", 2000) }, { typeId: "t.unit", definition: box("Rooftop unit", "6 ton", 1800) }, { typeId: "t.trap", definition: box("Trap", "3/4 in", 200) }] });
  const curb = equipment.place(ctx, { level: "L1", type: "t.curb", at: { x: units.mm(0), y: units.mm(0) }, mark: "RC-1" }).id;
  const unit = equipment.place(ctx, { level: "L1", type: "t.unit", at: { x: units.mm(0), y: units.mm(0) }, height: units.mm(400), mark: "RTU-1" }).id;
  const trap = equipment.place(ctx, { level: "L1", type: "t.trap", at: { x: units.mm(1500), y: units.mm(0) }, mark: "CT-1" }).id;
  return { curb, unit, trap };
}

async function run(body: (ctx: Ctx) => void, opts: { reads?: Parameters<typeof defineScript>[0]["reads"]; areaOnly?: boolean; model?: ModelState } = {}) {
  const reads = opts.reads ?? { all: true };
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  const slice = sliceModel(opts.model ?? baseModel(), reads, [], FEATURES);
  return runScript(script, { slice: opts.areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: "sha256:install-sheet-kit" });
}

const sequence = (ids: { curb: string; unit: string; trap: string }) => ({
  assembly: "RTU-1",
  members: [ids.curb, ids.unit, ids.trap],
  steps: [
    { title: "Set curb", elements: [ids.curb], note: "Level it." },
    { title: "Set unit", elements: [ids.unit] },
  ],
});

describe("install sheets in the kit (#2288)", () => {
  it("reads the steps and makes one sheet: live block, one picture per step hiding what isn't in yet and greying earlier steps", async () => {
    let read: InstallSequence | undefined;
    let sheet: InstallSheetResult | undefined;
    let ids: { curb: string; unit: string; trap: string } | undefined;
    const out = await run((ctx) => {
      ids = place(ctx);
      read = documents.installSequence(ctx, sequence(ids));
      sheet = documents.installSheet(ctx, { ...sequence(ids), number: "M-900" });
    });
    expect(read!.steps.map((s) => s.parts.map((p) => [p.item, p.quantity]))).toEqual([[["Roof curb — 14 in", "1 ea"]], [["Rooftop unit — 6 ton", "1 ea"]]]);
    expect(read!.unassigned).toEqual([ids!.trap]);
    expect(sheet!.viewIds).toHaveLength(2);
    expect(sheet!.unassigned).toEqual([ids!.trap]);
    const cmds = (out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []) as unknown as { type: string; viewId?: string; number?: string; name?: string; props?: { hiddenElementIds?: string[]; halftoneElementIds?: string[]; hatchedElementIds?: string[] }; block?: { calc?: { template: string; options: Record<string, unknown> } } }[];
    expect(cmds.find((c) => c.type === "create_sheet")).toMatchObject({ number: "M-900", name: "INSTALL SEQUENCE: RTU-1" });
    const block = cmds.find((c) => c.type === "add_field_block")!.block!.calc!;
    expect(block.template).toBe("kernel.install_sequence");
    expect(block.options).toMatchObject({ assembly: "RTU-1", steps: 2, "step1.note": "Level it." });
    const hidden = cmds.filter((c) => c.type === "set_view_properties").map((c) => [...(c.props?.hiddenElementIds ?? [])].sort());
    expect(hidden).toEqual([[ids!.trap, ids!.unit].sort(), [ids!.trap]]);
    // Step 2 greys the curb step 1 put in; its own unit stays in ink.
    const greyed = cmds.filter((c) => c.type === "set_view_properties").map((c) => c.props?.halftoneElementIds ?? []);
    expect(greyed).toEqual([[], [ids!.curb]]);
    // Each picture hatches its own step's elements, so the step reads on a black and white print.
    const hatched = cmds.filter((c) => c.type === "set_view_properties").map((c) => c.props?.hatchedElementIds ?? []);
    expect(hatched).toEqual([[ids!.curb], [ids!.unit]]);
    expect(cmds.filter((c) => c.type === "place_viewport")).toHaveLength(2);
  });

  it("makes a second sheet for the same assembly: views are named by sheet number, so they don't collide", async () => {
    const out = await run((ctx) => {
      const ids = place(ctx);
      documents.installSheet(ctx, { ...sequence(ids), number: "M-905" });
      documents.installSheet(ctx, { ...sequence(ids), number: "M-906" });
    });
    const names = (out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).flatMap((c) => (c.type === "create_3d_view" ? [c.name] : []));
    expect(names).toEqual(["M-905 step 1: Set curb", "M-905 step 2: Set unit", "M-906 step 1: Set curb", "M-906 step 2: Set unit"]);
  });

  it("fits a smaller drawing area and refuses an incompatible one before editing", async () => {
    const out = await run((ctx) => {
      const spec = { ...sequence(place(ctx)), number: "M-920" };
      expect(() => documents.installSheet(ctx, { ...spec, titleBlock: "iso_a4_mutinybim" })).toThrow(/drawing space/);
      documents.installSheet(ctx, { ...spec, titleBlock: "iso_a2_mutinybim" });
    });
    const centers = (out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).flatMap((c) => c.type === "place_viewport" ? [c.center] : []);
    expect(centers).toHaveLength(2);
    expect(centers[0]!.x).toBe(centers[1]!.x);
    expect(centers[0]!.y).toBeLessThan(centers[1]!.y);
  });

  it("rolls back a caught collision on a later view, preserving earlier edits and permitting a retry", async () => {
    const out = await run((ctx) => {
      const spec = { ...sequence(place(ctx)), number: "M-921" };
      ctx.edit({ type: "create_3d_view", viewId: "existing", name: "M-921 step 2: Set unit" });
      expect(() => documents.installSheet(ctx, spec)).toThrow();
      documents.installSheet(ctx, { ...spec, pictures: false });
    });
    const cmds = (out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []);
    expect(cmds.filter((c) => c.type === "create_sheet")).toHaveLength(1);
    expect(cmds.filter((c) => c.type === "add_field_block")).toHaveLength(1);
    expect(cmds.filter((c) => c.type === "create_3d_view").map((c) => c.viewId)).toEqual(["existing"]);
    expect(cmds.some((c) => c.type === "place_viewport")).toBe(false);
  });

  it("pictures: false places the live block alone", async () => {
    let sheet: InstallSheetResult | undefined;
    const out = await run((ctx) => {
      sheet = documents.installSheet(ctx, { ...sequence(place(ctx)), number: "M-901", pictures: false });
    });
    expect(sheet!.viewIds).toEqual([]);
    expect((out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).some((c) => c.type === "create_3d_view")).toBe(false);
  });

  it("refuses a sheet number already in the model, in any case, and never overwrites it", async () => {
    await expect(run((ctx) => {
      const ids = place(ctx);
      ctx.edit({ type: "create_sheet", sheetId: "s-old", number: "M-902", name: "OLD" });
      documents.installSheet(ctx, { ...sequence(ids), number: "m-902" });
    })).rejects.toThrow(/sheet m-902 is already in the model \(OLD\).*never overwritten/);
  });

  it("refuses unknown options, bad steps and a partial slice", async () => {
    await expect(run((ctx) => {
      documents.installSheet(ctx, { ...sequence(place(ctx)), number: "M-903", colour: "red" } as never);
    })).rejects.toThrow(/colour/);
    await expect(run((ctx) => {
      documents.installSequence(ctx, { ...sequence(place(ctx)), steps: [] });
    })).rejects.toThrow(/steps is empty/);
    await expect(run((ctx) => {
      documents.installSequence(ctx, { assembly: "A", members: ["x"], steps: [{ title: "S", elements: ["x"] }] });
    }, { reads: { kinds: ["part"] } })).rejects.toThrow(/documents\.installSequence/);
    await expect(run((ctx) => {
      documents.installSequence(ctx, { assembly: "A", members: ["x"], steps: [{ title: "S", elements: ["x"] }] });
    }, { areaOnly: true })).rejects.toThrow(/documents\.installSequence/);
  });

  it("refuses pictures when nothing named has a body", async () => {
    await expect(run((ctx) => {
      documents.installSheet(ctx, { assembly: "A", members: ["ghost"], steps: [{ title: "S", elements: ["ghost"] }], number: "M-904" });
    })).rejects.toThrow(/no picture can be cropped/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("proposeInstallSequence(ctx: ScriptContext, spec: ProposeInstallSequenceSpec): InstallSequenceProposal");
    expect(decl).toContain("installSequence(ctx: ScriptContext, spec: InstallSequenceSpec): InstallSequence");
    expect(decl).toContain("installSheet(ctx: ScriptContext, spec: InstallSheetSpec): InstallSheetResult");
    expect(decl).toContain("spoolInstallSequence(ctx: ScriptContext, spec: SpoolInstallSequenceSpec): InstallSequenceInput");
    expect(searchReference("install sheet steps assembly").map((h) => h.name)).toEqual(expect.arrayContaining(["documents.installSheet"]));
    expect(searchReference("propose install order connections").map((h) => h.name)).toEqual(expect.arrayContaining(["documents.proposeInstallSequence"]));
  });

  it("proposes a deterministic connection-based order and links #2286 inspection checkpoints live", async () => {
    let proposal: InstallSequenceProposal | undefined;
    let read: InstallSequence | undefined;
    const out = await run((ctx) => {
      const box = (name: string, type: string, category: "mechanical_equipment" | "generic", l: number) => {
        const p = parts.part(name, { category, type });
        p.box({ length: units.mm(l), width: units.mm(l), height: units.mm(400) });
        return p;
      };
      const unitBuilder = box("Rooftop unit", "6 ton", "mechanical_equipment", 1800);
      unitBuilder.connector("bottom", { id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: units.in(20), height: units.in(10), flowDirection: "out" });
      ctx.edit({
        type: "save_part_types",
        types: [
          { typeId: "t.curb", definition: box("Roof curb", "14 in", "generic", 2000).build() },
          { typeId: "t.unit", definition: unitBuilder.build() },
        ],
      });
      const curb = equipment.place(ctx, { level: "L1", type: "t.curb", at: { x: units.mm(0), y: units.mm(0) }, mark: "RC-1" });
      const unit = equipment.place(ctx, { level: "L1", type: "t.unit", at: { x: units.mm(0), y: units.mm(0) }, height: units.mm(400), mark: "RTU-1" });
      const sa = routes.along(ctx, {
        id: "sa", level: "L1", domain: "duct", size: routes.rect(units.in(20), units.in(10)), height: units.mm(0),
        system: { id: "sys-sa", kind: "supply_air", name: "Supply" },
        from: unit.connector("supply"), points: [{ x: units.mm(2500), y: units.mm(0) }],
      });
      const members = [curb.id, unit.id, sa.segment(1)];
      proposal = documents.proposeInstallSequence(ctx, { assembly: "RTU-1", members });

      const chkId = documents.checklistSchedule(ctx, {
        name: "RTU-1 checklist",
        filter: { classes: ["mep.mechanical_equipment"] },
        items: ["Level verified", "Joints sealed"],
      });
      schedule.setInstallStatus(ctx, [curb.id], { status: "installed", on: "2026-12-01", by: "Crew A" });
      schedule.setInstallStatus(ctx, [curb.id], { status: "inspected", on: "2026-12-02", by: "QA" });

      read = documents.installSequence(ctx, {
        assembly: "RTU-1",
        members,
        steps: [
          { title: "Set curb", elements: [curb.id], checkpoint: { label: "Curb sign-off" } },
          { title: "Set unit & connect", elements: [unit.id, sa.segment(1)], checkpoint: { checklistViewId: chkId } },
        ],
      });
    });

    expect(out.kind).toBe("edits");
    expect(proposal!.reviewRequired).toBe(true);
    expect(proposal!.disconnected).toEqual([expect.any(String)]);
    expect(proposal!.steps.length).toBeGreaterThanOrEqual(2);
    expect(read!.steps[0]!.checkpoint!.status).toBe("inspected");
    expect(read!.steps[1]!.checkpoint!.status).toBe("open");
    expect(read!.steps[1]!.checkpoint!.checks).toEqual(["LEVEL VERIFIED", "JOINTS SEALED"]);
  });

  it("reuses #2288 staged graphics in documents.spoolSheets (stagedContext) and documents.spoolInstallSequence", async () => {
    let sheet: InstallSheetResult | undefined;
    const out = await run((ctx) => {
      const pipe = routes.along(ctx, {
        id: "chws", level: "L1", domain: "pipe", size: routes.pipe(units.in(4), "steel"), height: units.ft(10),
        system: { id: "sys-chws", kind: "chilled_water_supply", name: "CHWS" },
        points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(10), y: units.ft(0) }, { x: units.ft(10), y: units.ft(8) }],
      });
      const proposed = routes.proposeSpools(ctx, [pipe.segment(1), pipe.segment(2)], { maxLength: units.ft(12) });
      const nums = routes.makeSpools(ctx, proposed.spools);
      expect(nums.length).toBeGreaterThanOrEqual(2);
      documents.spoolSheets(ctx, { spools: nums, firstSheet: "M-610", stagedContext: true });
      const seq = documents.spoolInstallSequence(ctx, { assembly: "CHWS Mains", spools: nums });
      sheet = documents.installSheet(ctx, { ...seq, number: "M-620" });
    });

    expect(out.kind).toBe("edits");
    const cmds = (out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []) as unknown as { type: string; viewId?: string; props?: { halftoneElementIds?: string[]; hatchedElementIds?: string[] } }[];
    const spoolViews = cmds.filter((c) => c.type === "set_view_properties" && c.viewId?.includes("spool-iso"));
    expect(spoolViews.length).toBeGreaterThanOrEqual(2);
    // Spool sheet 1 hatches its own elements; spool sheet 2 greys spool 1 and hatches spool 2.
    expect(spoolViews[0]!.props?.hatchedElementIds?.length).toBeGreaterThan(0);
    expect(spoolViews[1]!.props?.halftoneElementIds?.length).toBeGreaterThan(0);
    expect(spoolViews[1]!.props?.hatchedElementIds?.length).toBeGreaterThan(0);
    expect(sheet!.sequence.complete).toBe(true);
    expect(sheet!.viewIds.length).toBeGreaterThanOrEqual(2);
  });
});
