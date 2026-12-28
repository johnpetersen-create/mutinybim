/**
 * @jest-environment node
 *
 * The indoor air quality calculation on a unit in the model: its zones, people,
 * areas, airflows, exhaust and 403.3 rate are read, a saved design runs on the
 * model as it is, and what the model doesn't say is named.
 */
import { CalcRegistry, pinSpaceUse } from "@permitzip/bim-calc";
import { asElementId, catalogElementId, commandSchema, DEFAULT_SETTINGS, executeCommand, partDefinition, type BimElement, type ModelState, type ParamValue, type PartTypeElement, type Space } from "@permitzip/bim-kernel";
import { BUILTIN_SPACE_USES, SPACE_USE_LIBRARY_ID, SPACE_USE_RATE_TARGETS } from "@permitzip/bim-library";
import { INDOOR_AIR_QUALITY_CALCS, iaqDesignSchema, indoorAirQualityOf, type IaqCalcDetail, type IaqDesignInput } from "../src/calc/ventilation/iaq";
import { EZ_COOLING_KEY, EZ_COOLING_REASON_KEY, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY } from "../src/fields/ventilation-inputs";

const FT = 304.8;
const L1 = asElementId("L1");
const head = { version: 1, authoredRev: {} } as const;

function room(id: string, number: string, useId: string, x: number, w: number, d: number, extra: Partial<Space> = {}): Space {
  const row = BUILTIN_SPACE_USES.find((u) => u.id === useId);
  const use = row && pinSpaceUse(SPACE_USE_LIBRARY_ID, row, SPACE_USE_RATE_TARGETS);
  if (!use || typeof use === "string") throw new Error(useId);
  return {
    ...head, id: asElementId(id), kind: "space", number, name: useId, levelId: L1, origin: { kind: "drawn" }, use, ...extra,
    bounds: { kind: "outline", outline: [{ x: x * FT, y: 0 }, { x: (x + w) * FT, y: 0 }, { x: (x + w) * FT, y: d * FT }, { x: x * FT, y: d * FT }] },
  };
}
const box = (id: string, params: readonly string[]): PartTypeElement => ({
  ...head, id: asElementId(id), kind: "part_type",
  definition: partDefinition("Test", {
    typeName: id, category: "generic", typeParams: [], typeValues: {}, connectors: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    instanceParams: params.map((name) => ({ name, label: name, kind: "number" as const, unit: "cfm", min: 0 })),
    geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 1000, 1000] }], symbol: [{ kind: "rect", center: [0, 0], size: [1000, 1000] }],
  }),
});
const placed = (id: string, typeId: string, mark: string, x: number, values: Readonly<Record<string, ParamValue>>): BimElement =>
  ({ ...head, id: asElementId(id), kind: "part", typeId: asElementId(typeId), levelId: L1, position: { x: x * FT, y: 10 * FT }, offsetMm: 0, rotationDeg: 0, mark, values });
const zoneOf = (id: string, name: string, spaceIds: readonly string[], supply_cfm: number): BimElement =>
  ({ ...head, id: asElementId(id), kind: "zone", name, purpose: "ventilation", spaceIds: spaceIds.map(asElementId), servedBy: asElementId("rtu"), values: { supply_cfm } });

/**
 * Classroom, 30 × 30 ft: 900 ft², 23 people, 338 cfm of its 900. Art room,
 * 40 × 25 ft: 1,000 ft², 20 people, 380 cfm of its 1,500, with 700 cfm exhausted.
 */
function wing(change: (els: BimElement[]) => BimElement[] = (e) => e): ModelState {
  const els = change([
    { ...head, id: L1, kind: "level", name: "Level 1", elevationMm: 0 },
    box("unit", ["supply_cfm", "outdoor_cfm"]), box("fan", ["exhaust_cfm"]),
    room("sp-class", "101", "classroom_5_8", 0, 30, 30), room("sp-art", "102", "art_classroom", 40, 40, 25),
    zoneOf("z-class", "Classroom", ["sp-class"], 900), zoneOf("z-art", "Art room", ["sp-art"], 1500),
    placed("rtu", "unit", "RTU-1", -20, { supply_cfm: 2400, outdoor_cfm: 1000 }), placed("ef", "fan", "EF-1", 60, { exhaust_cfm: 700 }),
  ]);
  return { modelId: "iaq-test", revision: 0 as ModelState["revision"], elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

const src = "Made up for this test";
const DESIGN: IaqDesignInput = {
  unitId: "rtu",
  contaminants: [{ id: "formaldehyde", outdoor: { value: 4, source: src }, perArea: { value: 60, unit: "ug/h/m2", source: src } }, { id: "co2", outdoor: { value: 420, source: src }, perPerson: { value: 0.003, unit: "L/s", source: src } }],
};
const run = (model: ModelState, over: Partial<IaqDesignInput> = {}): IaqCalcDetail => indoorAirQualityOf(model.elements, iaqDesignSchema.parse({ ...DESIGN, ...over }));
const said = (r: IaqCalcDetail): string => r.issues.map((i) => i.message).join(" ");

it("reads the unit's zones, people, areas, airflows, exhaust and 403.3 rate", () => {
  const { system, equivalence } = run(wing());
  expect(system.label).toBe("RTU-1");
  expect(system.zones).toEqual([
    { id: "z-art", name: "Art room", people: 20, areaFt2: expect.closeTo(1000, 6), supplyCfm: 1500, exhaustCfm: 700, ez: 1 },
    { id: "z-class", name: "Classroom", people: 23, areaFt2: expect.closeTo(900, 6), supplyCfm: 900, exhaustCfm: 0, ez: 1 },
  ]);
  // Vou = 338 + 380 = 718 and Xs = 718 / 2,400. The classroom's Zpz of 338 / 900 sets Ev = 1 + 0.2992 − 0.3756.
  expect(equivalence.codeOutdoorAirCfm).toBeCloseTo(718 / (1 + 718 / 2400 - 338 / 900), 3);
  expect(equivalence.proposedOutdoorAirCfm).toBe(1000);
  expect(equivalence.outcome).toBe("passes");
});

it("tests another airflow on the same unit, and says it isn't the scheduled one", () => {
  const r = run(wing(), { outdoorAirCfm: 650 });
  expect(said(r)).toContain("This calculation proposes 650 cfm of outdoor air, but RTU-1 is scheduled for 1,000 cfm.");
  // 700 cfm leaves with the art room's exhaust, so 650 can't balance.
  expect(r.equivalence.text).toContain("makeup for the exhaust: the proposed outdoor air is 650 cfm and 700 cfm is exhausted");
});

it("names what the model doesn't say", () => {
  const noFlow = run(wing((els) => els.map((e) => (e.id === "z-art" && e.kind === "zone" ? { ...e, values: {} } : e))));
  expect(noFlow.equivalence.text).toBe("Can't be shown: missing the 403.3 outdoor air of RTU-1, which can't be calculated from the model yet");
  expect(noFlow.contaminants[0]?.atProposed).toBeNull();
  const noFan = run(wing((els) => els.map((e) => (e.id === "ef" && e.kind === "part" ? { ...e, values: {} } : e))));
  expect(noFan.equivalence.text).toBe("Can't be shown: missing the airflow of EF-1, which exhausts one of these zones");
  const noUnit = run(wing(), { unitId: "nowhere" });
  expect(noUnit.equivalence.outcome).toBe("cannot_show");
  expect(noUnit.issues.some((i) => i.severity === "error")).toBe(true);
});

it("follows a people count the space states instead of its use", () => {
  const r = run(wing((els) => els.map((e) => (e.id === "sp-class" && e.kind === "space" ? { ...e, occupants: 12 } : e))));
  expect(r.system.zones.find((z) => z.id === "z-class")?.people).toBe(12);
});

describe("a justified people count and a stored Ez", () => {
  const change = (occupants: number, approval: "requested" | "approved", ez: Readonly<Record<string, ParamValue>> = {}) => wing((els) => els.map((e) => (e.id === "sp-class" && e.kind === "space"
    ? { ...e, occupants, occupantsBasis: { source: "owner_count" as const, justification: "Half the class at a time", approval: { status: approval, by: "Building official", tablePeople: 23 } }, values: ez } : e)));

  it("reach the zone, its emission and the 403.3 rate, and an approval still needed is said", () => {
    const r = run(change(12, "requested", { [EZ_HEATING_KEY]: 0.8, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air" }));
    expect(r.system.zones.find((z) => z.id === "z-class")).toMatchObject({ people: 12, ez: 0.8 });
    // Vbz = 10 × 12 + 0.12 × 900 = 228, so Voz = 228 / 0.8 = 285. Vou takes no Ez: 228 + 380 = 608
    // and Xs = 608 / 2,400. The classroom's 285 / 900 is the larger share, so Ev = 1 + 0.2533 − 0.3167.
    expect(r.equivalence.codeOutdoorAirCfm).toBeCloseTo(608 / (1 + 608 / 2400 - 285 / 900), 3);
    expect(said(r)).toContain("This outdoor air counts fewer people than the table in 101 classroom_5_8. 12 people entered, 11 fewer than the table's 23.");
    // Said once: the multi-zone result carries it, and this test passes it on.
    expect(r.issues.filter((i) => i.message.includes("fewer people than the table"))).toHaveLength(1);
    expect(said(r)).not.toContain("test that case too");
    expect(said(run(change(12, "approved")))).not.toContain("fewer people than the table");
    expect(said(run(change(30, "requested")))).not.toContain("fewer people than the table");
  });

  it("says when the supply case that doesn't govern mixes a room less well", () => {
    // The art room's cooling Ez of 0.7 makes cooling govern (380 / 0.7 = 543 cfm); the classroom mixes less well in heating.
    const m = change(12, "approved", { [EZ_HEATING_KEY]: 0.9, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air" });
    const art = m.elements["sp-art"] as Space;
    const r = run({ ...m, elements: { ...m.elements, "sp-art": { ...art, values: { [EZ_COOLING_KEY]: 0.7, [EZ_COOLING_REASON_KEY]: "Supply beside the return" } } } });
    expect(r.system.zones.map((z) => [z.id, z.ez])).toEqual([["z-art", expect.closeTo(0.7, 5)], ["z-class", 1]]);
    expect(said(r)).toContain("The balance uses the Ez of cooling supply, which sets the 403.3 outdoor air. With heating supply, air mixes less well in 101 classroom_5_8 (Ez 0.9, not 1): test that case too");
  });
});

it("counts no people in a room whose use has no rate per person, and says so", () => {
  const r = run(wing((els) => [...els.map((e) => (e.id === "z-class" && e.kind === "zone" ? { ...e, spaceIds: [...e.spaceIds, asElementId("sp-wc")] } : e)), room("sp-wc", "103", "toilet_public", 90, 10, 10)]));
  expect(r.system.zones.find((z) => z.id === "z-class")).toMatchObject({ people: 23, areaFt2: expect.closeTo(1000, 6) });
  expect(said(r)).toContain("No people are counted in 103 toilet_public: 403.3 has no rate per person for its use");
  expect(r.equivalence.outcome).toBe("passes");
});

it("saves a design, refuses a bad one in words, and runs the saved one on the model as it is", () => {
  const save = (design: object) => executeCommand(wing(), commandSchema.parse({ type: "save_catalog_entry", entry: { ...design, type: "iaq_design", name: "Art wing" } }));
  expect(() => save({ ...DESIGN, contaminants: [{ id: "mystery" }] })).toThrow(/Give it a name and a unit/);
  const kept = save(DESIGN);
  if (!kept.ok) throw new Error(kept.error.message);
  expect(kept.model.elements[catalogElementId("iaq_design", "Art wing")]).toMatchObject({ kind: "service_catalog" });
  const calcs = new CalcRegistry().register(...INDOOR_AIR_QUALITY_CALCS);
  const of = (model: ModelState, args: object) => {
    const r = calcs.run({ calc: "mech.indoor_air_quality", inputs: args, model });
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.run;
  };
  const saved = of(kept.model, { saved: "Art wing" });
  expect(saved.values).toEqual(of(kept.model, { design: DESIGN }).values);
  expect(saved.values.find((v) => v.key === "equivalence")?.value).toBe("passes");
  const lower = { ...kept.model, elements: { ...kept.model.elements, rtu: placed("rtu", "unit", "RTU-1", -20, { supply_cfm: 2400, outdoor_cfm: 910 }) } };
  expect(of(lower, { saved: "Art wing" }).values.find((v) => v.key === "proposed_oa_cfm")?.value).toBe(910);
  expect(of(kept.model, { saved: "Other" }).issues[0]?.message).toContain('No indoor air quality design named "Other"');
});
