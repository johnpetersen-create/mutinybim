/**
 * @jest-environment node
 *
 * Stem walls, junction bars and irregular pads laid by the script: each check
 * stays with what it was made for, goes out of date when its geometry, support,
 * loads, bars, soil or fill change, holds again when they are put back, and is
 * never handed to a guest.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { footingVolumeMm3, FOUNDATION_CHECK_KEY, foundationBasis, foundationCheckStale, statedFootingThicknessMm, storedFoundationCheck } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type FoundationInfo, type FoundationSpec, type LaidFoundation, type ScriptContext } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;
const FT = 304.8;
const empty = (): ModelState => ({ modelId: "foundation-stem-walls", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const apply = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, c) => {
  const r = executeCommand(m, c);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:foundation-stem-walls" }));
  return output.kind === "edits" ? apply(model, output.batches) : model;
}
const found = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "struct.foundation_check_stale").map((f) => ({ on: f.elementIds[0], says: f.message })); });
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
type Design = NonNullable<FoundationSpec["design"]>;

async function house(change: (d: Design) => Design = (d) => d, stepped = false) {
  const h = { level: "", south: "", east: "", garden: "", lower: "", post: "" };
  const model = await run(empty(), (ctx) => {
    h.level = building.level(ctx, { name: "L1", elevation: ft(0) });
    const wall = (a: [number, number], b: [number, number]) => building.wall(ctx, { level: h.level, from: at(...a), to: at(...b), thickness: inch(5.5), height: ft(9) });
    h.south = wall([0, 0], [20, 0]); h.east = wall([20, 0], [20, 12]); h.garden = wall([20, 0], [30, 0]);
    if (stepped) h.lower = wall([30, 0], [40, 0]);
    h.post = building.column(ctx, { level: h.level, at: at(10, 20), width: inch(5.5), depth: inch(5.5), height: ft(9), material: "wood" });
  });
  const strip = { width: inch(16), thickness: inch(10), top: inch(-24) }, stem = { thickness: inch(8) };
  const held = (toFt: number) => ({ side: "right" as const, backfill: [{ fromFt: 0, toFt, highFt: 1.5, lowFt: 0.5 }], support: { kind: "cantilever" as const }, bars: { vertical: { size: "#4" as const, spacingIn: 10 }, face: "soil" as const, coverIn: 2, horizontal: { size: "#4" as const, spacingIn: 12 }, intoFooting: "hook" as const, roughened: true } });
  const design = change({
    allowableBearingPsf: 2000, soilSource: "Synthetic soil", loadSource: "Synthetic", fcPsi: 3000, fyPsi: 60000, plain: { seismicCategory: "B" }, strip: { longitudinal: { size: "#4", count: 2 } }, pad: { size: "#4", count: 7 },
    stability: { friction: 0.35, factor: 1.5, source: "Synthetic" },
    retained: { source: "Synthetic", unitWeightPcf: 110, pressure: { kind: "fluid", pcf: 45 }, state: "active", justification: "Synthetic: free at its top", surchargePsf: 0, water: "none", seismicCategory: "B" },
    stems: { [h.south]: held(20) }, junctions: { corner: { size: "#4", count: 2, legIn: 36 }, inLine: { lapIn: 18 }, wall: { size: "#4", spacingIn: 12, legIn: 30 } },
    loads: { [h.south]: { dead: 1000 }, [h.east]: { dead: 700 }, [h.garden]: { dead: 500 }, [h.post]: { dead: 6000 } },
  });
  const corners = [[-24, -24], [36, -24], [36, 12], [12, 12], [12, 36], [-24, 36]].map(([x, y]) => ({ x: inch(x!), y: inch(y!) }));
  const spec: FoundationSpec = { level: h.level, walls: [{ wall: h.south, strip, stem }, { wall: h.east, strip, stem }, { wall: h.garden, strip, stem }, ...(stepped ? [{ wall: h.lower, strip: { ...strip, top: inch(-30) }, stem }] : [])], columns: [{ column: h.post, pad: { outline: corners, thickness: inch(12), top: inch(-24) }, pedestal: { width: inch(12) } }], design };
  let laid: LaidFoundation | undefined;
  const built = await run(model, (ctx) => { laid = structural.layFoundation(ctx, spec); });
  return { ...h, model: built, laid: laid!, spec, design };
}
const values = (m: ModelState, id: string) => (m.elements[id] as { values?: Record<string, unknown> }).values ?? {};
const set = (m: ModelState, id: string, v: Record<string, unknown>) => apply(m, [{ type: "set_element_values", elementIds: [id], values: v } as Command]);
/** The kept JSON with one thing in it changed. */
const edit = (m: ModelState, id: string, key: string, change: (v: Record<string, unknown>) => void) => { const v = JSON.parse(String(values(m, id)[key])) as Record<string, unknown>; change(v); return set(m, id, { [key]: JSON.stringify(v) }); };

describe("a foundation laid with stem walls and junction bars", () => {
  it("keeps a check on each footing and stated stem wall, all met", async () => {
    const h = await house(), { made } = h.laid;
    for (const id of [...Object.values(made.strips), made.pads[h.post]!, made.stems[h.south]!]) expect({ id, kept: storedFoundationCheck(h.model.elements[id]!) }).toMatchObject({ kept: { v: 2, status: "ok" } });
    // Nothing is claimed for a stem wall whose fill wasn't stated, and the plan says why.
    expect(storedFoundationCheck(h.model.elements[made.stems[h.east]!]!)).toBeNull();
    expect(h.laid.stemChecks.find((c) => c.hostId === h.east)).toMatchObject({ status: "not_checked", why: expect.stringContaining("design.stems") });
    expect(found(h.model)).toEqual([]);
  });

  it("lays the irregular pad with the concrete of its outline", async () => {
    const h = await house(), pad = h.model.elements[h.laid.made.pads[h.post]!]!;
    // An L of 5 ft x 3 ft and 3 ft x 2 ft, a foot deep: 21 cu ft.
    expect(footingVolumeMm3(h.model.elements, pad, statedFootingThicknessMm(h.model.elements, pad))! / FT ** 3).toBeCloseTo(21, 6);
  });

  it("goes out of date when any input changes, and holds again when it is put back", async () => {
    const h = await house(), m = h.model, strip = h.laid.made.strips[h.south]!, stem = h.laid.made.stems[h.south]!, pad = h.laid.made.pads[h.post]!, pedestal = h.laid.made.pedestals[h.post]!;
    const south = m.elements[h.south] as { placement: unknown };
    const thicker = (id: string, thicknessMm: number) => (s: ModelState) => apply(s, [{ type: "set_element_thickness", elementIds: [id], thicknessMm } as Command]);
    const cases: [string, string, (s: ModelState) => ModelState, (s: ModelState) => ModelState][] = [
      ["footing thickness", strip, (s) => set(s, strip, { "struct.footing_thickness_mm": 300 }), (s) => set(s, strip, { "struct.footing_thickness_mm": 254 })],
      ["the wall it supports", strip, (s) => apply(s, [{ type: "set_element_placement", elementId: h.south, placement: { kind: "line", levelId: h.level, start: { x: 0, y: 25 }, end: { x: 20 * FT, y: 25 } } } as Command]), (s) => apply(s, [{ type: "set_element_placement", elementId: h.south, placement: south.placement } as Command])],
      ["the stem wall on it", strip, thicker(stem, 254), thicker(stem, 203.2)],
      ["the stem wall itself", stem, thicker(stem, 254), thicker(stem, 203.2)],
      ["the footing under a stem wall", stem, (s) => set(s, strip, { "struct.footing_thickness_mm": 300 }), (s) => set(s, strip, { "struct.footing_thickness_mm": 254 })],
      ["the pedestal on a pad", pad, (s) => set(s, pedestal, { "struct.pedestal_height_mm": 500 }), (s) => set(s, pedestal, { "struct.pedestal_height_mm": values(m, pedestal)["struct.pedestal_height_mm"] })],
      ["loads", strip, (s) => edit(s, strip, "struct.foundation_in_loads", (v) => { (v.loads as { dead: number }[])[0]!.dead = 1200; }), (s) => edit(s, strip, "struct.foundation_in_loads", (v) => { (v.loads as { dead: number }[])[0]!.dead = 1000; })],
      ["bearing", strip, (s) => edit(s, strip, "struct.foundation_in_soil", (v) => { v.allowableBearingPsf = 1500; }), (s) => edit(s, strip, "struct.foundation_in_soil", (v) => { v.allowableBearingPsf = 2000; })],
      ["bars", strip, (s) => edit(s, strip, "struct.foundation_in_bars", (v) => { v.strip = { longitudinal: { size: "#5", count: 2 } }; }), (s) => edit(s, strip, "struct.foundation_in_bars", (v) => { v.strip = { longitudinal: { count: 2, size: "#4" } }; })],
      ["junction bars", strip, (s) => edit(s, strip, "struct.foundation_in_junctions", (v) => { v.inLine = { lapIn: 12 }; }), (s) => edit(s, strip, "struct.foundation_in_junctions", (v) => { v.inLine = { lapIn: 18 }; })],
      ["soil held back", stem, (s) => edit(s, stem, "struct.foundation_in_earth", (v) => { v.surchargePsf = 100; }), (s) => edit(s, stem, "struct.foundation_in_earth", (v) => { v.surchargePsf = 0; })],
      ["fill", stem, (s) => edit(s, stem, "struct.foundation_in_fill", (v) => { v.side = "left"; }), (s) => edit(s, stem, "struct.foundation_in_fill", (v) => { v.side = "right"; })],
      ["stem wall bars", stem, (s) => edit(s, stem, "struct.foundation_in_stem_bars", (v) => { v.coverIn = 3; }), (s) => edit(s, stem, "struct.foundation_in_stem_bars", (v) => { v.coverIn = 2; })],
      ["an input taken away", stem, (s) => set(s, stem, { "struct.foundation_in_earth": null }), (s) => set(s, stem, { "struct.foundation_in_earth": values(m, stem)["struct.foundation_in_earth"] })],
    ];
    for (const [what, id, change, back] of cases) {
      const changed = change(m), restored = back(changed);
      expect([what, foundationCheckStale(changed, changed.elements[id]!)]).toEqual([what, expect.stringMatching(/changed since/)]);
      expect([what, found(changed).some((f) => f.on === id && f.says.startsWith("Check this"))]).toEqual([what, true]);
      expect([what, foundationCheckStale(restored, restored.elements[id]!), found(restored)]).toEqual([what, null, []]);
    }
  });

  it("tells a script which laid footings its design no longer matches", async () => {
    const h = await house();
    const plan = async (design: Design) => { let info: FoundationInfo | undefined; await run(h.model, (ctx) => { info = structural.foundationPlan(ctx, { ...h.spec, design }); }); return info!.outOfDate.map((o) => o.element).sort(); };
    const { made } = h.laid, strips = Object.values(made.strips);
    expect(await plan(h.design)).toEqual([]);
    expect(await plan({ ...h.design, loads: { ...h.design.loads, [h.east]: { dead: 800 } } })).toEqual([made.strips[h.east]]);
    expect(await plan({ ...h.design, pad: { size: "#5", count: 7 } })).toEqual([made.pads[h.post]]);
    expect(await plan({ ...h.design, retained: { ...h.design.retained!, surchargePsf: 50 } })).toEqual([made.strips[h.south]!, made.stems[h.south]!].sort());
    expect(await plan({ ...h.design, allowableBearingPsf: 3000 })).toEqual([...strips, made.pads[h.post]!].sort());
  });

  it("warns of a wall that isn't met, and of a step with no bars stated", async () => {
    const deep = await house((d) => ({ ...d, retained: { ...d.retained!, surchargePsf: 400 } })), says = (h: typeof deep, id: string) => found(h.model).filter((f) => f.on === id).map((f) => f.says);
    expect(says(deep, deep.laid.made.strips[deep.south]!)).toEqual(["This footing was laid with a check that isn't met."]);
    const thin = await house((d) => ({ ...d, stems: Object.fromEntries(Object.entries(d.stems!).map(([k, s]) => [k, { ...s, bars: { ...s.bars!, coverIn: 1 } }])) }));
    expect(says(thin, thin.laid.made.stems[thin.south]!)).toEqual(["This stem wall was laid with a check that isn't met."]);
    const step = await house((d) => d, true);
    expect(says(step, step.laid.made.strips[step.garden]!)).toEqual(["This footing steps, and no bars through the step were stated."]);
  });

  it("still reads a check kept before inputs were, by what it was made from", async () => {
    const h = await house(), id = h.laid.made.strips[h.south]!;
    const old = set(h.model, id, { [FOUNDATION_CHECK_KEY]: JSON.stringify({ status: "ok", basis: foundationBasis(h.model, h.model.elements[id]!, 1) }) });
    expect(foundationCheckStale(old, old.elements[id]!)).toBeNull();
    const thicker = set(old, id, { "struct.footing_thickness_mm": 300 });
    expect(foundationCheckStale(thicker, thicker.elements[id]!)).toMatch(/changed since/);
  });

  it("says a damaged check or input can't be relied on", async () => {
    const h = await house(), id = h.laid.made.stems[h.south]!;
    const torn = set(h.model, id, { "struct.foundation_in_fill": "{\"side\":" });
    expect(foundationCheckStale(torn, torn.elements[id]!)).toMatch(/changed since/);
    const lost = set(h.model, id, { [FOUNDATION_CHECK_KEY]: "{" });
    expect(foundationCheckStale(lost, lost.elements[id]!)).toMatch(/can't be read/);
  });

  it("gives a guest no check, soil, load or bar", async () => {
    const h = await house(), copy = JSON.stringify(playCopy(h.model).model);
    expect(copy).toContain(h.laid.made.strips[h.south]);
    expect(copy).not.toMatch(/foundation_(check|soil|governs|in_|junction|parts)|Synthetic|allowableBearing|unitWeight/);
  });

  it("refuses fill for a wall with no stem wall, and a pad outline it can't use", async () => {
    await expect(house((d) => ({ ...d, stems: { ...d.stems, nobody: Object.values(d.stems!)[0]! } }))).rejects.toThrow(/design\.stems names nobody/);
    await expect(house((d) => ({ ...d, retained: { ...d.retained!, unitWeightPcf: Number.NaN } }))).rejects.toThrow(/design\.retained\.unitWeightPcf/);
  });
});
