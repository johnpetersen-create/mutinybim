// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A room's use can come from a firm's own code table, with its own ids. It
 * takes the people, lights and equipment defaults of the built-in use it
 * stands for: by a stated link, or by the exact name of the code table's row.
 */
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ModelState, type Space, type SpaceUseRef } from "@permitzip/bim-kernel";
import { toSI } from "@permitzip/bim-units";
import { extractThermalEnvelopeAndAssumptions, libraryUseLoads, resolveSpaceInternalLoads, SPACE_GAIN_PARAM, SPACE_THERMAL_PARAM } from "../src";

const L1 = asElementId("L1");
const AREA_M2 = toSI(1000, "ft2");
const table = (id: string, name: string, more: Partial<SpaceUseRef> & { readonly builtinUseId?: string } = {}): SpaceUseRef => ({ libraryId: "example-code-table", useId: `example.${id}`, name, rates: [], ...more });

function loadsOf(use: SpaceUseRef, values?: Space["values"]) {
  const space: Space = { id: asElementId("sp-1"), kind: "space", version: 1, authoredRev: {}, number: "101", name: "Room", levelId: L1, bounds: { kind: "none" }, origin: { kind: "drawn" }, use, ...(values ? { values } : {}) };
  const level: BimElement = { id: L1, kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
  const model: ModelState = { modelId: "library-use", revision: 0 as ModelState["revision"], elements: { [L1]: level, [space.id]: space }, connections: [], settings: DEFAULT_SETTINGS };
  return resolveSpaceInternalLoads(model, space, AREA_M2);
}
const builtin = (useId: string) => loadsOf({ libraryId: "builtin:space-uses", useId, name: useId, rates: [] });

describe("defaults for a use from another library", () => {
  it.each([
    ["Gym, stadium, arena (play area)", "gym_play_area"],
    ["Office spaces", "office_space"],
    ["Conference rooms", "conference_meeting"],
    ["Classrooms (age 9 plus)", "classroom_9_plus"],
    ["Kitchens (cooking)", "kitchen_cooking"],
    ["Corridors", "corridor"],
    ["Toilet rooms — public", "toilet_public"],
    ["Storage rooms", "storage"],
  ])("the table row %s takes the people, lights and equipment of %s", (name, useId) => {
    const own = loadsOf(table("row", name));
    const like = builtin(useId);
    expect(own.gains).toEqual(like.gains);
    expect(own.gains.people.heatW.source).toBe("space_use");
    expect([own.lightingW, own.equipmentW, own.occupants]).toEqual([like.lightingW, like.equipmentW, like.occupants]);
    expect(own.sources).toEqual(like.sources);
    expect(own.citations).toEqual(like.citations);
    expect(own.use).toMatchObject({ name, builtinUseId: useId, matchedBy: "name" });
  });

  it("a gym floor is 369 W per person, not office work", () => {
    expect(loadsOf(table("gym", "Gym, stadium, arena (play area)")).gains.people.heatW.value).toBe(369);
  });

  it("reads a name without regard to case, spacing or the kind of dash, and guesses at nothing else", () => {
    expect(loadsOf(table("a", "TOILET ROOMS -  PUBLIC")).use).toMatchObject({ builtinUseId: "toilet_public" });
    for (const name of ["Gym", "Office", "Conference", "Open office spaces", "Gym, stadium, arena"]) {
      const loads = loadsOf(table("b", name));
      expect(loads.use).toEqual({ name, problem: expect.stringContaining(`"${name}"`) });
      expect(loads.gains.people.heatW).toMatchObject({ value: 120, source: "default", unverified: true });
      expect(loads.sources).toMatchObject({ lighting: "ashrae_default", equipment: "ashrae_default" });
    }
  });

  it("a stated link comes before the name, and a link to no built-in use is reported, not guessed around", () => {
    const linked = loadsOf(table("c", "Office spaces", { builtinUseId: "gym_play_area" }));
    expect(linked.use).toEqual({ name: "Office spaces", builtinUseId: "gym_play_area", builtinName: "Gym, stadium and arena play areas", matchedBy: "link" });
    expect(linked.gains.people.activity).toBe("exercise");
    const broken = loadsOf(table("d", "Office spaces", { builtinUseId: "gym_floor" }));
    expect(broken.use).toMatchObject({ problem: expect.stringContaining('"gym_floor"') });
    expect(broken.gains.people.heatW.source).toBe("default");
  });

  it("uses the linked defaults even when the library id for the row is another built-in id", () => {
    const kitchen = table("prep", "Prep room", { useId: "storage", builtinUseId: "kitchen_cooking" });
    const linked = loadsOf(kitchen);
    expect(linked.use).toMatchObject({ builtinUseId: "kitchen_cooking", matchedBy: "link" });
    // 1,000 ft² × 0.99 W/ft² (ASHRAE 90.1-2019 Table 9.6.1) and 3 W/ft² (COMNET food preparation).
    expect(linked).toMatchObject({ lightingW: 990, equipmentW: 3000, citations: builtin("kitchen_cooking").citations });
    const pinned = { ...kitchen, parameterRates: [{ key: "mechanical.lighting_power_density", per: "area", value: 4 }] };
    const own = loadsOf(pinned);
    expect(own.lpdWPerM2).toBe(4);
    expect(own.citations?.lighting).toBeUndefined();
    expect(own.equipmentW).toBe(3000);
  });

  it("does not fall back to an unrelated built-in id when the stated link is broken", () => {
    const broken = loadsOf(table("prep", "Prep room", { useId: "storage", builtinUseId: "missing" }));
    expect(broken.use).toMatchObject({ problem: expect.stringContaining('"missing"') });
    expect(broken.sources).toMatchObject({ lighting: "ashrae_default", equipment: "ashrae_default" });
    expect(builtin("storage")).toMatchObject({ lightingW: 430, equipmentW: 200 });
  });

  it("values stated on the room and rates pinned with the use still win", () => {
    const stated = loadsOf(table("gym", "Office spaces", { occupantsPerM2: 0.2 }), { [SPACE_THERMAL_PARAM.lightingWPerM2]: 5, [SPACE_THERMAL_PARAM.plugLoadWPerM2]: 3, [SPACE_GAIN_PARAM.peopleHeatW]: 150 });
    expect(stated).toMatchObject({ lpdWPerM2: 5, plugLoadWPerM2: 3, sources: { lighting: "authored", equipment: "authored", occupants: "space_use" } });
    // 0.2 × 92.9 m² = 18.58: a design count is whole people, rounded up.
    expect(stated.occupants).toBe(Math.ceil(0.2 * AREA_M2));
    expect(stated.gains.people.heatW).toMatchObject({ value: 150, source: "authored" });
    const pinned = loadsOf({ ...table("office", "Office spaces"), parameterRates: [{ key: "mechanical.lighting_power_density", per: "area", value: 4 }] } as SpaceUseRef);
    expect(pinned.lpdWPerM2).toBe(4);
    // The table's own rate is not the built-in use's, so it doesn't take its citation.
    expect(pinned.citations?.lighting).toBeUndefined();
  });

  it("a built-in use is matched by its own id", () => {
    expect(builtin("office_space").use).toEqual({ name: "office_space", builtinUseId: "office_space", builtinName: "Office space", matchedBy: "id" });
  });
});

it("reads the same library uses, gains and sources as the full envelope schedule on a mixed floor", () => {
  const core = { version: 1, authoredRev: {} };
  function room(n: number, overrides: Partial<Space>): Space {
    const x = n * 5000;
    return {
      ...core, kind: "space", id: asElementId(`R${n}`), number: String(n), name: "Room", levelId: L1, ceilingHeightMm: 3000,
      origin: { kind: "drawn" }, use: table("work", "Office spaces"),
      bounds: { kind: "outline", outline: [{ x, y: 0 }, { x: x + 4000, y: 0 }, { x: x + 4000, y: 5000 }, { x, y: 5000 }] },
      ...overrides,
    };
  }
  const records: BimElement[] = [
    { ...core, id: L1, kind: "level", name: "Level 1", elevationMm: 0 },
    room(1, { number: "10", values: { [SPACE_GAIN_PARAM.peopleHeatW]: 145, [SPACE_THERMAL_PARAM.lightingWPerM2]: 4 } }),
    room(2, { use: table("custom", "Custom use", { builtinUseId: "kitchen_cooking" }) }),
    room(3, { use: table("custom", "Custom use", { builtinUseId: "missing" }) }),
    room(4, { use: table("custom", "Custom use", { useId: "storage" }) }),
    room(5, { values: { "space.role": "plenum" } }),
    room(6, { bounds: { kind: "none" } }),
    room(7, {}),
    room(8, { parentId: asElementId("R7") }),
    { ...core, id: asElementId("LP"), kind: "load_point", connectionType: "", values: { va: 1000 }, anchor: { kind: "space", id: asElementId("R2") } },
  ];
  const model: ModelState = { modelId: "floor", revision: 0 as ModelState["revision"], elements: Object.fromEntries(records.map((el) => [el.id, el])), connections: [], settings: DEFAULT_SETTINGS };
  const rows = libraryUseLoads(model);
  // The 1,000 VA equipment load contributes 850 W over 20 m².
  expect(rows).toMatchObject([
    { spaceNumber: "2", use: { matchedBy: "link" }, equipmentSource: "load_point", epdWPerFt2: 3.95 },
    { spaceNumber: "3", use: { problem: expect.stringContaining("missing") } },
    { spaceNumber: "8", use: { matchedBy: "name" } },
    { spaceNumber: "10", wattsPerPerson: 145, lightingSource: "authored" },
  ]);
  const full = extractThermalEnvelopeAndAssumptions(model).spaceAssumptions;
  expect(rows).toEqual(full.filter((s) => s.use && !("matchedBy" in s.use && s.use.matchedBy === "id"))
    .map(({ spaceId, spaceNumber, use, gains, lpdWPerFt2, lightingSource, epdWPerFt2, equipmentSource }) =>
      ({ spaceId, spaceNumber, use, wattsPerPerson: gains.people.heatW.value, lpdWPerFt2, lightingSource, epdWPerFt2, equipmentSource })));
});
