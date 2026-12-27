// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, executeCommand, largestClearCircle, planObstaclesInBand, turningSpace, withUpgradePolicy, type BimElement, type Command, type ModelState, type PlanObstacle, type Revision, type TurningSpace, type TurningSpaceQuery, type Vec2 } from "../src";
import { wall } from "./a13b-fixtures";

const p = (x: number, y: number): Vec2 => ({ x, y });
/** 4 m by 3 m. */
const RECT = [p(0, 0), p(4000, 0), p(4000, 3000), p(0, 3000)];
const BAND = { bottomMm: 50, topMm: 700 };

function room(outline: readonly Vec2[], commands: readonly Command[] = [], extra: readonly unknown[] = []): ModelState {
  const model = withUpgradePolicy(() => true, () => [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands].reduce<ModelState>((m, cmd) => {
    const r = executeCommand(m, cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
    return r.model;
  }, { modelId: "turning", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
  const space: unknown = { id: asElementId("room"), kind: "space", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, number: "101", name: "Room", levelId: "L1", bounds: { kind: "outline", outline } };
  const added = [space, ...extra] as BimElement[];
  return { ...model, elements: { ...model.elements, ...Object.fromEntries(added.map((el) => [el.id, el])) } };
}
const look = (model: ModelState, query: Partial<TurningSpaceQuery> = {}): TurningSpace => turningSpace(model, { spaceId: "room", diameterMm: 1500, band: BAND, ...query });
const box = (id: string, x: number, y: number, size: number, more: object = {}): Command => ({
  type: "create_element", elementId: id, levelId: "L1", kind: "component", category: "furniture", placement: { kind: "point", position: p(x, y) }, size: { widthMm: size, depthMm: size, heightMm: 750 }, ...more,
} as Command);
/** The largest is between the bounds, and the bounds are as close as asked. */
const bounds = (r: TurningSpace, exact: number): void => {
  expect(r.diameterMm.found).toBeLessThanOrEqual(exact + 0.1);
  expect(r.diameterMm.atMost).toBeGreaterThanOrEqual(exact - 0.1);
  expect((r.diameterMm.atMost ?? Infinity) - r.diameterMm.found).toBeLessThanOrEqual(r.toleranceMm + 0.2);
};

describe("turning space", () => {
  it("limits cells before covering a very narrow outline", () => {
    const slit = [p(0, 0), p(1e8, 0), p(1e8, 10), p(0, 10)];
    const c = largestClearCircle(slit, [], 0.5);
    expect(c).toMatchObject({ radiusMm: 5, atMostMm: 5 });
  });

  it("fills an empty rectangle between its long sides", () => {
    const r = look(room(RECT));
    expect(r).toMatchObject({ result: "fits", requiredMm: 1500, diameterMm: { found: 3000 }, unread: [], outerOnly: [] });
    bounds(r, 3000);
    expect(r.centre?.y).toBe(1500);
    expect(r.limitedBy).toEqual([{ elementId: null, side: 1, leftMm: 0 }, { elementId: null, side: 3, leftMm: 0 }]);
  });

  it("goes round a table in the middle, into the corner, unless the band is above it", () => {
    // Touches two walls and the table's corner at (1500, 1000): r² − 5000r + 3,250,000 = 0.
    const exact = 5000 - Math.sqrt(12_000_000);
    const model = room(RECT, [box("table", 2000, 1500, 1000)]);
    const r = look(model);
    bounds(r, exact);
    expect(r.result).toBe("fits");
    expect(r.limitedBy.map((l) => l.elementId ?? l.side)).toEqual(expect.arrayContaining(["table"]));
    expect(r.limitedBy).toHaveLength(3);
    expect(look(model, { diameterMm: 1600 }).result).toBe("too_small");
    expect(look(model, { band: { bottomMm: 800, topMm: 2000 } }).diameterMm.found).toBe(3000);
  });

  it("counts only the part of a sloping wall that reaches the turning band", () => {
    const divider = wall("divider", p(300, 1500), p(3700, 1500), {
      bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 1120 }, { atMm: 3400, baseMm: 0, topMm: 2480 }],
    });
    const model = room(RECT, [], [divider]);
    const at = (bottomMm: number) => look(model, { diameterMm: 2800, band: { bottomMm, topMm: bottomMm + 50 } });
    expect(at(500).result).toBe("too_small");
    expect(at(2600).diameterMm.found).toBe(3000);
    // Top = 1000 + 0.4x. At 2320 mm only x = 3300..3700 blocks the room.
    // A 3000 mm circle centred at (1500, 1500) still fits.
    const middle = at(2320);
    expect(middle.result).toBe("fits");
    bounds(middle, 3000);
    const read = planObstaclesInBand(model, "L1", { bottomMm: 2320, topMm: 2370 });
    const xs = read.obstacles.filter((o) => o.id === "divider").flatMap((o) => o.outline.map((point) => point.x));
    expect(Math.min(...xs)).toBeCloseTo(3300, 3);
    expect(Math.max(...xs)).toBeCloseTo(3700, 3);
  });

  it("goes round a column", () => {
    // Column corner at (1800, 1300): r² − 6200r + 4,930,000 = 0.
    const column: Command = { type: "create_element", elementId: "col", levelId: "L1", kind: "column", placement: { kind: "point", position: p(2000, 1500) }, size: { widthMm: 400, depthMm: 400, heightMm: 3000 } } as Command;
    const r = look(room(RECT, [column]));
    bounds(r, 6200 - Math.sqrt(18_720_000));
    expect(r.limitedBy.some((l) => l.elementId === "col")).toBe(true);
  });

  it("stays inside a concave room: the elbow of an L with 1 m legs", () => {
    const L = [p(0, 0), p(4000, 0), p(4000, 1000), p(1000, 1000), p(1000, 4000), p(0, 4000)];
    const r = look(room(L), { diameterMm: 1200 });
    bounds(r, (2000 * Math.SQRT2) / (1 + Math.SQRT2));
    expect(r.result).toBe("too_small");
    expect(look(room(L), { diameterMm: 1100 }).result).toBe("fits");
  });

  it("doesn't call it either way when the diameter falls between the bounds", () => {
    const model = room(RECT, [box("table", 2000, 1500, 1000)]);
    const wide = look(model, { toleranceMm: 50 });
    expect(wide.diameterMm.atMost).toBeGreaterThan(wide.diameterMm.found);
    expect(look(model, { toleranceMm: 50, diameterMm: wide.diameterMm.atMost ?? 0 }).result).toBe("uncertain");
  });

  it("doesn't call a diameter too small because a coarse search met no clear point", () => {
    // 400 mm is clear all round, and more in the corners.
    const model = room([p(0, 0), p(4000, 0), p(4000, 4000), p(0, 4000)], [box("island", 2000, 2000, 3200)]);
    const coarse = look(model, { diameterMm: 200, toleranceMm: 1500 });
    expect(coarse).toMatchObject({ result: "uncertain", centre: null, limitedBy: [], diameterMm: { found: 0 } });
    expect(coarse.diameterMm.atMost).toBeGreaterThanOrEqual(400);
    expect(look(model, { diameterMm: 200 }).result).toBe("fits");
    expect(look(model, { diameterMm: 1000 }).result).toBe("too_small");
  });

  it("says a room with no clear floor is too small", () => {
    expect(look(room(RECT, [box("island", 2000, 1500, 5000)]))).toMatchObject({ result: "too_small", centre: null, diameterMm: { found: 0 } });
  });

  it("keeps the bound of what it didn't get to when the search is cut short", () => {
    // A clear strip 1 mm wide down one side, too thin for any of the places it tries to land in.
    const block: PlanObstacle = { id: "block", grade: "exact", outline: [p(0, 0), p(3999, 0), p(3999, 3000), p(0, 3000)] };
    const c = largestClearCircle(RECT, [block], 0.0001);
    expect(c?.radiusMm).toBeLessThan(0.5);
    expect(c?.atMostMm).toBeGreaterThanOrEqual(0.5);
  });

  it("ignores the retained outline while a bounded room is open", () => {
    const model = room(RECT);
    const space = model.elements["room"];
    if (space?.kind !== "space") throw new Error("Missing test room");
    const bounds = { kind: "bounded", levelId: asElementId("L1"), seed: p(1000, 1000), outline: RECT, boundary: [] } as const;
    const open = { ...bounds, open: { near: p(0, 1000) } };
    expect(look({ ...model, elements: { ...model.elements, room: { ...space, bounds: open } } })).toMatchObject({ result: "no_outline", centre: null, limitedBy: [] });
    expect(look({ ...model, elements: { ...model.elements, room: { ...space, bounds } } }).result).toBe("fits");
  });

  it("is uncertain about a piece with no known height: it may be in the way, or not", () => {
    const model = room(RECT, [], [{ id: asElementId("kiosk"), kind: "component", category: "kiosk", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, typeName: "Kiosk", position: p(2000, 1500), size: p(1000, 1000), rotationDeg: 0 }]);
    const r = look(model, { diameterMm: 2000 });
    expect(r).toMatchObject({ result: "uncertain", outerOnly: ["kiosk"] });
    expect(r.diameterMm.atMost).toBeGreaterThanOrEqual(3000);
    expect(look(model, { diameterMm: 1500 }).result).toBe("fits");
    expect(look(model, { diameterMm: 3500 }).result).toBe("too_small");
  });

  it("never says it fits while a body on the level is unread, though it can still be too small", () => {
    const broken = { id: asElementId("broken"), kind: "component", category: "furniture", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, typeName: "Table", position: p(NaN, 0), size: p(500, 500), rotationDeg: 0 };
    const model = room(RECT, [], [broken]);
    expect(look(model)).toMatchObject({ result: "uncertain", unread: ["broken"], diameterMm: { found: 3000 } });
    expect(look(model, { diameterMm: 3500 }).result).toBe("too_small");
  });

  it("measures nothing in a room whose outline crosses itself, or has none", () => {
    expect(look(room([p(0, 0), p(4000, 3000), p(4000, 0), p(0, 3000)]))).toMatchObject({ result: "no_outline", centre: null, limitedBy: [] });
    expect(look(room([]))).toMatchObject({ result: "no_outline" });
  });

  it("refuses what isn't a room, a diameter or a band", () => {
    const model = room(RECT);
    expect(() => look(model, { spaceId: "L1" })).toThrow(/isn't a room/);
    expect(() => look(model, { diameterMm: 0 })).toThrow(/above zero/);
    expect(() => look(model, { band: { bottomMm: 700, topMm: 700 } })).toThrow(/height band/);
    expect(() => look(model, { toleranceMm: 0 })).toThrow(/tolerance/);
  });

  it("agrees with a fine grid on rooms full of random boxes", () => {
    let seed = 7;
    const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let trial = 0; trial < 12; trial++) {
      const boxes: PlanObstacle[] = Array.from({ length: 6 }, (_, i) => {
        const [x, y, w, d] = [next() * 3600, next() * 2600, 100 + next() * 700, 100 + next() * 700];
        return { id: `b${i}`, grade: "exact", outline: [p(x, y), p(x + w, y), p(x + w, y + d), p(x, y + d)] };
      });
      const clear = (q: Vec2): number => boxes.reduce((d, b) => {
        const [lo, , hi] = b.outline;
        return lo && hi ? Math.min(d, Math.hypot(Math.max(lo.x - q.x, 0, q.x - hi.x), Math.max(lo.y - q.y, 0, q.y - hi.y))) : d;
      }, Math.min(q.x, q.y, 4000 - q.x, 3000 - q.y));
      let grid = 0;
      for (let x = 10; x < 4000; x += 20) for (let y = 10; y < 3000; y += 20) grid = Math.max(grid, clear(p(x, y)));
      const c = largestClearCircle(RECT, boxes, 1);
      expect(clear(c?.at ?? p(0, 0))).toBeCloseTo(c?.radiusMm ?? -1, 6);
      expect(c?.atMostMm).toBeGreaterThanOrEqual(grid);
      expect(c?.radiusMm).toBeGreaterThanOrEqual(grid - 1);
      expect(c?.radiusMm).toBeLessThanOrEqual(grid + 10 * Math.SQRT2 + 1e-6);
    }
  });
});
