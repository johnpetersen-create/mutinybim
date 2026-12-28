// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, builtinPartType, DEFAULT_SETTINGS, findImpactedSheets, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { bindModelPacks } from "@permitzip/bim-pack";
import { evaluateLandscaping, plantList, plantListSheetSpec, PLANT_LIST_SHEET_ID, type PlantList } from "../src";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const rect = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const GRASS_TYPE = "builtin:civil-ornamental-grass@1";
const GRASS = { "civil.botanical_name": "Muhlenbergia capillaris", "civil.common_name": "Pink Muhly Grass", "civil.plant_height_ft": 2, "civil.plant_container": "#3 Cont." };
const plant = (partId: string, mark: string | undefined, x: number, y: number, values: Record<string, string | number> = GRASS): Command[] => [
  { type: "place_part", partId, typeId: GRASS_TYPE, partType: builtinPartType(GRASS_TYPE)?.definition, levelId: "L1", discipline: "civil", position: { x, y }, offsetMm: 0, rotationDeg: 0, ...(mark ? { mark } : {}) } as Command,
  { type: "set_element_class", elementIds: [partId], classId: "civil.plant" },
  ...(Object.keys(values).length > 0 ? [{ type: "set_element_values", elementIds: [partId], values } as Command] : []),
];
/** Two beds: "big" with "small" inside it. */
function model(...more: Command[]): ModelState {
  bindModelPacks("plant-list", CIVIL_SET);
  let m: ModelState = { modelId: "plant-list", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  for (const [zoneId, outline] of [["big", rect(0, 0, 10_000, 10_000)], ["small", rect(0, 0, 3000, 3000)]] as const) m = commit(m, { type: "create_zone", zoneId, name: `${zoneId} bed`, purpose: "civil.landscape_bed", outline: { levelId: "L1", outline } } as Command);
  for (const c of [...plant("p1", "MC", 1000, 1000), ...plant("p2", "MC", 5000, 5000), ...plant("p3", "MC", 20_000, 0), ...more]) m = commit(m, c);
  return m;
}
const read = (m: ModelState, options?: Parameters<typeof plantList>[1]): PlantList => { const out = plantList(m, options); if ("refused" in out) throw new Error(out.refused); return out; };
const problems = (list: PlantList) => list.problems.map((p) => [p.problem, p.plantIds]);

describe("plantList", () => {
  it("counts by key with the plants and beds behind each count", () => {
    const list = read(model());
    expect(list).toMatchObject({ quantity: 3, problems: [], rows: [{ key: "MC", botanicalName: "Muhlenbergia capillaris", heightFt: 2, caliperIn: null, container: "#3 Cont.", quantity: 3, plantIds: ["p1", "p2", "p3"] }] });
    // p1 is in the small bed inside the big one, and is the small bed's.
    expect(list.rows[0]?.beds).toEqual([{ bedId: "small", name: "small bed", quantity: 1 }, { bedId: "big", name: "big bed", quantity: 1 }, { bedId: null, name: null, quantity: 1 }]);
    expect(read(model(), { bedIds: ["small"] }).rows[0]?.plantIds).toEqual(["p1"]);
    expect(plantList(model(), { bedIds: ["gone"] })).toEqual({ refused: "gone isn't a landscape bed or a groundcover area." });
  });

  it("names a groundcover area by its mark", () => {
    const cover = { type: "create_element", elementId: "gc", kind: "slab", levelId: "L1", placement: { kind: "area", outline: rect(19_000, -1000, 3000, 3000) }, size: { thicknessMm: 150 } } as Command;
    const list = read(model(cover, { type: "set_element_values", elementIds: ["gc"], values: { "material.id": "civil.groundcover", mark: "GC-1" } } as Command));
    expect(list.rows[0]?.beds).toContainEqual({ bedId: "gc", name: "GC-1", quantity: 1 });
  });

  it("adds up what one symbol stands for", () => {
    expect(read(model(...plant("mass", "MC", 6000, 6000, { ...GRASS, "civil.plant_quantity": 25 }))).rows[0]).toMatchObject({ quantity: 28, plantIds: ["p1", "p2", "p3", "mass"] });
  });

  it("leaves blanks blank and lists them", () => {
    const list = read(model(...plant("bare", undefined, 7000, 7000, {})));
    expect(list.rows.at(-1)).toMatchObject({ key: null, botanicalName: null, commonName: null, caliperIn: null, heightFt: null, container: null, quantity: 1 });
    expect(problems(list)).toEqual([["no_key", ["bare"]], ["no_name", ["bare"]], ["no_size", ["bare"]], ["no_container", ["bare"]]]);
    // The landscape summary used to print these as a red maple, balled and burlapped.
    const row = evaluateLandscaping(model(...plant("bare", undefined, 7000, 7000, {}))).plantSchedule.find((r) => r.elementIds.includes(asElementId("bare")));
    expect(row).toMatchObject({ botanicalName: "Not given", commonName: "Not given", container: "Not given", sizeLabel: "Not given" });
  });

  it("finds a key used twice, a plant with two keys, and two plants on one spot", () => {
    const shared = read(model(...plant("lg", "MC", 8000, 8000, { ...GRASS, "civil.botanical_name": "Liriope muscari" })));
    expect(shared.problems.map((p) => p.problem)).toEqual(["key_shared"]);
    const twice = read(model(...plant("mg", "MG", 8000, 8000)));
    expect(problems(twice)).toEqual([["two_keys", ["p1", "p2", "p3", "mg"]]]);
    expect(problems(read(model(...plant("on", "MC", 5020, 5000))))).toEqual([["same_place", ["p2", "on"]]]);
    expect(problems(read(model(...plant("by", "MC", 5030, 5000))))).toEqual([]);
  });

  it("ignores deleted placements and compares zero counts without adding a missing item", () => {
    const m = model(), plant = m.elements.p1;
    if (plant?.kind !== "part") throw new Error("Missing test plant");
    const current = { ...m, elements: { ...m.elements, p1: { ...plant, deleted: true } } };
    expect(read(current, { expected: { MC: 2, NONE: 0 } })).toMatchObject({ quantity: 2, problems: [] });
    expect(plantList(m, { expected: { MC: -1 } })).toHaveProperty("refused");
  });

  it("compares a missing key as zero and retains the IDs behind a nonzero count", () => {
    const expected = { MC: 3, QR: 0 };
    expect(read(model(), { expected }).problems).toEqual([]);
    expect(problems(read(model(), { expected: { MC: 3, QR: 1 } }))).toEqual([["not_placed", []]]);
    const actual = model(...plant("p4", "QR", 9000, 9000, { ...GRASS, "civil.botanical_name": "Quercus rubra" }));
    expect(problems(read(actual, { expected }))).toEqual([["counts_differ", ["p4"]]]);
  });

  it("compares with a list", () => {
    const list = read(model(...plant("lg", "LG", 8000, 8000, { ...GRASS, "civil.botanical_name": "Liriope muscari" })), { expected: { MC: 4, QR: 2 } });
    expect(list.problems.map((p) => p.message)).toEqual(["The list has 4 of MC. 3 are placed.", "The list has 2 of QR. None is placed.", "1 of LG is placed. The list doesn't have it."]);
    expect(read(model(), { expected: { MC: 3 } }).problems).toEqual([]);
  });
});

describe("the plant list block", () => {
  const spec = (options: Record<string, unknown>) => plantListSheetSpec(model(), { options });
  const refused = (options: Record<string, unknown>) => { const s = spec(options); return "refused" in s ? s.refused : ""; };

  it("watches planned plants but counts only their real positions after placement", () => {
    bindModelPacks("plant-placement", CIVIL_SET);
    const empty: ModelState = { modelId: "plant-placement", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    let m = commit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    for (const partId of ["p1", "p2"]) {
      m = commit(m, { type: "plan_part", partId, typeId: GRASS_TYPE, partType: builtinPartType(GRASS_TYPE)?.definition, levelHint: "L1", mark: "MC", discipline: "civil" });
      m = commit(m, { type: "set_element_class", elementIds: [partId], classId: "civil.plant" });
      m = commit(m, { type: "set_element_values", elementIds: [partId], values: GRASS });
    }
    m = commit(m, { type: "create_sheet", sheetId: "s", number: "C-1", name: "PLANTS", discipline: "civil" });
    m = commit(m, { type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Plants", calc: { template: PLANT_LIST_SHEET_ID, options: {} } } });
    const block = () => plantListSheetSpec(m, { options: {} });
    expect(read(m)).toEqual({ quantity: 0, rows: [], problems: [] });
    expect(block()).toMatchObject({ inputs: [{ bind: { value: 0 } }, { bind: { value: 0 } }] });
    for (const [partId, x] of [["p1", 1000], ["p2", 2000]] as const) {
      const before = m;
      m = commit(m, { type: "place_planned_part", partId, levelId: "L1", position: { x, y: 1000 } });
      expect(withModelStatePacks(m, () => findImpactedSheets(before, m)).map(row => row.sheetId)).toContain("s");
    }
    expect(read(m)).toMatchObject({ quantity: 2, rows: [{ key: "MC", plantIds: ["p1", "p2"] }], problems: [] });
    expect(block()).toMatchObject({ inputs: [{ bind: { value: 2 } }, { bind: { value: 0 } }] });
  });

  it("prints zero, missing and unexpected quantities consistently", () => {
    const messages = (expected: string) => {
      const block = spec({ expected });
      if ("refused" in block) throw new Error(block.refused);
      return block.sections?.find(section => section.title === "To sort out")?.rows.map(r => r[1]) ?? [];
    };
    expect(messages("MC=3, QR=0")).toEqual([]);
    expect(messages("MC=3, QR=1")).toEqual(["The list has 1 of QR. None is placed."]);
    expect(messages("MC=0")).toEqual(["The list has 0 of MC. 3 are placed."]);
  });

  it("prints the count and redraws when a plant is added", () => {
    const s = spec({ expected: "MC=4" });
    if ("refused" in s) throw new Error(s.refused);
    expect(s.sections?.map((x) => x.title)).toEqual(["Plants", "Where they stand", "To sort out"]);
    expect(s.sections?.[0]?.rows).toEqual([["MC", "Muhlenbergia capillaris", "Pink Muhly Grass", expect.anything(), "#3 Cont.", "3"]]);
    const sheet: Command[] = [{ type: "create_sheet", sheetId: "s", number: "C-1", name: "PLANTS", discipline: "civil" } as Command, { type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Plants", calc: { template: PLANT_LIST_SHEET_ID, options: {} } } } as Command];
    const before = model(...sheet), after = model(...sheet, ...plant("new", "MC", 9000, 9000));
    expect(withModelStatePacks(after, () => findImpactedSheets(before, after)).map((x) => x.sheetId)).toContain("s");
  });

  it("preserves arbitrary expected keys in sheet comparisons", () => {
    const s = spec({ expected: "MC=3, __proto__=4" });
    if ("refused" in s) throw new Error(s.refused);
    expect(s.sections?.find(row => row.title === "To sort out")?.rows).toEqual([["1", "The list has 4 of __proto__. None is placed."]]);
  });

  it("refuses in words", () => {
    for (const expected of ["MC", "MC=", "MC=1.5", "MC=-1", "=3", "MC=1, MC=2", "", 4]) expect(refused({ expected })).toMatch(/Give expected as keys and counts/);
    expect(refused({ beds: 4 })).toMatch(/commas between/);
    expect(refused({ bed: "big" })).toMatch(/bed is not an option/);
    expect(refused({ beds: "gone" })).toMatch(/isn't a landscape bed/);
  });
});
