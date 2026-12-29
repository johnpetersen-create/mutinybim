// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What a steel wall needs around its members, worked out from the wall as it
 * is modeled. An open item closes only when the checks behind it were really
 * made, and any change to the wall, its openings or its loads is seen.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type SteelWallInfo, type SteelWallSpec } from "@permitzip/bim-script";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations"];
const { ft, in: inch } = units;
const IN = 25.4;
const S = "Synthetic";
const empty = (): ModelState => ({ modelId: "cfs-systems", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
type Systems = NonNullable<SteelWallSpec["systems"]>;
type Panel = NonNullable<Systems["panels"]>[number];

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:cfs-systems" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
const chord = { count: 1 as const, gravityLb: 800, leastGravityLb: 300, lyIn: 48, ltIn: 48, bracingSource: S, end: { kind: "connector" as const, source: S } };
const holds = { holdDown: { availableLb: 4000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 3000, source: S }, drift: { amplify: 1, limitIn: 0.54, source: S } };
const sheathed = (more: object = {}): Panel => ({
  kind: "sheathed", name: "B", fromMm: 239.1875 * IN, toMm: 336 * IN, shearLb: 1000, combination: S, loadSource: S, basis: "other", chord, ...holds, collector: { share: 0.6, availableLb: 1500, source: S },
  sheathing: { material: "wood", nominalPlf: 900, table: { document: S, table: S, row: S, maxAspect: 2, minMils: 33 }, blocked: true, edgeScrewIn: 6, stiffness: { thicknessIn: 0.4375, panel: "osb", gKsi: 200, source: S }, detail: S }, ...more,
} as Panel);
const full: Systems = {
  landing: { spacingMm: 16 * IN, firstMm: 5 * IN, loadLb: 120, source: S },
  openings: { bracedIn: "held", bracingSource: S, end: { availableLb: 400, source: S } },
  header: { assembly: "box", detail: S, topTrackFlanges: "down_over_header", ends: { availableLb: 1600, source: S } },
  uplift: { combination: S, source: S, studLb: 150, headerPlf: 60, offAnchorIn: 4, screws: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, count: 2, edgeIn: 0.6, source: S }, opening: { headerTieLb: 500, holdDownLb: 900, kingNetAreaIn2: 0.3, source: S } },
  anchors: { spacingMm: 32 * IN, shearLb: 900, tensionLb: 1200, bearingLb: 4000, source: S },
  panels: [sheathed()],
};
const spec = (wallId: string, systems?: Systems, design: object = {}, layout: object = {}): SteelWallSpec => ({
  wallId, ...(systems ? { systems } : {}),
  layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1, punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 48 * IN }, ...layout },
  design: {
    method: "ASD", combination: S, loadSource: S, fyKsi: 50, fuKsi: 65, trackFuKsi: 65, trackFyKsi: 50, materialSource: S, studAxialLb: 600, transversePsf: 18, servicePsf: 12, spanOver: 240, headerPlf: { "*": 450 }, headerServicePlf: { "*": 360 },
    seat: { gapIn: 0.125, source: S }, bracing: { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["*"], source: S }, separately: { connections: S }, ...design,
  },
});
let base: { model: ModelState; wall: string; window: string };
beforeAll(async () => {
  let [wall, window] = ["", ""];
  const model = await run(empty(), (ctx) => {
    for (const [key, instrument, edition] of [["aisi_s100", "AISI S100", "2016"], ["aisi_s240", "AISI S240", "2015"]] as const) ctx.edit({
      type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: instrument, value: `${instrument}-${edition}`,
      inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
    });
    const level = building.level(ctx, { name: "L1", elevation: ft(0) });
    wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: inch(336), y: ft(0) }, thickness: inch(6.125), height: inch(109) });
    window = building.wallOpening(ctx, { wall, along: inch(168), sill: inch(36), width: inch(48), height: inch(44), mark: "N1" });
  });
  base = { model, wall, window };
});
async function frame(systems?: Systems, design: object = {}, model = base.model, layout: object = {}): Promise<{ model: ModelState; info: SteelWallInfo; set: string }> {
  let set = "";
  const next = await run(model, (ctx) => { set = structural.steelWall(ctx, spec(base.wall, systems, design, layout)); });
  return { model: next, info: await read(next, set), set };
}
async function read(model: ModelState, set: string): Promise<SteelWallInfo> {
  let out: SteelWallInfo | null = null;
  await run(model, (ctx) => { out = structural.steelWallOf(ctx, set); ctx.report("read", true); });
  if (!out) throw new Error("not read");
  return out;
}
const items = (i: SteelWallInfo) => Object.fromEntries(i.separate.map((x) => [x.item, x.status]));
const row = (i: SteelWallInfo, target: string) => { const r = i.design.find((d) => d.target.startsWith(target)); if (!r) throw new Error(`no row ${target} in ${i.design.map((d) => d.target).join("; ")}`); return r; };

it("closes every item it works out, and only those", async () => {
  const { info } = await frame(full);
  expect(items(info)).toEqual({ connections: "stated", anchorage: "worked_out", top_track: "worked_out", opening_track: "worked_out", header_ends: "worked_out", uplift: "worked_out", lateral: "worked_out" });
  expect(info.unresolved).toEqual([]);
  expect(info.engineering).toBe("complete");
  expect(new Set(items((await frame()).info) && Object.values(items((await frame()).info)))).toEqual(new Set(["stated", "open"]));
});

it("leaves an item open when any check behind it is not made or fails", async () => {
  const { openings: _o, ...noEnds } = full;
  const cases: [string, Systems][] = [
    ["opening_track", noEnds],
    ["anchorage", { ...full, anchors: undefined }],
    ["uplift", { ...full, uplift: { ...full.uplift!, opening: undefined } }],
    ["uplift", { ...full, uplift: { ...full.uplift!, opening: { headerTieLb: 500, holdDownLb: 900, source: S } } }],
    ["lateral", { ...full, panels: [sheathed({ holdDown: undefined })] }],
  ];
  for (const [item, systems] of cases) {
    const { info } = await frame(JSON.parse(JSON.stringify(systems)) as Systems);
    expect([item, items(info)[item]]).toEqual([item, "open"]);
    expect(info.engineering).not.toBe("complete");
  }
  const over = (await frame({ ...full, uplift: { ...full.uplift!, studLb: 1500 } })).info;
  expect(over.engineering).toBe("over");
  expect(over.unresolved.join(" ")).toMatch(/Uplift through the studs/);
});

it("bends the top track under joists between studs, by hand, and not under joists in line", async () => {
  const [between, inLine] = [(await frame(full)).info, (await frame({ ...full, landing: { ...full.landing!, firstMm: 0.8125 * IN } })).info];
  const bends = (i: SteelWallInfo) => row(i, "Top track").checks.find((c) => c.key === "under_load")?.demand ?? 0;
  expect(bends(between)).toBeGreaterThan(0);
  expect(bends(between)).toBeGreaterThan(bends(inLine));
  // One 120 lb joist on one 16 in span can do no more than P L / 4.
  expect(bends(between)).toBeLessThanOrEqual((120 * 16) / 4 / 12 + 1e-6);
});

it("takes a panel's height, ends and studs from the wall, and refuses one that isn't there", async () => {
  const why = async (more: object, design: object = {}, layout: object = {}) => row((await frame({ ...full, panels: [sheathed(more)] }, design, base.model, layout)).info, "Sheathed panel").why;
  expect(await why({ fromMm: 100 * IN })).toMatch(/N1 is inside it/);
  expect(await why({ fromMm: 245 * IN })).toMatch(/full-height/);
  expect(await why({ toMm: 400 * IN })).toMatch(/not in the wall/);
  expect(await why({ chord: { ...chord, count: 2 } })).toMatch(/not 2/);
  expect(await why({}, {}, { bearing: "non_bearing", slipGapMm: 12 })).toMatch(/slips/);
  const { info } = await frame(full);
  const uplift = row(info, "Sheathed panel").checks.find((c) => c.key === "hold_down")!.demand!;
  // 1,000 lb at 109 in over 96.8125 in, less the 300 lb that always stands on the chord.
  expect(uplift).toBeCloseTo((1000 * 109) / 96.8125 - 300, 3);
  expect(info.panels).toEqual([expect.objectContaining({ name: "B", status: "ok", type: "I" })]);
});

it("reads a Type II panel's lengths from the openings", async () => {
  const two = (await frame({ ...full, panels: [sheathed({ type: "II", fromMm: 0, anchorageUplift: { availablePlf: 500, source: S } })] })).info;
  const r = row(two, "Sheathed, with openings");
  // Two 12 ft lengths, opening 44 in tall in 109 in.
  const rr = 1 / (1 + ((44 / 109) * (48 / 336)) / (288 / 336));
  const ca = Math.min(1, rr / (3 - 2 * rr) / (288 / 336));
  expect(r.checks.find((c) => c.key === "wall_shear")!.capacity).toBeCloseTo((ca * 900 * 24) / 2, 3);
  expect(items(two).lateral).toBe("open");
});

it("goes stale when the wall, an opening, a stud, a panel or a load changes, and keeps its systems through an acceptance", async () => {
  const one = await frame(full);
  const accepted = await run(one.model, (ctx) => structural.acceptSteelWall(ctx, one.set));
  const now = await read(accepted, one.set);
  expect([now.choice, now.panels.length, items(now).uplift]).toEqual(["current", 1, "worked_out"]);
  const respec = (systems: Systems, design: object = {}, layout: object = {}) => run(accepted, (ctx) => { structural.steelWall(ctx, { ...spec(base.wall, systems, design, layout), id: one.set }); });
  const edit = (cmd: object) => withUpgradePolicy(() => true, () => { const r = executeCommand(accepted, cmd as never); if (!r.ok) throw new Error(r.error.message); return Promise.resolve(r.model); });
  const changes: [string, Promise<ModelState>][] = [
    ["panel shear", respec({ ...full, panels: [sheathed({ shearLb: 1001 })] })], ["edge screws", respec({ ...full, panels: [sheathed({ sheathing: { ...(sheathed() as Extract<Panel, { kind: "sheathed" }>).sheathing, edgeScrewIn: 4 } })] })],
    ["uplift", respec({ ...full, uplift: { ...full.uplift!, studLb: 151 } })], ["stud", respec(full, {}, { stud: "600S162-68", track: "600T125-68" })], ["wind", respec(full, { transversePsf: 19 })],
    ["opening gone", edit({ type: "delete_elements", ids: [base.window], policy: "disconnect" })],
  ];
  for (const [what, model] of changes) expect([what, (await read(await model, one.set)).choice]).toEqual([what, "stale"]);
  expect((await read(await respec(full), one.set)).choice).toBe("current");
});

it("refuses an acceptance with a panel's hold-down unstated", async () => {
  const one = await frame({ ...full, panels: [sheathed({ holdDown: undefined })] });
  await expect(run(one.model, (ctx) => structural.acceptSteelWall(ctx, one.set))).rejects.toThrow(/hold-down/i);
});

it("checks a seismic panel only under a recorded AISI S400-15", async () => {
  const quake = { ...full, panels: [sheathed({ basis: "seismic" })] };
  const lrfd = { method: "LRFD" };
  const record = (model: ModelState, edition: string) => run(model, (ctx) => ctx.edit({
    type: "record_determination", determinationId: "det-s400", subject: { kind: "model" }, key: "code_of_record.structural.aisi_s400", title: "AISI S400", value: `AISI S400-${edition}`,
    inputs: [{ key: "instrument", value: "AISI S400" }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
  }));
  const bare = await frame(quake, lrfd);
  expect(row(bare.info, "Sheathed panel")).toMatchObject({ status: "not_checked", checks: [], why: expect.stringMatching(/no AISI S400 Code of Record/) });
  // Only the panel waits for it: the studs are S100's and S240's.
  expect(row(bare.info, "Studs").status).not.toBe("not_checked");
  expect(row(await read(await record(bare.model, "2020"), bare.set), "Sheathed panel").why).toMatch(/S400/);
  const checked = row(await read(await record(bare.model, "2015"), bare.set), "Sheathed panel");
  expect(checked.checks.some((c) => c.clause.startsWith("S400-15"))).toBe(true);
  // A wind panel never asks for it.
  expect(row((await frame(full)).info, "Sheathed panel").status).toBe("ok");
});

it("checks a strap panel's pair of chords in track by how they are put together", async () => {
  // A wall strapped on one face bends its chords, so they push on the track.
  const track = (more: object = {}) => ({ kind: "track", thicknessIn: 0.0566, fuKsi: 65, seat: { gapIn: 0.0625, source: S }, ...more });
  const strapped = (end: object, shearLb = 20) => ({ kind: "strap", name: "A", fromMm: 67.6 * IN, toMm: 142.4 * IN, shearLb, sway: { kind: "included", source: S }, combination: S, loadSource: S, basis: "other", strap: { widthIn: 2, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1, source: S }, strapEnd: { kind: "welded", availableLb: 2500, source: S }, chord: { ...chord, count: 2, gravityLb: 100, leastGravityLb: 0, end }, ...holds }) as Panel;
  // Between two windows, each with two king studs beside it.
  const two = await run(base.model, (ctx) => { building.wallOpening(ctx, { wall: base.wall, along: inch(42), sill: inch(36), width: inch(48), height: inch(44), mark: "N2" }); });
  const later = await run(two, (ctx) => ctx.edit({
    type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
    inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-29T00:00:00Z", edition: "2020", confidence: "high",
  }));
  const of = async (end: object, model = two, design: object = {}) => {
    const { info } = await frame({ ...full, panels: [strapped(end)] }, design, model, { kings: 2 });
    const r = row(info, "Strapped panel");
    return { status: r.status, why: r.why, end: r.checks.find((c) => c.key === "chord_end") };
  };
  // 15.2 x 0.0566^2 x 65 is 3165 lb: over 2.10, and times 0.75. The track's leg is the wall's own, 1-1/4 in.
  for (const [year, model] of [["15", two], ["20", later]] as const) {
    expect(await of(track({ pair: "back_to_back_jamb" }), model)).toMatchObject({ status: "ok", end: { capacity: expect.closeTo(1507, 0), clause: `S240-${year} B3.2.5.1(c)` } });
    expect((await of(track({ pair: "back_to_back_jamb" }), model, { method: "LRFD" })).end?.capacity).toBeCloseTo(2374, -0.5);
    expect(await of(track(), model)).toMatchObject({ status: "not_checked", end: { capacity: null } });
  }
  // Accepted without saying it: that stays accepted and unchecked. Saying it is a new input, so it has to be accepted again.
  const { model: saved, set } = await frame({ ...full, panels: [strapped(track())] }, {}, two, { kings: 2 });
  const accepted = await run(saved, (ctx) => structural.acceptSteelWall(ctx, set, { despite: "Synthetic: some items are open" }));
  const before = await read(accepted, set);
  expect([before.choice, before.engineering]).toEqual(["current", "open"]);
  const said = await run(accepted, (ctx) => { structural.steelWall(ctx, { ...spec(base.wall, { ...full, panels: [strapped(track({ pair: "back_to_back_jamb" }))] }, {}, { kings: 2 }), id: set }); });
  expect((await read(said, set)).choice).toBe("stale");
  // The model knows these are an opening's kings, so a pair said to be away from one is not taken.
  expect(await of(track({ pair: "back_to_back" }))).toMatchObject({ status: "not_checked", end: undefined, why: expect.stringMatching(/king studs.*back_to_back_jamb/) });
  expect((await of(track({ pair: "toe_to_toe" }))).why).toMatch(/opening_web/);
  // 5.55 over 1.90.
  expect((await of(track({ pair: "toe_to_toe", place: "opening_web" }))).end?.capacity).toBeCloseTo((1734.05 * 5.55) / 7.4, 0);
});

it("takes the lower of the two rules for a king stud's end by the wall's own method, and keeps an acceptance", async () => {
  const later = await run(base.model, (ctx) => ctx.edit({
    type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
    inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-29T00:00:00Z", edition: "2020", confidence: "high",
  }));
  const thick = { stud: "600S162-68", track: "600T125-68" };
  // Nominal 1847 lb by S240 over 1.90, and 1707 by S100 G5 times 0.85.
  for (const [year, model] of [["15", base.model], ["20", later]] as const) for (const [method, lb, clause] of [["ASD", 972, new RegExp(`^S240-${year} B3`)], ["LRFD", 1451, /^G5/]] as const) {
    const { info } = await frame(undefined, { method }, model, thick);
    expect(row(info, "Kings").checks.find((c) => c.key === "end")).toMatchObject({ capacity: expect.closeTo(lb, 0), clause: expect.stringMatching(clause) });
  }
  // 120 psf puts 1507 lb on the end: under 1570, and over 1451. The strength isn't one of the wall's inputs, so an acceptance made at 1570 holds, and the wall says it is over.
  const { model, set } = await frame(undefined, { method: "LRFD", transversePsf: 120, bracing: { perStudLb: 2000, anchorLb: 9500, stiffnessLbPerIn: 9000, anchored: ["*"], source: S } }, base.model, thick);
  const accepted = await run(model, (ctx) => structural.acceptSteelWall(ctx, set, { despite: "Synthetic: some items are open" }));
  const now = await read(accepted, set);
  expect([now.choice, now.engineering, row(now, "Kings").status]).toEqual(["current", "over", "over"]);
  expect(row(now, "Kings").checks.filter((c) => c.status === "over").map((c) => c.key)).toEqual(["end"]);
  expect(now.unresolved.join(" ")).toMatch(/Kings at N1: reaction on the web, each end at 1\.04/);
});

it("works every system out under S240-20 with no S400 record, and cites no 2015 clause", async () => {
  const at2020 = await run(base.model, (ctx) => ctx.edit({
    type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
    inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-27T00:00:00Z", edition: "2020", confidence: "high",
  }));
  const said = { ...full, panels: [sheathed({ sway: { kind: "included", source: S } })] };
  const [old, now] = [(await frame(said)).info, (await frame(said, {}, at2020)).info];
  expect(now).toMatchObject({ engineering: "complete", editions: { s240: "2020", s400: null } });
  const clauses = (i: SteelWallInfo) => i.design.flatMap((d) => d.checks.map((c) => `${d.target}: ${c.clause}`));
  expect(clauses(now).filter((c) => /S[24][04]0-15/.test(c))).toEqual([]);
  // Every check that named S240-15 names S240-20, the wind panel's and the header's among them.
  expect(clauses(now)).toEqual(clauses(old).map((c) => c.replaceAll("S240-15", "S240-20")));
  expect(row(now, "Sheathed panel").checks.map((c) => c.clause).join()).toMatch(/S240-20 B5\.2/);
  expect(row(now, "Header").checks.map((c) => c.clause).join()).toMatch(/S240-20 B3\.3/);
  // Nobody has said how the lean gets into the shear: 2020 leaves the panel open and 2015 doesn't.
  expect([row((await frame(full)).info, "Sheathed panel").status, row((await frame(full, {}, at2020)).info, "Sheathed panel").status]).toEqual(["ok", "not_checked"]);
});
