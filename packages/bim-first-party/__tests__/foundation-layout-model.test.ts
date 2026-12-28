/**
 * @jest-environment node
 *
 * A foundation laid through the script kit: ordinary footings, stem walls and
 * pedestals whose measured concrete is the plan's, nothing under a wall that
 * isn't named, nothing laid twice, and a warning when a wall moves away.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { footingVolumeMm3, FOUNDATION_FOR_KEY, frameSupportsOf, statedFootingThicknessMm, wallSupportStatus } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type FoundationSpec, type LaidFoundation, type ScriptContext } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;
const empty = (): ModelState => ({ modelId: "foundation-layout", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const apply = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, c) => {
  const r = executeCommand(m, c);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:foundation-layout" }));
  return output.kind === "edits" ? apply(model, output.batches) : model;
}
const lint = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }); });
const moved = (m: ModelState) => lint(m).filter((f) => f.rule === "struct.foundation_moved");

interface House { model: ModelState; level: string; south: string; east: string; partition: string; post: string }
/** Two bearing walls at a corner, a partition and a post, on a level 10 ft above the project's zero. */
async function house(): Promise<House> {
  const h: Omit<House, "model"> = { level: "", south: "", east: "", partition: "", post: "" };
  const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
  const model = await run(empty(), (ctx) => {
    h.level = building.level(ctx, { name: "L1", elevation: ft(10) });
    const wall = (a: [number, number], b: [number, number]) => building.wall(ctx, { level: h.level, from: at(...a), to: at(...b), thickness: inch(5.5), height: ft(9) });
    h.south = wall([0, 0], [20, 0]);
    h.east = wall([20, 0], [20, 12]);
    h.partition = wall([4, 0], [4, 8]);
    h.post = building.column(ctx, { level: h.level, at: at(10, 6), width: inch(5.5), depth: inch(5.5), height: ft(9), material: "wood" });
  });
  return { ...h, model };
}
const spec = (h: House, more: Partial<FoundationSpec> = {}): FoundationSpec => {
  const strip = { width: inch(16), thickness: inch(8), top: ft(8) };
  const stem = { thickness: inch(8) };
  return {
    level: h.level, walls: [{ wall: h.south, strip: { ...strip, mark: "F1" }, stem: { ...stem, mark: "S1" } }, { wall: h.east, strip, stem }],
    columns: [{ column: h.post, pad: { width: inch(36), thickness: inch(12), top: ft(8), mark: "P1" }, pedestal: { width: inch(12), mark: "D1" } }], ...more,
  };
};
async function lay(h: House, s = spec(h)): Promise<{ model: ModelState; laid: LaidFoundation }> {
  let laid: LaidFoundation | undefined;
  const model = await run(h.model, (ctx) => { laid = structural.layFoundation(ctx, s); });
  return { model, laid: laid! };
}

describe("a foundation laid under named walls", () => {
  it("makes ordinary elements at the stated elevations, and nothing under the partition", async () => {
    const h = await house();
    const { model, laid } = await lay(h);
    const hosts = Object.values(model.elements).flatMap((e) => ("values" in e && e.values && FOUNDATION_FOR_KEY in e.values ? [(e.values as Record<string, unknown>)[FOUNDATION_FOR_KEY]] : []));
    expect(new Set(hosts)).toEqual(new Set([h.south, h.east, h.post]));
    const strip = model.elements[laid.made.strips[h.south]!]!;
    // 8 ft above the project's zero, on a level at 10 ft.
    expect(strip).toMatchObject({ kind: "component", classId: "struct.footing", placement: { offsetMm: -2 * 304.8 }, values: { mark: "F1" } });
    expect(model.elements[laid.made.stems[h.south]!]).toMatchObject({ kind: "wall", classId: "struct.stem_wall", height: expect.closeTo(2 * 304.8, 6) });
    expect(wallSupportStatus(model.elements, model.elements[laid.made.stems[h.east]!]!, "imperial").state).toBe("ok");
    expect(frameSupportsOf(model).footings.map((f) => f.topZMm / 304.8).sort()).toEqual(expect.arrayContaining([expect.closeTo(8, 6), expect.closeTo(10, 6)]));
  });

  it("measures the same concrete in the model as in the plan", async () => {
    const h = await house();
    const { model, laid } = await lay(h);
    const measured = [...Object.values(laid.made.strips), ...Object.values(laid.made.pads)].reduce((n, id) => n + (footingVolumeMm3(model.elements, model.elements[id]!, statedFootingThicknessMm(model.elements, model.elements[id]!)) ?? NaN), 0);
    expect(measured).toBeCloseTo(laid.concreteMm3.strips + laid.concreteMm3.pads, -3);
  });

  it("changes nothing when it only plans", async () => {
    const h = await house();
    const after = await run(h.model, (ctx) => { expect(structural.foundationPlan(ctx, spec(h)).complete).toBe(true); });
    expect(after.elements).toEqual(h.model.elements);
  });

  it("won't lay a second footing over the first", async () => {
    const h = await house();
    const { model } = await lay(h);
    await expect(run(model, (ctx) => { structural.layFoundation(ctx, spec(h)); })).rejects.toThrow(/already a footing/);
  });

  it("reads soil pressure and strength only from what is stated", async () => {
    const h = await house();
    const design: FoundationSpec["design"] = { allowableBearingPsf: 1500, soilSource: "Synthetic", loadSource: "Synthetic", loads: { [h.south]: { dead: 1000, live: 1000 } } };
    await run(h.model, (ctx) => {
      expect(structural.foundationPlan(ctx, spec(h)).checks.map((c) => c.status)).toEqual(["not_checked", "not_checked", "not_checked"]);
      const checks = structural.foundationPlan(ctx, spec(h, { design })).checks;
      // 2,000 lb/ft on 16 in plus 8 in of concrete.
      expect(checks[0]).toMatchObject({ hostId: h.south, status: "over", bearingPsf: 1600, concrete: "not_checked" });
      expect(checks[1]!.why).toMatch(/State the load/);
    });
  });

  it.each([
    ["no wall or column named", () => ({ walls: [], columns: [] }), /name the walls and columns/],
    ["a wall that isn't one", (h: House) => ({ walls: [{ ...spec(h).walls![0]!, wall: h.post }] }), /is not a wall/],
    ["an option it doesn't know", (h: House) => ({ walls: [{ ...spec(h).walls![0]!, depth: inch(12) }] }), /depth/],
    ["a width of nothing", (h: House) => ({ walls: [{ wall: h.south, strip: { width: inch(0), thickness: inch(8), top: ft(8) } }] }), /more than zero/],
    ["a load on something it doesn't carry", (h: House) => ({ design: { allowableBearingPsf: 1500, soilSource: "Synthetic", loadSource: "Synthetic", loads: { [h.partition]: { dead: 1 } } } }), /doesn't carry/],
    ["soil with no source", () => ({ design: { allowableBearingPsf: 1500, soilSource: "", loadSource: "Synthetic", loads: {} } }), /soilSource/],
    ["a plan with an error", (h: House) => ({ walls: [{ wall: h.south, strip: { width: inch(16), thickness: inch(8), top: ft(8) } }] }), /State a stem wall/],
  ] as [string, (h: House) => Partial<FoundationSpec>, RegExp][])("refuses %s", async (_name, more, message) => {
    const h = await house();
    await expect(run(h.model, (ctx) => { structural.layFoundation(ctx, spec(h, more(h))); })).rejects.toThrow(message);
  });
});

describe("struct.foundation_moved", () => {
  it("is quiet on a fresh layout, and speaks when a wall moves, a post moves or a wall goes", async () => {
    const h = await house();
    const { model, laid } = await lay(h);
    expect(moved(model)).toEqual([]);
    const at = (x: number, y: number) => ({ x: x * 304.8, y: y * 304.8 });
    const wallMoved = apply(model, [{ type: "set_element_placement", elementId: h.south, placement: { kind: "line", levelId: h.level, start: at(0, -4), end: at(20, -4) } } as Command]);
    expect(moved(wallMoved)).toEqual([expect.objectContaining({ elementIds: [laid.made.strips[h.south], h.south] })]);
    const postMoved = apply(model, [{ type: "set_element_placement", elementId: h.post, placement: { kind: "point", levelId: h.level, position: at(14, 6) } } as Command]);
    expect(moved(postMoved).flatMap((f) => f.elementIds.filter((id) => id !== h.post)).sort()).toEqual([laid.made.pads[h.post], laid.made.pedestals[h.post]].sort());
    const gone = apply(model, [{ type: "delete_elements", ids: [h.east] } as Command]);
    expect(moved(gone)).toEqual([expect.objectContaining({ elementIds: [laid.made.strips[h.east]], message: expect.stringContaining("is gone") })]);
  });
});
