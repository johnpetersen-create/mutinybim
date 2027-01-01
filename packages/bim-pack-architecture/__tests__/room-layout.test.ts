// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { findImpactedSheets, kindRowOf, OutlineGrid, partDefinition, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { checkRoomLayout, proposeRoomLayout, ROOM_LAYOUT_SHEET, ROOM_LAYOUT_SHEET_ID, type LayoutPiece, type RoomLayoutCheck } from "../src";
import { readRoomLayout } from "../src/room-layout";

beforeAll(() => installFirstPartyAddOns());

/**
 * A 5 × 4 m room inside 200 mm walls, on wall lines 5.2 × 4.2 m apart. A 900 mm door in the south wall, its
 * middle 1 m from the west wall line, opens in.
 */
const wall = (id: string, x1: number, y1: number, x2: number, y2: number) => ({
  type: "create_element", kind: "wall", elementId: id, levelId: "G", placement: { kind: "line", start: { x: x1, y: y1 }, end: { x: x2, y: y2 } }, size: { thicknessMm: 200, heightMm: 2700 },
});
function office(...more: object[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    const t = twoLevels("room-layout");
    for (const c of [
      { type: "create_level", levelId: "G", name: "Ground", elevationMm: 20_000 },
      wall("S", 0, 0, 5200, 0), wall("E", 5200, 0, 5200, 4200), wall("N", 5200, 4200, 0, 4200), wall("W", 0, 4200, 0, 0),
      { type: "add_architecture", levelId: "G", walls: [], rooms: [], casework: [], openings: [{ openingId: "D1", wallId: "S", kind: "door", offsetMm: 1000, widthMm: 900, heightMm: 2100, mark: "D1" }] },
      { type: "create_space", spaces: [{ spaceId: "R", number: "101", name: "Office", levelId: "G", outline: [{ x: 100, y: 100 }, { x: 5100, y: 100 }, { x: 5100, y: 4100 }, { x: 100, y: 4100 }] }] },
      ...more,
    ]) t.ok(c as Command);
    return t.head;
  });
}
const piece = (id: string, x: number, y: number, more: Partial<LayoutPiece> = {}): LayoutPiece =>
  ({ id, label: id, at: { x, y }, widthMm: 1600, depthMm: 800, heightMm: 740, baseMm: 0, rotationDeg: 0, ...more });
function check(...args: Parameters<typeof checkRoomLayout>): RoomLayoutCheck {
  const out = checkRoomLayout(...args);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const kinds = (out: RoomLayoutCheck) => out.pieces.map((p) => [p.id, p.status, p.clashes.map((c) => `${c.kind}:${c.with}`)]);

describe("proposeRoomLayout", () => {
  it("reads a hidden survey's whole body only once, when the first place is tried", () => {
    const surface = (id: string, role: "existing" | "proposed", elevationMm: number) => ({
      type: "civil.build_grading_surface", id, name: id, role, linearUnit: "m", levelId: "G", featureLineIds: [],
      spotPoints: [2000, 3200].flatMap((xMm) => [1500, 2600].map((yMm) => ({ xMm, yMm, elevationMm }))),
    });
    const model = office(surface("survey", "existing", 20_500), surface("proposal", "proposed", 19_000));
    const row = kindRowOf(model.elements.survey!.kind)!;
    const solid = jest.spyOn(row, "solid");
    const reads = () => solid.mock.calls.filter(([el, ctx]) => el.id === "survey" && ctx.whole).length;
    try {
      const reader = readRoomLayout(model, { spaceId: "R" });
      if ("refused" in reader) throw new Error(reader.refused);
      expect(reads()).toBe(0);
      for (const x of [2500, 4300, 2500]) {
        const body = reader.bodyOf(piece("desk", x, 2000));
        if ("refused" in body) throw new Error(body.refused);
        expect(reader.examine([body], reader.standing)).toMatchObject({ unread: x === 2500 ? ["survey"] : [] });
        expect(reads()).toBe(1);
      }
    } finally {
      solid.mockRestore();
    }
  });

  it("compares each place only with bodies near it, not with every body on the level", () => {
    const far = Array.from({ length: 12 }, (_, i) => wall(`far${i}`, 40_000 + i * 2000, 0, 40_000 + i * 2000, 4000));
    const near = jest.spyOn(OutlineGrid.prototype, "nearBox");
    try {
      const out = proposeRoomLayout(office(...far), { spaceId: "R", name: "near", stepMm: 500, items: [
        { key: "desk", label: "Desk", count: 1, widthMm: 1600, depthMm: 800, heightMm: 740, baseMm: 0, place: "open", clearFrontMm: 800, clearSideMm: 0 },
      ] });
      if ("refused" in out) throw new Error(out.refused);
      const looked = near.mock.results.map((r) => (r.value as readonly { id: string }[]).map((o) => o.id));
      // Each place looks up its body and its clear floor. Only the first lookup scans the whole level.
      expect(looked.length).toBeGreaterThan(10);
      expect(looked.flat()).toContain("S");
      expect(looked.flat().filter((id) => id.startsWith("far"))).toEqual([]);
    } finally {
      near.mockRestore();
    }
  });

  it("still finds a wall well beyond the room when a later piece reaches it at an angle", () => {
    const reader = readRoomLayout(office(wall("far", 20_000, 0, 20_000, 4000)), { spaceId: "R" });
    if ("refused" in reader) throw new Error(reader.refused);
    for (const x of [3000, 19_100]) {
      const body = reader.bodyOf(piece("desk", x, 2000, { rotationDeg: 45 }));
      if ("refused" in body) throw new Error(body.refused);
      const out = reader.examine([body], reader.standing);
      if ("refused" in out) throw new Error(out.refused);
      expect(out.pieces[0]?.clashes.map((c) => c.with)).toEqual(x === 3000 ? [] : [null, "far"]);
    }
  });

  it("refuses a dense grid before evaluating individual places", () => {
    const result = proposeRoomLayout(office(), {
      spaceId: "R", name: "dense", stepMm: 25,
      items: [{ key: "chair", label: "Chair", count: 1, widthMm: 500, depthMm: 500, heightMm: 900, baseMm: 0, place: "open", clearFrontMm: 0, clearSideMm: 0 }],
    });
    expect(result).toEqual({ refused: expect.stringContaining("more than 20000 places") });
  });
});

describe("checkRoomLayout", () => {
  it("keeps a clearance above the door band, at its own height", () => {
    const panel = partDefinition("High panel", { typeName: "A", category: "generic", geometry: [{ kind: "box", center: [0, 0, 40], size: [1200, 600, 80] }], typeParams: [], typeValues: {}, instanceParams: [],
      tagFields: ["mark"], connectors: [], source: { kind: "builtin", libraryVersion: "1" }, symbol: [{ kind: "rect", center: [0, 0], size: [1200, 600] }],
      clearances: [{ id: "service", name: "Service space", purpose: "service_access", face: "top", depth: 400 }] });
    // The 80 mm panel sits 2020 mm up, so its 400 mm of top clearance runs 2100 to 2500 mm, above the 50 to 2000 mm door band.
    const m = office({ type: "place_part", partId: "p", typeId: "t", levelId: "G", position: { x: 2500, y: 2000 }, offsetMm: 2020, rotationDeg: 0, mark: "P-1", partType: panel });
    const cabinet = piece("cabinet", 2500, 2000, { widthMm: 1000, depthMm: 400, heightMm: 200, baseMm: 2200 });
    expect(kinds(check(m, { spaceId: "R", pieces: [cabinet] }))).toEqual([["cabinet", "clash", ["part_clearance:p"]]]);
    expect(kinds(check(m, { spaceId: "R", pieces: [{ ...cabinet, id: "below", baseMm: 1000 }] }))).toEqual([["below", "clear", []]]);
    expect(kinds(check(m, { spaceId: "R", pieces: [{ ...cabinet, id: "above", baseMm: 2500 }] }))).toEqual([["above", "clear", []]]);
    // This one hangs above the door's swing and path, away from the panel.
    expect(kinds(check(m, { spaceId: "R", pieces: [{ ...cabinet, at: { x: 1000, y: 700 } }] }))).toEqual([["cabinet", "clear", []]]);
  });

  it("counts floor where two room outlines overlap once, so an overhang past both is not cancelled", () => {
    // Two 3 m deep rooms, x 0-3000 and 2000-4000 (a 1000 mm strip shared). The 1600 x 800 desk at (3500, 1500) runs to x = 4300.
    const base = office();
    const ring = (x1: number, x2: number) => [{ x: x1, y: 100 }, { x: x2, y: 100 }, { x: x2, y: 3100 }, { x: x1, y: 3100 }];
    const rooms = { ...base.elements, A: { kind: "room", id: "A", outline: ring(100, 3000), levelId: "G" }, B: { kind: "room", id: "B", outline: ring(2000, 4000), levelId: "G" } };
    const space = base.elements.R as unknown as { bounds: object };
    const model = { ...base, elements: { ...rooms, R: { ...space, bounds: { kind: "rooms", roomIds: ["A", "B"] } } } } as unknown as ModelState;
    // 300 mm past the union, across the full 800 mm width. The shared strip must not give that back.
    const over = check(model, { spaceId: "R", pieces: [piece("desk", 3500, 1500)] }).pieces[0];
    expect(check(model, { spaceId: "R", pieces: [piece("desk", 3500, 1500)], touchMm: 0 }).pieces[0]?.clashes).toContainEqual(
      expect.objectContaining({ kind: "outside_room", overlapMm2: 300 * 800 }),
    );
    expect(over?.clashes).toContainEqual({ kind: "outside_room", with: null, label: "Outside the room", overlapMm2: 240_000 });
    expect(kinds(check(model, { spaceId: "R", pieces: [piece("desk", 3000, 1500)] }))).toEqual([["desk", "clear", []]]);
    const tip = (x: number) => check(model, {
      spaceId: "R", touchMm: 20, pieces: [piece("table", x, 1500, { widthMm: 800, rotationDeg: 45 })],
    }).pieces[0]!;
    expect(tip(3454).status).toBe("clear");
    expect(tip(3457).clashes.map((c) => c.kind)).toEqual(["outside_room"]);
  });

  it("reads a part's clearance at its own height, so a wall cabinet above a low one is clear", () => {
    const panel = partDefinition("Floor panel", { typeName: "A", category: "generic", geometry: [{ kind: "box", center: [0, 0, 40], size: [1200, 600, 80] }], typeParams: [], typeValues: {}, instanceParams: [],
      tagFields: ["mark"], connectors: [], source: { kind: "builtin", libraryVersion: "1" }, symbol: [{ kind: "rect", center: [0, 0], size: [1200, 600] }],
      clearances: [{ id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: 304.8 }] });
    const m = office({ type: "place_part", partId: "p", typeId: "t", levelId: "G", position: { x: 2500, y: 2000 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", partType: panel });
    const uppers = piece("uppers", 2500, 2000, { widthMm: 1000, depthMm: 400, heightMm: 750, baseMm: 1400 });
    expect(kinds(check(m, { spaceId: "R", pieces: [uppers] }))).toEqual([["uppers", "clear", []]]);
    expect(kinds(check(m, { spaceId: "R", pieces: [{ ...uppers, id: "low", baseMm: 100, heightMm: 200 }] }))).toEqual([["low", "clash", ["part_clearance:p"]]]);
  });

  it("uses a hidden body's whole bounds and keeps uncertainty when it moves into the furniture", () => {
    // Ground G is 20 m above project zero. The proposal hides this survey's display mesh.
    const surface = (id: string, role: "existing" | "proposed", x: number, elevationMm: number) => ({
      type: "civil.build_grading_surface", id, name: id, role, linearUnit: "m", levelId: "G", featureLineIds: [],
      spotPoints: [x, x + 1200].flatMap((xMm) => [1500, 2600].map((yMm) => ({ xMm, yMm, elevationMm }))),
    });
    const read = (x: number, elevationMm: number) => {
      const m = office(surface("survey", "existing", x, elevationMm), surface("proposal", "proposed", x, 19_000));
      return check(m, { spaceId: "R", pieces: [piece("desk", 2500, 2000)] });
    };
    expect(read(30_000, 20_500).pieces[0]?.status).toBe("clear");
    expect(read(2000, 19_900).pieces[0]?.status).toBe("clear");
    const moved = read(2000, 20_500);
    expect(moved.unread).toContain("survey");
    expect(moved.pieces[0]?.status).toBe("unknown");
  });

  it("rechecks the kept desk and its clear floor against a hidden survey", () => {
    const surface = (id: string, role: "existing" | "proposed", y: number, elevationMm: number) => ({
      type: "civil.build_grading_surface", id, name: id, role, linearUnit: "m", levelId: "G", featureLineIds: [],
      spotPoints: [2000, 3200].flatMap((xMm) => [y, y + 400].map((yMm) => ({ xMm, yMm, elevationMm }))),
    });
    const read = (y: number) => proposeRoomLayout(office(
      { type: "create_element", kind: "component", elementId: "plan-desk-1", levelId: "G", category: "furniture", label: "Desk",
        placement: { kind: "point", position: { x: 2500, y: 2000 } }, size: { widthMm: 1600, depthMm: 800, heightMm: 740 } },
      surface("survey", "existing", y, 20_500), surface("proposal", "proposed", y, 19_000),
    ), { spaceId: "R", name: "plan", stepMm: 500, items: [{ key: "desk", label: "Desk", count: 1, widthMm: 1600, depthMm: 800, heightMm: 740, baseMm: 0, place: "open", clearFrontMm: 800, clearSideMm: 0 }] });
    expect(read(3400)).toMatchObject({ status: "found", pieces: [{ state: "kept" }] });
    for (const y of [1800, 2600]) expect(read(y)).toMatchObject({ status: "kept_piece_problem", problems: [{ id: "plan-desk-1", why: expect.stringContaining("survey") }] });
  });

  it("calls a desk flush in a corner clear", () => {
    // The corner is at 5100, 4100. A 1600 x 800 desk centred 800 and 400 from it touches both walls.
    expect(kinds(check(office(), { spaceId: "R", pieces: [piece("desk", 4300, 3700)] }))).toEqual([["desk", "clear", []]]);
  });

  it("finds a piece through a wall, with the floor it takes, worked by hand", () => {
    // 100 mm into the wall across an 800 mm edge = 80,000 mm².
    const out = check(office(), { spaceId: "R", pieces: [piece("desk", 4400, 3000)] });
    expect(out.pieces[0]?.clashes).toEqual([
      { kind: "outside_room", with: null, label: "Outside the room", overlapMm2: 80_000 },
      expect.objectContaining({ kind: "body", with: "E", overlapMm2: 80_000 }),
    ]);
  });

  it("keeps the door's swing and path clear, as deep as you say", () => {
    const at = piece("cabinet", 1000, 1500, { widthMm: 600, depthMm: 400 });
    // Its near face is 1.2 m from the wall face: past the 900 mm leaf, inside the default 1.219 m path.
    expect(kinds(check(office(), { spaceId: "R", pieces: [at] }))).toEqual([["cabinet", "clash", ["door_path:D1"]]]);
    expect(kinds(check(office(), { spaceId: "R", pieces: [at], approachMm: 1100 }))).toEqual([["cabinet", "clear", []]]);
    expect(kinds(check(office(), { spaceId: "R", pieces: [{ ...at, at: { x: 1000, y: 700 } }], approachMm: 200 }))[0]?.[2]).toContain("door_swing:D1");
  });

  it("finds two pieces in one place, but not a wall cabinet over a counter", () => {
    const counter = piece("counter", 4000, 3800, { depthMm: 600, heightMm: 900 });
    const uppers = piece("uppers", 4000, 3925, { depthMm: 350, heightMm: 750, baseMm: 1400 });
    expect(kinds(check(office(), { spaceId: "R", pieces: [counter, uppers] })).map((p) => p[1])).toEqual(["clear", "clear"]);
    const out = check(office(), { spaceId: "R", pieces: [counter, { ...uppers, baseMm: 800 }] });
    expect(kinds(out)).toEqual([["counter", "clash", ["piece:uppers"]], ["uppers", "clash", ["piece:counter"]]]);
  });

  it("turns a piece about its middle", () => {
    // 1,600 mm deep once turned, its end is 100 mm past the wall face at 4,100.
    expect(kinds(check(office(), { spaceId: "R", pieces: [piece("desk", 3000, 3400, { rotationDeg: 90 })] }))[0]?.[1]).toBe("clash");
    expect(kinds(check(office(), { spaceId: "R", pieces: [piece("desk", 3000, 3300, { rotationDeg: 90 })] }))[0]?.[1]).toBe("clear");
  });

  it("checks what stands in the room, and reads a piece you are moving as gone", () => {
    const m = office(
      { type: "create_element", kind: "component", elementId: "table", levelId: "G", category: "furniture", label: "Table", placement: { kind: "point", position: { x: 3000, y: 2000 } }, size: { widthMm: 1600, depthMm: 800, heightMm: 740 } },
    );
    expect(kinds(check(m, { spaceId: "R" }))).toEqual([["table", "clear", []]]);
    expect(kinds(check(m, { spaceId: "R", pieces: [piece("desk", 3000, 2100)] }))).toEqual([["desk", "clash", ["piece:table"]]]);
    expect(kinds(check(m, { spaceId: "R", pieces: [piece("desk", 3000, 2100)], setAside: ["table"] }))).toEqual([["desk", "clear", []]]);
  });

  it("allows the stated touch once between pieces, including when one is already standing", () => {
    const desk = piece("desk", 1800, 2600);
    // The desk ends at 2600. The table starts at 2580 or 2570.
    const test = (x: number) => check(office(), { spaceId: "R", pieces: [desk, piece("table", x, 2600)], touchMm: 20 });
    expect(test(3380).pieces.map((p) => p.status)).toEqual(["clear", "clear"]);
    const pair = test(3370).pieces;
    // The allowance decides the clash. Both pieces report the same 30 × 800 mm of shared floor.
    expect(pair.map((p) => p.clashes.map((c) => c.overlapMm2))).toEqual([[24_000], [24_000]]);
    const m = office({
      type: "create_element", kind: "component", elementId: "table", levelId: "G", category: "furniture", label: "Table",
      placement: { kind: "point", position: { x: 3370, y: 2600 } }, size: { widthMm: 1600, depthMm: 800, heightMm: 740 },
    });
    expect(kinds(check(m, { spaceId: "R", pieces: [desk], touchMm: 20 }))).toEqual([["desk", "clash", ["piece:table"]]]);
  });

  it("flags a thin divider deep inside a desk even when thinner than the touch allowance", () => {
    const read = (x: number) => {
      const m = office({ ...wall("divider", x, 2000, x, 3200), size: { thicknessMm: 10, heightMm: 2700 } });
      return check(m, { spaceId: "R", pieces: [piece("desk", 2500, 2600)], touchMm: 20 }).pieces[0];
    };
    // Both cuts are 10 × 800 mm. Clearing the desk takes 10 mm at the edge and 805 mm at the centre.
    expect(read(3295)?.status).toBe("clear");
    expect(read(2500)?.clashes).toEqual([expect.objectContaining({ kind: "body", with: "divider", overlapMm2: 8_000 })]);
  });

  it("measures the penetration of a rotated tip on the original outlines", () => {
    const desk = piece("desk", 1800, 2600);
    const trial = (x: number) => check(office(), {
      spaceId: "R", touchMm: 20, pieces: [desk, piece("table", x, 2600, { widthMm: 800, rotationDeg: 45 })],
    });
    // The desk ends at 2600. The square extends 400√2 mm either side of its centre.
    expect(trial(3146).pieces.map((p) => p.status)).toEqual(["clear", "clear"]);
    expect(trial(2580 + 400 * Math.SQRT2).pieces.map((p) => p.status)).toEqual(["clear", "clear"]);
    const pair = trial(3143);
    expect(kinds(pair)).toEqual([["desk", "clash", ["piece:table"]], ["table", "clash", ["piece:desk"]]]);
    // The overlap is a right triangle with height h and base 2h.
    const area = Math.round((2600 - 3143 + 400 * Math.SQRT2) ** 2);
    expect(pair.pieces.map((p) => p.clashes[0]?.overlapMm2)).toEqual([area, area]);
  });

  it("uses the same depth at a wall and at the edge of the room", () => {
    const tip = (x: number) => check(office(), {
      spaceId: "R", touchMm: 20, pieces: [piece("table", x, 2600, { widthMm: 800, rotationDeg: 45 })],
    }).pieces[0]!;
    expect(tip(4554).status).toBe("clear");
    const area = Math.round((4557 + 400 * Math.SQRT2 - 5100) ** 2);
    expect(tip(4557).clashes.map((c) => [c.kind, c.overlapMm2])).toEqual([["outside_room", area], ["body", area]]);
  });

  it("lets a piece overlap a little when you say so", () => {
    const desk = [piece("desk", 4315, 3000)];
    expect(kinds(check(office(), { spaceId: "R", pieces: desk }))[0]?.[1]).toBe("clash");
    expect(kinds(check(office(), { spaceId: "R", pieces: desk, touchMm: 20 }))[0]?.[1]).toBe("clear");
  });

  it.each([
    [{ spaceId: "none" }, /No space none/],
    [{ spaceId: "R", touchMm: 60 }, /from 0 to 50 mm/],
    [{ spaceId: "R", setAside: ["ghost"] }, /ghost can't be set aside/],
    [{ spaceId: "R", pieces: [piece("a", 0, 0, { heightMm: 0 })] }, /a height above 0/],
    [{ spaceId: "R", pieces: [piece("a", 3000, 3000), piece("a", 3000, 2000)] }, /Two pieces have the id a/],
    [{ spaceId: "R", pieces: [piece("W", 3000, 3000)] }, /W is already in the model/],
  ])("refuses %j in plain words", (query, message) => {
    const out = checkRoomLayout(office(), query);
    expect("refused" in out ? out.refused : "").toMatch(message);
  });

  it("marks the sheet for another look when something new stands in the room", () => {
    const sheet = [
      { type: "create_sheet", sheetId: "A1", number: "A-1", name: "Layout", discipline: "architecture" },
      { type: "add_field_block", itemId: "b", sheetId: "A1", at: { x: 10, y: 10 }, block: { template: "Room layout", title: "ROOM LAYOUT", calc: { template: ROOM_LAYOUT_SHEET_ID, options: { spaceId: "R" } } } },
    ];
    const table = { type: "create_element", kind: "component", elementId: "table", levelId: "G", category: "furniture", label: "Table", placement: { kind: "point", position: { x: 3000, y: 2000 } }, size: { widthMm: 1600, depthMm: 800, heightMm: 740 } };
    const before = office(table, ...sheet);
    const after = office(table, ...sheet, { type: "create_element", kind: "component", elementId: "box", levelId: "G", category: "equipment", label: "Box", placement: { kind: "point", position: { x: 3000, y: 2000 } }, size: { widthMm: 500, depthMm: 500 } });
    expect(findImpactedSheets(before, after).map((s) => s.sheetId)).toContain("A1");
  });

  it("prints each piece with what it runs into", () => {
    const m = office(
      { type: "create_element", kind: "component", elementId: "table", levelId: "G", category: "furniture", label: "Table", placement: { kind: "point", position: { x: 1000, y: 700 } }, size: { widthMm: 600, depthMm: 600, heightMm: 740 } },
    );
    const out = ROOM_LAYOUT_SHEET.build(m, { options: { spaceId: "R" } });
    if ("refused" in out) throw new Error(out.refused);
    expect(out.sections?.[0]?.rows).toEqual([["Table", "table", "In the way", "D1 swing; D1 clear path"]]);
    expect(ROOM_LAYOUT_SHEET.build(m, { options: { spaceId: "R", depth: 1 } })).toHaveProperty("refused");
  });
  it.each([0, 37])("measures a corner against an edge with the pair turned %d degrees", (turn) => {
    const m = office(), radians = turn * Math.PI / 180;
    const desk = piece("desk", 1800, 2600, { rotationDeg: turn });
    const table = (distance: number) => piece("table", 1800 + distance * Math.cos(radians), 2600 + distance * Math.sin(radians), {
      widthMm: 800, rotationDeg: turn + 45,
    });
    const read = (pieces: LayoutPiece[], touchMm = 20) => check(m, { spaceId: "R", pieces, touchMm });
    // The table reaches 400√2 mm towards the desk. At 1346 mm the overlap is 19.685 mm.
    expect(read([desk, table(1346)]).pieces.map((p) => p.status)).toEqual(["clear", "clear"]);
    // At 1343 mm the overlap is a triangle 22.685 mm deep. Report the physical area.
    const depth = 800 + 400 * Math.SQRT2 - 1343;
    const area = Math.round(depth ** 2);
    for (const pieces of [[desk, table(1343)], [table(1343), desk]]) {
      expect(read(pieces).pieces.map((p) => p.clashes.map((c) => [c.kind, c.overlapMm2]))).toEqual([[["piece", area]], [["piece", area]]]);
      expect(read(pieces, 0).pieces.map((p) => p.clashes.map((c) => c.overlapMm2))).toEqual([[Math.round(depth ** 2)], [Math.round(depth ** 2)]]);
    }
  });

});
