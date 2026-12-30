/**
 * @jest-environment node
 *
 * ASHRAE 62.2-2022 whole-dwelling airflow against sums worked by hand.
 */
import { CalcRegistry } from "@permitzip/bim-calc";
import { asElementId, DEFAULT_SETTINGS, executeCommand, spaceAreaM2, withUpgradePolicy, type Command, type ModelState, type Revision, type Space } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { dwellingVentilation, dwellingVentilationCalc, dwellingVentilationInput } from "../src/calc/dwelling-ventilation";

const FT = 304.8;
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x: number, y: number, w: number, d: number) => [at(x, y), at(x + w, y), at(x + w, y + d), at(x, y + d)];
const wall = (id: string, start: [number, number], end: [number, number]): Command =>
  ({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(...start), end: at(...end) }, size: { heightMm: 9 * FT, thicknessMm: 150 } });

bindModelPacks("dwelling", PackSet.create([]));
const EMPTY: ModelState = { modelId: "dwelling", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
/** Space "home" split into "west" and "east", beside spaces drawn by hand: "hall", "twin" over it, and "typed" with no outline. */
const model = withUpgradePolicy(() => true, () => ([
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  wall("s", [0, 0], [40, 0]), wall("e", [40, 0], [40, 25]), wall("n", [40, 25], [0, 25]), wall("w", [0, 25], [0, 0]),
  { type: "place_space_in_walls", spaceId: "home", levelId: "L1", number: "2A", name: "Master bedroom", seed: at(5, 5) },
  { type: "split_space", spaceId: "home", childIds: ["west", "east"], line: { start: at(20, -1), end: at(20, 26) } },
  { type: "create_space", spaces: [
    { spaceId: "hall", number: "H1", name: "Hall", levelId: "L1", outline: rect(60, 0, 10, 10) },
    { spaceId: "twin", number: "H2", name: "Hall again", levelId: "L1", outline: rect(65, 0, 10, 10) },
    { spaceId: "next", number: "H3", name: "Next door", levelId: "L1", outline: rect(70, 0, 10, 10) },
    { spaceId: "typed", number: "T1", name: "Typed" },
  ] },
] satisfies Command[]).reduce<ModelState>((m, c) => {
  const r = executeCommand(m, c);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return r.model;
}, EMPTY));

const base = { edition: "2022", unit_system: "ip", bedrooms: 2 };
const ask = (over: Record<string, unknown> = {}, m: ModelState | null = model) => dwellingVentilation(dwellingVentilationInput.parse({ ...base, ...over }), m);
const homeM2 = spaceAreaM2(model.elements, model.elements.home as Space) as number;

describe("the airflow", () => {
  it("is 52.5 cfm for 1,000 ft² with two bedrooms: 0.03 × 1000 + 7.5 × 3", () => {
    expect(ask({ floor_area_ft2: 1000 })).toMatchObject({ status: "calculated", bedroomsCounted: 2, people: 3, areaAirflow: 30, peopleAirflow: 22.5, airflow: 52.5, missing: [] });
  });

  it("counts a studio as one bedroom: 0.03 × 450 + 7.5 × 2", () => {
    const studio = ask({ floor_area_ft2: 450, bedrooms: 0 });
    expect(studio).toMatchObject({ status: "calculated", bedroomsGiven: 0, bedroomsCounted: 1, people: 2, airflow: 28.5 });
    expect(ask({ floor_area_ft2: 450, bedrooms: 1 }).airflow).toBe(studio.airflow);
  });

  it("uses each unit system's own equation, within 2% of the other", () => {
    // 0.15 × 100 + 3.5 × 3
    expect(ask({ unit_system: "si", floor_area_m2: 100 }).airflow).toBe(25.5);
    for (const [bedrooms, ft2] of [[0, 300], [2, 1000], [5, 6000]] as const) {
      const ip = ask({ bedrooms, floor_area_ft2: ft2 }).airflow as number;
      const si = ask({ bedrooms, floor_area_ft2: ft2, unit_system: "si" }).airflow as number;
      const ratio = si / (ip * 0.47194745);
      expect(ratio).toBeGreaterThan(0.98);
      expect(ratio).toBeLessThan(1);
    }
    expect(ask({ floor_area_m2: 92.90304 }).airflow).toBeCloseTo(52.5, 9);
  });

  it("goes up for more known occupants and never down for fewer", () => {
    expect(ask({ floor_area_ft2: 1000, occupants: 5 })).toMatchObject({ people: 5, airflow: 67.5 });
    const fewer = ask({ floor_area_ft2: 1000, occupants: 1 });
    expect(fewer).toMatchObject({ people: 3, airflow: 52.5 });
    expect(fewer.notes.join(" ")).toContain("isn't applied");
  });

  it("isn't rounded", () => {
    expect(ask({ floor_area_ft2: 1001 }).airflow).toBeCloseTo(52.53, 9);
  });
});

describe("spaces that make up the dwelling", () => {
  const areaFt2 = homeM2 / 0.09290304;

  it("counts a parent and its rooms once, whichever are listed", () => {
    const expected = 0.03 * areaFt2 + 22.5;
    for (const ids of [["home"], ["home", "west"], ["east", "home", "west"], ["west", "east"]]) {
      expect(ask({ space_ids: ids }).airflow).toBeCloseTo(expected, 3);
    }
    expect(ask({ space_ids: ["home", "west"] }).spaces).toMatchObject([{ id: "home", insideId: null }, { id: "west", insideId: "home" }]);
  });

  // A 60 m² suite and its 40 m² child. Nesting is independent of geometry.
  function suite(level: string, x: number) {
    const id = asElementId;
    const space = (name: string, floor: string, left: number, depth: number, parent?: string): Space => ({
      ...model.elements.hall as Space, id: id(name), levelId: id(floor), parentId: parent ? id(parent) : undefined,
      bounds: { kind: "outline", outline: [{ x: left, y: 0 }, { x: left + 10000, y: 0 }, { x: left + 10000, y: depth }, { x: left, y: depth }] },
    });
    const up = executeCommand(model, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 });
    if (!up.ok) throw new Error(up.error.message);
    const building = { ...up.model, elements: {
      ...up.model.elements, suite: space("suite", "L1", 0, 6000), child: space("child", level, x, 4000, "suite"),
      small: space("small", level, x, 2000, "child"),
    } };
    return (...ids: string[]) => ask({ unit_system: "si", space_ids: ids }, building);
  }

  it.each([["L2", 0], ["L1", 12000], ["L1", 10000]] as const)("adds both floors at %s x=%d when separate or touching", (level, x) => {
    expect(suite(level, x)("child", "suite")).toMatchObject({
      floorArea: 100, airflow: 25.5, spaces: [{ insideId: null }, { insideId: null }],
    });
  });

  it("withholds the area and airflow for a partly covered child", () => {
    expect(suite("L1", 5000)("suite", "child")).toMatchObject({ status: "incomplete", floorArea: null, airflow: null });
  });

  it("counts fully covered descendants once, regardless of selection order or omitted levels of the hierarchy", () => {
    const read = suite("L1", 0);
    expect(read("small", "suite", "child")).toMatchObject({
      floorArea: 60, airflow: 19.5, spaces: [{ insideId: "child" }, { insideId: null }, { insideId: "suite" }],
    });
    expect(read("small", "suite")).toMatchObject({ floorArea: 60, airflow: 19.5, spaces: [{ insideId: "suite" }, { insideId: null }] });
  });

  it("names the rooms left out when only some of a space's rooms are listed", () => {
    expect(ask({ space_ids: ["west"] }).notes.join(" ")).toContain("also holds");
  });

  it("refuses spaces that overlap and takes ones that only touch", () => {
    expect(ask({ space_ids: ["hall", "twin"] })).toMatchObject({ status: "incomplete", airflow: null, missing: [expect.stringContaining("cover the same floor")] });
    expect(ask({ space_ids: ["hall", "next"] }).floorArea).toBeCloseTo(200, 6);
  });

  it("withholds airflow when a second level repeats the same floor area", () => {
    const added = executeCommand(model, { type: "create_level", levelId: "other", name: "Other", elevationMm: 0 });
    if (!added.ok) throw new Error(added.error.message);
    const hall = added.model.elements.hall;
    if (hall?.kind !== "space") throw new Error("Expected a hall");
    const twin = { ...hall, id: asElementId("twin"), levelId: asElementId("other") };
    const building = { ...added.model, elements: { ...added.model.elements, twin } };
    expect(ask({ space_ids: ["hall", "twin"] }, building)).toMatchObject({
      status: "incomplete", floorArea: null, airflow: null, missing: [expect.stringContaining("cover the same floor")],
    });
  });

  it("never reads bedrooms from a room's name", () => {
    expect(ask({ space_ids: ["home"], bedrooms: undefined })).toMatchObject({ status: "incomplete", bedroomsGiven: null, airflow: null, missing: ["bedrooms. Give 0 for a studio"] });
  });

  it.each([
    [["typed"], /isn't drawn yet/],
    [["nope"], /nope isn't a space/],
    [["s"], /s isn't a space/],
    [["home", "home"], /each space once/],
  ])("gives no airflow for %j", (space_ids, reason) => {
    const r = ask({ space_ids });
    expect(r).toMatchObject({ status: "incomplete", airflow: null, floorArea: null });
    expect(r.missing.join(" ")).toMatch(reason);
  });
});

describe("what it won't do", () => {
  it("needs exactly one floor area", () => {
    expect(ask().missing.join(" ")).toContain("the floor area");
    expect(ask({ floor_area_ft2: 1000, floor_area_m2: 93 })).toMatchObject({ status: "incomplete", airflow: null });
    expect(ask({ space_ids: ["home"] }, null).missing).toEqual(["the model the spaces are in"]);
  });

  it.each(["infiltration_credit", "filtration_credit", "intermittent_or_variable_operation", "energy_recovery_adjustment", "indoor_air_quality_procedure", "existing_building_path"])("stops for %s", (name) => {
    const r = ask({ floor_area_ft2: 1000, adjustments: [name] });
    expect(r).toMatchObject({ status: "unsupported", airflow: null });
    expect(r.unsupported).toHaveLength(1);
  });

  it.each([
    [{ edition: "2025" }], [{ edition: undefined }], [{ unit_system: undefined }], [{ bedrooms: -1 }], [{ bedrooms: 1.5 }],
    [{ floor_area_ft2: 0 }], [{ floor_area_ft2: Number.NaN }], [{ adjustments: ["other"] }], [{ round_up: true }],
  ])("refuses %j", (over) => {
    expect(dwellingVentilationInput.safeParse({ ...base, floor_area_ft2: 1000, ...over }).success).toBe(false);
  });
});

describe("mech.dwelling_ventilation", () => {
  const registry = new CalcRegistry();
  registry.register(dwellingVentilationCalc);
  const run = (over: Record<string, unknown>) => {
    const r = registry.run({ calc: "mech.dwelling_ventilation", inputs: { ...base, ...over }, model });
    if (!r.ok) throw new Error(r.reason);
    return r.run;
  };

  it("carries its edition, clauses and how the rule was checked", () => {
    const result = run({ floor_area_ft2: 1000 });
    const airflow = result.values.find((v) => v.key === "airflow");
    expect(airflow).toMatchObject({ value: 52.5, unit: "cfm" });
    expect(airflow?.cite.map((c) => [c.code, c.edition, c.clause])).toEqual([["ASHRAE 62.2", "2022", "4.1.1, I-P equation"], ["ASHRAE 62.2", "2022", "4.1.3"]]);
    expect(airflow?.cite[0]?.text).toContain("the 2022 text of this section wasn't read");
    expect(result.steps.at(-1)?.detail).toBe("0.03 × 1000 ft² + 7.5 × 3 people = 52.5 cfm");
  });

  it("says it isn't a compliance check, and never says it complies", () => {
    for (const over of [{ floor_area_ft2: 1000 }, { floor_area_ft2: 1000, unit_system: "si" }, { space_ids: ["home"], bedrooms: 0 }]) {
      const result = run(over);
      const words = JSON.stringify([result.values, result.steps, result.issues]);
      expect(words).toContain("not a 62.2 compliance check");
      expect(words).not.toMatch(/complies|compliant|passes/i);
    }
  });

  it("reports the reason as an error when there is no airflow", () => {
    const result = run({ floor_area_ft2: 1000, bedrooms: undefined });
    expect(result.values.find((v) => v.key === "airflow")?.value).toBeNull();
    expect(result.issues[0]).toMatchObject({ severity: "error", message: "Not calculated. Still to give: bedrooms. Give 0 for a studio." });
  });
});
