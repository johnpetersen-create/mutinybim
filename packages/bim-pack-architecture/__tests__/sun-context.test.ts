// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { affectsSpatialOcclusion, asElementId, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DECIDUOUS_TREE_TYPE, IMPORT_LANDXML_SURFACES, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, SITE_PLANT_TYPE_ID, plantShades } from "@permitzip/bim-pack-civil";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { SUN_HOURS_NOT_COUNTED, SUN_HOURS_SHEET, sunHours, treeContext, type SunContextOptions, type SunHours, type SunHoursOptions, type SunShadeBody } from "../src";

beforeAll(() => installFirstPartyAddOns());

const SITE = { type: "set_site_location", location: { latitudeDeg: 40, longitudeDeg: -75, timeZoneOffsetHours: -5 } };
/** Around the equinox at 40° north the noon sun is near 50° up and due south, so 3 m of height throws 2.5 m of shade. */
const NOON = { date: "2027-03-21", from: "12:00", to: "12:10" };
const box = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const block = (id: string, more: Partial<SunShadeBody> = {}): SunShadeBody => ({ id, name: id, kind: "neighbor", source: "Test survey, 2027", outline: box(-1000, -1000, 1000, 0), bottomMm: 100_000, topMm: 103_000, ...more });

function model(...more: object[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    const t = twoLevels("sun-context");
    for (const c of [{ type: "create_level", levelId: "G", name: "Terrace", elevationMm: 100_000 }, SITE, ...more]) t.ok(c as Command);
    return t.head;
  });
}
const at = (y: number, x = 0) => ({ name: `${x}, ${y}`, at: { x, y }, levelId: "G" });
function read(m: ModelState, context: SunContextOptions | undefined, places = [at(2300), at(2750), at(-1500)], time: Partial<Pick<SunHoursOptions, "date" | "from" | "to">> = {}): SunHours {
  const out = sunHours(m, { ...NOON, ...time, places, ...(context ? { context } : {}) });
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const sunny = (r: SunHours) => r.places.map((p) => p.hours > 0);
const tree = (id: string, y: number, sizes: { height?: number; spread?: number; quantity?: number }): object[] => [
  { type: "place_part", partId: id, typeId: SITE_PLANT_TYPE_ID.deciduousTree, partType: DECIDUOUS_TREE_TYPE, levelId: "G", position: { x: 0, y } },
  { type: "set_element_class", elementIds: [id], classId: SITE_LAYOUT_CLASS.plant },
  ...(Object.keys(sizes).length === 0 ? [] : [{ type: "set_element_values", elementIds: [id], values: {
    ...(sizes.height === undefined ? {} : { [SITE_LAYOUT_PARAM.plantHeightFt]: sizes.height / 304.8 }), ...(sizes.spread === undefined ? {} : { [SITE_LAYOUT_PARAM.plantSpreadFt]: sizes.spread / 304.8 }),
    ...(sizes.quantity === undefined ? {} : { [SITE_LAYOUT_PARAM.plantQuantity]: sizes.quantity }),
  } }]),
];
/** Flat ground at the terrace's level with a ridge `rise` metres high at y = -10 m. */
const ridge = (rise: number): object => ({
  type: IMPORT_LANDXML_SURFACES, levelId: "G",
  landXml: `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="Hill"><Definition surfType="TIN"><Pnts>${[-30, -12, -10, -8, 30].flatMap((y, i) => [-50, 50].map((x, j) => `<P id="${i * 2 + j + 1}">${y} ${x} ${y === -10 ? 100 + rise : 100}</P>`)).join("")}</Pnts><Faces>${[1, 3, 5, 7].map((a) => `<F>${a} ${a + 1} ${a + 2}</F><F>${a + 1} ${a + 3} ${a + 2}</F>`).join("")}</Faces></Definition></Surface></Surfaces></LandXML>`,
});
const surfaceId = (m: ModelState): string => Object.values(m.elements).find((e) => String(e.kind) === "civil.grading_surface")?.id ?? "";

describe("sun hours with shade from round the building", () => {
  it("changes nothing when it isn't asked for", () => {
    const plain = read(model(ridge(8), ...tree("T", -10_000, { height: 30_000, spread: 9000 })), undefined);
    expect(sunny(plain)).toEqual([true, true, true]);
    expect(plain.notCounted).toBe(SUN_HOURS_NOT_COUNTED);
    expect(plain).not.toHaveProperty("context");
  });

  it("shades the strip north of a neighbouring block, as far as its height over the tangent of the sun", () => {
    const r = read(model(), { bodies: [block("Next door")] });
    expect(sunny(r)).toEqual([false, true, true]);
    expect(r.context).toEqual({ counted: [{ kind: "neighbor", id: "Next door", name: "Next door", source: "Test survey, 2027" }], notAssessed: [] });
    expect(r.notCounted[0]).toBe("Trees, ground and linked models cast no shade here.");
  });

  it("lets sun under a block that starts above the point, and past its side", () => {
    // From y = 1000 the ray crosses the block's plan between 1.2 m and 2.4 m up.
    const spots = [at(1000), at(1000, 1500)];
    expect(sunny(read(model(), { bodies: [block("low")] }, spots))).toEqual([false, true]);
    expect(sunny(read(model(), { bodies: [block("raised", { bottomMm: 102_600, topMm: 105_000 })] }, spots))).toEqual([true, true]);
  });

  it("follows a block's own shape, so sun reaches through the notch of a U", () => {
    const u = [{ x: -3000, y: -3000 }, { x: 3000, y: -3000 }, { x: 3000, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: -2900 }, { x: -1000, y: -2900 }, { x: -1000, y: 0 }, { x: -3000, y: 0 }];
    const r = read(model(), { bodies: [block("U", { outline: u })] }, [at(1000), at(1000, 2000)]);
    // Behind the notch the first solid is 3.9 m away, where the ray is 4.6 m up and over the top.
    expect(sunny(r)).toEqual([true, false]);
    expect(sunny(read(model(), { bodies: [block("U", { outline: [...u].reverse() })] }, [at(1000), at(1000, 2000)]))).toEqual([true, false]);
  });

  it("counts the site's own surrounding buildings, and names one whose base isn't given", () => {
    const massing = (more: object) => ({ type: "set_site_visual_context", surroundingMassing: [{ id: "west", label: "West block", outline: box(-1000, -1000, 1000, 0), heightMm: 3000, ...more }] });
    const placed = read(model(massing({ baseElevationMm: 100_000 })), { neighbors: true });
    expect(sunny(placed)).toEqual([false, true, true]);
    expect(placed.context?.counted[0]).toMatchObject({ id: "west", name: "West block" });
    const floating = read(model(massing({})), { neighbors: true });
    expect(sunny(floating)).toEqual([true, true, true]);
    expect(floating.context).toEqual({ counted: [], notAssessed: [{ id: "west", why: "Its base elevation isn't given, so its height isn't known." }] });
    expect(floating.notCounted[0]).toContain("neighbouring buildings");
    expect(read(model(), { neighbors: true }).context?.notAssessed).toHaveLength(1);
  });

  it("counts a tree by its stored size, follows a change, and guesses nothing for one without", () => {
    const shade = (...cmds: object[]) => { const m = model(...cmds); return read(m, treeContext(plantShades(m)), [at(1500), at(3500)]); };
    // 2 m wide at y = 0, so its north edge is at 1 m. 3 m high shades to 3.5 m, 1 m high to 1.8 m.
    expect(sunny(shade(...tree("T", 0, { height: 2900, spread: 2000 })))).toEqual([false, true]);
    expect(sunny(shade(...tree("T", 0, { height: 5000, spread: 2000 })))).toEqual([false, false]);
    for (const [sizes, why] of [[{ spread: 2000 }, "It has no stored height."], [{}, "It has no stored height or mature spread."], [{ height: 5000, spread: 2000, quantity: 3 }, "It stands for several plants, and where each stands isn't known."]] as const) {
      const r = shade(...tree("T", 0, sizes));
      expect(sunny(r)).toEqual([true, true]);
      expect(r.context).toEqual({ counted: [], notAssessed: [{ id: "T", why }] });
    }
    expect(shade().context?.notAssessed).toEqual([{ id: "trees", why: "The model has no site plants, so none were counted." }]);
  });

  it("checks a ridge farther from the observer than the entire surface is wide", () => {
    const hours = (rise: number) => { const m = model(ridge(rise)); return sunny(read(m, { groundId: surfaceId(m) }, [at(200_000)])); };
    expect(hours(400)).toEqual([false]);
    expect(hours(100)).toEqual([true]);
  });

  it("counts a ridge in the ground, and not the ground a point stands on", () => {
    // At noon a ridge 10 m south must be 12 m high to shade the origin.
    const hours = (rise: number) => { const m = model(ridge(rise)); return sunny(read(m, { groundId: surfaceId(m) }, [at(0), at(20_000)])); };
    expect(hours(8)).toEqual([true, true]);
    expect(hours(14)).toEqual([false, true]);
    // On 1 March the noon sun clears this ridge, and the lower sun of morning and evening doesn't.
    const m = model(ridge(8)), day = { date: "2027-03-01", from: "00:00", to: "24:00" };
    const flat = read(m, undefined, [at(0)], day).places[0]?.hours ?? 0, hill = read(m, { groundId: surfaceId(m) }, [at(0)], day);
    expect(hill.places[0]?.hours).toBeLessThan(flat);
    expect(hill.places[0]?.hours).toBeGreaterThan(0);
    expect(hill.context?.counted).toMatchObject([{ kind: "ground", name: "Hill" }]);
  });

  it("takes each part away in turn", () => {
    const m = model(ridge(14), ...tree("T", -3000, { height: 5000, spread: 2000 }));
    const trees = treeContext(plantShades(m)), next = block("Next door", { outline: box(4000, -1000, 6000, 0) });
    const spots = [at(20_000), at(-1500), at(1000, 5000)];
    expect(sunny(read(m, undefined, spots))).toEqual([true, true, true]);
    expect(sunny(read(m, { bodies: [next] }, spots))).toEqual([true, true, false]);
    expect(sunny(read(m, trees, spots))).toEqual([true, false, true]);
    expect(read(m, { groundId: surfaceId(m), bodies: [next, ...(trees.bodies ?? [])] }, spots).context?.counted.map((c) => c.kind)).toEqual(["ground", "neighbor", "tree"]);
  });

  it.each([
    [{ bodies: [block("a"), block("a")] }, /own name/], [{ bodies: [block("a", { source: " " })] }, /where its size comes from/],
    [{ bodies: [block("a", { topMm: 100_000 })] }, /top must be above/], [{ bodies: [block("a", { outline: box(0, 0, 1, 1).slice(2) })] }, /at least 3 points/],
    [{ bodies: [block("fold", { outline: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }] })] }, /fold/],
    [{ groundId: "nothing" }, /isn't a ground surface/],
  ] as const)("refuses what it can't use: %#", (context, words) => {
    const out = sunHours(model(), { ...NOON, places: [at(0)], context });
    expect("refused" in out ? out.refused : "").toMatch(words);
  });

  it("gives the same count on a sheet, with the sources, and draws again when a tree moves", () => {
    const m = model(ridge(8), ...tree("T", 0, { height: 3000, spread: 2000 }));
    const options = { ...NOON, points: "Bench = 0, 1500", levelId: "G", trees: true, ground: surfaceId(m) };
    const sheet = SUN_HOURS_SHEET.build(m, { options });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.sections?.[0]?.rows[0]?.[1]).toBe("0.0");
    expect(sheet.sections?.[1]?.rows).toEqual([["Ground", "Hill", "the surface in this model, to its edge"], ["Trees", "T", "the plant's stored height and mature spread"]]);
    expect(sheet.reads).toContain(asElementId(options.ground));
    const plant = m.elements.T;
    if (!plant) throw new Error("no tree");
    expect(affectsSpatialOcclusion(plant)).toBe(false);
    expect(SUN_HOURS_SHEET.additionalReads?.(m, { options })(plant)).toBe(true);
    expect(SUN_HOURS_SHEET.additionalReads?.(m, { options: {} })(plant)).toBe(false);
    expect(SUN_HOURS_SHEET.build(m, { options: { ...options, trees: "yes" } })).toEqual({ refused: "Give trees and neighbors as true or false." });
  });
});
