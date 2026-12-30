/** @jest-environment node */
// A 600 mm cart, 1 m tall, slides or drives 3 m along x past one piece of furniture.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { checkStraightMove, checkTurnMove, checkVehicleMove, type MoveAnswer } from "../src";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();
const at = (x: number, y: number, more: object = {}) => ({ placement: { kind: "point", position: { x, y }, ...more } });
function room(...extra: object[]): ModelState {
  const m = twoLevels("furnished");
  m.ok({ type: "place_part", partId: "cart", typeId: "cart-type", levelId: "L1", position: { x: 0, y: 0 }, partType: {
    familyName: "Test", typeName: "Cart", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [{ kind: "box", center: [0, 0, 500], size: [600, 600, 1000] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } });
  for (const piece of extra) m.ok({ type: "create_element", elementId: "desk", levelId: "L1", kind: "component", category: "furniture", size: { widthMm: 1400, depthMm: 700, heightMm: 740 }, ...piece });
  return m.head;
}
const slide = (m: ModelState) => checkStraightMove(m, { partId: "cart", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 3000 }, []);
const drive = (m: ModelState, wide = 600) => checkVehicleMove(m, { kind: "vehicle", partId: "cart", levelId: "L1", start: { x: 0, y: 0, headingDeg: 0 }, segments: [{ kind: "straight", lengthMm: 3000 }], obstacles: [],
  vehicle: { wheelbaseMm: 1200, maxSteerDeg: 35, pieces: [{ id: "body", x: [-300, 300], y: [-wide / 2, wide / 2], z: [10, 1000] }] } }, []);
const both = (m: ModelState) => [slide(m).state, drive(m).state];
const desk = (a: Pick<MoveAnswer, "coverage">) => a.coverage.find(c => c.id === "desk");
const edited = (m: ModelState, change: object): ModelState => ({ ...m, elements: { ...m.elements, desk: { ...m.elements.desk, ...change } as BimElement } });
const NO_HEIGHT = { size: { widthMm: 1400, depthMm: 700 } };

it("a desk off the path leaves the way clear", () => {
  expect(both(room())).toEqual(["clear", "clear"]);
  expect(both(room(at(50_000, 50_000)))).toEqual(["clear", "clear"]);
  expect(desk(slide(room(at(50_000, 50_000))))).toEqual({ id: "desk", grade: "exact", reason: "furniture-at-its-stated-height" });
});

it("a desk in the path blocks it, where its near edge stands", () => {
  const answer = slide(room(at(2000, 0)));
  expect(answer).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "desk" }] });
  expect(answer.firstContactMm).toBeCloseTo(2000 - 700 - 300, 6);
  expect(drive(room(at(2000, 0))).state).toBe("blocked");
  // Turned a quarter, its 700 mm side faces the cart.
  expect(slide(room({ placement: { kind: "point", position: { x: 2000, y: 0 }, rotationDeg: 90 } })).firstContactMm).toBeCloseTo(2000 - 350 - 300, 6);
});

it("reads the edge of a turned desk to a tenth of a millimetre", () => {
  const beside = (y: number) => slide(room({ placement: { kind: "point", position: { x: 1500, y }, rotationDeg: 30 } })).state;
  const half = 700 * Math.sin(Math.PI / 6) + 350 * Math.cos(Math.PI / 6);
  expect([beside(300 + half + 0.1), beside(300 + half - 0.1)]).toEqual(["clear", "blocked"]);
});

it("casework hung above the cart is clear, and is in the way once it hangs lower", () => {
  const cabinet = (baseOffsetMm: number) => room({ category: "casework", baseOffsetMm, ...at(2000, 0) });
  expect(both(cabinet(1001))).toEqual(["clear", "clear"]);
  expect(both(cabinet(999))).toEqual(["blocked", "blocked"]);
});

it("a desk on a cart goes through a 900 mm opening end first and not sideways, past a chair with no stated height", () => {
  const m = room({ elementId: "chair", ...NO_HEIGHT, ...at(1500, 3000) },
    ...[[-2500, "a"], [2500, "b"]].map(([y, id]) => ({ elementId: `jamb-${id}`, ...at(1500, Number(y), { rotationDeg: 90 }), size: { widthMm: 4100, depthMm: 100, heightMm: 2400 } })));
  expect([drive(m, 700).state, drive(m, 1400).state]).toEqual(["clear", "blocked"]);
});

it("a piece with no stated height is only ruled out in plan, and never proves a hit", () => {
  expect(both(room({ ...NO_HEIGHT, ...at(50_000, 0) }))).toEqual(["clear", "clear"]);
  const answer = slide(room({ ...NO_HEIGHT, ...at(2000, 0) }));
  expect(answer).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["desk"] });
  expect(desk(answer)).toEqual({ id: "desk", grade: "outer", reason: "furniture-height-not-stated" });
  // On the floor above, it stands on that floor. What is below is clear of it.
  expect(both(room({ ...NO_HEIGHT, ...at(2000, 0), levelId: "L2" }))).toEqual(["clear", "clear"]);
  // The category's drawing height, 760 mm, isn't taken as its top: a cart above it isn't clear of it.
  const m = room({ ...NO_HEIGHT, ...at(2000, 0) });
  const raised = { ...m, elements: { ...m.elements, cart: { ...m.elements.cart, offsetMm: 900 } as BimElement } };
  expect(slide(raised).state).toBe("not-proven");
});

it.each([99_999, 100_001, 1_000_000_000])("a cart %d mm up isn't proven clear of furniture whose height nobody stated", (offsetMm) => {
  const m = edited(room({ ...NO_HEIGHT, ...at(2000, 0) }), {});
  const raised = { ...m, elements: { ...m.elements, cart: { ...m.elements.cart, offsetMm } as BimElement } };
  const turn = checkTurnMove(raised, { partId: "cart", kind: "turn", localAxis: [0, 0, 1], localPivotMm: [1000, 0, 0], fromDeg: 0, toDeg: 180 }, []);
  expect([slide(raised).state, turn.state]).toEqual(["not-proven", "not-proven"]);
});

it("no stated height doesn't blur the plan: a tenth of a millimetre beside it is still clear", () => {
  const beside = (y: number) => {
    const m = room({ ...NO_HEIGHT, ...at(1500, y) });
    // About its own middle the cart sweeps a circle of 300 x the root of 2.
    const turn = checkTurnMove(room({ ...NO_HEIGHT, ...at(0, y - 300 + 300 * Math.SQRT2) }), { partId: "cart", kind: "turn", localAxis: [0, 0, 1], localPivotMm: [0, 0, 0], fromDeg: 0, toDeg: 90 }, []);
    return [slide(m).state, drive(m).state, turn.state];
  };
  expect(beside(300 + 350 + 0.1)).toEqual(["clear", "clear", "clear"]);
  expect(beside(300 + 350 - 0.1)).toEqual(["not-proven", "not-proven", "not-proven"]);
});

it("keeps what it can't read in the way", () => {
  const m = room(at(50_000, 50_000));
  for (const change of [{ size: { x: 0, y: 700 } }, { size: { x: 1400, y: Number.NaN } }, { position: null }, { rotationDeg: null }, { classId: "someone.else" }, { category: "paving" }, { category: "ceiling" },
    { placement: undefined, partition: { level: "nowhere" } }])
    expect([JSON.stringify(change), slide(edited(m, change)).state]).toEqual([JSON.stringify(change), "not-proven"]);
  // A height no reader draws counts as none stated.
  expect(desk(slide(edited(m, { height: -5 })))?.reason).toBe("furniture-height-not-stated");
});

// Where the sketch of an unstated height stops is not a top. However far up a move is asked to go, going over it proves nothing.
describe.each([5e9, 1e10, 2e10, 3e11, 1e14])("furniture whose height nobody stated, and a move %d mm up", (high) => {
  const chair = room({ ...NO_HEIGHT, ...at(2000, 0) });
  const raised = { ...chair, elements: { ...chair.elements, cart: { ...chair.elements.cart, offsetMm: high } as BimElement } };
  const straight = (m: ModelState, move: object) => checkStraightMove(m, { partId: "cart", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 3000, ...move }, []);

  it("a slide doesn't pass over it", () => {
    const answers = [straight(raised, {}), straight(raised, { restsOn: ["desk"] }), straight(chair, { localAxis: [4000 / high, 0, 1], toMm: high }), straight(chair, { localAxis: [4000 / high, 0, 1], fromMm: high, toMm: 0 })];
    expect(answers.map(a => [a.state, a.unresolved])).toEqual(answers.map(() => ["not-proven", ["desk"]]));
  });

  it("nor does a turn or a vehicle", () => {
    const turn = (restsOn?: string[]) => checkTurnMove(raised, { partId: "cart", kind: "turn", localAxis: [0, 0, 1], localPivotMm: [1000, 0, 0], fromDeg: 0, toDeg: 180, ...(restsOn ? { restsOn } : {}) }, []).state;
    // The chair stands on L1. The vehicle drives a floor far above it.
    const tower = { ...chair, elements: { ...chair.elements, L2: { ...chair.elements.L2, elevationMm: high } as BimElement } };
    const vehicle = checkVehicleMove(tower, { kind: "vehicle", levelId: "L2", start: { x: 0, y: 0, headingDeg: 0 }, segments: [{ kind: "straight", lengthMm: 3000 }], obstacles: [],
      vehicle: { wheelbaseMm: 1200, maxSteerDeg: 35, pieces: [{ id: "body", x: [-300, 300], y: [-300, 300], z: [10, 1000] }] } }, []);
    expect([turn(), turn(["desk"]), vehicle.state]).toEqual(["not-proven", "not-proven", "not-proven"]);
  });
});

it("a stated height is a top at any height", () => {
  const m = room(at(2000, 0));
  const raised = { ...m, elements: { ...m.elements, cart: { ...m.elements.cart, offsetMm: 2e10 } as BimElement } };
  expect(slide(raised).state).toBe("clear");
});

it("an unstated furniture top cannot become an excused support from the stroke's roundoff", () => {
  const m = room({ ...NO_HEIGHT, ...at(2000, 0) });
  const result = checkStraightMove(m, { partId: "cart", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 1e26, restsOn: ["desk"] }, []);
  expect(result.state).not.toBe("clear");
  expect(result.unresolved).toContain("desk");
  expect(desk(result)?.reason).not.toContain("stood-on-and-excused");
});
