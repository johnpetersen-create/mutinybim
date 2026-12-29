/**
 * @jest-environment node
 *
 * A building or structural helper that drops an option it doesn't read stores
 * something the script never asked for. Each row is a call that works, run once
 * as it is and once with a misspelt option added.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { anchorage, building, defineScript, equipment, parts, runScript, sliceModel, structural, units, type ScriptContext } from "../src";
import { ScriptRunError } from "../src/context";

installFirstPartyAddOns();

const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const level = "L1";
const plate = { width: inch(14), depth: inch(14), thickness: inch(1), holeDiameter: inch(1) };
const pattern = { nx: 2, ny: 2, edgeX: inch(2), edgeY: inch(2) };
const rods = { diameter: inch(0.75), length: inch(18), embedment: inch(12), pattern };
const assembly = { id: "base", level, at: at(0, 0), plate, rods };
const summer = { id: "summer", label: "Summer", season: "summer", dryBulb: 34 };
const location = { latitudeDeg: 37.5, longitudeDeg: -77.4 };

const wall = (ctx: ScriptContext) => building.wall(ctx, { id: "wall", level, from: at(0, 0), to: at(20, 0), height: ft(10) });
const strip = (ctx: ScriptContext) => building.footing(ctx, { id: "strip", level, at: at(10, 0), width: ft(20), depth: ft(2), thickness: ft(1), classId: "struct.footing" });
const stem = (ctx: ScriptContext) => { strip(ctx); return building.stemWall(ctx, { footing: "strip", thickness: inch(10), height: ft(3) }); };
const pads = (ctx: ScriptContext) => { for (const [id, x] of [["f1", 0], ["f2", 3]] as const) building.footing(ctx, { id, level, at: at(x, 0), width: ft(4), depth: ft(4), thickness: ft(1) }); };
const template = (ctx: ScriptContext) => building.loadTemplate(ctx, { key: "UNIT", name: "Unit", items: [{ connectionType: "LAV" }] });
const lamp = (ctx: ScriptContext) => {
  const part = parts.part("Lamp", { category: "electrical_equipment", type: "Test" });
  part.box({ length: ft(1), width: ft(1), height: ft(1) });
  ctx.edit({ type: "save_part_types", types: [{ typeId: "t.lamp", definition: part.build() }] });
  return equipment.place(ctx, { type: "t.lamp", level, at: at(5, 1), id: "lamp" });
};

/** Helper, a spec it takes, a misspelt option, the option it should suggest. */
type Row = readonly [name: string, call: (ctx: ScriptContext, spec: never) => unknown, spec: object, typo: string, meant: string];

const ROWS: readonly Row[] = [
  ["createPhase", building.createPhase, { name: "Addition" }, "aftre", "after"],
  ["setPhases", (ctx, spec) => { building.createPhase(ctx, { name: "Addition", id: "p2" }); building.setPhases(ctx, [wall(ctx)], spec); }, { created: "p2" }, "demolishd", "demolished"],
  ["moveWall", (ctx, opts) => building.moveWall(ctx, wall(ctx), at(1, 0), opts), {}, "disjion", "disjoin"],
  ["moveWallEnd", (ctx, opts) => building.moveWallEnd(ctx, wall(ctx), "end", at(25, 0), opts), {}, "disjion", "disjoin"],
  ["setSection", (ctx, opts) => building.setSection(ctx, building.beam(ctx, { level, from: at(0, 0), to: at(40, 0), section: "12DT30" }), "10DT24", opts), {}, "widht", "width"],
  ["columnHeadContact", (ctx, spec) => {
    building.column(ctx, { id: "post", level, at: at(5, 0), section: "W10X33", height: ft(10) });
    building.beam(ctx, { id: "girder", level, from: at(0, 0), to: at(20, 0), section: "W16X26", baseOffset: ft(12) });
    return building.columnHeadContact(ctx, spec);
  }, { columnId: "post", targetId: "girder" }, "clearence", "clearance"],
  ["setSiteCrs", building.setSiteCrs, { verticalDatum: "NAVD88" }, "gridScaleFacter", "gridScaleFactor"],
  ["setSiteCrs benchmark", (ctx, mark) => building.setSiteCrs(ctx, { verticalDatum: "NAVD88", benchmarks: [mark] }), { id: "bm", name: "BM-1", elevation: ft(10) }, "norhting", "northing"],
  ["setSiteLocation", building.setSiteLocation, { location }, "designCondition", "designConditions"],
  // What building.siteLocation answers calls it elevationMm, so passing that answer back lost the elevation.
  ["setSiteLocation location", (ctx, spec) => building.setSiteLocation(ctx, { location: spec }), location, "elevationMm", "elevation"],
  ["setSiteLocation design condition", (ctx, day) => building.setSiteLocation(ctx, { designConditions: [day] }), summer, "wetBulbC", "wetBulb"],
  ["ceilingTileCenter", (ctx, opts) => building.ceilingTileCenter(ctx, { preset: "2x4" }, at(5, 5), opts), { deviceWidth: ft(2) }, "deviceDetph", "deviceDepth"],
  ["ceilingTileCenter grid", (ctx, grid) => building.ceilingTileCenter(ctx, grid, at(5, 5)), { preset: "2x4" }, "rotatonDeg", "rotationDeg"],
  ["loadTemplate", building.loadTemplate, { key: "UNIT", name: "Unit" }, "itmes", "items"],
  ["loadTemplate item", (ctx, item) => building.loadTemplate(ctx, { key: "UNIT", name: "Unit", items: [item] }), { connectionType: "LAV" }, "cuont", "count"],
  ["placeTemplateLoads", (ctx, spec) => { template(ctx); return building.placeTemplateLoads(ctx, spec); }, { template: "UNIT", instances: [{ id: "u1" }] }, "templte", "template"],
  ["placeTemplateLoads instance", (ctx, one) => { template(ctx); return building.placeTemplateLoads(ctx, { template: "UNIT", instances: [one] }); }, { id: "u1" }, "cuont", "count"],
  ["placeTemplateLoads anchor", (ctx, anchor) => { template(ctx); return building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", anchor }] }); }, { kind: "point", level, at: at(1, 1) }, "levle", "level"],
  ["setWallSupport", (ctx, spec) => building.setWallSupport(ctx, { wall: stem(ctx), ...(spec as { footing: string }) }), { footing: "strip" }, "asociative", "associative"],
  ["alignWall", (ctx, spec) => building.alignWall(ctx, { wall: stem(ctx), ...(spec as object) }), { align: "center" }, "ofset", "offset"],
  ["joinFootings", (ctx, spec) => { pads(ctx); return building.joinFootings(ctx, spec); }, { footings: ["f1", "f2"] }, "survivr", "survivor"],
  ["anchorage.assembly", anchorage.assembly, assembly, "baseOfset", "baseOffset"],
  ["anchorage.assembly plate", (ctx, spec) => anchorage.assembly(ctx, { ...assembly, plate: spec }), plate, "materail", "material"],
  ["anchorage.assembly rods", (ctx, spec) => anchorage.assembly(ctx, { ...assembly, rods: spec }), rods, "cuont", "count"],
  ["anchorage.assembly rods.pattern", (ctx, spec) => anchorage.assembly(ctx, { ...assembly, rods: { ...rods, pattern: spec } }), pattern, "spacngX", "spacingX"],
  ["anchorage.update", (ctx, patch) => anchorage.update(ctx, anchorage.assembly(ctx, assembly), patch), { rotationDeg: 45 }, "suport", "support"],
  ["anchorage.update plate", (ctx, spec) => anchorage.update(ctx, anchorage.assembly(ctx, assembly), { plate: spec }), { thickness: inch(2) }, "holeDiamter", "holeDiameter"],
  ["equipment.hostOnWall", (ctx, opts) => { wall(ctx); return equipment.hostOnWall(ctx, lamp(ctx).id, "nearest", opts); }, {}, "maxDistence", "maxDistance"],
  ["equipment.controlZone", (ctx, spec) => { lamp(ctx); equipment.controlZone(ctx, spec); }, { leg: "a", controllers: [], loads: ["lamp"] }, "protcol", "protocol"],
  ["equipment.hostOnWall onWall", (ctx, spec) => { const id = wall(ctx); return equipment.hostOnWall(ctx, lamp(ctx).id, { wall: id, ...(spec as object) }); }, { side: 1 }, "ofset", "offset"],
  ["structural.padFootingAssemblyFromModel", (ctx, spec) => { building.column(ctx, { id: "post", level, at: at(5, 0), section: "W10X33", height: ft(10) }); return structural.padFootingAssemblyFromModel(ctx, spec); }, { column: "post", base: {} }, "mdoe", "mode"],
];

async function run(call: Row[1], spec: object) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      building.level(ctx, { id: level, name: "Level 1", elevation: ft(0) });
      ctx.report("Result", JSON.stringify(call(ctx, spec as never) ?? null));
    },
  });
  const empty: ModelState = { modelId: "building-structure-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "sha256:building-structure-options" }));
}

const refused = async (call: Row[1], spec: object, typo: string, meant: string) => {
  const stopped = run(call, { ...spec, [typo]: 1 });
  await expect(stopped).rejects.toBeInstanceOf(ScriptRunError);
  await expect(stopped).rejects.toThrow(`"${typo}" (did you mean "${meant}"?)`);
};

it.each(ROWS)("%s names a misspelt option and the one it meant", async (_name, call, spec, typo, meant) => {
  await expect(run(call, spec)).resolves.toBeDefined();
  await refused(call, spec, typo, meant);
});

it("structural.applyPadFootingAssembly stops on a misspelt option before it looks for the column", () =>
  refused(structural.applyPadFootingAssembly, { column: "post", result: {} }, "allowFootingResise", "allowFootingResize"));

it("a misspelt or unknown kind of load anchor is named", async () => {
  const place = (anchor: object) => run((ctx) => { template(ctx); return building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", anchor: anchor as never }] }); }, {});
  await expect(place({ knid: "point", level })).rejects.toThrow('"knid" (did you mean "kind"?)');
  await expect(place({ kind: "piont", level })).rejects.toThrow('got "piont"');
});

it("a misspelt option late in a batch of loads leaves the loads before it alone", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    template(ctx);
    building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", mark: "original" }] });
    const misspelt = { kind: "point", level, at: at(1, 1), levle: level } as const;
    expect(() => building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", mark: "changed" }, { id: "u2", anchor: misspelt }] })).toThrow('"levle"');
    outputs.push(ctx.model.find("u1"));
  }, {});
  expect(outputs).toEqual([expect.objectContaining({ mark: "original" })]);
});

it("a load anchor whose kind isn't text is refused before an existing load changes", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    template(ctx);
    building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", mark: "original" }] });
    for (const kind of [["none"], 1n, undefined]) {
      expect(() => building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", mark: "changed", anchor: { kind } as never }] })).toThrow("got something other than text");
    }
    outputs.push(ctx.model.find("u1"));
  }, {});
  expect(outputs).toEqual([expect.objectContaining({ mark: "original" })]);
});

it("a list of loads is read once, so each load keeps its own anchor", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    template(ctx);
    const rows = [{ id: "u1", anchor: { kind: "point", level, at: at(1, 1) } }, { id: "u2", anchor: { kind: "point", level, at: at(9, 9) } }];
    const instances = Object.defineProperty([], 0, { enumerable: true, get: () => rows.shift() });
    outputs.push(building.placeTemplateLoads(ctx, { template: "UNIT", instances }).ids, ctx.model.find("u1"));
  }, {});
  expect(outputs).toEqual([["u1"], expect.objectContaining({ anchor: expect.objectContaining({ position: { x: 304.8, y: 304.8 } }) })]);
});

it("an anchor is placed as the kind that was checked", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    template(ctx);
    const kinds = ["point", "none"];
    const anchor = { get kind() { return kinds.shift(); }, level, at: at(1, 1) } as never;
    building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", anchor }] });
    outputs.push(ctx.model.find("u1"), kinds);
  }, {});
  expect(outputs).toEqual([expect.objectContaining({ anchor: { kind: "point", levelId: level, position: { x: 304.8, y: 304.8 } } }), ["none"]]);
});

it("a template's items are read once, so the quantity saved is the one checked", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    const rows = [{ connectionType: "LAV", count: 2 }, { connectionType: "LAV", count: 9 }];
    building.loadTemplate(ctx, { key: "UNIT", name: "Unit", items: Object.defineProperty([], 0, { enumerable: true, get: () => rows.shift() }) });
    outputs.push(rows.length);
  }, {});
  expect(outputs).toEqual([1]);
});

it("a wall mount is checked once for all the parts it hosts", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    const id = wall(ctx);
    const parts = [lamp(ctx).id, equipment.place(ctx, { id: "lamp2", level, type: "t.lamp", at: at(4, 1) }).id];
    // The first read of `side` adds a property of its own.
    const mount = { wall: id, get side() { return ((this as { kept?: 1 }).kept ??= 1); } };
    outputs.push(equipment.hostOnWall(ctx, parts, mount).map((m) => m.partId));
  }, {});
  expect(outputs).toEqual([["lamp", "lamp2"]]);
});

it("a set of loads is checked before any of them changes", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    template(ctx);
    building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", mark: "original" }] });
    const place = (...loads: object[]) => building.placeTemplateLoads(ctx, { template: "UNIT", instances: new Set(loads) as never });
    expect(() => place({ id: "u1", mark: "changed" }, { id: "u2", cuont: 2 })).toThrow('"cuont"');
    outputs.push(ctx.model.find("u1"), place({ id: "u3" }).ids);
  }, {});
  expect(outputs).toEqual([expect.objectContaining({ mark: "original" }), ["u3"]]);
});

it("a misspelt wall mount on a later part places none of a subsystem", async () => {
  const outputs: unknown[] = [];
  await run((ctx) => {
    lamp(ctx);
    const member = (id: string, onWall?: object) => ({ id, type: "t.lamp", level, zone: "z", at: at(4, 1), height: ft(1), rotationDeg: 0, ...(onWall ? { onWall } : {}) });
    expect(() => equipment.placeSubsystem(ctx, [member("a"), member("b", { wall: wall(ctx), ofset: inch(1) })])).toThrow('"ofset" (did you mean "offset"?)');
    outputs.push(ctx.model.find("a") ?? null);
  }, {});
  expect(outputs).toEqual([null]);
});

it("text in place of a wall mount or an anchor is named whole", async () => {
  await expect(run((ctx) => { wall(ctx); return equipment.hostOnWall(ctx, lamp(ctx).id, "nearset" as never); }, {})).rejects.toThrow('got "nearset"');
  await expect(run((ctx) => { template(ctx); return building.placeTemplateLoads(ctx, { template: "UNIT", instances: [{ id: "u1", anchor: "none" as never }] }); }, {})).rejects.toThrow('such as { kind: "none" }; got "none"');
});

it("a preset ceiling grid refuses the spacing it would not use", async () => {
  await expect(run((ctx) => building.ceilingTileCenter(ctx, { preset: "2x4", spacingX: ft(10), spacingY: ft(10) } as never, at(5, 5)), {})).rejects.toThrow('Unknown ceiling grid options "spacingX", "spacingY"');
});

it("building.surfaceElevation still takes a placed part's whole position", async () => {
  await expect(run((ctx) => { lamp(ctx); return building.surfaceElevation(ctx, parts.placement(ctx, "lamp")); }, {})).resolves.toBeDefined();
});
