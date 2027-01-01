/**
 * @jest-environment node
 *
 * Members designed from the gravity path, on the house of the residential-wood-load-path example: 24 ft x 24 ft, two
 * stories, twelve trusses and a two-ply girder truss, a floor girder on a post and the end walls. Totals are worked by
 * hand from the stated loads.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import house from "../../bim-script/examples/residential-wood-load-path";
import { gravityTransferOf, gravityTransferSets, isWallFraming, readWoodTruss, WOOD_DESIGN_BLOCK_DEPENDENCY, woodDesignRecords, woodDesignSheetSpec, woodDesignState } from "@permitzip/bim-pack-structural";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const LB = 4.4482216152605;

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
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:path-members" }));
  if (output.kind !== "edits") throw new Error(`script refused: ${JSON.stringify(output).slice(0, 600)}`);
  return { output, model: apply(model, output.batches) };
}
const run = async (model: ModelState, body: (ctx: ScriptContext) => void) => (await runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } }))).model;

let built: ModelState;
beforeAll(async () => {
  built = (await runOn({ modelId: "path-members", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, house)).model;
}, 60_000);
const transfer = (m: ModelState) => gravityTransferSets(m.elements)[0]!;
const path = (m: ModelState) => gravityTransferOf(m.elements, transfer(m), "imperial")!;
const records = (m: ModelState) => woodDesignRecords(m.elements, transfer(m).id);
const stale = (m: ModelState) => records(m).filter((r) => woodDesignState(m.elements, r, "imperial").stale).map((r) => r.memberKey ?? "");

describe("the load path of a trussed house", () => {
  it("brings every stated reaction to the footings, uplift as uplift", () => {
    const r = path(built);
    const sum = (c: "dead" | "floor_live" | "roof_live" | "snow" | "wind_down" | "wind_up") => Math.round(r.result.foundations.reduce((s, f) => s + f.load[c], 0) / LB);
    // Twelve T1 and one GT1, two bearings each, revision B (GT1's snow 2,500 x 1.2 = 3,000 lb).
    expect(sum("roof_live")).toBe(2 * (12 * 520 + 2000));
    expect(sum("snow")).toBe(2 * (12 * 640 + 3000));
    expect(sum("wind_down")).toBe(2 * (12 * 150 + 600));
    expect(sum("wind_up")).toBe(-2 * (12 * 480 + 1700));
    // 576 ft² at 40 psf.
    expect(sum("floor_live")).toBe(23_040);
    // Trusses 12,120; floor 576 x 12 = 6,912; two upper walls at 80 plf over 282.5 in. (centreline to centreline) = 3,767 lb.
    expect(Math.abs(sum("dead") - (12_120 + 6_912 + 3_767))).toBeLessThanOrEqual(1);
    for (const c of ["dead", "floor_live", "roof_live", "snow", "wind_down", "wind_up"] as const) expect(Math.abs(r.result.equilibrium.residual[c])).toBeLessThan(0.01);
    expect(r.complete).toBe(true);
  });

  it("designs each pack under the load on it, and each goes stale with what feeds it", () => {
    const packs = records(built).filter((r) => r.memberKey?.startsWith("pack:"));
    expect(packs).toHaveLength(7);
    // Revision B of the girder truss changed the snow under it: its two upper packs and the two below them, and nothing else.
    expect(stale(built)).toHaveLength(4);
    expect(stale(built).every((k) => k.startsWith("pack:"))).toBe(true);
    const axial = packs.map((r) => r.input.axial as { case: string; lb: number }[]);
    // The floor girder's end: 12 psf and 40 psf over a quarter of the middle 12 ft x 24 ft strip and the joists' share.
    expect(axial.filter((a) => a.some((x) => x.case === "L")).length).toBe(2);
    expect(axial.filter((a) => a.some((x) => x.case === "Wu" && x.lb === -1700)).length).toBe(4);
  });

  it("invalidates stored stud designs when the supplier changes only their wind uplift", async () => {
    const type = Object.values(built.elements).find((e) => {
      if (e.kind !== "part_type") return false;
      const record = readWoodTruss(e.definition);
      return record.ok && record.data.mark === "T1";
    })!;
    const revised = await run(built, (ctx) => {
      const { data } = building.woodTrussData(ctx, type.id);
      building.setWoodTrussData(ctx, type.id, {
        ...data,
        bearings: data.bearings.map((b) => ({ ...b, cases: b.cases!.map((c) => c.case === "wind_up" ? { ...c, verticalN: -1100 * LB } : c) })),
      });
    });
    // Only one of the twelve common trusses gets the revised bearing data.
    // The remaining eleven still give the old controlling downward loads.
    const truss = Object.values(built.elements).filter((e) => e.kind === "part" && e.typeId === type.id)[3]!;
    if (truss.kind !== "part") throw new Error("Expected a T1 instance");
    const updated = revised.elements[type.id]!;
    const revision = "supplier-revision" as typeof type.id;
    const changed: ModelState = { ...built, elements: { ...built.elements, [revision]: { ...updated, id: revision }, [truss.id]: { ...truss, typeId: revision } } };
    const studs = records(built).filter((r) => r.memberKey?.startsWith("stud:"));
    expect(studs.some((r) => woodDesignState(changed.elements, r, "imperial").reasons.some((reason) => reason.includes("axial_windows")))).toBe(true);
    expect(studs.every((r) => !woodDesignState(built.elements, r, "imperial").stale)).toBe(true);
  });

  it("a wider stud spacing makes the studs' and packs' wind stale, though no axial load on a pack changed", async () => {
    const wall = Object.values(built.elements).find((el) => isWallFraming(el) && records(built).some((r) => r.memberKey === `stud:${String((el as { values?: Record<string, unknown> }).values?.["struct.framing_wall_id"])}`))!;
    const id = String((wall as { values?: Record<string, unknown> }).values?.["struct.framing_wall_id"]);
    const before = new Set(stale(built));
    const after = stale(await run(built, (ctx) => { structural.frameWall(ctx, { id: wall.id, wall: id, studSpacing: units.in(12) }); })).filter((k) => !before.has(k));
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((k) => k.startsWith(`stud:${id}`))).toBe(true);
    expect(after.every((k) => k.includes(id) || k.startsWith("pack:"))).toBe(true);
    // The packs stay: framing the wall again keeps what the engineer put in it.
    expect(structuralPacks(built)).toBe(structuralPacks(await run(built, (ctx) => { structural.frameWall(ctx, { id: wall.id, wall: id, studSpacing: units.in(12) }); })));
  });

  it("refuses a design whose load isn't the path's, one with an edition of its own, and a member with no load", async () => {
    const id = transfer(built).id;
    const caught = async (body: (ctx: ScriptContext) => void) => run(built, body).then(() => "ran", (e: unknown) => String(e));
    expect(await caught((ctx) => { structural.designPathMember(ctx, { transfer: id, member: records(built).find((r) => r.memberKey?.startsWith("pack:"))!.memberKey!, axial: [] }); })).toMatch(/leave out axial/);
    expect(await caught((ctx) => { structural.designPathMember(ctx, { transfer: id, member: "post:none" }); })).toMatch(/not a post on this path/);
    expect(await caught((ctx) => { structural.checkWoodColumn(ctx, { nds: { edition: "2018" } }); })).toMatch(/leave out nds/);
    const r = records(built).find((x) => x.memberKey?.startsWith("pack:") && !woodDesignState(built.elements, x, "imperial").stale)!;
    expect(await caught((ctx) => {
      const d = { status: "passes" as const, size: null, governing: null, maxUtilisation: 0.1, checks: [], problems: [], steps: [], missing: [], notes: [], framing: id, memberKey: r.memberKey!, path: true as const, input: { ...r.input, axial: [{ case: "D", lb: 1 }] } };
      structural.saveWoodDesign(ctx, d, { revision: "X" });
    })).toMatch(/axial differ from the framing/);
  });

  it("is incomplete, with no utilisation, when the engineer leaves something out", async () => {
    await run(built, (ctx) => {
      const id = transfer(built).id;
      const d = structural.designPathMember(ctx, { transfer: id, member: records(built)[0]!.memberKey! });
      expect(d.status).toBe("incomplete");
      expect(d.maxUtilisation).toBeNull();
      expect(d.missing.length).toBeGreaterThan(3);
      expect(() => structural.saveWoodDesign(ctx, d, { revision: "A" })).toThrow(/incomplete/);
      const p = structural.liveLoadReduction(ctx, { kind: "floor", psf: 40, kll: 2, tributaryFt2: 400, floors: 1, allowed: true });
      // ASCE 7 Eq. 4.7-1: 40 (0.25 + 15 / sqrt(800)) = 31.21 psf.
      expect(p.psf).toBeCloseTo(40 * (0.25 + 15 / Math.sqrt(800)), 2);
      expect(structural.loadCombinations(ctx, { method: "ASD", cases: ["D", "Wu"] }).map((c) => c.name)).toContain("0.6D + 0.6Wu");
    });
  });

  it("prints each design on a sheet with its editions, checks and state, and never as a pass when stale", () => {
    const t = transfer(built).id;
    const print = (member: string) => { const s = woodDesignSheetSpec(built, { subjectId: t, options: { member } } as Parameters<typeof woodDesignSheetSpec>[1]); if ("refused" in s) throw new Error(s.refused); return s; };
    const staleKey = stale(built)[0]!;
    expect(print(staleKey).title).toMatch(/STALE/);
    const girder = records(built).find((r) => r.memberKey?.startsWith("beam:"))!;
    const s = print(girder.memberKey!);
    expect(s.title).not.toMatch(/STALE/);
    expect(JSON.stringify(s)).toMatch(/NDS 2024/);
    const env = s.sections?.find((x) => x.title.startsWith("Moment and shear"));
    expect(env?.rows).toHaveLength(11);
    const seen = new Set<string>();
    expect(WOOD_DESIGN_BLOCK_DEPENDENCY.collect(built.elements, t, seen as never)).toBe(true);
    expect([...seen]).toEqual(expect.arrayContaining(records(built).map((r) => r.id)));
  });

  it("marks a pre-creep storage design stale and prints the new result, not its saved pass", () => {
    const girder = records(built).find((r) => r.memberKey?.startsWith("beam:"))!;
    // Version 1.2.0 could save storage designs with no sustained fraction as passing.
    const saved = { ...built.elements[girder.id]! };
    Object.assign(saved, {
      input: { ...girder.input, storage_live_load: true },
      calcVersion: "1.2.0", status: "passes", governing: "Old governing check",
    });
    const previous: ModelState = { ...built, elements: { ...built.elements, [girder.id]: saved } };
    const old = records(previous).find((r) => r.id === girder.id)!;
    expect(woodDesignState(previous.elements, old, "imperial").reasons.join(" ")).toMatch(/1\.2\.0/);
    const sheet = woodDesignSheetSpec(previous, { subjectId: transfer(previous).id, options: { member: girder.memberKey! } } as Parameters<typeof woodDesignSheetSpec>[1]);
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.title).toMatch(/(INCOMPLETE|FAILS) \(STALE design\)/);
    expect(JSON.stringify(sheet.sections)).toMatch(/storage/);
    expect(JSON.stringify(sheet.inputs)).not.toContain("Old governing check");
    expect(old.status).toBe("passes");
  });

  it("a stale design is a model check, and a guest's copy holds neither the loads nor the reactions", () => {
    const found = withModelStatePacks(built, () => { const e = new LintEngine(); e.build(built, []); return e.check({ config: DEFAULT_LINT_CONFIG }); }).filter((f) => f.rule === "struct.wood_design_review");
    expect(found.length).toBeGreaterThan(0);
    const guest = JSON.stringify(playCopy(built).model);
    expect(guest).not.toMatch(/SAMPLE Truss Co|fb_psi|verticalN|wind_up/);
  });
});
const structuralPacks = (m: ModelState) => Object.values(m.elements).filter((el) => isWallFraming(el)).map((el) => String((el as { values?: Record<string, unknown> }).values?.["struct.framing_stud_packs"] ?? "")).filter(Boolean).sort().join("|");
