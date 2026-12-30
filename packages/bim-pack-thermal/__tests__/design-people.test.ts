// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Every load path counts the people a room is designed for: the kernel's
 * design count, whole and rounded up. A use whose table gives no density has
 * nobody in it, and only a room with nothing to go on takes a general default.
 */
import { asElementId, occupancyOf, SPACE_ROLE_KEY, type BimElement, type ModelState, type Space, type SpaceUseRef } from "@permitzip/bim-kernel";
import { compileModelToEpJson, DEFAULT_OCCUPANTS_PER_M2, evaluateAnalyticalDesignDaySpaces, extractThermalEnvelopeAndAssumptions, resolveSpaceInternalLoads } from "../src";

const core = { version: 1, authoredRev: {} };
const M = 1000;
const LIBRARY = "builtin:space-uses";
const use = (useId: string, name: string, per1000Ft2?: number): SpaceUseRef => ({ libraryId: LIBRARY, useId, name, rates: [], ...(per1000Ft2 === undefined ? {} : { occupantsPerM2: per1000Ft2 / 92.90304 }) });
const OFFICE = use("office_space", "Office space", 5);
const STORAGE = use("storage", "Storage rooms");

/** Rooms of 6 m × 5 m in a row. */
function model(...rooms: readonly Partial<Space>[]): ModelState {
  const elements: BimElement[] = [
    { ...core, id: asElementId("L1"), kind: "level", name: "L1", elevationMm: 0, buildingStory: true } as BimElement,
    ...rooms.map((more, i): Space => {
      const x = i * 6 * M;
      return { ...core, id: asElementId(`R${i + 1}`), kind: "space", number: `10${i + 1}`, name: "Room", levelId: asElementId("L1"), bounds: { kind: "outline", outline: [{ x, y: 0 }, { x: x + 6 * M, y: 0 }, { x: x + 6 * M, y: 5 * M }, { x, y: 5 * M }] }, origin: { kind: "drawn" }, ceilingHeightMm: 2700, ...more };
    }),
  ];
  return { modelId: "design-people", revision: 1, elements: Object.fromEntries(elements.map((e) => [e.id, e])) } as unknown as ModelState;
}
const roomOf = (m: ModelState, id: string): Space => {
  const space = m.elements[asElementId(id)];
  if (space?.kind !== "space") throw new Error(id);
  return space;
};
const loadsOf = (more: Partial<Space>) => {
  const m = model(more);
  return resolveSpaceInternalLoads(m, roomOf(m, "R1"), 30);
};
/** The people EnergyPlus is given, by room. */
const simulated = (m: ModelState): Record<string, unknown> => {
  const { epJson, zoneNameToSpaceId } = compileModelToEpJson(m);
  const people = (epJson as Record<string, Record<string, Record<string, unknown>> | undefined>).People ?? {};
  return Object.fromEntries([...zoneNameToSpaceId].map(([zone, id]) => [id, people[`People_${zone}`]?.number_of_people ?? 0]));
};

describe("the people in a room's loads", () => {
  it("are the design count: density × area rounded up to whole people", () => {
    // 30 m² = 322.9 ft² × 5 / 1,000 = 1.61 → 2.
    const m = model({ use: OFFICE });
    expect(occupancyOf(m.elements, "R1")?.designPeople).toBe(2);
    expect(loadsOf({ use: OFFICE })).toMatchObject({ occupants: 2, sources: { occupants: "space_use" } });
    expect(loadsOf({ use: OFFICE })).not.toHaveProperty("occupantsNote");
  });

  it("are the same in EnergyPlus, the assumptions report and the quick estimate", () => {
    const m = model({ use: OFFICE }, { use: STORAGE }, { use: OFFICE, occupants: 7 });
    const design = { R1: 2, R2: 0, R3: 7 };
    expect(simulated(m)).toEqual(design);
    expect(Object.fromEntries(extractThermalEnvelopeAndAssumptions(m).spaceAssumptions.map((r) => [r.spaceId, r.occupants]))).toEqual(design);
    // The quick estimate has no count to read: the same rooms with the counts typed come out the same.
    const typed = model({ use: OFFICE, occupants: 2 }, { use: STORAGE, occupants: 0 }, { use: OFFICE, occupants: 7 });
    const peaks = (from: ModelState) => evaluateAnalyticalDesignDaySpaces({ model: from }).spaces.map((s) => [s.spaceId, s.coolingTotalW, s.heatingTotalW]);
    expect(peaks(m)).toEqual(peaks(typed));
  });

  it("are nobody where the table gives the use no density, in words that name the table", () => {
    for (const [id, name] of [["storage", "Storage rooms"], ["toilet_public", "Toilet rooms (public)"], ["corridor", "Corridors"]] as const) {
      const loads = loadsOf({ use: use(id, name) });
      expect(loads).toMatchObject({ occupants: 0, sources: { occupants: "space_use" } });
      expect(loads.occupantsNote).toBe(`IMC 2021 403.3.1.1 (not verified) gives "${name}" no occupant density and no people are entered, so nobody is counted. Enter the people if the room is occupied.`);
    }
    const [row] = extractThermalEnvelopeAndAssumptions(model({ use: STORAGE })).spaceAssumptions;
    expect(row?.occupantNote).toMatch(/nobody is counted/);
    // It isn't a guess, so it isn't a warning.
    expect(compileModelToEpJson(model({ use: STORAGE })).warnings.join(" ")).not.toMatch(/People in/);
  });

  it("are a general default, with a warning that names the room, only when nothing says how many", () => {
    const general = Number((DEFAULT_OCCUPANTS_PER_M2 * 30).toFixed(3));
    const noUse = {};
    const bare = { use: use("conference_meeting", "Conference and meeting rooms") };
    const unlisted = { use: { ...use("example.lab", "Example lab"), libraryId: "example-code-table" } };
    for (const [room, words] of [[noUse, /^No use and no people count are given/], [bare, /was set without its table's occupant density/], [unlisted, /isn't in a table on file here/]] as const) {
      const loads = loadsOf(room);
      expect(loads).toMatchObject({ occupants: general, sources: { occupants: "ashrae_default" } });
      expect(loads.occupantsNote).toMatch(words);
      expect(loads.occupantsNote).toMatch(/a general office density \(default\) is assumed/);
    }
    const warned = compileModelToEpJson(model(noUse, { use: OFFICE }, noUse)).warnings.filter((w) => w.startsWith("People in"));
    expect(warned).toEqual([`People in 101 Room, 103 Room: ${loadsOf(noUse).occupantsNote}`]);
  });

  it("are a typed count exactly as typed, whatever the use", () => {
    for (const occupants of [0, 1, 7, 250]) {
      for (const more of [{}, { use: OFFICE }, { use: STORAGE }]) {
        const loads = loadsOf({ ...more, occupants });
        expect(loads).toMatchObject({ occupants, sources: { occupants: "authored" } });
        expect(loads).not.toHaveProperty("occupantsNote");
      }
    }
  });

  it("are none in a return plenum, whatever is typed on it", () => {
    for (const more of [{}, { use: OFFICE }, { occupants: 9 }]) {
      const loads = loadsOf({ ...more, values: { [SPACE_ROLE_KEY]: "plenum" } });
      expect(loads).toMatchObject({ occupants: 0, totalOutdoorAirM3PerS: 0, sources: { occupants: "authored" } });
      expect(loads).not.toHaveProperty("occupantsNote");
    }
  });
});

it("sizes heating at the room heating setpoint independently of cooling", () => {
  const rooms = model({ use: OFFICE, values: { "mechanical.heating_setpoint_c": 20 } });
  const run = (indoorCoolingTempC: number, indoorHeatingTempC?: number) => evaluateAnalyticalDesignDaySpaces({
    model: rooms, indoorCoolingTempC, ...(indoorHeatingTempC !== undefined ? { indoorHeatingTempC } : {}),
  }).spaces[0]!.airflowBasis;
  const room = run(24);
  const summer = run(28);
  const winter = run(24, 22);
  expect(room.roomHeatingW).toBeGreaterThan(0);
  // At 20 °C, 50% RH and sea level the dry-air density is about 1.19020 kg/m³.
  expect(room.heatingM3PerS).toBeCloseTo(room.roomHeatingW / (1.19020 * 1006 * 18.9), 6);
  expect(summer.heatingM3PerS).toBe(room.heatingM3PerS);
  expect(run(24, 20)).toEqual(room);
  expect(winter.heatingM3PerS).toBeGreaterThan(room.heatingM3PerS);
  expect(winter.coolingM3PerS).toBe(room.coolingM3PerS);
});

it("uses each room's cooling setpoint for the air density that converts its loads to supply airflow", () => {
  const rooms = model({ use: OFFICE, values: { "mechanical.cooling_setpoint_c": 26 } }, { use: OFFICE });
  const run = (indoorCoolingTempC?: number) => evaluateAnalyticalDesignDaySpaces({
    model: rooms, ...(indoorCoolingTempC !== undefined ? { indoorCoolingTempC } : {}),
  }).spaces;
  const [warm, standard] = run();
  const [override] = run(26);
  const [, control] = run(23.9);
  // At 26 °C and 50% RH the dry-air density is about 1.16037 kg/m³.
  expect(warm!.airflowBasis.coolingM3PerS).toBeCloseTo(warm!.airflowBasis.roomCoolingSensibleW / (1.16037 * 1006 * 11.1), 6);
  expect(warm!.airflowBasis).toEqual(override!.airflowBasis);
  expect(warm!.supplyAirflowM3PerS).toBe(override!.supplyAirflowM3PerS);
  expect(standard!.airflowBasis).toEqual(control!.airflowBasis);
  expect(warm!.airflowBasis.coolingSupplyTempC).toBeGreaterThan(standard!.airflowBasis.coolingSupplyTempC);
});
