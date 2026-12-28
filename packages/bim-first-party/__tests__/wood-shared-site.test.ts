/**
 * @jest-environment node
 *
 * Wood framing in the shared-site clash check: the members a framing set
 * works out take part one by one, moved by the two models' saved origins and
 * true north. So do round runs, fittings, I-joists, saved parts and trusses.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { compareSharedSiteClashes } from "@permitzip/bim-lint";
import { cutBoxesOf, woodTrussLayout, woodTrussPartType } from "@permitzip/bim-pack-structural";
import { building, defineScript, routes, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const { ft, in: inch, mm } = units;
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:shared" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
const site = (modelId: string, e: number, n: number, angleDeg: number): ModelState => apply({ modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: e, northSouth: n, elevation: 10_000 } },
  ...(angleDeg ? [{ type: "set_true_north", angleDeg } as const] : []),
  { type: "set_site_crs", crsCode: "LOCAL:1", horizontalDatum: "Local grid", verticalDatum: "Local height", linearUnit: "m" },
]);
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

it("compares a floor's own joists with another model's duct, through both site frames", async () => {
  const ids: Record<string, string> = {};
  const wood = await run(site("structure", 500_000_000, 1_000_000_000, 0), (ctx) => {
    const l1 = building.level(ctx, { name: "L1", elevation: ft(0) }), l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const floor = (y: number, spec: Partial<Parameters<typeof structural.frameFloor>[1]>) => {
      const supports = [y, y + 12].map((v) => building.wall(ctx, { level: l1, from: at(0, v), to: at(16, v), thickness: inch(5.5), height: inch(98) }));
      const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, y), at(16, y), at(16, y + 12), at(0, y + 12)] });
      return structural.frameFloor(ctx, { floor: deck, spacing: inch(16), direction: 90, supports, ...spec });
    };
    ids.floor = floor(0, { joistSize: "2x10" });
    ids.ijoist = floor(20, { joistProduct: { kind: "i_joist", label: "SAMPLE I-JOIST", manufacturer: "Example Wood Co.", series: "SAMPLE", width: inch(2.5), depth: inch(9.5) } });
  });
  // Two joists side by side, at mid-length: the clear bay between them is 16 - 1.5 = 14.5 in.
  const joists = cutBoxesOf(wood.elements, wood.elements[ids.floor!]!).boxes.filter((b) => b.role === "joist").map((b) => Math.min(b.corner.x, b.corner.x + b.t.x * b.thickness)).sort((a, b) => a - b);
  const left = joists[3]!, bay = left + (1.5 + 14.5 / 2) * 25.4;
  expect(joists[4]! - left).toBeCloseTo(16 * 25.4, 3);
  // The other model is turned 90 degrees and 1000 east, 500 north: its (x, y) stands at (1000 - y, 500 + x) here.
  const there = (x: number, y: number) => ({ x: mm(y - 500), y: mm(1000 - x) });
  const mech = await run(site("mechanical", 500_001_000, 1_000_000_500, 90), (ctx) => {
    const level = building.level(ctx, { name: "M1", elevation: ft(0) });
    const duct = (name: string, a: ReturnType<typeof there>, b: ReturnType<typeof there>, size = routes.rect(inch(4), inch(4))) => routes.along(ctx, { level, domain: "duct", size, insulation: null, system: { id: `s-${name}`, kind: "supply_air", name }, height: inch(102.625), points: [a, b] }).segment(1);
    ids.inBay = duct("In bay", there(bay, 1000), there(bay, 2500));
    ids.across = duct("Across", there(left - 300, 1800), there(left + 700, 1800));
    ids.round = duct("Round", there(left - 300, 2600), there(left + 700, 2600), routes.round(inch(4)));
    ids.far = duct("Under I", there(bay, 6500), there(bay, 8000));
  });
  const got = compareSharedSiteClashes(wood, mech, [ids.floor!, ids.ijoist!], [ids.inBay!, ids.across!, ids.round!, ids.far!, "gone"], 200);
  expect(got).toMatchObject({ first: { modelId: "structure", revision: wood.revision }, second: { modelId: "mechanical", revision: mech.revision }, frame: { rotationDeg: 90, secondOriginMm: { x: 1000, y: 500, z: 0 } } });
  expect(Object.fromEntries([...got.first.coverage, ...got.second.coverage].map((c) => [c.id, c.precision]))).toEqual({
    [ids.floor!]: "native_solids", [ids.ijoist!]: "approximate_solids", [ids.inBay!]: "native_solids", [ids.across!]: "native_solids", [ids.round!]: "native_solids", [ids.far!]: "native_solids", gone: "unavailable",
  });
  const of = (a: string, b: string) => got.candidates.find((c) => c.firstId === ids[a] && c.secondId === ids[b]);
  // (14.5 - 4) / 2 = 5.25 in clear on each side.
  const gap = of("floor", "inBay");
  expect(gap).toMatchObject({ relation: "gap" });
  expect((gap as { gapMm: number }).gapMm).toBeCloseTo(5.25 * 25.4, 1);
  expect(of("floor", "across")).toMatchObject({ relation: "overlap" });
  // Round, so by its own outside: 4 in across, through the joists.
  expect(of("floor", "round")).toMatchObject({ relation: "overlap" });
  // No flange or web is stated for the I-joists: a solid block round each stands for it, and both the side and the pair say so.
  expect(got.first.coverage.find((c) => c.id === ids.ijoist)).toMatchObject({ approximation: expect.stringMatching(/block|flange/) });
  expect(got.pairs.approximate).toBeGreaterThan(0);
  expect(of("ijoist", "far")).toMatchObject({ relation: "gap", approximate: true });

  // With its flange and web stated it is an I: a duct beside the web is clear of it, by the flange's overhang less than by the web.
  const stated = await run(wood, (ctx) => { structural.holeRules(ctx, ids.ijoist!, [{ members: ["SAMPLE I-JOIST"], shape: "round", max: inch(6), fromSupport: inch(12), spacing: inch(8), flange: inch(1.5), web: inch(0.375), source: "SAMPLE hole chart", revision: "A" }]); });
  const own = cutBoxesOf(wood.elements, wood.elements[ids.ijoist!]!).boxes.filter((b) => b.role === "joist").map((b) => Math.min(b.corner.x, b.corner.x + b.t.x * b.thickness)).sort((a, b) => a - b)[3]!;
  let tucked = "";
  // 1 in pipe in the 1.06 in between the web and the flange's edge, at the joist's mid-height.
  const beside = await run(mech, (ctx) => { const x = own + (2.5 + 0.375) / 2 * 25.4 + 14, level = Object.values(mech.elements).find((e) => e.kind === "level")!.id; tucked = routes.along(ctx, { level, domain: "conduit", size: routes.conduit(inch(0.5), "emt"), system: { id: "s-t", kind: "power", name: "T" }, height: inch(102.75), points: [there(x, 6600), there(x, 8000)] }).segment(1); });
  const against = (m: ModelState) => compareSharedSiteClashes(m, beside, [ids.ijoist!], [tucked], 200);
  expect(against(wood).candidates[0]).toMatchObject({ relation: "overlap", approximate: true });
  const exact = against(stated);
  expect(exact.first.coverage[0]).toMatchObject({ precision: "native_solids" });
  expect(exact.candidates[0]).toMatchObject({ relation: "gap" });
  expect(exact.candidates[0]).not.toHaveProperty("approximate");

  // Saved as parts, the set is measured through its parts, which it names, so asking for the set or for a part says the same.
  const saved = await run(wood, (ctx) => { structural.saveFloorFraming(ctx, ids.floor!); });
  const through = compareSharedSiteClashes(saved, mech, [ids.floor!], [ids.across!], 200), savedParts = through.first.coverage[0]?.savedParts ?? [];
  expect(through).toMatchObject({ first: { coverage: [{ precision: "native_solids" }] }, candidates: [{ relation: "overlap" }], pairs: { unavailable: 0 } });
  expect(savedParts.length).toBeGreaterThan(5);
  expect(savedParts.every((id) => saved.elements[id]?.kind === "part")).toBe(true);
}, 90_000);

it("measures a bend and a truss by their own solids", async () => {
  const IN = 25.4, ids: Record<string, string> = {};
  const layout = woodTrussLayout({ configuration: "king_post", spanMm: 192 * IN, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 0, overhangRightMm: 0, bottomChordDepthMm: 5.5 * IN });
  if ("problem" in layout) throw new Error(layout.problem);
  const made = woodTrussPartType({
    schema: 1, mark: "T9", configuration: "king_post", plies: 1, plyThicknessMm: 1.5 * IN, spanMm: 192 * IN, pitch: "6/12", slope: 0.5, heelMm: 9 * IN, points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, size: "2x6", depthMm: 5.5 * IN })), webs: layout.webs.map((w) => ({ ...w, size: "2x4", depthMm: 3.5 * IN })), plates: [],
    bearings: [{ id: "B1", fromMm: 0, widthMm: 3.5 * IN, elevationMm: 0 }], supplier: { name: "Example Truss Co.", drawing: "T9", revision: "B" },
  });
  if (!made.ok) throw new Error(made.problems.join(" "));
  let level = "";
  const wood = apply(await run(site("structure", 0, 0, 0), (ctx) => { level = building.level(ctx, { name: "L1", elevation: ft(0) }); }), [
    { type: "save_part_types", label: "t", types: [{ typeId: "t-t9", definition: made.definition }] } as Command,
    { type: "place_part", partId: "t9", typeId: "t-t9", levelId: level, position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm: 108 * IN } as Command,
    { type: "set_element_class", elementIds: ["t9"], classId: "struct.wood_truss" } as unknown as Command,
  ]);
  const mech = await run(site("mechanical", 0, 0, 0), (ctx) => {
    const l = building.level(ctx, { name: "M1", elevation: ft(0) });
    const pipe = (name: string, x: number, up: number) => routes.along(ctx, { level: l, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: `s-${name}`, kind: "domestic_cold_water", name }, height: inch(up), points: [at(x, -3), at(x, 3)] }).segment(1);
    // Through the open web a third of the way along, up from the chord; and through the post at the middle.
    ids.web = pipe("web", 5, 116); ids.post = pipe("post", 8, 125);
    const bent = routes.along(ctx, { level: l, domain: "duct", size: routes.round(inch(4)), insulation: null, system: { id: "s-b", kind: "supply_air", name: "B" }, height: inch(125), points: [at(8, 3), at(8, 0), at(12, 0)] });
    ids.bent = bent.segment(1);
  });
  const bend = Object.values(mech.elements).find((e) => e.kind === "run_fitting" && e.systemId === "s-b")!.id as string;
  const got = compareSharedSiteClashes(wood, mech, ["t9"], [ids.web!, ids.post!, bend], 50);
  const of = (id: string) => got.candidates.find((c) => c.secondId === id)?.relation ?? "clear";
  expect([of(ids.web!), of(ids.post!), of(bend)]).toEqual([expect.stringMatching(/clear|gap/), "overlap", "overlap"]);
  expect(got.pairs).toMatchObject({ unavailable: 0 });
  for (const c of [...got.first.coverage, ...got.second.coverage]) expect(["native_solids", "approximate_solids"]).toContain(c.precision);
}, 60_000);
