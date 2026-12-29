/**
 * @jest-environment node
 *
 * Two units share a room by their own ducted diffusers. Each one's ceiling
 * plenum return is drawn as a link from the unit's supply port to a return
 * grille. A return grille supplies no air, so it says nothing about the share.
 *
 * Hand arithmetic, IMC 2021 (Rp cfm/person, Ra cfm/ft²), Ez 1, D 1:
 *   Classroom  1,000 ft², 30 people: 10 × 30 + 0.12 × 1,000 = 420; RTU-1 1,500 cfm
 *   Conference   500 ft², 25 people:  5 × 25 + 0.06 ×   500 = 155; RTU-1 400 cfm, RTU-2 200 cfm
 *   Office     1,000 ft²,  5 people:  5 ×  5 + 0.06 × 1,000 =  85; RTU-2 1,200 cfm
 *   RTU-1: 155 × 400 / 600 = 103.333. Vou 523.333, Vps 1,900, Xs 0.275439, Zpz 420 / 1,500 = 0.28,
 *          Ev = 1 + 0.275439 − 0.28 = 0.995439, Vot 525.73
 *   RTU-2: 155 × 200 / 600 = 51.667. Vou 136.667, Vps 1,400, Xs 0.097619, Zpz 51.667 / 200 = 0.258333,
 *          Ev = 1 + 0.097619 − 0.258333 = 0.839286, Vot 162.84
 */
import { pinSpaceUse } from "@permitzip/bim-calc";
import { asElementId, DEFAULT_SETTINGS, registeredVentilationReader, type BimElement, type ModelState, type PartConnector, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { BUILTIN_SPACE_USES, SPACE_USE_LIBRARY_ID, SPACE_USE_RATE_TARGETS } from "@permitzip/bim-library";
import { evaluateMultiZoneSystemFromModel } from "../src";
import { supplyOutletsOf } from "../src/automation/airflow";

const FT = 304.8;
const L1 = asElementId("L1");
const base = { version: 1, authoredRev: {} } as const;

const port = (id: string, systemKind: string, flowDirection: "in" | "out", extra: Partial<PartConnector> = {}): PartConnector => ({ id, label: id, domain: "duct", systemKind, position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 254, flowDirection, ...extra });
const partType = (id: string, category: PartTypeDefinition["category"], connectors: PartConnector[]): BimElement => ({
  ...base, id: asElementId(id), kind: "part_type",
  definition: { familyName: id, typeName: id, category, typeParams: [], typeValues: {}, instanceParams: [{ name: "airflow", label: "Airflow", kind: "number", unit: "cfm" }], connectors, geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" } },
});
const TYPES = [
  partType("t-unit", "mechanical_equipment", [port("sa1", "supply_air", "out"), port("sa2", "supply_air", "out"), port("ra", "return_air", "in"), port("oa", "outside_air", "in")]),
  partType("t-diffuser", "air_terminal", [port("neck", "supply_air", "in", { flow: { param: "airflow" } })]),
  // Open above the ceiling, as a plenum return grille is drawn.
  partType("t-return", "air_terminal", [port("face", "return_air", "out", { openAsDesigned: true })]),
  // A supply mouth that only gives air out takes none from a unit.
  partType("t-mouth", "air_terminal", [port("room", "supply_air", "out", { openAsDesigned: true })]),
  // Supply and return in one frame: the link's connector says which it carries.
  partType("t-combined", "air_terminal", [port("neck", "supply_air", "in", { flow: { param: "airflow" } }), port("face", "return_air", "out")]),
  // A neck above the ceiling and the open face below it, both supply air.
  partType("t-faced", "air_terminal", [port("neck", "supply_air", "in", { flow: { param: "airflow" } }), port("room", "supply_air", "out", { openAsDesigned: true })]),
  partType("t-two-necks", "air_terminal", [port("a", "supply_air", "in", { flow: 200 }), port("b", "supply_air", "in", { flow: 100 })]),
];

const room = (id: string, name: string, useId: string, x: number, widthFt: number, occupants: number): BimElement => {
  const row = BUILTIN_SPACE_USES.find((u) => u.id === useId);
  const use = row && pinSpaceUse(SPACE_USE_LIBRARY_ID, row, SPACE_USE_RATE_TARGETS);
  if (!use || typeof use === "string") throw new Error(useId);
  const [x0, x1, d] = [x * FT, (x + widthFt) * FT, 50 * FT];
  return { ...base, id: asElementId(id), kind: "space", number: "", name, levelId: L1, use, occupants, bounds: { kind: "outline", outline: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: d }, { x: x0, y: d }] }, origin: { kind: "drawn" } };
};
const part = (id: string, typeId: string, xFt: number, values: PartInstance["values"], links?: PartInstance["links"]): PartInstance => ({ ...base, id: asElementId(id), kind: "part", typeId: asElementId(typeId), levelId: L1, position: { x: xFt * FT, y: 25 * FT }, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values, ...(links ? { links } : {}) });
const to = (elementId: string, at: string) => ({ elementId: asElementId(elementId), port: at });
const link = (id: string, unitId: string, members: readonly (readonly [string, string])[]): BimElement => ({ ...base, id: asElementId(id), kind: "service_link", trade: "mechanical", role: "branch", source: { elementId: asElementId(unitId), port: "sa1", positions: [] }, members: members.map(([elementId, connector]) => ({ elementId: asElementId(elementId), connector })), description: "" });
const zone = (id: string, spaceIds: readonly string[], servedBy: string): BimElement => ({ ...base, id: asElementId(id), kind: "zone", name: id, purpose: "thermal", spaceIds: spaceIds.map(asElementId), servedBy: asElementId(servedBy) });

function model(...more: readonly BimElement[]): ModelState {
  const all: readonly BimElement[] = [
    { ...base, id: L1, kind: "level", name: "Level 1", elevationMm: 0 }, ...TYPES,
    room("class", "Classroom", "classroom_5_8", 0, 20, 30), room("conf", "Conference", "conference_meeting", 20, 10, 25), room("office", "Office", "office_space", 30, 20, 5),
    part("rtu-1", "t-unit", -50, { outdoor_cfm: 550 }, { sa1: to("sd-1", "neck"), sa2: to("sd-2", "neck") }),
    part("rtu-2", "t-unit", -100, { outdoor_cfm: 150 }, { sa1: to("sd-3", "neck"), sa2: to("sd-4", "neck") }),
    part("sd-1", "t-diffuser", 5, { airflow: 1500 }, { neck: to("rtu-1", "sa1") }),
    part("sd-2", "t-diffuser", 22, { airflow: 400 }, { neck: to("rtu-1", "sa2") }),
    part("sd-3", "t-diffuser", 26, { airflow: 200 }, { neck: to("rtu-2", "sa1") }),
    part("sd-4", "t-diffuser", 40, { airflow: 1200 }, { neck: to("rtu-2", "sa2") }),
    part("rg-1", "t-return", 23, {}), part("rg-2", "t-return", 27, {}),
    zone("Z1", ["class", "conf"], "rtu-1"), zone("Z2", ["office"], "rtu-2"),
  ];
  const elements = Object.fromEntries([...all, ...more].map((el) => [el.id, el]));
  return { modelId: "return-link", revision: 0 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS };
}
const RETURNS = [link("lk-1", "rtu-1", [["rg-1", "face"]]), link("lk-2", "rtu-2", [["rg-2", "face"]])];
const system = (m: ModelState, unitId: string) => evaluateMultiZoneSystemFromModel(m.elements, asElementId(unitId), { standard: "imc" });
const noteOf = (m: ModelState, zoneId: string): string => registeredVentilationReader()?.zone(m.elements, asElementId(zoneId))?.systemNote ?? "";

describe("a return grille on a link from a unit's supply port", () => {
  it.each([
    { id: "t-faced", expected: ["sd-1", "sd-2"] },
    { id: "t-unit", expected: [] },
  ])("omits supply through soft-deleted $id and watches for restoration", ({ id, expected }) => {
    const { elements } = model(part("sd-9", "t-faced", 24, { airflow: 400 }), link("lk-9", "rtu-1", [["sd-9", "neck"]]));
    const deleted = { ...elements[id]!, deleted: true };
    const { outlets, reads } = supplyOutletsOf({ ...elements, [id]: deleted }, "rtu-1");
    expect(outlets.map(o => o.id)).toEqual(expected);
    expect(reads.has(asElementId(id))).toBe(true);
    expect(supplyOutletsOf(elements, "rtu-1").outlets.find(o => o.id === "sd-9")?.cfm).toBeCloseTo(400);
  });

  it("leaves the split of a shared room, and both units' Ev and Vot, as the ducted diffusers say", () => {
    const m = model(...RETURNS);
    const [first, second] = [system(m, "rtu-1"), system(m, "rtu-2")];
    expect(first).toMatchObject({ unitComparison: "meets" });
    expect(first.zones.map((z) => [z.zoneId, z.primaryAirflowVpzCfm])).toEqual(expect.arrayContaining([["class", 1500], ["conf", 400]]));
    expect(first.zones.find((z) => z.zoneId === "conf")?.vozCfm).toBeCloseTo(103.333, 3);
    expect(first.ev).toBeCloseTo(0.995439, 5);
    expect(first.votCfm).toBeCloseTo(523.3333 / 0.995439, 2);
    expect(second).toMatchObject({ unitComparison: "short" });
    expect(second.zones.find((z) => z.zoneId === "conf")?.vozCfm).toBeCloseTo(51.667, 3);
    expect(second.ev).toBeCloseTo(0.839286, 5);
    expect(second.votCfm).toBeCloseTo(136.6667 / 0.839286, 2);
    expect(noteOf(m, "Z1")).toMatch(/Conference is shared with RTU-2\. RTU-1 brings 66\.7% of the supply air there/);
    // The same as with no return link at all.
    for (const id of ["rtu-1", "rtu-2"]) expect(system(m, id)).toEqual(system(model(), id));
  });

  it("isn't a supply outlet, but a change to it is read again", () => {
    const m = model(...RETURNS, part("wm-1", "t-mouth", 24, {}), part("cm-1", "t-combined", 25, { airflow: 90 }), link("lk-3", "rtu-1", [["wm-1", "room"], ["cm-1", "face"]]));
    const { outlets, reads } = supplyOutletsOf(m.elements, "rtu-1");
    expect(outlets.map((o) => o.id)).toEqual(["sd-1", "sd-2"]);
    expect([...reads]).toEqual(expect.arrayContaining(["lk-1", "rg-1", "t-return", "wm-1"]));
  });

  it("keeps watching a planned diffuser on a service link without attributing supply to a room", () => {
    const diffuser = part("sd-9", "t-diffuser", 24, { airflow: 400 });
    const supply = link("lk-9", "rtu-1", [["sd-9", "neck"]]);
    const planned = model({ ...diffuser, planned: {} }, supply);
    const { outlets, reads } = supplyOutletsOf(planned.elements, "rtu-1");
    expect(reads.has(diffuser.id)).toBe(true);
    expect(outlets.map(o => o.id)).toEqual(["sd-1", "sd-2"]);
    expect(supplyOutletsOf(model(diffuser, supply).elements, "rtu-1").outlets).toContainEqual(expect.objectContaining({ id: "sd-9", spaceId: "conf" }));
  });

  it("credits only the neck a link names", () => {
    const flowOf = (typeId: string, ...at: string[]) => {
      const m = model(part("sd-9", typeId, 24, { airflow: 400 }), link("lk-9", "rtu-1", at.map((c) => ["sd-9", c] as const)));
      return supplyOutletsOf(m.elements, "rtu-1").outlets.find((o) => o.id === "sd-9")?.cfm;
    };
    expect(flowOf("t-faced", "neck")).toBeCloseTo(400, 6);
    // Linked at the open face: the neck's 400 cfm isn't known to come from this unit.
    expect(flowOf("t-faced", "room")).toBeNull();
    expect(flowOf("t-two-necks", "a")).toBeNull();
    expect(flowOf("t-two-necks", "a", "b")).toBeCloseTo(300, 6);
  });

  it("a supply diffuser on the link with no airflow still leaves the share unknown, and is named", () => {
    const m = model(RETURNS[0] as BimElement, part("sd-5", "t-diffuser", 28, {}), link("lk-2", "rtu-2", [["rg-2", "face"], ["sd-5", "neck"]]));
    expect(system(m, "rtu-1").zones.find((z) => z.zoneId === "conf")?.vozCfm).toBeCloseTo(155, 3);
    expect(noteOf(m, "Z1")).toMatch(/Its whole need is counted for RTU-1, because the model doesn't say how much of the supply air there each one brings: SD-5 has no usable supply airflow\./);
    expect(system(m, "rtu-2").unitComparison).toBe("unknown");
    expect(JSON.stringify(system(m, "rtu-2"))).toMatch(/SD-5/);
  });
});
