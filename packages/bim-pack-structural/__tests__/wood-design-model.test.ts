/**
 * @jest-environment node
 *
 * Wood design against a framed wall in a model: geometry read from the
 * framing in model units, designs saved as records the command re-runs,
 * stale designs when the framing changes, an explicit action that writes a
 * selected header size into the framing (keeping engineer overrides and
 * member ids) and the calc sheet. The review check runs on Showcase S-608
 * (packages/bim-first-party/__tests__/showcase-wood-design-s608.test.ts).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetBaseScene, DEFAULT_SETTINGS, KINDS_ADDON_OWNED_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, renderFieldBlock, sheetBaseSceneStats, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, checks, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput, type WallHeaderDesignInfo, type WallStudDesignInfo, type WoodDesignRecordInfo } from "@permitzip/bim-script";
import { readFramingSettings, SAMPLE_SAWN_VALUES, SAVE_WOOD_DESIGN, wallFramingOf, WOOD_DESIGN_REVIEW_RULE_ID, WOOD_DESIGN_SHEET_ID, woodDesignRecordId, woodDesignRecords, woodDesignSheetSpec } from "../src";

installFirstPartyAddOns();

// What a current model server takes: drawn elements, values, saved parts, and records of a pack's own kind (the design records).
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE];
const { ft, in: inch, mm } = units;

const empty = (): ModelState => ({ modelId: "wood-design", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wood-design" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}

const report = <T,>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}': ${JSON.stringify(output)}`);
  return row.value as T;
};

/** The decision fields of an NDS Code of Record, as the Codes of Record form records them. */
const ndsDecision = (edition: string, source = "Test project NDS adoption record") => ({
  title: `Structural Code of Record — NDS ${edition}`,
  value: `NDS ${edition}`,
  inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: edition }, { key: "source_reference", value: source }],
  reasoning: "Test record.",
  decidedBy: "Test Engineer",
  decidedAt: "2026-12-01T12:00:00Z",
  edition,
  confidence: "high" as const,
});
const recordNds = (model: ModelState, edition: string, opts: { readonly status?: "draft" | "recorded"; readonly id?: string; readonly source?: string } = {}): ModelState =>
  apply(model, [{ type: "record_determination", determinationId: opts.id ?? "det-nds", subject: { kind: "model" }, key: "code_of_record.structural.nds", ...ndsDecision(edition, opts.source), ...(opts.status ? { status: opts.status } : {}) } as Command]);
const supersedeNds = (model: ModelState, edition: string, source?: string): ModelState =>
  apply(model, [{ type: "supersede_determination", determinationId: "det-nds", newDeterminationId: "det-nds-2", ...ndsDecision(edition, source) } as Command]);

/** A 20 ft 2x6 bearing wall, 9 ft tall, two top plates, one jack each side; a 4 ft window with its head at 7 ft. NDS 2018 is the confirmed Code of Record unless `nds` is null. */
async function framedWall(nds: string | null = "2018"): Promise<ModelState> {
  const { output, model } = await run(empty(), (ctx) => {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
    building.wallOpening(ctx, { id: "N1", wall, along: ft(10), sill: inch(36), width: ft(4), height: ft(4), mark: "N1" });
    building.wallOpening(ctx, { id: "D1", wall, along: ft(3), sill: mm(0), width: ft(3), height: inch(80), mark: "D1" });
    ctx.report("wall", wall);
    structural.frameWall(ctx, { wall, id: "F1", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1, openings: { D1: { jacksPerSide: 2 } } });
  });
  W = report<string>(output, "wall");
  return nds === null ? model : recordNds(model, nds);
}
/** The wall's id, from the last framedWall(). */
let W = "";

/** The engineer's header inputs: loads, CD, own weight, bracing, limits, plies and sample values. No geometry. */
const LOADS = {
  plies: [2],
  value_sets: [SAMPLE_SAWN_VALUES],
  support: "simply_supported",
  dead_plf: 200,
  live_plf: 450,
  load_duration_factor: 1.15,
  self_weight: { density_pcf: 35 },
  compression_edge: "continuously_braced",
  live_deflection_limit: 360,
  total_deflection_limit: 240,
} as const;

const STUD_LOADS = { values: SAMPLE_SAWN_VALUES, ke: 1, weak_axis: "braced_by_sheathing", dead_lbf: 400, live_lbf: 900, load_duration_factor: 1.15, bending: "none", plate_values: "same_as_stud", bearing_clear_of_plate_end: true } as const;

const designs = async (model: ModelState) => report<readonly WoodDesignRecordInfo[]>((await run(model, (ctx) => ctx.report("designs", structural.woodDesigns(ctx, "F1")))).output, "designs");

async function savedHeader(model: ModelState, extra: Record<string, unknown> = {}): Promise<{ model: ModelState; design: WallHeaderDesignInfo }> {
  const { output, model: next } = await run(model, (ctx) => {
    const design = structural.designWallHeader(ctx, { framing: "F1", opening: "N1", ...LOADS, ...extra });
    ctx.report("design", design);
    structural.saveWoodDesign(ctx, design, { revision: "A", savedAt: "2026-12-23" });
  });
  return { model: next, design: report<WallHeaderDesignInfo>(output, "design") };
}

describe("wood design from the framing", () => {
  it("reads a header's geometry from the framing in inches and selects a size (hand-worked: 2-2x8)", async () => {
    const model = await framedWall();
    const { output } = await run(model, (ctx) => ctx.report("design", structural.designWallHeader(ctx, { framing: "F1", opening: "N1", ...LOADS })));
    const d = report<WallHeaderDesignInfo>(output, "design");
    // 4 ft window = 48 in; one 2x6 jack each side = 1.5 in bearing; 108 in wall less 3 in plates = 105, head at 84: 21 in room; wall depth 5.5 in.
    expect(d.input).toMatchObject({ clear_span_in: 48, bearing_length_in: 1.5, max_depth_in: 21, max_breadth_in: 5.5, mark: "N1 header" });
    expect(d.currentSize).toBe("2-2x10");
    expect(d.jacksPerSide).toBe(1);
    expect(d.status).toBe("selected");
    expect(d.selected).toBe("2-2x6");
    expect(d.framingSize).toBe("2-2x6");
    expect(d.woodBeamInputs).toMatchObject({ material: "sawn_lumber", plies: 2, depth_in: 5.5, span_ft: 49.5 / 12, bearing_length_in: 1.5 });
  });

  it("refuses geometry the framing gives, an opening with no jacks, and a missing opening", async () => {
    const model = await framedWall();
    await expect(run(model, (ctx) => { structural.designWallHeader(ctx, { framing: "F1", opening: "N1", ...LOADS, clear_span_in: 30 }); })).rejects.toThrow(/leave out clear_span_in/);
    await expect(run(model, (ctx) => { structural.designWallHeader(ctx, { framing: "F1", opening: "nope", ...LOADS }); })).rejects.toThrow(/no opening nope/);
    const noJacks = (await run(model, (ctx) => { structural.frameWall(ctx, { wall: W, openings: { N1: { jacksPerSide: 0 } } }); })).model;
    await expect(run(noJacks, (ctx) => { structural.designWallHeader(ctx, { framing: "F1", opening: "N1", ...LOADS }); })).rejects.toThrow(/no jack studs/);
  });

  it("reports an incomplete design and refuses to save it", async () => {
    const model = await framedWall();
    const { output } = await run(model, (ctx) => { const { dead_plf: _d, ...noDead } = LOADS; ctx.report("design", structural.designWallHeader(ctx, { framing: "F1", opening: "N1", ...noDead })); });
    const d = report<WallHeaderDesignInfo>(output, "design");
    expect(d.status).toBe("incomplete");
    expect(d.selected).toBeNull();
    expect(d.missing.join(" ")).toMatch(/dead_plf/);
    await expect(run(model, (ctx) => { structural.saveWoodDesign(ctx, d, { revision: "A" }); })).rejects.toThrow(/incomplete/);
  });

  it("saves a design whose result the command works out itself, and refuses geometry that differs from the framing", async () => {
    const { model } = await savedHeader(await framedWall());
    const [r] = woodDesignRecords(model.elements, "F1");
    expect(r).toMatchObject({ id: woodDesignRecordId("F1", "N1"), member: "header", openingId: "N1", status: "selected", selected: "2-2x6", framingSize: "2-2x6", revision: "A" });
    const tampered = { ...r!.input, clear_span_in: 30 };
    expect(() => apply(model, [{ type: SAVE_WOOD_DESIGN, id: "x", framingId: "F1", openingId: "N1", member: "header", input: tampered, savedAt: "t", revision: "B" } as unknown as Command])).toThrow(/differ from the framing/);
    const list = await designs(model);
    expect(list[0]).toMatchObject({ stale: false, applied: false, currentSize: "2-2x10" });
  });

  it("applies the selected size to the framing on request only, keeping the other overrides and the header member ids", async () => {
    const { model } = await savedHeader(await framedWall());
    const before = wallFramingOf(model.elements, model.elements.F1!)!;
    const headerIds = before.members.filter((m) => m.role === "header" && m.openingId === "N1").map((m) => m.id);
    // Saving did not change the framing.
    expect(readFramingSettings(model.elements.F1!).settings.openings.N1?.headerSize).toBeUndefined();
    const { output, model: applied } = await run(model, (ctx) => ctx.report("apply", structural.applyHeaderDesign(ctx, "F1", "N1")));
    expect(report<{ changed: boolean; size: string }>(output, "apply")).toEqual({ changed: true, size: "2-2x6" });
    const after = wallFramingOf(applied.elements, applied.elements.F1!)!;
    expect(after.members.filter((m) => m.role === "header" && m.openingId === "N1").map((m) => [m.id, m.size])).toEqual(headerIds.map((id) => [id, "2x6"]));
    const openings = readFramingSettings(applied.elements.F1!).settings.openings;
    expect(openings.N1).toEqual({ headerSize: "2-2x6" });
    expect(openings.D1).toEqual({ jacksPerSide: 2 });
    // The other opening keeps the wall's header.
    expect(after.members.find((m) => m.role === "header" && m.openingId === "D1")?.size).toBe("2x10");
    expect((await designs(applied))[0]).toMatchObject({ stale: false, applied: true, currentSize: "2-2x6" });
  });

  it("does not overwrite a header size the engineer set by hand unless told to", async () => {
    const { model } = await savedHeader(await framedWall());
    const manual = (await run(model, (ctx) => { structural.frameWall(ctx, { wall: W, openings: { N1: { headerSize: "2-2x12", jacksPerSide: 1 }, D1: { jacksPerSide: 2 } } }); })).model;
    await expect(run(manual, (ctx) => { structural.applyHeaderDesign(ctx, "F1", "N1"); })).rejects.toThrow(/2-2x12 set by hand/);
    expect((await designs(manual))[0]).toMatchObject({ stale: false, applied: false, currentSize: "2-2x12" });
    const replaced = (await run(manual, (ctx) => { structural.applyHeaderDesign(ctx, "F1", "N1", { replaceOverride: true }); })).model;
    expect(readFramingSettings(replaced.elements.F1!).settings.openings.N1).toEqual({ headerSize: "2-2x6", jacksPerSide: 1 });
  });

  it("marks a design stale when the framing changes, and refuses to apply it", async () => {
    const { model } = await savedHeader(await framedWall());
    // Widen the window: delete and recreate it, as a person does through the script API.
    const wider = (await run(model, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["N1"], policy: "disconnect" } as Command);
      building.wallOpening(ctx, { id: "N1", wall: W, along: ft(10), sill: inch(36), width: ft(5), height: ft(4), mark: "N1" });
    })).model;
    const [d] = await designs(wider);
    expect(d?.stale).toBe(true);
    expect(d?.staleReasons.join(" ")).toMatch(/clear_span_in was 48, now 60/);
    await expect(run(wider, (ctx) => { structural.applyHeaderDesign(ctx, "F1", "N1"); })).rejects.toThrow(/stale/);
    // Two more jacks per side change the bearing: stale too.
    const jacks = (await run(model, (ctx) => { structural.frameWall(ctx, { wall: W, openings: { N1: { jacksPerSide: 2 }, D1: { jacksPerSide: 2 } } }); })).model;
    expect((await designs(jacks))[0]?.staleReasons.join(" ")).toMatch(/bearing_length_in was 1.5, now 3/);
  });

  it("saves a design where no size passes, and has nothing to apply", async () => {
    const { model, design } = await savedHeader(await framedWall(), { max_depth_in: undefined, live_plf: 6000 });
    expect(design.status).toBe("none_passes");
    expect(woodDesignRecords(model.elements, "F1")[0]?.status).toBe("none_passes");
    await expect(run(model, (ctx) => { structural.applyHeaderDesign(ctx, "F1", "N1"); })).rejects.toThrow(/nothing to apply/);
  });

  it("checks the framing's common studs with their length from the framing, and saves the check", async () => {
    const model = await framedWall();
    const { output, model: saved } = await run(model, (ctx) => {
      const d = structural.designWallStud(ctx, { framing: "F1", ...STUD_LOADS });
      ctx.report("stud", d);
      structural.saveWoodDesign(ctx, d, { revision: "A" });
    });
    const d = report<WallStudDesignInfo>(output, "stud");
    // 108 in wall, one bottom plate and two top plates of 1.5 in: 103.5 in studs.
    expect(d.input).toMatchObject({ nominal: "2x6", length_in: 103.5 });
    expect(d.spacingIn).toBe(16);
    expect(d.status).toBe("passes");
    expect(d.size).toBe("2x6");
    expect(woodDesignRecords(saved.elements, "F1")[0]).toMatchObject({ member: "stud", openingId: null, status: "passes" });
    await expect(run(model, (ctx) => { structural.designWallStud(ctx, { framing: "F1", ...STUD_LOADS, length_in: 90 }); })).rejects.toThrow(/leave out length_in/);
    const { output: wind } = await run(model, (ctx) => ctx.report("stud", structural.designWallStud(ctx, { framing: "F1", ...STUD_LOADS, bending: "wind" })));
    expect(report<WallStudDesignInfo>(wind, "stud").missing.join(" ")).toMatch(/NDS 3.9/);
  });

  it("reports each problem with a design on its own: a stale stud check that fails, and a stale header with no passing size", async () => {
    // As a script runs it: the review rule alone.
    type Found = { readonly id: string; readonly severity: string; readonly message: string; readonly subject?: string };
    const review = async (m: ModelState) => report<readonly Found[]>((await run(m, (ctx) => ctx.report("found", checks.clashes(ctx, { onlyRules: [WOOD_DESIGN_REVIEW_RULE_ID] })))).output, "found");
    const header = (await savedHeader(await framedWall(), { max_depth_in: undefined, live_plf: 6000 })).model;
    const both = (await run(header, (ctx) => {
      const d = structural.designWallStud(ctx, { framing: "F1", ...STUD_LOADS, live_lbf: 40000 });
      ctx.report("stud", d);
      structural.saveWoodDesign(ctx, d, { revision: "A" });
    }));
    expect(report<WallStudDesignInfo>(both.output, "stud").status).toBe("fails");
    // One top plate: the studs are longer and the header has more room, so both designs are stale, and still fail.
    const changed = (await run(both.model, (ctx) => { structural.frameWall(ctx, { wall: W, topPlates: 1 }); })).model;
    const found = await review(changed);
    expect(found.map((f) => `${f.severity}: ${f.message.split(":")[0]}`).sort()).toEqual([
      "error: The N1 header design",
      "error: The stud design",
      "warning: The N1 header design is stale",
      "warning: The stud design is stale",
    ]);
    expect(new Set(found.map((f) => f.id)).size).toBe(4);
    // Each subject names its record and the condition.
    const stud = woodDesignRecords(changed.elements, "F1").find((r) => r.member === "stud");
    expect(found.filter((f) => f.subject?.startsWith(`${stud?.id}:`)).map((f) => f.subject?.split(":")[1]).sort()).toEqual(["fails", "stale"]);
  });

  it("prints a saved design as a calc sheet, and says STALE once the framing changes", async () => {
    const { model } = await savedHeader(await framedWall());
    const spec = withModelStatePacks(model, () => woodDesignSheetSpec(model, { subjectId: "F1" as never, options: { opening: "N1" } }));
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("Header design N1 header: 2-2x6");
    expect(spec.sections?.[1]?.rows.map((r) => [r[0], r[1]])).toEqual([["2-2x6", "PASSES"], ["2-2x8", "PASSES"], ["2-2x10", "PASSES"], ["2-2x12", "PASSES"]]);
    expect(spec.citations.some((c) => c.section === "Not for construction")).toBe(true);
    const moved = (await run(model, (ctx) => { structural.frameWall(ctx, { wall: W, topPlates: 1 }); })).model;
    const stale = withModelStatePacks(moved, () => woodDesignSheetSpec(moved, { subjectId: "F1" as never, options: { opening: "N1" } }));
    if ("refused" in stale) throw new Error(stale.refused);
    expect(stale.title).toMatch(/STALE design/);
    const none = woodDesignSheetSpec(model, { subjectId: "F1" as never });
    expect("refused" in none && none.refused).toMatch(/no saved stud design/);
  });
});

describe("the project's NDS Code of Record", () => {
  const header = async (model: ModelState) => report<WallHeaderDesignInfo>((await run(model, (ctx) => ctx.report("design", structural.designWallHeader(ctx, { framing: "F1", opening: "N1", ...LOADS })))).output, "design");
  const studs = async (model: ModelState) => report<WallStudDesignInfo>((await run(model, (ctx) => ctx.report("design", structural.designWallStud(ctx, { framing: "F1", ...STUD_LOADS })))).output, "design");
  const rawSave = (model: ModelState, input: Record<string, unknown>) => apply(model, [{ type: SAVE_WOOD_DESIGN, id: woodDesignRecordId("F1", "N1"), framingId: "F1", openingId: "N1", member: "header", input, savedAt: "t", revision: "B" } as unknown as Command]);

  it("designs under a confirmed NDS 2018 record, puts its edition and source in the input, and keeps them on the saved record", async () => {
    const { model, design } = await savedHeader(await framedWall());
    expect(design.input.nds).toEqual({ edition: "2018", source_reference: "Test project NDS adoption record" });
    const [r] = woodDesignRecords(model.elements, "F1");
    expect(r?.codeOfRecord).toEqual({ determinationId: "det-nds", version: expect.any(Number), edition: "2018", source: "Test project NDS adoption record" });
    expect((await designs(model))[0]).toMatchObject({ codeOfRecord: "NDS 2018", stale: false });
  });

  it("is incomplete with no record, and the save is refused", async () => {
    const model = await framedWall(null);
    const d = await header(model);
    expect(d).toMatchObject({ status: "incomplete", selected: null, candidates: [] });
    expect(d.missing.join(" ")).toMatch(/no NDS Code of Record\. Record and confirm the NDS edition and its source/);
    expect((await studs(model)).missing.join(" ")).toMatch(/no NDS Code of Record/);
    await expect(run(model, (ctx) => { structural.saveWoodDesign(ctx, d, { revision: "A" }); })).rejects.toThrow(/incomplete, so it is not saved: nds: The project has no NDS Code of Record/);
    expect(() => rawSave(model, { ...d.input, nds: { edition: "2018", source_reference: "x" } })).toThrow(/no NDS Code of Record/);
  });

  it("is incomplete under a draft record: unconfirmed", async () => {
    const model = recordNds(await framedWall(null), "2018", { status: "draft" });
    expect((await header(model)).missing.join(" ")).toMatch(/is a draft, not confirmed\. Confirm its edition and source/);
  });

  it("refuses NDS 2024 rather than running 2018 provisions, in the kit and in the save", async () => {
    const model = await framedWall("2024");
    const d = await header(model);
    expect(d.status).toBe("incomplete");
    expect(d.missing.join(" ")).toMatch(/NDS 2024: struct\.wood_header_design has no verified calculation implementation\. The selected edition is recorded, not automatically calculated\. This release designs wood headers, studs, floor members, sawn roof members, connections and bearing to NDS 2018 only/);
    expect((await studs(model)).missing.join(" ")).toMatch(/NDS 2024: struct\.wood_stud has no verified/);
    const full = { ...d.input, nds: { edition: "2024", source_reference: "Test project NDS adoption record" } };
    expect(() => rawSave(model, full)).toThrow(/header design is incomplete, so it is not saved: nds: NDS 2024/);
  });

  it("refuses a save whose input names another edition or source than the project's record, and an nds from the caller", async () => {
    const model = await framedWall();
    const d = await header(model);
    expect(() => rawSave(model, { ...d.input, nds: { edition: "2018", source_reference: "Another source" } })).toThrow(/names NDS 2018 \(Another source\), but the project's NDS Code of Record is NDS 2018 \(Test project NDS adoption record\)/);
    const { nds: _n, ...without } = d.input;
    expect(() => rawSave(model, without)).toThrow(/names no NDS edition/);
    await expect(run(model, (ctx) => { structural.designWallHeader(ctx, { framing: "F1", opening: "N1", ...LOADS, nds: { edition: "2018", source_reference: "mine" } }); })).rejects.toThrow(/leave out nds: the project's confirmed NDS Code of Record gives/);
  });

  it("marks saved designs stale when the record changes edition or source, or is withdrawn, and refuses to apply them", async () => {
    const { model } = await savedHeader(await framedWall());
    const to2024 = supersedeNds(model, "2024");
    const [d] = await designs(to2024);
    expect(d?.stale).toBe(true);
    expect(d?.staleReasons.join(" ")).toMatch(/The NDS Code of Record changed since the design: NDS 2018, now NDS 2024\./);
    await expect(run(to2024, (ctx) => { structural.applyHeaderDesign(ctx, "F1", "N1"); })).rejects.toThrow(/stale: The NDS Code of Record changed/);
    // Same edition, new source: a new basis, so stale too.
    const resourced = supersedeNds(model, "2018", "Amended adoption record");
    expect((await designs(resourced))[0]?.staleReasons.join(" ")).toMatch(/source changed since the design: now Amended adoption record \(was Test project NDS adoption record\)/);
    // The same edition and source in a new record: replaced, so stale too.
    expect((await designs(supersedeNds(model, "2018")))[0]?.staleReasons.join(" ")).toMatch(/was replaced since the design: det-nds v\d+, now det-nds-2 v\d+/);
    // Designing again under the new record clears it.
    const again = (await savedHeader(resourced)).model;
    expect((await designs(again))[0]).toMatchObject({ stale: false, codeOfRecord: "NDS 2018" });
    // A second confirmed record makes the edition ambiguous.
    const two = recordNds(model, "2024", { id: "det-nds-b" });
    expect((await designs(two))[0]?.staleReasons.join(" ")).toMatch(/2 confirmed NDS Codes of Record \(NDS 2018, NDS 2024\)/);
  });
});

/**
 * A sheet holding only the live calculation block: no plan on it, so nothing but the block's own dependencies can make
 * it redraw. Read through the kernel's cached sheet scene, as the editor and the PDF do.
 */
describe("the live calculation block follows the NDS Code of Record", () => {
  const block = { template: "Header design", subjectId: "F1" as never, calc: { template: WOOD_DESIGN_SHEET_ID, options: { opening: "N1" } } };
  const onSheet = (model: ModelState) => apply(model, [
    { type: "create_sheet", sheetId: "S1", number: "S-1", name: "DESIGN", discipline: "structure" },
    { type: "add_field_block", itemId: "calc-1", sheetId: "S1", at: { x: 40, y: 24 }, textSize: 1.6, block } as unknown as Command,
  ]);
  const sheetText = (model: ModelState) => JSON.stringify(buildSheetBaseScene(model, "S1", { projectName: "P" }).primitives);
  const dependsOn = (model: ModelState) => withModelStatePacks(model, () => renderFieldBlock(model, block).dependsOn);

  it("redraws the sheet when the record is superseded, and keeps the cached drawing on an unrelated edit", async () => {
    const model = onSheet((await savedHeader(await framedWall())).model);
    expect(sheetText(model)).not.toMatch(/STALE/);
    expect(dependsOn(model)).toEqual(expect.arrayContaining(["F1", "det-nds", woodDesignRecordId("F1", "N1")]));
    // Unrelated: another decision. The sheet's drawing is kept, not rebuilt.
    const other = apply(model, [{ type: "record_determination", determinationId: "det-other", subject: { kind: "model" }, key: "code_of_record.structural.aisc_360", ...ndsDecision("2022") } as Command]);
    const builds = sheetBaseSceneStats().builds;
    sheetText(other);
    expect(sheetBaseSceneStats().builds).toBe(builds);
    // Superseded, by a new edition: the same sheet now says so.
    const next = supersedeNds(model, "2024");
    expect(sheetText(next)).toMatch(/STALE/);
    // Both the record the design ran under and the project's record now.
    expect(dependsOn(next)).toEqual(expect.arrayContaining(["det-nds", "det-nds-2"]));
  });

  it("redraws when a second record that conflicts is added, though the sheet was drawn before it existed", async () => {
    const model = onSheet((await savedHeader(await framedWall())).model);
    expect(sheetText(model)).not.toMatch(/STALE/);
    // The cached drawing can't list det-nds-b: it was not in the model. The block's dependency row says it would read it.
    const two = recordNds(model, "2024", { id: "det-nds-b" });
    expect(sheetText(two)).toMatch(/STALE/);
  });

  it("redraws when an opening is added to the framed wall, though the sheet was drawn before it existed", async () => {
    const model = onSheet((await savedHeader(await framedWall())).model);
    expect(sheetText(model)).not.toMatch(/STALE/);
    const { model: next } = await run(model, (ctx) => { building.wallOpening(ctx, { id: "N2", wall: W, along: ft(17), sill: inch(36), width: ft(2), height: ft(4), mark: "N2" }); });
    const builds = sheetBaseSceneStats().builds;
    sheetText(next);
    expect(sheetBaseSceneStats().builds).toBe(builds + 1);
  });

  it("redraws a sheet drawn before the design was saved", async () => {
    const before = onSheet(await framedWall());
    const drawn = sheetText(before);
    const saved = (await savedHeader(before)).model;
    expect(woodDesignRecordId("F1", "N1") in saved.elements).toBe(true);
    expect(sheetText(saved)).not.toBe(drawn);
  });

  it("depends on every NDS Code of Record in the project, so settling two that conflict redraws the sheet", async () => {
    const two = recordNds(onSheet((await savedHeader(await framedWall())).model), "2024", { id: "det-nds-b" });
    expect(sheetText(two)).toMatch(/STALE/);
    expect(dependsOn(two)).toEqual(expect.arrayContaining(["det-nds", "det-nds-b"]));
    // The second is removed without touching the first: the design is current again, and the sheet says so.
    const settled = apply(two, [{ type: "delete_elements", ids: ["det-nds-b"], policy: "disconnect" } as Command]);
    expect(sheetText(settled)).not.toMatch(/STALE/);
  });
});
