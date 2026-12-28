/**
 * @jest-environment node
 *
 * A foundation the script lays where walls meet at an angle, curve, step at a
 * corner or share a pad; the loads its footings take from a gravity transfer;
 * and what happens to the footings and their checks when the house changes.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CREATE_LONG_VALUES_FEATURE, ELEMENT_TYPES_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, levelOf, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { foundationDifferences, FND_KEYS, footingVolumeMm3, foundationCheckStale, foundationMoved, forceSum, gravityTransferOf, gravityTransferSets, statedFootingThicknessMm, wallSupportStatus } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type FoundationInfo, type FoundationSpec, type LaidFoundation, type ScriptContext } from "@permitzip/bim-script";
import gravityHouse from "../../bim-script/examples/residential-gravity-transfer";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_LONG_VALUES_FEATURE, ELEMENT_TYPES_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text"];
const { ft, in: inch } = units;
const FT = 304.8;
const empty = (): ModelState => ({ modelId: "foundation-shapes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const apply = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, c) => {
  const r = executeCommand(m, c);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}, model));
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:foundation-shapes" }));
  return output.kind === "edits" ? apply(model, output.batches) : model;
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } }));
const rules = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule.startsWith("struct.foundation_")); });
async function lay(model: ModelState, spec: FoundationSpec): Promise<{ model: ModelState; laid: LaidFoundation }> {
  let laid: LaidFoundation | undefined;
  const after = await run(model, (ctx) => { laid = structural.layFoundation(ctx, spec); });
  return { model: after, laid: laid! };
}
async function plan(model: ModelState, spec: FoundationSpec): Promise<FoundationInfo> {
  let info: FoundationInfo | undefined;
  await run(model, (ctx) => { info = structural.foundationPlan(ctx, spec); });
  return info!;
}
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const deep = { width: inch(16), thickness: inch(8), top: inch(-36) };
const strip = { width: inch(16), thickness: inch(8), top: inch(-24) };
const stem = { thickness: inch(8) };

/** A south wall, a wall leaving it at 45 degrees, a quarter-circle wall carrying on from it, and one whose footing is 12 in higher. */
async function shapes() {
  const h = { level: "", south: "", angled: "", bay: "bay", high: "", a: "", b: "" };
  let model = await run(empty(), (ctx) => {
    h.level = building.level(ctx, { name: "L1", elevation: ft(0) });
    const wall = (a: [number, number], b: [number, number], id?: string) => building.wall(ctx, { ...(id ? { id } : {}), level: h.level, from: at(...a), to: at(...b), thickness: inch(5.5), height: ft(9) });
    h.south = wall([0, 0], [20, 0]);
    h.angled = wall([20, 0], [30, 10]);
    h.bay = wall([-10, 10], [-9, 10]);
    h.high = wall([10, 0], [10, 16]);
    const post = (x: number) => building.column(ctx, { level: h.level, at: at(x, -10), width: inch(5.5), depth: inch(5.5), height: ft(9), material: "wood" });
    h.a = post(4); h.b = post(9);
  });
  // From the south wall's west end, turning right into a quarter circle of 10 ft radius.
  model = apply(model, [{ type: "set_element_placement", elementId: h.bay, placement: { kind: "path", levelId: h.level, start: { x: 0, y: 0 }, segments: [{ kind: "arc", to: { x: -10 * FT, y: 10 * FT }, bulge: -Math.tan(Math.PI / 8) }], offsetMm: 0, lateral: "center" } } as Command]);
  const spec: FoundationSpec = {
    level: h.level,
    walls: [{ wall: h.south, strip: deep, stem }, { wall: h.angled, strip: deep, stem }, { wall: h.bay, strip: deep, stem }, { wall: h.high, strip: { ...strip, leg: inch(8) }, stem }],
    combined: [{ columns: [{ column: h.a, pedestal: { width: inch(12) } }, { column: h.b, pedestal: { width: inch(12) } }], pad: { width: ft(8), depth: ft(4), thickness: inch(14), top: inch(-24), mark: "CF1" } }],
  };
  return { ...h, model, spec };
}

describe("shaped footings in the model", () => {
  it("lays angled, curved, stepped and combined footings with the plan's concrete, and every stem stands on its strip", async () => {
    const h = await shapes();
    const { model, laid } = await lay(h.model, h.spec);
    const feet = [...Object.values(laid.made.strips), ...Object.values(laid.made.pads), ...laid.made.legs];
    const measured = feet.reduce((n, id) => n + (footingVolumeMm3(model.elements, model.elements[id]!, statedFootingThicknessMm(model.elements, model.elements[id]!)) ?? NaN), 0);
    expect(measured / (laid.concreteMm3.strips + laid.concreteMm3.pads + laid.concreteMm3.legs)).toBeCloseTo(1, 5);
    expect(laid.legs.map((l) => l.kind)).toContain("leg");
    const curved = laid.made.curvedStems[h.bay]!, piece = (id: string) => { const e = model.elements[id]!; return e.kind === "wall" ? Math.hypot(e.end.x - e.start.x, e.end.y - e.start.y) : NaN; };
    // A 10 ft quarter circle is 15.71 ft long: the straight pieces that stand in for it add up to it within a quarter percent.
    expect(curved.reduce((n, id) => n + piece(id), 0) / FT / (5 * Math.PI)).toBeCloseTo(1, 2);
    for (const id of [...Object.values(laid.made.stems), ...curved]) expect(wallSupportStatus(model.elements, model.elements[id]!, "imperial")).toMatchObject({ state: "ok" });
    expect(rules(model)).toEqual([]);
  });

  it("says so when any of them moves", async () => {
    const h = await shapes();
    const { model, laid } = await lay(h.model, h.spec);
    const place = (id: string, placement: object) => apply(model, [{ type: "set_element_placement", elementId: id, placement } as Command]);
    const post = place(h.b, { kind: "point", levelId: h.level, position: { x: 30 * FT, y: -10 * FT } });
    expect(foundationMoved(post, post.elements[laid.made.pads[h.a]!]!)).toMatchObject({ hostId: h.b });
    const bay = place(h.bay, { kind: "path", levelId: h.level, start: { x: 0, y: 0 }, segments: [{ kind: "arc", to: { x: -10 * FT, y: 10 * FT }, bulge: -0.2 }], offsetMm: 0, lateral: "center" });
    expect(foundationMoved(bay, bay.elements[laid.made.strips[h.bay]!]!)).toMatchObject({ hostId: h.bay });
  });

  it("requires the type catalogue before replacing a typed strip and reuses its prior size on replay", async () => {
    const h = await shapes();
    const spec = (width: number): FoundationSpec => ({
      level: h.spec.level, replace: true,
      walls: [{ wall: h.spec.walls![0]!.wall, strip: { ...deep, width: inch(width) }, stem }],
    });
    const wide = await lay(h.model, spec(20));
    const id = Object.values(wide.laid.made.strips)[0]!;
    const first = wide.model.elements[id];
    if (first?.kind !== "component" || !first.typeId) throw new Error("Expected a typed strip");
    const narrow = await lay(wide.model, spec(16));
    const relayout = (catalogue: boolean) => defineScript({
      kind: "layout", parameters: {},
      reads: { levels: true, kinds: ["component", "wall", ...(catalogue ? ["element_type"] : [])] },
      run(ctx) { structural.layFoundation(ctx, spec(20)); ctx.report("laid", true); },
    });
    await expect(runOn(narrow.model, relayout(false))).rejects.toThrow(/element_type/);
    const restored = await runOn(narrow.model, relayout(true));
    expect(restored.elements[id]).toMatchObject({ typeId: first.typeId });
    const typeIds = (m: ModelState) => Object.values(m.elements).filter((e) => e.kind === "element_type").map((e) => e.id).sort();
    expect(typeIds(restored)).toEqual(typeIds(narrow.model));
  });

  it("retains the designed strip type and reports a width override after relayout", async () => {
    const h = await shapes();
    const first = await lay(h.model, h.spec);
    const id = Object.values(first.laid.made.strips)[0]!;
    const strip = first.model.elements[id];
    if (strip?.kind !== "component" || !strip.typeId) throw new Error("Expected a typed strip");
    const bars = "2 #5 continuous";
    const designed = apply(first.model, [{ type: "set_element_values", elementIds: [strip.typeId], values: { [FND_KEYS.bottomReinf]: bars } }]);
    const wider = await lay(designed, { ...h.spec, replace: true, walls: h.spec.walls!.map((w) => ({ ...w, strip: { ...w.strip, width: inch(20) } })) });
    const elements = wider.model.elements;
    expect(elements[id]).toMatchObject({ typeId: strip.typeId });
    expect(elements[strip.typeId]).toMatchObject({ values: { [FND_KEYS.bottomReinf]: bars } });
    expect(foundationDifferences(elements, elements[id]!)).toContainEqual(expect.objectContaining({ what: "width" }));
  });

  it("takes a new layout on the same footings, and leaves none behind", async () => {
    const h = await shapes();
    const first = await lay(h.model, h.spec);
    await expect(lay(first.model, h.spec)).rejects.toThrow(/already a footing/);
    const wider = { ...h.spec, replace: true, walls: h.spec.walls!.map((w) => ({ ...w, strip: { ...w.strip, width: inch(20) } })) };
    const second = await lay(first.model, wider);
    expect(second.laid.made.strips).toEqual(first.laid.made.strips);
    expect(second.laid.made.pads).toEqual(first.laid.made.pads);
    expect(second.laid.made.stems).toEqual(first.laid.made.stems);
    // A step leg and infill are regenerated. No extra physical element
    // should survive. A new size can add a reusable catalogue record.
    const physical = (model: ModelState) => Object.values(model.elements).filter((el) => el.kind !== "element_type");
    expect(physical(second.model)).toHaveLength(physical(first.model).length);
    for (const id of first.laid.made.legs) expect(second.model.elements[id]).toBeUndefined();
    const types = (model: ModelState) => Object.values(model.elements).filter((el) => el.kind === "element_type").map((el) => el.id).sort();
    const third = await lay(second.model, wider);
    expect(types(third.model)).toEqual(types(second.model));
    expect(physical(third.model)).toHaveLength(physical(second.model).length);
    for (const id of Object.values(second.laid.made.strips)) {
      const instance = second.model.elements[id];
      if (instance?.kind !== "component" || !instance.typeId) throw new Error("Expected a typed footing");
      const type = second.model.elements[instance.typeId];
      if (type?.kind !== "element_type") throw new Error("Expected a foundation type");
      expect(type.values?.[FND_KEYS.widthMm]).toBeCloseTo(508, 2);
      expect(foundationDifferences(second.model.elements, instance)).toEqual([]);
      expect(instance.typeId).not.toEqual((first.model.elements[id] as typeof instance).typeId);
    }
    const ids = [...Object.values(second.laid.made.strips), ...second.laid.made.legs, ...Object.values(second.laid.made.pads)];
    const measured = ids.reduce((n, id) => n + (footingVolumeMm3(second.model.elements, second.model.elements[id]!, statedFootingThicknessMm(second.model.elements, second.model.elements[id]!)) ?? NaN), 0);
    expect(measured / (second.laid.concreteMm3.strips + second.laid.concreteMm3.pads + second.laid.concreteMm3.legs)).toBeCloseTo(1, 5);
    expect(rules(second.model)).toEqual([]);
  });
});

describe("loads from a gravity transfer", () => {
  /** The two-story example house, its own footings taken away. */
  async function house() {
    const built = await runOn(empty(), gravityHouse);
    const feet = Object.values(built.elements).filter((e) => e.kind === "component" && e.category === "footing").map((e) => e.id);
    const model = apply(built, [{ type: "delete_elements", ids: feet, policy: "cascade" } as Command]);
    const set = gravityTransferSets(model.elements)[0]!;
    const read = gravityTransferOf(model.elements, set)!;
    const levelIdOf = (id: string) => levelOf(model.elements, model.elements[id]!)!;
    const low = read.result.walls.filter((w) => levelIdOf(w.id).elevationMm === 0 && w.leaving.length > 0);
    return { model, set, read, low };
  }
  const soil = { allowableBearingPsf: 2000, soilSource: "Synthetic soil", loadSource: "Synthetic", strip: { transverse: { size: "#4", spacingIn: 12 }, longitudinal: { size: "#4", count: 2 } } };

  it("brings each wall what the framing puts on it, and none is lost between line and point loads", async () => {
    const { model, set, low } = await house();
    const heavy = [...low].sort((a, b) => forceSum(b.received) - forceSum(a.received))[0]!;
    const level = levelOf(model.elements, model.elements[heavy.id]!)!.id;
    const spec: FoundationSpec = { level, walls: [{ wall: heavy.id, strip: { ...strip, width: inch(20) }, stem }], design: { ...soil, transfer: set.id, loading: { edition: "2016", source: "Synthetic" }, loads: { [heavy.id]: { dead: 200 } } } };
    const info = await plan(model, spec), got = info.demands[0]!;
    const wall = model.elements[heavy.id] as { start: { x: number; y: number }; end: { x: number; y: number } };
    const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) / FT;
    const total = (v: { dead: number; live: number; roofLive: number; snow: number }) => v.dead + v.live + v.roofLive + v.snow;
    const carried = total(got.line) * length + got.points.reduce((n, p) => n + total(p), 0);
    // The line load is the heaviest 4 ft, so the footing takes no less than the wall does, and not much more.
    expect(carried).toBeGreaterThanOrEqual((forceSum(heavy.received) / 4.4482216) * 0.999);
    expect(carried).toBeLessThan((forceSum(heavy.received) / 4.4482216) * 1.35);
    expect(got.from.length).toBeGreaterThan(5);
    // Point loads need the soil's spring: without it the check says what is missing.
    if (got.points.length) expect(info.checks[0]!.why).toMatch(/subgrade reaction/);
    else expect(info.checks[0]!.status).not.toBe("not_checked");
  });

  it("takes a post's or a jamb's load as a point load, from the wall that has one", async () => {
    const { model, set, low } = await house();
    const all: FoundationSpec = { level: levelOf(model.elements, model.elements[low[0]!.id]!)!.id, walls: low.map((w) => ({ wall: w.id, strip: { ...strip, width: inch(20) }, stem })), design: { ...soil, transfer: set.id, loading: { edition: "2016", source: "Synthetic" }, subgrade: { pci: 100, source: "Synthetic" }, loads: Object.fromEntries(low.map((w) => [w.id, { dead: 200 }])) } };
    const info = await plan(model, all), withPoints = info.demands.filter((d) => d.points.length);
    expect(withPoints.length).toBeGreaterThan(0);
    for (const d of withPoints) {
      for (const p of d.points) expect(p.from.length).toBeGreaterThan(0);
      expect(info.checks.find((c) => c.hostId === d.hostId)!.items.map((i) => i.key)).toEqual(expect.arrayContaining(["bearing", "c:along_bottom", "c:along_top"]));
    }
    // Without the soil's spring the check says what is missing instead of spreading the load by a rule of thumb.
    const { subgrade: _, ...stiff } = all.design!;
    const blind = (await plan(model, { ...all, design: stiff })).checks.find((c) => c.hostId === withPoints[0]!.hostId)!;
    expect(blind.status).not.toBe("ok");
    expect(blind.items.find((i) => i.key === "points")).toMatchObject({ status: "not_checked", words: expect.stringContaining("subgrade reaction") });
  });

  it("won't take a wall's own weight as nothing, or combine snow with no edition", async () => {
    const { model, set, low } = await house();
    const id = low[0]!.id, level = levelOf(model.elements, model.elements[id]!)!.id, walls = [{ wall: id, strip, stem }];
    expect((await plan(model, { level, walls, design: { ...soil, transfer: set.id } })).checks[0]).toMatchObject({ status: "not_checked", why: expect.stringContaining("own weight") });
    expect((await plan(model, { level, walls, design: { ...soil, loads: { [id]: { dead: 500, snow: 300 } } } })).checks[0]).toMatchObject({ status: "not_checked", why: expect.stringContaining("ASCE 7 edition") });
  });

  it("keeps the check with the footing, says when it is out of date, and gives a guest none of it", async () => {
    const { model, set, low } = await house();
    const id = low[0]!.id, level = levelOf(model.elements, model.elements[id]!)!.id;
    const { model: built, laid } = await lay(model, { level, walls: [{ wall: id, strip, stem }], design: { ...soil, transfer: set.id, loading: { edition: "2016", source: "Synthetic" }, loads: { [id]: { dead: 200 } } } });
    const foot = laid.made.strips[id]!;
    expect(foundationCheckStale(built, built.elements[foot]!)).toBeNull();
    const thicker = apply(built, [{ type: "set_element_values", elementIds: [foot], values: { "struct.footing_thickness_mm": 300 } } as Command]);
    expect(foundationCheckStale(thicker, thicker.elements[foot]!)).toMatch(/changed since/);
    expect(rules(thicker).map((f) => f.rule)).toContain("struct.foundation_check_stale");
    const gone = apply(built, [{ type: "delete_elements", ids: [set.id], policy: "cascade" } as Command]);
    expect(foundationCheckStale(gone, gone.elements[foot]!)).toMatch(/gravity transfer/);
    expect(JSON.stringify(playCopy(built).model)).not.toMatch(/foundation_check|foundation_soil|foundation_governs/);
  });
});
