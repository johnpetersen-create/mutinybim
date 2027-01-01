/**
 * @jest-environment node
 *
 * #485: an opening whose jamb lies on its wall's end. That is a hole in the wall, not one past it. A turned wall is
 * stored rounded, so the jamb can miss the end by a hair; anything more than `JAMB_AT_END_MM` past is still refused.
 */
import { canonicalJson, hostSolidBlocks, hostVoidsOf, JAMB_AT_END_MM, measuredValue, type ModelState, type Opening, type Wall } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const LONG = 6000, HIGH = 2800, THICK = 200, WIDE = 900, TALL = 1000;
type Pt = { x: number; y: number };
const at = (deg: number, r: number): Pt => ({ x: 1234.5 + r * Math.cos((deg * Math.PI) / 180), y: -987.6 + r * Math.sin((deg * Math.PI) / 180) });
const drawWall = (id: string, start: Pt, end: Pt) => ({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: THICK, heightMm: HIGH } }) as const;
function wall(deg = 0): Log {
  const m = twoLevels("wall-ends-485");
  m.ok(drawWall("w", at(deg, 0), at(deg, LONG)));
  return m;
}
const hole = (id: string, s: number, widthMm = WIDE, openingType = "opening", values: Record<string, unknown> = {}) => ({
  type: "create_hosted", elementId: id, kind: "opening", openingType, hostId: "w", s, side: 1, mark: id.toUpperCase(), size: { widthMm, heightMm: TALL }, values: { "opening.sill_mm": 500, ...values },
}) as const;
const lengthOf = (w: Wall): number => Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
/** The stretch of wall each end keeps beside the opening, mm. */
const beside = (m: ModelState, id = "o"): [number, number] => {
  const o = element(m, id) as Opening;
  return [o.offset - o.width / 2, lengthOf(element(m, o.hostId) as Wall) - o.offset - o.width / 2];
};
const netM2 = (m: ModelState): number => measuredValue(m.elements, "w", "qto.area_net") as number;
const refusedWhole = (m: Log, command: Parameters<Log["ok"]>[0]): string => {
  const was = canonicalJson(m.head);
  const why = m.refused(command);
  expect(canonicalJson(m.head)).toBe(was);
  return why;
};

describe.each([0, 17, 30, 45, 90, 137, 201, 333])("a wall turned %s degrees", (deg) => {
  // Given as drawn, 6,000 long: what a script works out, not the length after rounding.
  it.each([["start", WIDE / 2], ["end", LONG - WIDE / 2]] as const)("takes an opening right at its %s, and cuts just that much", (end, s) => {
    const m = wall(deg);
    m.ok(hole("o", s));
    const gaps = beside(m.head);
    expect(Math.abs(end === "start" ? gaps[0] : gaps[1])).toBeLessThan(0.002);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(-1e-9);
    expect(element(m.head, "o")).toMatchObject({ hostId: "w", width: WIDE, height: TALL });
    expect((LONG * HIGH - WIDE * TALL) / 1e6).toBeCloseTo(netM2(m.head), 4);
  });
  it("takes one as long as the wall", () => {
    const m = wall(deg);
    m.ok(hole("o", LONG / 2, LONG));
    expect(netM2(m.head)).toBeCloseTo((LONG * (HIGH - TALL)) / 1e6, 4);
  });
  it("still refuses one past either end", () => {
    const m = wall(deg);
    for (const s of [WIDE / 2 - 1, LONG - WIDE / 2 + 1]) expect(refusedWhole(m, hole("o", s))).toMatch(/doesn't fit there/);
  });
});

it("draws the line at half a millimetre", () => {
  expect(JAMB_AT_END_MM).toBe(0.5);
  const m = wall();
  m.ok(hole("o", WIDE / 2 - 0.4));
  // Brought onto the end, not left a hair past it.
  expect(element(m.head, "o")).toMatchObject({ offset: WIDE / 2 });
  expect(refusedWhole(m, hole("p", LONG - WIDE / 2 + 0.6))).toMatch(/doesn't fit there/);
});

describe("moving", () => {
  const move = (x: number) => ({ type: "move_elements", ids: ["o"], delta: { x, y: 0 } }) as const;
  it.each([["start", -2000, 0], ["end", 2000, 1]] as const)("puts a plain opening right at the %s, there and back", (_, by, side) => {
    const m = wall();
    m.ok(hole("o", side === 0 ? WIDE / 2 + 2000 : LONG - WIDE / 2 - 2000));
    const area = netM2(m.head);
    m.ok(move(by));
    expect(beside(m.head)[side]).toBeCloseTo(0, 6);
    expect(netM2(m.head)).toBeCloseTo(area, 6);
    m.ok(move(-by));
    expect(beside(m.head)[side]).toBeCloseTo(2000, 6);
  });
  it("stops a plain opening at the end when asked to go past it", () => {
    const m = wall();
    m.ok(hole("o", 3000));
    m.ok(move(9000));
    expect(beside(m.head)[1]).toBeCloseTo(0, 6);
  });
  it("still stops a door 50 mm short, and puts it right at the end only when asked for exactly there", () => {
    const m = wall();
    m.ok(hole("o", 3000, WIDE, "door", { "opening.sill_mm": 0 }));
    m.ok(move(9000));
    expect(beside(m.head)[1]).toBeCloseTo(50, 6);
    m.ok(move(50));
    expect(beside(m.head)[1]).toBeCloseTo(0, 6);
  });
  it("doesn't push a door that already stands at the end off it", () => {
    const m = wall();
    m.ok(hole("o", WIDE / 2, WIDE, "door", { "opening.sill_mm": 0 }));
    // Across the wall: it flips to the other side and stays where it is along it.
    m.ok({ type: "move_elements", ids: ["o"], delta: { x: 0, y: 400 } });
    expect(beside(m.head)[0]).toBeCloseTo(0, 6);
  });
});

describe("resizing", () => {
  it("grows an opening until its jamb meets the end, and no further", () => {
    const m = wall(30);
    m.ok(hole("o", 1000));
    m.ok({ type: "set_opening_size", elementIds: ["o"], widthMm: 2000 });
    expect(beside(m.head)[0]).toBeCloseTo(0, 6);
    expect(refusedWhole(m, { type: "set_opening_size", elementIds: ["o"], widthMm: 2002 })).toMatch(/runs past the end/);
  });
  it("never counts more wall as cut than there is", () => {
    const m = wall();
    m.ok(hole("o", 1000));
    m.ok({ type: "set_opening_size", elementIds: ["o"], widthMm: 2000.8 });
    expect(netM2(m.head)).toBeCloseTo((LONG * HIGH - 2000.4 * TALL) / 1e6, 6);
  });
  it("takes a type whose size brings the jamb to the end of a turned wall", () => {
    const m = wall(17);
    m.ok({ type: "create_element_type", typeId: "wide", name: "Wide", forKinds: ["opening"], size: { widthMm: 2000, heightMm: TALL } });
    m.ok(hole("o", LONG - 1000));
    m.ok({ type: "set_element_type", elementIds: ["o"], typeId: "wide" });
    expect(Math.abs(beside(m.head)[1])).toBeLessThan(0.002);
  });
});

describe("beside what is already there", () => {
  it("may touch a neighbor's jamb, never overlap it", () => {
    const m = wall();
    m.ok(hole("a", WIDE * 1.5));
    m.ok(hole("o", WIDE / 2));
    expect(netM2(m.head)).toBeCloseTo((LONG * HIGH - 2 * WIDE * TALL) / 1e6, 6);
    expect(refusedWhole(m, hole("p", WIDE / 2, 400))).toMatch(/would overlap/);
  });
  it("leaves a joined wall whole, and the corner joined", () => {
    const m = wall();
    m.ok(drawWall("side", at(0, 0), { x: at(0, 0).x, y: at(0, 0).y + 4000 }));
    const side = canonicalJson(element(m.head, "side"));
    const [solid, joined] = [hostSolidBlocks(m.head.elements, element(m.head, "side") as Wall, HIGH), element(m.head, "w")];
    m.ok(hole("o", WIDE / 2));
    expect(canonicalJson(element(m.head, "side"))).toBe(side);
    expect(hostSolidBlocks(m.head.elements, element(m.head, "side") as Wall, HIGH)).toEqual(solid);
    const now = element(m.head, "w") as Wall;
    expect([now.start, now.end]).toEqual([(joined as Wall).start, (joined as Wall).end]);
    expect(hostVoidsOf(m.head.elements, "side")).toEqual([]);
    // The neighbor moves out: the wall reaches after it and the opening keeps its place in plan.
    m.ok({ type: "move_elements", ids: ["side"], delta: { x: -500, y: 0 } });
    expect(beside(m.head)[0]).toBeCloseTo(500, 3);
  });
});
