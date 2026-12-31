// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, civil, defineScript, documents, drafting, electrical, games, mechanical, parts, plumbing, rendering, routes, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "length-extra-unit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const { ft, in: inch } = units;
const zero = ft(0);

/** `length` is `never` so each call takes it without a cast: a script built from JSON reaches the kit unchecked. */
type Call = (ctx: ScriptContext, level: string, length: never) => unknown;

/** For a spec that stops at the length under test, before the rest of it matters. */
const partial = (helper: (...args: never[]) => unknown, ...args: readonly unknown[]): unknown => Reflect.apply(helper, undefined, args);

async function run(call: Call, length: unknown) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      const level = building.level(ctx, { name: "Ground", elevation: zero });
      await Reflect.apply(call, undefined, [ctx, level, length]);
    },
  });
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:length-extra-unit" }));
}

it("building.level refuses 10 labeled ft instead of putting the level at 10 m", async () => {
  const level: Call = (ctx, _, elevation) => building.level(ctx, { name: "Level 2", elevation });
  await expect(run(level, { kind: "length", value: 10, unit: "ft" })).rejects.toThrow("has an extra unit field");
  await expect(run(level, { kind: "length", value: 10, units: "ft" })).rejects.toThrow('option "units"');
  expect(JSON.stringify(await run(level, ft(10)))).toContain('"elevationMm":3048');
});

/** Readers across the kit, each given a length it would have read as 1 m. */
it.each<[string, Call]>([
  ["building.wall offset", (ctx, level, offset) => building.wall(ctx, { level, from: { x: zero, y: zero }, to: { x: ft(9), y: zero }, thickness: inch(8), base: { offset } })],
  ["building.column section", (ctx, level, depth) => partial(building.column, ctx, { level, at: { x: zero, y: zero }, height: ft(9), section: { name: "W", source: "Published table", depth } })],
  ["plumbing.drainFall", (ctx, _, drop) => partial(plumbing.drainFall, ctx, { segment: "s", upstream: "start", downstream: "end", design: { drop, per: ft(1), source: "Design" } })],
  ["plumbing.drainFall per", (ctx, _, per) => partial(plumbing.drainFall, ctx, { segment: "s", upstream: "start", downstream: "end", design: { drop: inch(0.25), per, source: "Design" } })],
  ["documents.planView", (ctx, level, cutHeight) => documents.planView(ctx, { level, name: "Plan", cutHeight })],
  ["drafting.line", (ctx, level, x) => drafting.line(ctx, { view: documents.planView(ctx, { level, name: "Plan" }), from: { x, y: zero }, to: { x: ft(9), y: zero } })],
  ["drafting.path", (ctx, level, x) => drafting.path(ctx, { view: documents.planView(ctx, { level, name: "Plan" }), points: [{ x, y: zero }, { x: ft(9), y: zero }] })],
  ["routes.along", (ctx, level, height) => routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(2), "pvc"), system: { id: "s", kind: "plumbing.cold_water", name: "CW" }, height, points: [{ x: zero, y: zero }, { x: ft(9), y: zero }] })],
  ["routes.anchorPoints", (ctx, _, edgeZone) => routes.anchorPoints(ctx, { edgeZone })],
  ["routes.anchorPoints minSlabCover", (ctx, _, minSlabCover) => routes.anchorPoints(ctx, { minSlabCover })],
  ["routes.anchorPoints maxSpacing", (ctx, _, maxSpacing) => routes.anchorPoints(ctx, { maxSpacing })],
  ["routes.anchorPoints maxEndDistance", (ctx, _, maxEndDistance) => routes.anchorPoints(ctx, { maxEndDistance })],
  ["routes.suggestConduit", (ctx, level, height) => partial(routes.suggestConduit, ctx, { level, size: routes.conduit(inch(1), "emt"), system: "s", height, start: {}, end: {}, region: {}, clearance: inch(2) })],
  ["plumbing.setInsulationSchedule", (ctx, _, thickness) => partial(plumbing.setInsulationSchedule, ctx, { rows: [{ systemKinds: ["plumbing.hot_water"], belowNominal: inch(2), thickness }] })],
  ["electrical.runPhotometrics spacing", (ctx, _, gridSpacing) => electrical.runPhotometrics(ctx, { gridSpacing })],
  ["electrical.runPhotometrics height", (ctx, _, workplaneHeight) => electrical.runPhotometrics(ctx, { workplaneHeight })],
  ["parts.part", (_, __, length) => parts.part("Box", { type: "A", category: "generic" }).box({ length, width: ft(1), height: ft(1) })],
  ["rendering.cameraPath", (ctx, _, x) => partial(rendering.cameraPath, ctx, { keyframes: [{ eye: [x, zero, zero], target: [ft(9), zero, zero] }] })],
  ["checks.fallHazards", (ctx, _, guardHeight) => checks.fallHazards(ctx, { guardHeight, minDrop: inch(30) })],
  ["checks.surfaceContacts", (_, __, x) => checks.surfaceContacts({ min: { x, y: zero, z: zero }, max: { x: ft(9), y: ft(9), z: ft(9) }, triangles: [] })],
  ["mechanical.sizeDucts", (ctx, _, holdHeight) => partial(mechanical.sizeDucts, ctx, { holdHeight })],
  ["documents.keynoteList position", (ctx, _, x) => {
    const sheet = documents.sheet(ctx, { number: "M-110", name: "Note locations", discipline: "mechanical" });
    return documents.keynoteList(ctx, sheet, { x, y: zero }, { keynotes: [{ key: "A", text: "Duct" }] });
  }],
  ["games.fromFindings start", (ctx, level, x) => partial(games.fromFindings, ctx, { name: "Finds", level, start: { x, y: zero } })],
  ["games.fromFindings", (ctx, level, passage) => partial(games.fromFindings, ctx, { name: "Finds", level, passage })],
  ["civil.plantingLayout", (ctx, _, spacing) => partial(civil.plantingLayout, ctx, { bed: "bed", plant: { species: "ornamental_grass" }, spacing, edgeSetback: ft(1), pattern: "square" })],
  ["civil.yieldStudy", (ctx, _, typical) => partial(civil.yieldStudy, ctx, "parcel", { display: "imperial", floorToFloor: { typical } })],
  ["civil.yieldStudy stepBacks inset", (ctx, _, inset) => partial(civil.yieldStudy, ctx, "parcel", { display: "imperial", stepBacks: [{ fromStorey: 4, inset }] })],
  ["checks.move", (ctx, _, to) => partial(checks.move, ctx, { kind: "straight", partId: "p", direction: [1, 0, 0], from: zero, to })],
  ["building.hollowMetalFrame", (ctx, _, wall) => building.hollowMetalFrame(ctx, { mark: "HM-1", wall })],
  ["civil.alignment", (ctx, level, x) => civil.alignment(ctx, { name: "Road", level, points: [{ x, y: zero }, { x: ft(99), y: zero }] })],
])("%s refuses a length with an extra unit", async (_name, call) => {
  await expect(run(call, { kind: "length", value: 1, unit: "ft" })).rejects.toThrow("has an extra unit field");
});

it("takes a length labelled with the meters it holds, or with a note on it", async () => {
  const level: Call = (ctx, _, elevation) => building.level(ctx, { name: "Level 2", elevation });
  for (const more of [{ unit: "m" }, { unit: undefined, units: undefined }, { source: "survey" }]) expect(JSON.stringify(await run(level, { ...ft(10), ...more }))).toContain('"elevationMm":3048');
  for (const [unit, advice] of [["ft", "units.ft(…) for feet."], ["mm", "units.mm(…) for millimeters."], ["yd", "the helper for its unit, such as units.ft(…) for feet."]]) await expect(run(level, { kind: "length", value: 10, unit })).rejects.toThrow(`extra unit field. Use ${advice}`);
});

it("still names the wrong kind for a measure that isn't a length", async () => {
  await expect(run((ctx, _, guardHeight) => checks.fallHazards(ctx, { guardHeight, minDrop: inch(30) }), { kind: "area", value: 10, unit: "ft2" })).rejects.toThrow("guardHeight must be a length");
});

it("rejects a labelled function where a plain length belongs", async () => {
  const drop = Object.assign(() => 0, { kind: "length", value: 0.25, unit: "in" });
  await expect(run((ctx, _, value) => partial(plumbing.drainFall, ctx, { segment: "s", upstream: "start", downstream: "end", design: { drop: value, per: ft(1), source: "Design" } }), drop)).rejects.toThrow("extra unit field");
});

it("works a drain's fall from the lengths it checked, when one changes between reads", async () => {
  let reads = 0;
  const design = { drop: inch(0.5), get per() { return ++reads % 2 ? ft(1) : { kind: "length", value: 1, unit: "ft" }; }, source: "Design" };
  await expect(run((ctx) => partial(plumbing.drainFall, ctx, { segment: "s", upstream: "start", downstream: "end", design }), null)).rejects.toThrow("Read a pipe segment");
  expect(reads).toBe(1);
});

it("reads a contact point's and a route's lengths once", async () => {
  const p = (x: number, y: number, z: number) => ({ x: units.mm(x), y: units.mm(y), z: units.mm(z) });
  let reads = 0;
  const min = { ...p(0, 0, 0), get x() { return units.mm(++reads > 1 ? 3 : 0); } };
  expect(JSON.stringify(checks.surfaceContacts({ min, max: p(10, 10, 10), triangles: [[p(1, 1, 1), p(1, 2, 1), p(1, 1, 2)]] }))).toEqual(JSON.stringify(checks.surfaceContacts({ min: p(0, 0, 0), max: p(10, 10, 10), triangles: [[p(1, 1, 1), p(1, 2, 1), p(1, 1, 2)]] })));
  let heights = 0;
  await expect(run((ctx, level) => partial(routes.along, ctx, {
    level, domain: "pipe", size: routes.pipe(inch(2), "steel"), system: { id: "s", kind: "plumbing.cold_water", name: "CW" }, points: [{ x: zero, y: zero }, { x: ft(9), y: zero }],
    get height() { return ++heights === 1 ? { kind: "length", value: 9, unit: "ft" } : ft(3); },
  }), null)).rejects.toThrow("Height has an extra unit field");
});

it("takes a plain length whose kind is worked out when read", async () => {
  const labeled = Object.create({ unit: "m" }) as object, kindless = Object.assign(Object.create({ kind: "length" }) as object, { value: 10, unit: "ft" });
  await expect(run((ctx, _, elevation) => building.level(ctx, { name: "Level 2", elevation }), kindless)).rejects.toThrow("units.ft(…) for feet");
  for (const worked of [
    { get kind() { return "length"; }, value: 3.048 }, { get kind() { return "length"; }, value: 3.048, unit: "m" },
    { kind: "length", value: 3.048, get unit() { return "m"; } }, Object.assign(labeled, { kind: "length", value: 3.048 }),
  ]) {
    expect(JSON.stringify(await run((ctx, _, elevation) => building.level(ctx, { name: "Level 2", elevation }), worked))).toContain('"elevationMm":3048');
  }
});

it("converts and passes on the lengths of a route review", async () => {
  const read: unknown[] = [];
  await run((ctx, level) => {
    const route = routes.along(ctx, {
      id: "main", level, domain: "pipe", size: routes.pipe(inch(2), "steel"), system: { id: "hws", kind: "heating_water_supply", name: "Supply" },
      height: ft(9), points: [{ x: zero, y: zero }, { x: ft(20), y: zero }],
    });
    const [piece] = routes.reviewSelection(ctx, { system: "hws", members: [route.segment(1)] }).members;
    if (!piece?.axisLength) throw new Error("Missing length");
    building.level(ctx, { name: "Upper", elevation: piece.axisLength });
    const { nominal } = piece.size as { nominal: ReturnType<typeof ft> };
    read.push(Math.round(units.in_(piece.axisLength, "mm")), Math.round(units.in_(nominal, "mm")));
  }, null);
  expect(read).toEqual([6096, 51]);
});

it("rejects an inherited or hidden units label and a changing kind even where the input is rebuilt", async () => {
  const level: Call = (ctx, _, elevation) => building.level(ctx, { name: "Roof", elevation });
  const hidden = Object.defineProperty({ kind: "length", value: 10 }, "units", { value: "ft" });
  const inherited: unknown = Object.create({ units: "ft" }, { kind: { value: "length" }, value: { value: 10 } });
  for (const value of [hidden, inherited]) await expect(run(level, value)).rejects.toThrow('option "units"');
  let reads = 0;
  const changes = { get kind() { return ++reads === 3 ? "area" : "length"; }, value: 10, unit: "ft" };
  await expect(run((ctx, id, offset) => building.wall(ctx, {
    level: id, from: { x: zero, y: zero }, to: { x: ft(9), y: zero }, thickness: inch(8), base: { offset },
  }), changes)).rejects.toThrow(/extra unit field|plain value/);
});
