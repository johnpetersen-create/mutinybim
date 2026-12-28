/**
 * @jest-environment node
 *
 * Recesses in walls whose top or foot isn't level (issue #2365): under a pitched roof, stepped, raised, on a sloping foot.
 * What is left of the wall's own volume says how much was really cut; the refusals, the warnings and the model check have to agree with it.
 */
import { measureElement, recessProblems, wallCutsOf, type Wall, type WallRecess } from "../src";
import { netWallFaceM2 } from "../src/hosting/voids";
import { recessNotes } from "../src/hosting/recess-problems";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const box = { kind: "recess", face: "left", fromMm: 200, toMm: 1000, bottomMm: 500, topMm: 1500, depthMm: 50 } as const;
type Over = { [K in keyof typeof box]?: K extends "face" ? "left" | "right" : number };
const set = (over: Over = {}) => ({ type: "set_wall_cut", wallId: "w", cutId: "r", cut: { ...box, ...over } });
const wallOf = (m: Log): Wall => {
  const el = element(m.head, "w");
  if (el.kind !== "wall") throw new Error("not a wall");
  return el;
};
const volume = (m: Log): number => measureElement(m.head.elements, wallOf(m))?.values["qto.volume"] ?? NaN;
const store = (m: Log, over: Partial<Wall>): void => { m.head = { ...m.head, elements: { ...m.head.elements, w: { ...wallOf(m), ...over } } }; };
const problems = (m: Log) => recessProblems(m.head.elements, wallOf(m));
const LINE = { kind: "line", start: { x: 1000, y: 1000 }, end: { x: 7000, y: 1000 } } as const;
const over = (x0: number, x1: number) => ({ kind: "area", outline: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 8000 }, { x: x0, y: 8000 }] });

/** 6 m long, its top rising from 4250 to 5750 under a pitched roof. */
function raked(): Log {
  const m = twoLevels("recess-raked");
  m.ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2", placement: over(0, 10_000), values: { "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 0 } });
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, topSurface: { to: "roof" } });
  return m;
}
/** Its top steps down from 3800 to 3200 halfway, under two floors of different thickness. */
function stepped(): Log {
  const m = twoLevels("recess-stepped");
  m.ok({ type: "create_element", elementId: "a", kind: "slab", levelId: "L2", placement: over(0, 4000), size: { thicknessMm: 200 } });
  m.ok({ type: "create_element", elementId: "b", kind: "slab", levelId: "L2", placement: over(4000, 10_000), size: { thicknessMm: 800 } });
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, topSurface: { to: "structure" } });
  return m;
}
const flat = (): Log => {
  const m = twoLevels("recess-foot");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, size: { thicknessMm: 200, heightMm: 3000 } });
  return m;
};
/** 3 m high, its foot this far off its level at each end. */
function footed(startOffsetMm: number, endOffsetMm: number): Log {
  const m = flat();
  m.ok({ type: "set_element_placement", elementId: "w", placement: { ...LINE, levelId: "L1", startOffsetMm, endOffsetMm, lateral: "center", vertical: "bottom" } });
  return m;
}
/** Its foot steps up 600 halfway. */
function steppedFoot(): Log {
  const m = flat();
  store(m, { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 3000, baseMm: 0, topMm: 3000 }, { atMm: 3000, baseMm: 600, topMm: 3000 }, { atMm: 6000, baseMm: 600, topMm: 3000 }] });
  return m;
}

/** The share of a recess's face that is wall, measured without asking anything about recesses. */
function shareCut(m: Log, r: WallRecess): number {
  const wall = wallOf(m);
  const [a, b] = [r.fromMm ?? 0, r.toMm ?? 6000];
  const gross = netWallFaceM2(wall, [{ profile: [{ x: -9, y: 0 }, { x: -8, y: 0 }, { x: -8, y: 1 }, { x: -9, y: 1 }] }], NaN, 6000);
  const net = netWallFaceM2(wall, [{ profile: [{ x: a, y: r.bottomMm }, { x: b, y: r.bottomMm }, { x: b, y: r.topMm }, { x: a, y: r.topMm }] }], NaN, 6000);
  return (gross - net) / (((b - a) * (r.topMm - r.bottomMm)) / 1e6);
}

describe("recesses in walls that aren't level", () => {
  it.each(["left", "right"] as const)("refuses any part above a sloped top, gives the height there, and following it works (%s face)", (face) => {
    const m = raked();
    expect(wallOf(m).bodyProfile).toEqual([{ atMm: 0, baseMm: 0, topMm: 4250 }, { atMm: 6000, baseMm: 0, topMm: 5750 }]);
    const whole = volume(m);
    // 200 along, the wall is 4300 high.
    for (const cut of [{ bottomMm: 4800, topMm: 5600 }, { bottomMm: 4000, topMm: 5600 }, { bottomMm: 4000, topMm: 4305 }]) {
      expect(m.refused(set({ ...cut, face }))).toMatch(/would run past the edge of the wall, which is 19'-8 3\/16" long and 14'-1 1\/4" high there; keep it inside/);
    }
    m.ok(set({ bottomMm: 4000, topMm: (14 * 12 + 1.25) * 25.4, face }));
    expect(problems(m)).toEqual([]);
    expect(whole - volume(m)).toBeCloseTo(0.8 * 0.29895 * 0.05, 6);
    // Further along the wall is higher.
    m.ok(set({ fromMm: 4000, toMm: 5000, bottomMm: 4800, topMm: 5200, face }));
  });

  it("does the same where the top steps", () => {
    const m = stepped();
    expect(m.refused(set({ fromMm: 2500, toMm: 3500, topMm: 3500 }))).toMatch(/10'-5 15\/16" high there/);
    m.ok(set({ fromMm: 2500, toMm: 3000, topMm: 3500 }));
    m.ok(set({ fromMm: 2500, toMm: 3500, topMm: 3200 }));
    expect(problems(m)).toEqual([]);
  });

  it("measures a raised wall from its own foot", () => {
    const m = footed(500, 500);
    expect(m.refused(set({ topMm: 3100 }))).toMatch(/9'-10 1\/16" high there/);
    expect(m.refused(set({ bottomMm: -60 }))).toMatch(/at its foot; start it at the wall's foot or higher/);
    m.ok(set({ bottomMm: 0, topMm: 3000 }));
  });

  it("refuses one that would lose a wedge to a sloping foot, and starting where it says works", () => {
    // The foot rises 1 in 5 or falls the same, so 800 along it is 80 higher at one end than in the middle.
    for (const [from, to] of [[0, 1200], [1200, 0]] as const) {
      const m = footed(from, to);
      const whole = volume(m);
      expect(m.refused(set({ bottomMm: 0, topMm: 1000 }))).toMatch(/at its foot; start it at least 0'-3 3\/16" above the wall's foot, or make it shorter along the wall/);
      m.ok(set({ bottomMm: 3.1875 * 25.4, topMm: 1000 }));
      expect(problems(m)).toEqual([]);
      expect(whole - volume(m)).toBeCloseTo(0.8 * (1 - 0.0809625) * 0.05, 5);
      expect(m.refused(set({ bottomMm: 1000, topMm: 3000 }))).toMatch(/9'-7" high there|9'-6 15\/16" high there/);
    }
  });

  it("refuses one across a step in the foot, and says how high it has to start", () => {
    const m = steppedFoot();
    const across = { fromMm: 2500, toMm: 3400, topMm: 1500 };
    expect(m.refused(set({ ...across, bottomMm: 0 }))).toMatch(/at its foot; start it at least 1'-11 5\/8" above the wall's foot, or make it shorter along the wall/);
    m.ok(set({ ...across, bottomMm: 23.625 * 25.4 }));
    m.ok(set({ fromMm: 3000, toMm: 3400, bottomMm: 0 }));
    expect(m.refused(set({ ...across, bottomMm: 0, topMm: 500 }))).toMatch(/at its foot/);
  });

  it("refuses a low one that a sloping foot rises right through", () => {
    const m = footed(0, 5400);
    expect(m.refused(set({ fromMm: 1000, toMm: 2000, bottomMm: 0, topMm: 300 }))).toMatch(/at its foot; start it at least 1'-5 3\/4" above the wall's foot/);
    m.ok(set({ fromMm: 1000, toMm: 2000, bottomMm: 17.75 * 25.4, topMm: 900 }));
  });

  it("asks for a shorter one when no height fits, and only then", () => {
    const m = footed(0, 4200);
    const long = { fromMm: 1287, bottomMm: 1149, topMm: 2500 };
    expect(m.refused(set({ ...long, toMm: 6000 }))).toMatch(/slopes or steps too much for a recess that long; make it shorter along the wall/);
    m.ok(set({ ...long, toMm: 1700 }));
    expect(m.refused(set({ ...long, fromMm: 7000, toMm: 8000 }))).toMatch(/which is 19'-8 3\/16" long; keep it inside/);
  });

  it("says so when the wall is too steep for one that long", () => {
    expect(footed(0, 21_000).refused(set({ fromMm: 0, toMm: 6000, bottomMm: 0, topMm: 1000 }))).toMatch(/slopes or steps too much for a recess that long; make it shorter along the wall/);
  });

  it("lands only what is really cut, whatever the wall's shape", () => {
    let seed = 7;
    const next = (max: number): number => ((seed = (seed * 48_271) % 2_147_483_647) % max);
    const landed = { yes: 0, no: 0 };
    for (const make of [raked, stepped, steppedFoot, () => footed(700, 700)]) {
      const m = make();
      for (let i = 0; i < 60; i++) {
        const fromMm = next(5000), bottomMm = next(5000);
        const r: WallRecess = { ...box, id: "r", fromMm, toMm: fromMm + 100 + next(900), bottomMm, topMm: bottomMm + 100 + next(900), face: i % 2 ? "left" : "right" };
        const { id: _id, ...cut } = r;
        const share = shareCut(m, r);
        const got = m.submit({ type: "set_wall_cut", wallId: "w", cutId: "r", cut });
        landed[got.ok ? "yes" : "no"] += 1;
        expect({ r, ok: got.ok }).toEqual({ r, ok: share > 0.9999 });
        // Stored as a merge could leave it, the same wall reports it: not cut when nothing is, cut off when part is.
        const before = m.head;
        store(m, { cuts: [r] });
        const want = share < 1e-6 ? ["not_cut"] : share > 0.9999 ? [] : ["cut_off"];
        expect({ r, said: problems(m).map((p) => p.problem) }).toEqual({ r, said: want });
        expect(wallCutsOf(m.head.elements, wallOf(m)).recesses).toHaveLength(share < 1e-6 ? 0 : 1);
        m.head = before;
      }
    }
    expect(Math.min(landed.yes, landed.no)).toBeGreaterThan(40);
  });

  it("tells a later edit that lowers the wall over a recess, partly and wholly, and when it is cut again", () => {
    const m = raked();
    m.ok(set({ fromMm: 4000, toMm: 5000, bottomMm: 4600, topMm: 5200 }));
    const roof = (elevationMm: number): readonly string[] => {
      const before = m.head;
      const cs = m.ok({ type: "update_level", levelId: "L2", elevationMm });
      return recessNotes(before, m.head, cs.elements.map((e) => e.id));
    };
    expect(roof(3600)).toEqual(["Recess r in Wall w now runs past the edge of the wall, so only part of it is cut"]);
    expect(problems(m)).toEqual([expect.objectContaining({ problem: "cut_off" })]);
    expect(roof(3000)).toEqual(["Recess r in Wall w is no longer cut, because it is past the edge of the wall; it is kept, and comes back if it fits again"]);
    expect(problems(m)).toEqual([expect.objectContaining({ problem: "not_cut" })]);
    expect(roof(3600)).toEqual(["Recess r in Wall w is cut again, but only part of it, because it runs past the edge of the wall"]);
    roof(3000);
    expect(roof(4000)).toEqual(["Recess r in Wall w is cut again"]);
    expect(problems(m)).toEqual([]);
  });

});
