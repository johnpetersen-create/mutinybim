// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, computeSolarPosition, findImpactedSheets, withUpgradePolicy, type Command, type ModelState, type Room, type Space } from "@permitzip/bim-kernel";
import { ROOF_SURFACE_FACE_ROW } from "../src/kinds";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { SUN_HOURS_SHEET, SUN_HOURS_SHEET_ID, parseSunPoints, sunHours, type SunHours, type SunHoursOptions } from "../src";

beforeAll(() => installFirstPartyAddOns());

const wall = (elementId: string, start: [number, number], end: [number, number], heightMm: number) => ({ type: "create_element", kind: "wall", elementId, levelId: "G", placement: { kind: "line", start: { x: start[0], y: start[1] }, end: { x: end[0], y: end[1] } }, size: { heightMm, thicknessMm: 100 } });
const SITE = { type: "set_site_location", location: { latitudeDeg: 40, longitudeDeg: -75, timeZoneOffsetHours: -5 } };
/** A 3 m wall 200 m long along the x axis, alone on a level far above the fixture. */
function model(...more: object[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    const t = twoLevels("sun-hours");
    for (const c of [{ type: "create_level", levelId: "G", name: "Terrace", elevationMm: 100_000 }, wall("W", [-100_000, 0], [100_000, 0], 3000), ...more]) t.ok(c as Command);
    return t.head;
  });
}
function read(m: ModelState, options: SunHoursOptions): SunHours {
  const out = sunHours(m, options);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const at = (name: string, x: number, y: number, heightMm?: number) => ({ name, at: { x, y }, levelId: "G", ...(heightMm === undefined ? {} : { heightMm }) });

describe("the sun's place in the sky", () => {
  // NREL's worked example for its Solar Position Algorithm (NREL/TP-560-34302): 17 October 2003, 12:30:30, UTC-7.
  it("is within half a degree of a published example", () => {
    const sun = computeSolarPosition({ latitudeDeg: 39.742476, longitudeDeg: -105.1786, timeZoneOffsetHours: -7, dayOfYear: 290, localTimeHours: 12 + 30.5 / 60 });
    expect(Math.abs(sun.altitudeDeg - (90 - 50.11162))).toBeLessThan(0.5);
    expect(Math.abs(sun.azimuthTrueDeg - 194.34024)).toBeLessThan(0.5);
  });
});

describe("sunHours", () => {
  it("shades the strip north of a wall at noon, as far as the wall's height over the tangent of the sun", () => {
    // Around the equinox at 40° north the noon sun stands near 50°, so a 3 m wall throws 3 / tan 50° = 2.52 m.
    const noon = { date: "2027-03-21", from: "12:00", to: "12:10" };
    const out = read(model(SITE), { ...noon, places: [at("in the shadow", 0, 2300), at("past it", 0, 2750), at("south", 0, -500), at("on the wall's shadow line, raised", 0, 2300, 500)] });
    expect(out.sun[0]?.altitudeDeg).toBeGreaterThan(49.5);
    expect(out.sun[0]?.altitudeDeg).toBeLessThan(50.8);
    expect(out.places.map((p) => p.hours > 0)).toEqual([false, true, true, true]);
  });

  it("gives a clear place every hour the sun is up, and names when", () => {
    const out = read(model(SITE), { date: "2027-06-21", places: [at("clear", 0, -90_000)] });
    // Day length at 40° north on the solstice is close to 14.8 h between centres on the horizon.
    expect(out.possibleHours).toBeGreaterThan(14.5);
    expect(out.possibleHours).toBeLessThan(15.2);
    expect(out.places[0]?.hours).toBeCloseTo(out.possibleHours, 9);
    expect(out.places[0]?.periods).toHaveLength(1);
  });

  // An 8 m deep roof, 100 m long, its eaves 3 m up and rising 2 in 1, under a noon sun near 26.6° on 21 December.
  const roof = (form: string): object => ({ type: "create_element", kind: "architecture.roof", elementId: "R", levelId: "G", placement: { kind: "area", outline: [{ x: -50_000, y: 0 }, { x: 50_000, y: 0 }, { x: 50_000, y: 8000 }, { x: -50_000, y: 8000 }] }, values: { "architecture.roof_form": form, "architecture.slope_rise": 2, "architecture.slope_direction_deg": 90, "architecture.base_offset_mm": 3000 } });
  const winterNoon = { date: "2027-12-21", from: "12:00", to: "12:10" };

  it.each([
    // The ridge is 11.1 m up at y = 4 m, so its shadow ends near 26 m. Flat at half height it would end near 22 m.
    ["gable", 24_000, 27_500],
    ["hip", 24_000, 27_500],
    // The high edge is 19.1 m up at y = 8 m, so its shadow ends near 46 m. Flat at half height it would end near 30 m.
    ["shed", 42_000, 48_500],
  ])("shades with a %s roof's own slopes, and says so", (form, inShade, inSun) => {
    const out = read(model(SITE, roof(form)), { ...winterNoon, places: [at("in the shadow", 0, inShade), at("past it", 0, inSun)] });
    expect(out.places.map((p) => p.hours > 0)).toEqual([false, true]);
    expect(out.notCounted).toContain("Roofs shade with their own slopes. A roof whose shape can't be read casts no shade.");
    expect(out.notCounted.join(" ")).not.toMatch(/taken as flat|Left out/);
  });

  it("keeps the usable faces in the shade count and distinguishes partial from empty geometry", () => {
    const original = ROOF_SURFACE_FACE_ROW.planarFacets!;
    const facets = jest.spyOn(ROOF_SURFACE_FACE_ROW, "planarFacets");
    const options = { ...winterNoon, places: [at("in the shadow", 0, 24_000)] };
    try {
      facets.mockImplementation((el, elements, whole) => [...(original(el, elements, whole) ?? []), []]);
      const partial = read(model(SITE, roof("gable")), options);
      expect(partial.places[0]?.hours).toBe(0);
      expect(partial.notCounted.at(-1)).toBe("Some faces left out. The others still shade: roof R.");
      facets.mockReturnValue([]);
      const empty = read(model(SITE, roof("gable")), options);
      expect(empty.places[0]?.hours).toBeGreaterThan(0);
      expect(empty.notCounted.at(-1)).toBe("Left out, its shape can't be read: roof R.");
    } finally {
      facets.mockRestore();
    }
  });

  it("names a roof it leaves out because its shape can't be read", () => {
    const m = model(SITE, roof("gable"));
    const lost = { ...m, elements: { ...m.elements, R: { ...m.elements.R, levelId: "gone" } } } as unknown as ModelState;
    const options = { ...winterNoon, places: [at("in the shadow", 0, 24_000)] };
    const out = read(lost, options);
    expect(out.places[0]?.hours).toBeGreaterThan(0);
    expect(out.notCounted).toContain("Left out, its shape can't be read: roof R.");
    const bare = { ...m, elements: { ...m.elements, R: { ...m.elements.R, outline: [] }, R2: { ...m.elements.R, id: "R2", levelId: "gone" } } } as unknown as ModelState;
    expect(read(bare, options).notCounted.at(-1)).toBe("Left out, their shapes can't be read: roofs R, R2.");
    // With shade from round the building asked for, too.
    expect(read(lost, { ...options, context: {} }).notCounted).toContain("Left out, its shape can't be read: roof R.");
  });

  it("names collapsed roofs in both the answer and sheet even when their elevations are readable", () => {
    const m = model(SITE, roof("shed"));
    const outline = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }];
    const damaged = { ...m, elements: {
      ...m.elements,
      R: { ...m.elements.R, outline },
      R2: { ...m.elements.R, kind: "other.roof", id: "R2", outline },
    } } as unknown as ModelState;
    const warning = "Left out, their shapes can't be read: roofs R, R2.";
    const out = read(damaged, { ...winterNoon, places: [at("Test", 0, 24_000)] });
    expect(out.places[0]?.hours).toBeGreaterThan(0);
    expect(out.notCounted).toContain(warning);
    const sheet = SUN_HOURS_SHEET.build(damaged, { options: { ...winterNoon, points: "Test = 0, 24000", levelId: "G" } });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.citations?.[0]?.note).toContain(warning);
  });

  it("turns with true north", () => {
    const noon = { date: "2027-03-21", from: "12:00", to: "12:10", places: [at("north", 0, 1000), at("south", 0, -1000)] };
    expect(read(model(SITE), noon).places.map((p) => p.hours > 0)).toEqual([false, true]);
    // With plan north facing true south, the sun comes from the top of the plan.
    expect(read(model(SITE, { type: "set_true_north", angleDeg: 180 }), noon).places.map((p) => p.hours > 0)).toEqual([true, false]);
  });

  it("averages an area on a grid, clear of its openings", () => {
    const slab = { type: "create_element", kind: "slab", elementId: "S", levelId: "G", placement: { kind: "area", outline: [{ x: 0, y: 50 }, { x: 4000, y: 50 }, { x: 4000, y: 6050 }, { x: 0, y: 6050 }], holes: [[{ x: 1500, y: 4050 }, { x: 2500, y: 4050 }, { x: 2500, y: 5050 }, { x: 1500, y: 5050 }]] }, size: { thicknessMm: 200 } };
    const out = read(model(SITE, slab), { date: "2027-03-21", from: "12:00", to: "12:10", gridMm: 500, places: [{ over: "S" }] });
    const p = out.places[0];
    expect(p?.points).toHaveLength(96 - 4);
    // Rows 0.3, 0.8, 1.3, 1.8 and 2.3 m from the wall are in its 2.5 m shadow: 5 rows of 12.
    expect(p?.points.filter((q) => q.hours === 0)).toHaveLength(40);
    expect([p?.minHours, p?.maxHours]).toEqual([0, 1 / 6]);
    expect(p?.hours).toBeCloseTo((52 / 92) * (1 / 6), 9);
  });

  it.each([
    [{ places: [] }, /at least one place/],
    [{ date: "2027-02-30" }, /isn't one/],
    [{ from: "15:00", to: "09:00" }, /the earlier one first/],
    [{ places: [{ over: "nothing" }] }, /isn't a slab, room or zone/],
    [{ places: [{ at: { x: 0, y: 0 }, levelId: "nowhere" }] }, /isn't a level/],
    [{ stepMinutes: 0 }, /between 1 and 60/],
    [{ gridMm: Infinity }, /grid/],
    [{ places: [at("invalid", NaN, 0)] }, /coordinates/],
    [{ places: [at("invalid", 0, 0, Infinity)] }, /height/],
  ])("refuses %j in plain words", (more, words) => {
    const out = sunHours(model(SITE), { date: "2027-03-21", places: [at("p", 0, 0)], ...more });
    expect("refused" in out ? out.refused : "").toMatch(words);
  });

  it("refuses a site with no location, and says when it guessed the clock", () => {
    const none = sunHours(model(), { date: "2027-03-21", places: [at("p", 0, 0)] });
    expect("refused" in none ? none.refused : "").toMatch(/no location/);
    expect(read(model({ type: "set_site_location", location: { latitudeDeg: 40, longitudeDeg: -75 } }), { date: "2027-03-21", places: [at("p", 0, 0)] }).site).toMatchObject({ timeZoneOffsetHours: -5, timeZoneAssumed: true });
  });
});

describe("the sun hours block", () => {
  it("reads points typed as text", () => {
    expect(parseSunPoints("Bench = 1200, 3400, 450; Door = 0, -5", "G")).toEqual([{ name: "Bench", at: { x: 1200, y: 3400 }, levelId: "G", heightMm: 450 }, { name: "Door", at: { x: 0, y: -5 }, levelId: "G" }]);
    for (const bad of ["", "Bench", "Bench = 1", "Bench = 1, x", "= 1, 2"]) expect(parseSunPoints(bad, "G")).toBeNull();
  });

  it("prints an area under the name given with it, and watches the area", () => {
    const slab = { type: "create_element", kind: "slab", elementId: "S", levelId: "G", placement: { kind: "area", outline: [{ x: 0, y: 50 }, { x: 4000, y: 50 }, { x: 4000, y: 6050 }, { x: 0, y: 6050 }] }, size: { thicknessMm: 200 } };
    const out = SUN_HOURS_SHEET.build(model(SITE, slab), { options: { date: "2027-06-21", over: "Terrace = S, S" } });
    if ("refused" in out) throw new Error(out.refused);
    expect(out.sections?.[0]?.rows.map((r) => r[0])).toEqual(["Terrace", "S"]);
    expect(out.reads).toEqual(["S", "S"]);
  });

  it("prints places, and marks the sheet when a wall is added or the site moves", () => {
    const options = { date: "2027-03-21", from: "12:00", to: "12:10", points: "North = 0, 1000; South = 0, -1000", levelId: "G" };
    const out = SUN_HOURS_SHEET.build(model(SITE), { options });
    if ("refused" in out) throw new Error(out.refused);
    expect(out.sections?.[0]?.rows).toEqual([["North", "0.0", "", "", "Never"], ["South", "0.2", "", "", "12:00 to 12:10"]]);
    const sheet = [SITE, { type: "create_sheet", sheetId: "A1", number: "A-1", name: "Sun", discipline: "architecture" }, { type: "add_field_block", itemId: "b", sheetId: "A1", at: { x: 10, y: 10 }, block: { template: "Sun", title: "SUN", calc: { template: SUN_HOURS_SHEET_ID, options } } }];
    const hit = (more: object): string[] => findImpactedSheets(model(...sheet), model(...sheet, more)).map((s) => s.sheetId);
    expect(hit(wall("W2", [0, -2000], [5000, -2000], 6000))).toContain("A1");
    expect(hit({ type: "set_site_location", location: { latitudeDeg: 60, longitudeDeg: -75, timeZoneOffsetHours: -5 } })).toContain("A1");
  });
});

describe("direct sun on real geometry", () => {
  it("rejects an invalid site instead of counting sunlight at a fallback location", () => {
    const m = model(SITE);
    const site = Object.values(m.elements).find(el => el.kind === "site");
    if (!site?.location) throw Error("Expected the project site");
    const invalid = { ...site, location: { ...site.location, latitudeDeg: NaN } };
    const out = sunHours({ ...m, elements: { ...m.elements, [site.id]: invalid } }, {
      date: "2027-03-21", places: [at("invalid", 0, 0)],
    });
    expect(out).toMatchObject({ refused: expect.stringMatching(/latitude/) });
  });

  it("refuses the next area when it would cross the shared sampling budget", () => {
    const slab = { type: "create_element", kind: "slab", elementId: "S", levelId: "G",
      placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }] }, size: { thicknessMm: 200 } };
    const out = sunHours(model(SITE, slab), { date: "2027-03-21", places: [at("bench", 0, 0), { over: "S" }], gridMm: 100 });
    expect(out).toMatchObject({ refused: expect.stringMatching(/2500 points/) });
  });

  it("counts the shadow of a distant east wall while the sun is low", () => {
    const dawn = { date: "2027-03-21", from: "06:10", to: "06:20", places: [at("west", 0, -25000)] };
    expect(read(model(SITE), dawn).places[0]?.hours).toBeCloseTo(1 / 6);
    const screen = wall("east", [550000, -100000], [550000, 100000], 30000);
    expect(read(model(SITE, screen), dawn).places[0]?.hours).toBe(0);
  });

  it("measures a native room at its placed floor and omits the shaft", () => {
    const m = model(SITE);
    const rect = (x: number, w: number) => [{ x, y: 500 }, { x: x + w, y: 500 }, { x: x + w, y: 2500 }, { x, y: 2500 }];
    const outline = rect(0, 3000);
    const holes = [rect(1000, 1000).reverse().map(p => ({ ...p, y: p.y === 500 ? 750 : 2250 }))];
    const room: Room = { kind: "room", id: asElementId("R"), version: 1, authoredRev: {}, name: "Deck", number: "101", areaSqM: 4.5, outline,
      placement: { kind: "area", levelId: asElementId("G"), offsetMm: 3200, vertical: "bottom", outline, holes } };
    const space: Space = { kind: "space", id: asElementId("A"), name: "Derived", number: "A", version: 1, authoredRev: {},
      levelId: asElementId("G"), origin: { kind: "from_room", roomId: room.id }, bounds: { kind: "rooms", roomIds: [room.id] } };
    const own: Space = { ...space, id: asElementId("B"), origin: { kind: "drawn" }, bounds: { kind: "outline", outline } };
    const options = { date: "2027-03-21", from: "12:00", to: "12:10", places: ["R", "A", "B"].map(over => ({ over, heightMm: 100 })) };
    const out = read({ ...m, elements: { ...m.elements, R: room, A: space, B: own } }, options);
    expect(out.places[0]?.points).toHaveLength(4);
    expect(out.places[0]?.minHours).toBeCloseTo(1 / 6);
    expect(out.places[1]?.points).toEqual(out.places[0]?.points);
    expect(out.places[2]?.points).toHaveLength(6);
    expect(out.places[2]?.minHours).toBe(0);
    expect(sunHours({ ...m, elements: { ...m.elements, A: space } }, { ...options, places: [{ over: "A" }] })).toHaveProperty("refused");
  });

  it("counts a real window separately from direct sun and opaque wall", () => {
    const window = { type: "create_hosted", elementId: "window", kind: "opening", openingType: "window", mark: "W1", hostId: "W", s: 100000, side: 1, size: { widthMm: 1200, heightMm: 1500 } };
    const out = read(model(SITE, window), { date: "2027-03-21", from: "12:00", to: "12:10", places: [at("glass", 0, 1200), at("wall", 3000, 1200), at("open", 0, -1000)] });
    expect(out.places.map(p => p.hours)).toEqual([1 / 6, 0, 1 / 6]);
    expect(out.places.map(p => p.throughGlassHours)).toEqual([1 / 6, 0, 0]);
  });
});
