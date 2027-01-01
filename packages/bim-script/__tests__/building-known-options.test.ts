/**
 * @jest-environment node
 *
 * A building helper that drops an option it doesn't read draws something the
 * script never asked for. Each row is a call that works, run once as it is and
 * once with a misspelt option added.
 */
import { asRevision, CEILINGS_FEATURE, DEFAULT_SETTINGS, executeCommand, generateAssetBasis, withUpgradePolicy, type AssetDesignBasis, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, civil, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";
import { ScriptRunError } from "../src/context";

const FEATURES = [...SERVER_FEATURES, CEILINGS_FEATURE];
const features = new Set<string>(FEATURES);
const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const square = [at(0, 0), at(20, 0), at(20, 20), at(0, 20)];
const level = "L1";

const basis: AssetDesignBasis = {
  assetId: "sample", revision: "r1", name: "Sample asset", unit: "mm",
  grid: { x: [{ id: "x1", label: "X1", at: 0 }, { id: "x2", label: "X2", at: 5000 }], y: [{ id: "y1", label: "Y1", at: 0 }, { id: "y2", label: "Y2", at: 4000 }] },
  datum: { mode: "local" },
  zones: [{ id: "z1", label: "Zone", x0: "x1", x1: "x2", y0: "y1", y1: "y2", floor: 0, top: 3000, reference: { state: "provisional", why: "Synthetic" } }],
  members: [], sections: [],
};

/** A strip footing 20 ft long for a stem wall to stand on. */
const strip = (ctx: ScriptContext) => building.footing(ctx, { id: "strip", level, at: at(10, 0), width: ft(20), depth: ft(2), thickness: ft(1), classId: "struct.footing" });

/** Helper, a spec it takes, a misspelt option, the option it should suggest. */
type Row = readonly [name: string, call: (ctx: ScriptContext, spec: never) => unknown, spec: object, typo: string, meant: string];

const DROPPED: readonly Row[] = [
  ["placeAssetBasis", (ctx, spec) => building.placeAssetBasis(ctx, basis, spec), { level, reviewedSha256: generateAssetBasis(basis).sha256 }, "levle", "level"],
  ["room", building.room, { level, number: "101", name: "Office", outline: square }, "nmae", "name"],
  ["wallGapRepairPreview", building.wallGapRepairPreview, { level, inside: at(5, 5) }, "insde", "inside"],
  ["floor", building.floor, { level, points: square }, "thicknes", "thickness"],
  ["roof", building.roof, { level, points: square }, "slopeRize", "slopeRise"],
  ["column", building.column, { level, at: at(0, 0), height: ft(10) }, "widht", "width"],
  ["beam", building.beam, { level, from: at(0, 0), to: at(20, 0), width: inch(8), depth: inch(12) }, "baseOfset", "baseOffset"],
  ["footing", building.footing, { level, at: at(0, 0), width: ft(4) }, "thicknes", "thickness"],
  ["pile", building.pile, { level, at: at(0, 0), diameter: inch(16), length: ft(30) }, "baseOfset", "baseOffset"],
  ["pedestal", building.pedestal, { level, at: at(0, 0), width: inch(24), height: inch(30) }, "detph", "depth"],
  ["furniture", building.furniture, { level, at: at(0, 0), width: ft(3) }, "hieght", "height"],
  ["space", building.space, { level, number: "101", name: "Office", outline: square }, "ocupants", "occupants"],
  ["ceiling", building.ceiling, { level, outline: square, height: ft(9) }, "thicknes", "thickness"],
  // Found while writing option-coverage.test.ts: these draw or define something too.
  ["railing", building.railing, { level, from: at(0, 0), to: at(20, 0) }, "hieght", "height"],
  ["roofType", building.roofType, { name: "Sample roof" }, "thicknes", "thickness"],
  ["curtainWall", building.curtainWall, { level, from: at(0, 0), to: at(20, 0), height: ft(10) }, "mulions", "mullions"],
  ["elements", (ctx, spec) => building.elements(ctx, "beam", spec), { level, points: [at(0, 0), at(20, 0)] }, "hieght", "height"],
  ["stemWall", (ctx, spec) => { strip(ctx); return building.stemWall(ctx, spec); }, { footing: "strip", thickness: inch(10), height: ft(3) }, "ofset", "offset"],
  ["stemWallRun", (ctx, spec) => { strip(ctx); return building.stemWallRun(ctx, spec); }, { footings: ["strip"], thickness: inch(10), height: ft(3) }, "ofset", "offset"],
];

/** Helpers that refused already, so a pass above means the same thing as it does here. */
const REFUSED_BEFORE: readonly Row[] = [
  ["wall", building.wall, { level, from: at(0, 0), to: at(20, 0), height: ft(10) }, "thicknes", "thickness"],
  ["walls", building.walls, { level, points: square, height: ft(10) }, "clsoed", "closed"],
  ["sweep", building.sweep, { level, points: [at(0, 0), at(20, 0)], section: [at(0, 0), at(1, 0), at(1, 1)] }, "materail", "material"],
  ["level", building.level, { name: "Level 2", elevation: ft(12) }, "elevaton", "elevation"],
];

function oneLevel(): ModelState {
  const empty: ModelState = { modelId: "known-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = executeCommand(empty, { type: "create_level", levelId: level, name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

async function run(call: Row[1], spec: object) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { ctx.report("Result", JSON.stringify(call(ctx, spec as never) ?? null)); } });
  return withUpgradePolicy((f) => features.has(f), () =>
    runScript(script, { slice: sliceModel(oneLevel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:known-options" }));
}

describe.each([["dropped before", DROPPED], ["refused already", REFUSED_BEFORE]] as const)("a misspelt option: %s", (_, rows) => {
  it.each(rows)("building.%s names it and the option it meant", async (_name, call, spec, typo, meant) => {
    await expect(run(call, spec)).resolves.toBeDefined();
    const stopped = run(call, { ...spec, [typo]: ft(1) });
    await expect(stopped).rejects.toBeInstanceOf(ScriptRunError);
    await expect(stopped).rejects.toThrow(`"${typo}" (did you mean "${meant}"?)`);
  });
});

it.each([
  [{ roofPitchDeg: 0.5, liftType: "follow_roof" }, "roofPitchDeg"],
  [{ backroom: units.mm(-1) }, "Backroom must be positive"],
  [{ liftType: "vertical_lift", operator: "trolley" }, "vertical lift"],
  [{ liftType: "high_lift", highLift: ft(10) }, "High lift must leave"],
  [{ typeId: level }, "overhead door type"],
  [{ hoodDepth: inch(18) }, "hoodDepth applies only to rolling"],
  [{ kind: "rolling", liftType: "standard" }, "liftType applies only to sectional"],
] as const)("refuses an overhead door option that cannot be represented (%j)", async (option, message) => {
  await expect(run(building.overheadDoor, {
    wall: "wall", along: ft(8), width: ft(10), height: ft(10), ...Object.assign({ kind: "sectional" }, option),
  })).rejects.toThrow(message);
});

it("says which add-on a soil boring needs, not which commands exist", async () => {
  const log = { name: "B-1" };
  await expect(run(civil.soilBoring, { level, at: at(0, 0), log })).rejects.toThrow("@permitzip/bim-pack-geotech");
  await expect(run(civil.reviseSoilBoring, { boring: "b1", log })).rejects.toThrow("@permitzip/bim-pack-geotech");
  await expect(run(civil.readDiggs, { diggs: "<Diggs/>" })).rejects.toThrow("@permitzip/bim-pack-geotech");
});
