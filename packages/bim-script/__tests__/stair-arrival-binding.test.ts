/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, HOST_VOID_POINT, KINDS_ADDON_SHAPES_FEATURE, canonicalJson, type BimElement } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { LintEngine, lintEdit, readLintConfig } from "@permitzip/bim-lint";
import { ARCHITECTURE_PACK, asStair, stairGeometry } from "@permitzip/bim-pack-architecture";
import { element, Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, checks, defineScript, evaluateClashReport, evaluateClashes, runScript, sliceModel, units, type ModelSlice, type ScriptContext } from "../src";

installFirstPartyAddOns();

const { mm } = units;
const stair = {
  id: "flight", level: "L1", topLevel: "L2", risers: 18, width: mm(1000),
  from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) },
};

function floors() {
  const m = twoLevels();
  m.ok({ type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
  m.ok({ type: "update_level", levelId: "L2", elevationMm: 3000 });
  for (const [elementId, x] of [["flush", 4760], ["gap", 5260]] as const) {
    m.ok({
      type: "create_element", kind: "slab", levelId: "L2", elementId, size: { thicknessMm: 200 },
      placement: {
        kind: "area",
        outline: [{ x: -1000, y: -2000 }, { x: 8000, y: -2000 }, { x: 8000, y: 2000 }, { x: -1000, y: 2000 }],
        holes: [[{ x: -500, y: -1500 }, { x, y: -1500 }, { x, y: 1500 }, { x: -500, y: 1500 }]],
      },
    });
  }
  return m;
}

// The kernel's Log commits via planCommit and checks replay after every batch.
async function apply(m: Log, run: (ctx: ScriptContext) => void, kinds = ["architecture.stair", "slab"]) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds }, parameters: {}, run });
  const slice = sliceModel(m.head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:stair-arrival" });
  if (out.kind !== "edits") throw new Error("Expected stair edits");
  for (const batch of out.batches) m.ok(batch);
}

const read = (m: Log) => asStair(element(m.head, stair.id))!;
const findings = (m: Log) => evaluateClashes(m.head).filter(f => f.rule === "architecture.stair_arrival");

it("binds an existing stair, reloads it, changes the target and clears it without moving either surface", async () => {
  const m = floors();
  await apply(m, ctx => { building.stair(ctx, stair); });
  const initial = read(m);
  expect(initial.arrivalSlabId).toBeUndefined();
  expect(findings(m)).toEqual([]);
  await expect(apply(m, ctx => building.setStairArrival(ctx, stair.id, "flush"), ["architecture.stair"])).rejects.toThrow(/reads.kinds/);
  await apply(m, ctx => building.setStairArrival(ctx, stair.id, "flush"));
  const loaded = new Log(JSON.parse(canonicalJson(m.head)));
  expect(read(loaded)).toEqual({ ...initial, arrivalSlabId: "flush" });
  expect(findings(loaded)).toEqual([]);

  await apply(loaded, ctx => building.setStairArrival(ctx, stair.id, "gap"));
  expect(read(loaded)).toEqual({ ...initial, arrivalSlabId: "gap" });
  expect(findings(loaded)).toMatchObject([{ subject: "invalid", elementIds: [stair.id, "gap"] }]);
  expect(evaluateClashes(loaded.head, { types: ["junctions"], ids: ["flush"] })).toEqual([]);
  expect(evaluateClashes(loaded.head, { types: ["junctions"], ids: ["gap"] })).toEqual(findings(loaded));
  await apply(loaded, ctx => building.setStairArrival(ctx, stair.id, null));
  expect(read(loaded)).toEqual(initial);
  expect(findings(loaded)).toEqual([]);
  for (const id of ["flush", "gap"]) expect(element(loaded.head, id)).toEqual(element(m.head, id));
});

it("keeps a touched arrival visible when its previous upper story is no longer next", async () => {
  const m = floors();
  m.ok({ type: "create_level", levelId: "mid", name: "Mezzanine", elevationMm: 2200 });
  await apply(m, ctx => { building.stair(ctx, { ...stair, topLevel: undefined, arrivalSlabId: "gap" }); });
  const before = m.head;
  expect(stairGeometry(read(m), before.elements)?.topLevelId).toBe("mid");
  m.ok({ type: "update_level", levelId: "mid", elevationMm: 4100 });
  expect(stairGeometry(read(m), m.head.elements)?.topLevelId).toBe("L2");
  expect(evaluateClashes(m.head, { types: ["junctions"], scope: "touched" }, ["mid"], before))
    .toMatchObject([{ subject: "invalid", message: expect.stringContaining("500 mm") }]);
  // The former story triggers the recheck but isn't named in the finding.
  const filter = { types: ["junctions"], scope: "touched", ids: ["mid"] } as const;
  expect(evaluateClashReport(m.head, filter, [], before).total).toBe(1);
  expect(evaluateClashReport(m.head, { ...filter, involving: true }, [], before))
    .toMatchObject({ total: 0, shown: 0, findings: [], ids: { given: 1, match: "involving" } });
});

it("rechecks the original slab after a cutter leaves it", async () => {
  const m = floors();
  await apply(m, ctx => { building.stair(ctx, { ...stair, arrivalSlabId: "gap" }); });
  const pack = definePack({ id: "zz", name: "Shaft", version: "1.0.0", kernel: "^" + PACK_CONTRACT_VERSION }, [
    contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: () => null }]),
  ]);
  const shaft = { kind: "zz.shaft", id: "shaft", version: 1, authoredRev: {}, hostId: "gap" } as unknown as BimElement;
  const before = { ...m.head, elements: { ...m.head.elements, shaft } };
  const spec = { types: ["junctions"], scope: "touched" } as const;
  withPackSet(PackSet.create([ARCHITECTURE_PACK, pack]), () => {
    expect(evaluateClashes(before, spec, ["shaft"])).toMatchObject([{ subject: "unknown" }]);
    expect(evaluateClashes(m.head, spec, ["shaft"], before)).toMatchObject([{ subject: "invalid" }]);
  });
});

it("keeps the gap at the new arrival height and preserves the target id through deletion", async () => {
  const m = floors();
  await apply(m, ctx => { building.stair(ctx, { ...stair, arrivalSlabId: "gap" }); });
  const initial = read(m);
  for (const heightMm of [3000, 3200]) {
    if (heightMm !== 3000) m.ok({ type: "update_level", levelId: "L2", elevationMm: heightMm });
    expect(read(m)).toEqual(initial);
    expect(stairGeometry(read(m), m.head.elements)).toMatchObject({ heightMm, risers: 18, treads: 17, treadMm: 280 });
    const report = findings(m);
    expect(report).toMatchObject([{ subject: "invalid", elementIds: [stair.id, "gap"], message: expect.stringContaining("500 mm") }]);
    expect(report[0]!.at.z_ft).toBeCloseTo(heightMm / 304.8, 4);
  }
  m.ok({ type: "delete_elements", ids: ["gap"], policy: "disconnect" });
  m.ok({ type: "set_element_values", elementIds: [stair.id], values: { "architecture.risers": 19 } });
  expect(read(m).arrivalSlabId).toBe("gap");
  expect(findings(m)).toMatchObject([{ subject: "missing", elementIds: [stair.id, "gap"] }]);
  await apply(m, ctx => building.setStairArrival(ctx, stair.id, "flush"));
  expect(findings(m)).toEqual([]);
});

it("refuses a new target that is missing or is not a slab", async () => {
  const m = floors();
  await expect(apply(m, ctx => { building.stair(ctx, { ...stair, arrivalSlabId: "L2" }); })).rejects.toThrow(/architecture.arrival_slab/);
  await apply(m, ctx => { building.stair(ctx, stair); });
  await expect(apply(m, ctx => building.setStairArrival(ctx, stair.id, "missing"))).rejects.toThrow(/architecture.arrival_slab/);
  await expect(apply(m, ctx => building.setStairArrival(ctx, "flush", "gap"))).rejects.toThrow(/native stair/);
});

it("rechecks the stored exit after each committed slab edit, including removal and repair", async () => {
  const m = floors();
  m.ok({ type: "delete_elements", ids: ["gap"], policy: "disconnect" });
  await apply(m, ctx => { building.stair(ctx, { ...stair, arrivalSlabId: "flush" }); });
  const initial = read(m);
  const target = element(m.head, "flush");
  if (target.kind !== "slab" || target.placement?.kind !== "area") throw new Error("Missing floor");
  const area = target.placement;
  const engine = new LintEngine();
  const config = readLintConfig({ ruleset: "coordination", tolerance_in: 5 / 25.4 });
  engine.build(m.head);
  expect(engine.check({ config })).toEqual([]);
  const edit = (command: Parameters<Log["ok"]>[0]) => {
    const before = m.head;
    const cs = m.ok(command);
    const changedIds = [...cs.elements.map(el => el.id), ...cs.removedIds ?? []];
    expect(changedIds).toEqual(["flush"]);
    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config }, budgetMs: 5000 });
    expect(block.status).toBe("ok");
    expect(read(m)).toEqual(initial);
    const all = engine.check({ config });
    expect(engine.check({ config, ids: changedIds })).toEqual(all);
    expect(evaluateClashes(m.head, { types: ["junctions"], scope: "touched", toleranceIn: config.tolerance_in }, changedIds)).toEqual(all);
    return { block, all };
  };
  const change = (x: number, offsetMm = 0) => edit({
    type: "set_element_placement", elementId: "flush",
    placement: { ...area, offsetMm, holes: [[{ x: -500, y: -1500 }, { x, y: -1500 }, { x, y: 1500 }, { x: -500, y: 1500 }]] },
  });
  const broken = change(5260);
  expect(broken.block.new).toMatchObject([{ ids: ["flight", "flush"], msg: expect.stringContaining("500 mm") }]);
  expect(broken.all[0]?.at.x_ft).toBeCloseTo(4760 / 304.8, 4);
  expect(broken.all[0]?.at.z_ft).toBeCloseTo(3000 / 304.8, 4);
  for (const level of ["L1", "Level 1", "L2", "Level 2"]) {
    expect(evaluateClashes(m.head, { level, toleranceIn: config.tolerance_in })).toEqual(broken.all);
  }
  expect(evaluateClashes(m.head, { level: "Other storey" })).toEqual([]);
  expect(change(4760)).toMatchObject({ block: { resolved: [broken.all[0]!.id] }, all: [] });
  expect(change(4760, 25).all).toMatchObject([{ message: expect.stringContaining("25 mm above") }]);
  expect(change(4760).all).toEqual([]);
  const translate = (p: { x: number; y: number }) => ({ x: p.x + 500, y: p.y });
  expect(edit({
    type: "set_element_placement", elementId: "flush",
    placement: { ...area, outline: area.outline.map(translate), holes: area.holes!.map(h => h.map(translate)) },
  }).all).toMatchObject([{ subject: "invalid", message: expect.stringContaining("500 mm") }]);
  expect(change(4760).all).toEqual([]);
  expect(edit({ type: "delete_elements", ids: ["flush"], policy: "disconnect" }).all).toMatchObject([{ subject: "missing" }]);
});

it("follows the stair after a turn and changes to the flight split", async () => {
  const m = floors();
  await apply(m, ctx => { building.stair(ctx, { ...stair, arrivalSlabId: "flush" }); });
  const floor = element(m.head, "flush");
  const scoped = () => {
    const report = evaluateClashes(m.head, { scope: "touched", types: ["junctions"] }, [stair.id]);
    expect(report).toEqual(findings(m));
    expect(element(m.head, "flush")).toEqual(floor);
    return report;
  };
  expect(scoped()).toEqual([]);
  const shape = (form: string, split: number | null) => m.ok({
    type: "set_element_values", elementIds: [stair.id],
    values: { "architecture.stair_form": form, "architecture.flight1_risers": split },
  });
  shape("l_shape", 6);
  expect(scoped()[0]?.at.x_ft).toBeCloseTo((5 * 330 + 560) / 304.8, 4);
  shape("l_shape", 8);
  expect(scoped()[0]?.at.x_ft).toBeCloseTo((7 * 330 + 560) / 304.8, 4);
  shape("straight", null);
  expect(scoped()).toEqual([]);
});

it("follows slab type thickness on a bottom-justified floor", async () => {
  const m = floors();
  await apply(m, ctx => { building.stair(ctx, { ...stair, arrivalSlabId: "flush" }); });
  const slab = element(m.head, "flush");
  if (slab.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing floor");
  m.ok({ type: "set_element_placement", elementId: slab.id, placement: { ...slab.placement, vertical: "bottom", offsetMm: -200 } });
  expect(findings(m)).toEqual([]);
  const typeId = "test.thick_slab";
  m.ok({ type: "create_element_type", typeId, name: "Thicker floor", forKinds: ["slab"], size: { thicknessMm: 250 } });
  m.ok({ type: "set_element_type", elementIds: [slab.id], typeId });
  const report = evaluateClashes(m.head, { types: ["junctions"], ids: [typeId] });
  expect(report).toMatchObject([{ subject: "invalid", message: expect.stringContaining("50 mm above") }]);
  expect(report).toEqual(findings(m));
  expect(Object.keys(sliceModel(m.head, { ids: [typeId] }).elements).sort()).toEqual(["L1", "L2", "flight", "flush", typeId]);
});

it("distinguishes an omitted target from a verified deletion, and an unbound exit from a pass", async () => {
  const m = floors();
  await apply(m, ctx => { building.stair(ctx, stair); });
  const script = defineScript({
    kind: "layout", reads: { ids: ["flight"] }, parameters: {},
    run(ctx) {
      ctx.report("arrival", checks.stairArrival(ctx, "flight"));
      ctx.report("junctions", checks.clashReport(ctx, { types: ["junctions"] }));
    },
  });
  const snapshot = () => sliceModel(m.head, script.manifest.reads);
  const inspect = async (slice: ModelSlice) => (await runScript(script, { slice, values: {}, scriptHash: "sha256:arrival-read" })).report;
  expect(await inspect(snapshot())).toMatchObject([{ value: { status: "unbound" } }, { value: { total: 0 } }]);
  await apply(m, ctx => building.setStairArrival(ctx, "flight", "flush"));
  const hydrated = snapshot();
  expect(await inspect(hydrated)).toMatchObject([{ value: { status: "valid" } }, { value: { total: 0 } }]);
  const elements = { ...hydrated.elements };
  delete elements.flush;
  expect(await inspect({ ...hydrated, elements })).toMatchObject([
    { value: { status: "unknown", reason: expect.stringContaining("not loaded") } },
    { value: { findings: [{ subject: "unknown" }] } },
  ]);
  m.ok({ type: "delete_elements", ids: ["flush"], policy: "disconnect" });
  expect(await inspect(snapshot())).toMatchObject([{ value: { status: "missing" } }, { value: { findings: [{ subject: "missing" }] } }]);
});
