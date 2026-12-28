/**
 * @jest-environment node
 *
 * Wood framing in the shared-site clash check: the members a framing set
 * works out take part one by one, moved by the two models' saved origins and
 * true north. An I-joist floor and a set saved as parts are said to be less.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { compareSharedSiteClashes } from "@permitzip/bim-lint";
import { cutBoxesOf } from "@permitzip/bim-pack-structural";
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
    [ids.floor!]: "native_solids", [ids.ijoist!]: "bounds_only", [ids.inBay!]: "native_solids", [ids.across!]: "native_solids", [ids.round!]: "bounds_only", [ids.far!]: "native_solids", gone: "unavailable",
  });
  const of = (a: string, b: string) => got.candidates.find((c) => c.firstId === ids[a] && c.secondId === ids[b]);
  // (14.5 - 4) / 2 = 5.25 in clear on each side.
  const gap = of("floor", "inBay");
  expect(gap).toMatchObject({ relation: "gap" });
  expect((gap as { gapMm: number }).gapMm).toBeCloseTo(5.25 * 25.4, 1);
  expect(of("floor", "across")).toMatchObject({ relation: "overlap" });
  expect(of("floor", "round")).toMatchObject({ relation: "possible_proximity" });
  expect(of("ijoist", "far")).toMatchObject({ relation: "possible_proximity" });

  // Saved as parts, the set gives no body of its own: it is listed as unavailable, and its parts are what to name.
  const saved = await run(wood, (ctx) => { structural.saveFloorFraming(ctx, ids.floor!); });
  expect(compareSharedSiteClashes(saved, mech, [ids.floor!], [ids.across!], 200)).toMatchObject({ first: { coverage: [{ precision: "unavailable" }] }, candidates: [], pairs: { unavailable: 1 } });
}, 90_000);
