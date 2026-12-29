// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { drawingCaps, buildSheetSceneFor, sceneToSvg, lengthText, HOST_VOID_POINT, type BimElement, findImpactedSheets, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ARCHITECTURE_PACK, compartmentReport, compartmentSheetSpec, COMPARTMENT_SHEET_ID, type Compartment, type CompartmentOptions, type CompartmentReport } from "../src";

beforeAll(() => installFirstPartyAddOns());

const wall = (elementId: string, a: readonly [number, number], b: readonly [number, number], heightMm = 4000, typeId = "w1h"): Command => ({
  type: "create_element", kind: "wall", elementId, levelId: "L1", typeId, size: { thicknessMm: 200, heightMm }, placement: { kind: "line", start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] } },
}) as unknown as Command;
const room = (spaceId: string, x: number, y: number): Command => ({ type: "place_space_in_walls", spaceId, levelId: "L1", number: spaceId.toUpperCase(), name: "", seed: { x, y } }) as unknown as Command;
const zone = (zoneId: string, spaceIds: readonly string[], purpose = "fire_area"): Command => ({ type: "create_zone", zoneId, name: zoneId, purpose, spaceIds }) as unknown as Command;
const types: readonly Command[] = [["w1h", 1], ["w2h", 2], ["plain", null]].map(([typeId, h]) => ({ type: "create_element_type", typeId, name: typeId, forKinds: ["wall"], values: h === null ? {} : { "arch.fire_resistance": h, "arch.listing": `Test ${h}` } }) as unknown as Command);
/** Three rooms in a row, 6 m by 5 m on the wall lines: R1 | R2 | R3, with the wall between R1 and R2 at x 6,000 and R2 and R3 at x 12,000. */
const shell = (partition12 = wall("p12", [6000, 0], [6000, 5000]), partition23 = wall("p23", [12000, 0], [12000, 5000]), southHeight = 4000): readonly Command[] => [
  ...types, wall("s", [0, 0], [18000, 0], southHeight), wall("e", [18000, 0], [18000, 5000]), wall("n", [18000, 5000], [0, 5000]), wall("w", [0, 5000], [0, 0]), partition12, partition23,
  room("r1", 3000, 2500), room("r2", 9000, 2500), room("r3", 15000, 2500),
];
function model(...commands: Command[]): ModelState {
  return withUpgradePolicy(() => true, () => { const m = twoLevels("compartments"); for (const c of commands) m.ok(c); return m.head; });
}
function read(m: ModelState, options?: CompartmentOptions): CompartmentReport {
  const out = compartmentReport(m, options);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const only = (r: CompartmentReport): Compartment => { const [c] = r.compartments; if (!c) throw new Error("no compartment"); return c; };
const side = (c: Compartment, id: string | null) => { const s = c.sides.find((x) => x.elementId === id); if (!s) throw new Error(`no side ${id}`); return s; };

function withShaft(m: ModelState, check: (cut: ModelState) => void) {
  const pack = definePack({ id: "zz", name: "Shaft", version: "1.0.0", kernel: "^" + PACK_CONTRACT_VERSION }, [
    contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: () => null }]),
  ]);
  const shaft = { kind: "zz.shaft", id: "shaft", version: 1, authoredRev: {}, hostId: "f2" } as unknown as BimElement;
  withPackSet(PackSet.create([ARCHITECTURE_PACK, pack]), () => {
    check({ ...m, elements: { ...m.elements, shaft } });
  });
}

describe("compartmentReport", () => {
  it("credits the numeric type rating even when the wall carries a different text rating", () => {
    const base = model(...shell(), zone("A", ["r1"]));
    const wall = base.elements.p12;
    if (wall?.kind !== "wall") throw new Error("Expected the first partition");
    const mixed = { ...wall, values: { ...wall.values, "arch.fire_rating": "45 min" } };
    const report = read({ ...base, elements: { ...base.elements, p12: mixed } });
    expect(side(only(report), "p12")).toMatchObject({ hours: 1, from: "type" });
  });

  it("takes the walls round two rooms, and leaves out the one between them", () => {
    const r = read(model(...shell(), zone("A", ["r1", "r2"]), zone("B", ["r3"])), { wallHours: 1 });
    const [a, b] = r.compartments;
    if (!a || !b) throw new Error("two compartments");
    expect(a.sides.map((s) => s.elementId).sort()).toEqual(["n", "p23", "s", "w"]);
    // Faces inside 200 mm walls: 5,800 along each room, 4,800 across.
    expect(side(a, "s").lengthMm).toBeCloseTo(11600, 6);
    expect(side(a, "p23")).toMatchObject({ built: "wall", hours: 1, from: "type", gapAboveMm: 0, issues: [], beyond: [{ kind: "compartment", id: "B" }] });
    expect(side(a, "p23").lengthMm).toBeCloseTo(4800, 6);
    expect(side(a, "s").beyond).toEqual([{ kind: "nothing_modeled" }]);
    expect(r.shared).toEqual([{ between: ["A", "B"], elementIds: ["p23"] }]);
    expect([a.problems, b.problems, r.unassignedRoomIds]).toEqual([[], [], []]);
  });

  it("compares only with the hours it is given", () => {
    const m = model(...shell(), zone("A", ["r1"]));
    expect(side(only(read(m)), "p12").issues).toEqual([]);
    expect(side(only(read(m, { wallHours: 1 })), "p12").issues).toEqual([]);
    expect(side(only(read(m, { wallHours: 2 })), "p12").issues).toEqual(["under_rated"]);
    expect(read(m).unassignedRoomIds).toEqual(["r2", "r3"]);
    expect(side(only(read(m)), "p12").beyond).toEqual([{ kind: "room", id: "r2", name: "R2" }]);
    expect(compartmentReport(m, { wallHours: 0 })).toEqual({ refused: "wallHours must be above 0 hours." });
  });

  it("names a wall with no rating, and one that stops short of the floor above", () => {
    const c = only(read(model(...shell(wall("p12", [6000, 0], [6000, 5000], 2700, "plain")), zone("A", ["r1"]))));
    // 4,000 to Level 2, less 2,700.
    expect(side(c, "p12")).toMatchObject({ hours: null, from: null, gapAboveMm: 1300, issues: ["no_rating", "stops_short"] });
  });

  it("counts the thickness of a floor drawn above the wall", () => {
    const floor = { type: "create_element", kind: "slab", elementId: "f2", levelId: "L2", size: { thicknessMm: 250 }, placement: { kind: "area", outline: [{ x: -100, y: -100 }, { x: 18100, y: -100 }, { x: 18100, y: 5100 }, { x: -100, y: 5100 }] } } as unknown as Command;
    const c = (h: number, ...more: Command[]) => side(only(read(model(...shell(wall("p12", [6000, 0], [6000, 5000], h)), zone("A", ["r1"]), ...more))), "p12");
    expect(c(3750)).toMatchObject({ gapAboveMm: 250, issues: ["stops_short"] });
    expect(c(3750, floor)).toMatchObject({ gapAboveMm: 0, issues: [] });
    expect(c(3700, floor)).toMatchObject({ gapAboveMm: 50, issues: ["stops_short"] });
  });

  it("measures the largest gap across a partial, offset or pierced floor", () => {
    const ring = (y0: number, y1: number, left = 5200, right = 6800) =>
      [{ x: left, y: y0 }, { x: right, y: y0 }, { x: right, y: y1 }, { x: left, y: y1 }];
    const scene = (placement: object, baseOffsetMm = 0) => {
      const floor = { type: "create_element", kind: "slab", elementId: "f2", levelId: "L2", size: { thicknessMm: 250 },
        baseOffsetMm, placement: { kind: "area", outline: ring(-100, 5100), ...placement } } as unknown as Command;
      return model(...shell(wall("p12", [6000, 0], [6000, 5000], 3750)), zone("A", ["r1"]), floor);
    };
    const gap = (m: ModelState) => side(only(read(m)), "p12");
    const sheet = (m: ModelState) => {
      const spec = compartmentSheetSpec(m, { template: COMPARTMENT_SHEET_ID, options: {} } as never);
      if ("refused" in spec) throw new Error(spec.refused);
      return spec.sections?.find(s => s.title === "To sort out")?.rows.find(r => r[1] === "p12")?.[2];
    };
    const intact = scene({});
    expect(gap(intact)).toMatchObject({ gapAboveMm: 0, issues: [] });
    expect(sheet(intact)).toBeUndefined();
    expect(gap(scene({}, 125))).toMatchObject({ gapAboveMm: 125, issues: ["stops_short"] });
    for (const floor of [scene({ outline: ring(2000, 3000) }), scene({ holes: [ring(800, 1200, 5600, 6400)] }), scene({ holes: [ring(0, 5000, 5500, 6500)] })]) {
      expect(gap(floor)).toMatchObject({ gapAboveMm: 250, issues: ["stops_short"] });
      expect(sheet(floor)).toMatch(/Stops .* below the floor above/);
    }
    withShaft(intact, cut => {
      expect(gap(cut)).toMatchObject({ gapAboveMm: null, issues: ["height_unknown"] });
      expect(sheet(cut)).toMatch(/height/i);
    });
  });

  it.each([["r1", "r2"], ["r2", "r1"]])("prints the known gap beside the shaft warning in room order %s, %s", (first, second) => {
    const m = model(...shell(undefined, undefined, 3750), zone("A", [first, second]),
      { type: "create_element", kind: "slab", elementId: "f2", levelId: "L2", size: { thicknessMm: 250 }, placement: { kind: "area",
        outline: [{ x: 0, y: -100 }, { x: 5900, y: -100 }, { x: 5900, y: 5000 }, { x: 0, y: 5000 }] } } as unknown as Command,
      { type: "create_sheet", sheetId: "sh", number: "A-900", name: "Compartments", discipline: "architecture" } as unknown as Command,
      { type: "add_field_block", itemId: "b", sheetId: "sh", at: { x: 20, y: 20 }, block: { template: "X", title: "X", calc: { template: COMPARTMENT_SHEET_ID, options: {} } } } as unknown as Command);
    withShaft({ ...m, settings: { ...m.settings, unitSystem: "metric" } }, cut => {
      const south = side(only(read(cut)), "s");
      expect(south.gapAboveMm).toBe(250);
      expect([...south.issues].sort()).toEqual(["height_unknown", "stops_short"]);
      const spec = compartmentSheetSpec(cut, { template: COMPARTMENT_SHEET_ID, options: {} } as never);
      if ("refused" in spec) throw new Error(spec.refused);
      const text = spec.sections?.find(s => s.title === "To sort out")?.rows.find(r => r[1] === "s")?.[2];
      expect(text).toContain("Stops " + lengthText(250, "metric"));
      expect(text).toContain("height could not be checked");
      const svg = sceneToSvg(buildSheetSceneFor(cut, "sh", { projectName: "Compartments" }));
      expect(svg).toContain(drawingCaps("Stops " + lengthText(250, "metric")));
    });
  });

  it("lists a door crossing the end of an outline even when its centre is outside", () => {
    const drawn = { type: "create_zone", zoneId: "D", name: "D", purpose: "fire_area", outline: { levelId: "L1",
      outline: [{ x: 100, y: 100 }, { x: 5900, y: 100 }, { x: 5900, y: 2500 }, { x: 100, y: 2500 }] } } as unknown as Command;
    const door = { type: "add_architecture", levelId: "L1", walls: [], rooms: [], casework: [],
      openings: [{ openingId: "door", wallId: "p12", kind: "door", offsetMm: 2600, widthMm: 900, heightMm: 2100, mark: "D" }] } as unknown as Command;
    expect(side(only(read(model(...shell(), door, drawn))), "p12").openings).toMatchObject([{ id: "door", issues: ["no_rating"] }]);
  });

  it("lists doors and holes in the wall on their own ratings", () => {
    const opening = (openingId: string, kind: string, offsetMm: number) => ({ type: "add_architecture", levelId: "L1", walls: [], rooms: [], casework: [], openings: [{ openingId, wallId: "p12", kind, offsetMm, widthMm: 900, heightMm: 2100, mark: openingId }] }) as unknown as Command;
    const m = model(...shell(), opening("D1", "door", 1500), opening("D2", "door", 3500), { type: "set_element_values", elementIds: ["D1"], values: { "arch.fire_rating": "45 min" } } as unknown as Command, zone("A", ["r1"]));
    const got = (o: CompartmentOptions) => side(only(read(m, o)), "p12").openings.map((d) => [d.id, d.hours, d.from, d.issues]);
    expect(got({ openingHours: 0.75 })).toEqual([["D1", 0.75, "element", []], ["D2", null, null, ["no_rating"]]]);
    expect(got({ openingHours: 1 })[0]).toEqual(["D1", 0.75, "element", ["under_rated"]]);
  });

  it("asks for each rating's source only when told which parameter holds it", () => {
    const m = model(...shell(), zone("A", ["r1"]), { type: "set_element_values", elementIds: ["w"], values: { "arch.fire_resistance": 2, "arch.listing": "" } } as unknown as Command);
    const c = only(read(m, { evidenceKey: "arch.listing" }));
    expect(side(c, "p12")).toMatchObject({ evidence: "Test 1", issues: [] });
    expect(side(c, "w")).toMatchObject({ hours: 2, from: "element", evidence: null, issues: ["no_evidence"] });
    expect(side(only(read(m)), "w").issues).toEqual([]);
  });

  it("reports a separation line as not built, and a drawn outline's open stretch as no wall", () => {
    const split = { type: "split_space", spaceId: "r1", separatorId: "line", childIds: ["r1a", "r1b"], line: { start: { x: 3000, y: 100 }, end: { x: 3000, y: 4900 } } } as unknown as Command;
    const half = read(model(...shell(), split, zone("A", ["r1a"])));
    expect(side(only(half), "line")).toMatchObject({ built: "line_only", hours: null, issues: ["not_built"], beyond: [{ kind: "room", id: "r1b" }] });
    expect(half.unassignedRoomIds).toEqual(["r1b", "r2", "r3"]);
    // Both halves together: the line is inside.
    expect(only(read(model(...shell(), split, zone("A", ["r1a", "r1b"])))).sides.map((s) => s.elementId)).not.toContain("line");
    // Drawn on the faces of R1, but its east edge at x 5,000 where nothing stands.
    const drawn = { type: "create_zone", zoneId: "D", name: "D", purpose: "fire_area", outline: { levelId: "L1", outline: [{ x: 100, y: 100 }, { x: 5000, y: 100 }, { x: 5000, y: 4900 }, { x: 100, y: 4900 }] } } as unknown as Command;
    const d = only(read(model(...shell(), drawn)));
    expect(side(d, null)).toMatchObject({ built: "nothing", lengthMm: 4800, issues: ["not_built"], at: { x: 5000, y: 2500 } });
    expect(side(d, "s").lengthMm).toBeCloseTo(4900, 6);
  });

  it("doesn't compare outside walls when told not to, and still lists them", () => {
    const m = model(...shell(), zone("A", ["r1"]));
    const c = only(read(m, { wallHours: 2, skipOutside: true }));
    expect(side(c, "w")).toMatchObject({ hours: 1, issues: [] });
    expect(side(c, "p12").issues).toEqual(["under_rated"]);
  });

  it("measures a top floor wall to the roof level", () => {
    const top = model(...shell(), { type: "create_level", levelId: "RF", name: "Roof", elevationMm: 7500 } as unknown as Command, zone("A", ["r1"]));
    const { L2: _none, ...rest } = top.elements;
    // 7,500 to the roof, less a 4,000 wall.
    expect(side(only(read({ ...top, elements: rest } as ModelState)), "p12")).toMatchObject({ gapAboveMm: 3500, issues: ["stops_short"] });
  });

  it("says when a room is in two compartments, has no walls, or is gone", () => {
    const m = model(...shell(), { type: "create_space", spaces: [{ spaceId: "loose", number: "L", name: "", levelId: "L1", outline: [{ x: 30000, y: 0 }, { x: 33000, y: 0 }, { x: 33000, y: 3000 }, { x: 30000, y: 3000 }] }] } as unknown as Command, zone("A", ["r1", "loose"]), zone("B", ["r2"]), zone("C", []),
      // The model keeps a room in one listed compartment, but one drawn as an outline can still lie over it.
      { type: "create_zone", zoneId: "D", name: "D", purpose: "fire_area", outline: { levelId: "L1", outline: [{ x: 100, y: 100 }, { x: 5900, y: 100 }, { x: 5900, y: 4900 }, { x: 100, y: 4900 }] } } as unknown as Command);
    const kinds = read(m).compartments.map((c) => c.problems.map((p) => p.problem));
    expect(kinds).toEqual([["room_in_two", "room_has_no_walls"], [], ["no_rooms"], ["room_in_two"]]);
    const { r2: _gone, ...rest } = m.elements;
    expect(read({ ...m, elements: rest } as ModelState).compartments[1]?.problems.map((p) => p.problem)).toEqual(["room_missing", "no_rooms"]);
  });

  it("goes stale when a wall's type loses its rating or a door is added", () => {
    const sheet: readonly Command[] = [
      { type: "create_sheet", sheetId: "sh", number: "A-900", name: "X", discipline: "architecture", titleBlock: "ansi_b_mutinybim" } as unknown as Command,
      { type: "add_field_block", itemId: "b", sheetId: "sh", at: { x: 20, y: 20 }, block: { template: "X", title: "X", calc: { template: COMPARTMENT_SHEET_ID, options: { wallHours: 1 } } } } as unknown as Command,
    ];
    const start = [...shell(), zone("A", ["r1"]), ...sheet];
    const before = model(...start);
    const spec = compartmentSheetSpec(before, { template: COMPARTMENT_SHEET_ID, options: { wallHours: 1 } } as never);
    expect("refused" in spec ? spec.refused : spec.sections?.map((s) => s.title)).toEqual(["Rooms", "Boundary walls", "Rooms in no compartment"]);
    const stale = (c: Command) => [...findImpactedSheets(before, model(...start, c))].map((x) => (typeof x === "string" ? x : x.sheetId));
    expect(stale({ type: "set_element_type", elementIds: ["p12"], typeId: "plain" } as unknown as Command)).toContain("sh");
    expect(stale({ type: "add_architecture", levelId: "L1", walls: [], rooms: [], casework: [], openings: [{ openingId: "D9", wallId: "p12", kind: "door", offsetMm: 1500, widthMm: 900, heightMm: 2100, mark: "D9" }] } as unknown as Command)).toContain("sh");
  });

  it("refuses options it doesn't know", () => {
    const m = model(...shell(), zone("A", ["r1"]));
    expect(compartmentSheetSpec(m, { template: COMPARTMENT_SHEET_ID, options: { hours: 1 } } as never)).toEqual({ refused: expect.stringContaining("hours is not an option") });
    expect(compartmentReport(m, { ids: ["r1"] })).toEqual({ refused: "r1 isn't a zone in this model." });
  });
});
