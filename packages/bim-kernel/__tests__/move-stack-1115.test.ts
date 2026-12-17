/**
 * @jest-environment node
 *
 * Moving a stack with its lateral (#1115). A lateral runs from the foot of a
 * stack to a combination wye on a building drain that falls 1/4 in. per foot.
 * Before this, every natural move was refused: a level move along the drain
 * takes the wye a few millimetres off the sloped centreline ("can only slide
 * along its trunk"), and a move across the drain pushes the lateral's fall
 * into the wye. Now the wye slides along the drain and follows its fall, the
 * lateral keeps its slope, and the plumb piece at the foot takes up the change
 * in height. A move that really would pull the wye off is still refused.
 */
import { DEFAULT_SETTINGS, collectRiserElements, executeCommand, planCommit, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSegment } from "../src";

const FT = 304.8;
/** Rounded as the kernel stores lengths, so plan points compare exactly. */
const ft = (n: number): number => Math.round(n * FT * 1000) / 1000;
const IN = 25.4;
const SLOPE = 0.25 / 12; // 1/4 in. per foot, as rise over run

function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const c of cmds) {
      const r = executeCommand(cur, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

function refusal(m: ModelState, c: Command): string {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
  if (r.ok) throw new Error(`${c.type} was expected to be refused`);
  return r.error.message;
}

const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return el;
};
const fit = (m: ModelState, id: string): RunFitting => {
  const el = m.elements[id];
  if (el?.kind !== "run_fitting") throw new Error(`${id} is not a fitting`);
  return el;
};
const fall = (s: RunSegment): number => (s.end.z - s.start.z) / Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
/** The building drain's centreline height at plan x (it runs along x from the origin). */
const drainZ = (m: ModelState, x: number): number => {
  const d = seg(m, "bd-s1");
  return d.start.z + ((x - d.start.x) / (d.end.x - d.start.x)) * (d.end.z - d.start.z);
};

/**
 * A 4 in. building drain along x, falling east. A 3 in. stack at (10 ft, 6 ft)
 * through two levels with a one-foot stub on each and a vent above; a lateral
 * from the drain (a combination wye) to the foot of the stack.
 */
function stackModel(station = 10, pitch = 0.25): ModelState {
  const system = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
  const pipe = (inches: number) => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" }) as const;
  const at = { x: ft(10), y: ft(6) };
  const base = { domain: "pipe", system } as const;
  return apply({ modelId: "move-stack", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 12 * FT },
    { type: "route_run", ...base, idPrefix: "stk1", levelId: "L1", size: pipe(3), elevationMm: -2 * FT, points: [at, { ...at, elevationMm: 12 * FT }] },
    ...(pitch < 0.25 ? [{ type: "set_system_design", systemId: system.id, design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt: pitch }] } } }] : []),
    { type: "route_run", ...base, idPrefix: "bd", levelId: "L1", size: pipe(4), elevationMm: -3 * FT, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }], slopeInPerFt: pitch, flow: "with_points" },
    { type: "route_run", ...base, idPrefix: "stk2", levelId: "L2", size: pipe(3), elevationMm: 8 * FT, points: [{ ...at, elevationMm: 8 * FT }], from: { kind: "run_end", elementId: "stk1-s2", port: "end" } },
    { type: "route_run", ...base, idPrefix: "stub1", levelId: "L1", size: pipe(3), elevationMm: 1 * FT, points: [at, { x: ft(11), y: ft(6) }], from: { kind: "run_branch", segmentId: "stk1-s2" } },
    { type: "route_run", ...base, idPrefix: "stub2", levelId: "L2", size: pipe(3), elevationMm: 1 * FT, points: [at, { x: ft(11), y: ft(6) }], from: { kind: "run_branch", segmentId: "stk2-s1" } },
    { type: "route_run", ...base, idPrefix: "vtr", levelId: "L2", size: pipe(3), elevationMm: 14 * FT, points: [{ ...at, elevationMm: 14 * FT }], from: { kind: "run_end", elementId: "stk2-s1", port: "end" } },
    { type: "route_run", ...base, idPrefix: "lat", levelId: "L1", size: pipe(3), points: [{ x: ft(station), y: 0 }, at], from: { kind: "run_branch", segmentId: "bd-s1" }, to: { kind: "run_end", elementId: "stk1-s1", port: "start" }, slopeInPerFt: pitch },
  ] as Command[]);
}

/**
 * One level: a 100 ft drain from the origin at `angleDeg` in plan, falling 1/4 in. per foot, and a stack 6 ft
 * off it at `stationFt` on a square lateral. `footMm` is how long the plumb piece between the lateral's elbow
 * and the stack's first joint is.
 */
function angledModel(angleDeg: number, stationFt: number, footMm: number): ModelState {
  const system = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
  const pipe = (inches: number) => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" }) as const;
  const rad = (angleDeg * Math.PI) / 180;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const along = (feet: number, off = 0) => ({ x: r3(feet * FT * Math.cos(rad) - off * FT * Math.sin(rad)), y: r3(feet * FT * Math.sin(rad) + off * FT * Math.cos(rad)) });
  const at = along(stationFt, 6);
  // The lateral leaves the drain at the drain's height there and rises 1/4 in. per foot over 6 ft.
  const lateralTop = -3 * FT - stationFt * 0.25 * IN + 6 * 0.25 * IN;
  const base = { domain: "pipe", system } as const;
  return apply({ modelId: "move-stack-angled", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "route_run", ...base, idPrefix: "bd", levelId: "L1", size: pipe(4), elevationMm: -3 * FT, points: [along(0), along(100)], slopeInPerFt: 0.25, flow: "with_points" },
    { type: "route_run", ...base, idPrefix: "stk", levelId: "L1", size: pipe(3), elevationMm: r3(lateralTop + footMm), points: [at, { ...at, elevationMm: 4 * FT }] },
    { type: "route_run", ...base, idPrefix: "lat", levelId: "L1", size: pipe(3), points: [along(stationFt), at], from: { kind: "run_branch", segmentId: "bd-s1" }, to: { kind: "run_end", elementId: "stk-s1", port: "start" }, slopeInPerFt: 0.25 },
  ] as Command[]);
}

const STACK = ["lat-s2", "stk1-s1", "stk1-s2", "stk2-s1", "vtr-s1"];
const TAKEOFFS = ["stub1-f1", "stub2-f1"];
const STUBS = ["stub1-s1", "stub2-s1"];
const WHOLE = [...STACK, ...TAKEOFFS, ...STUBS];
const LATERAL = ["lat-s1", "lat-f1", "lat-f2"];

/** What every good move leaves: the wye on the drain, the lateral at its slope, the stack plumb at its heights, nothing broken. */
function expectFitted(m: ModelState, before: ModelState, to: { x: number; y: number }): void {
  const wye = fit(m, "lat-f2");
  const lateral = seg(m, "lat-s1");
  expect(wye.label).toBe("Combination wye & 1/8 bend");
  expect(wye.host?.segmentId).toBe("bd-s1");
  // On the drain's centreline, at the drain's height there (within the kernel's 0.001 mm grain).
  expect(wye.position.y).toBeCloseTo(0, 2);
  expect(wye.position.x).toBeCloseTo(to.x, 2);
  expect(wye.position.z).toBeCloseTo(drainZ(m, to.x), 2);
  // The lateral starts on the wye, ends under the stack and keeps 1/4 in. per foot.
  expect(lateral.start.z).toBeCloseTo(wye.position.z, 3);
  expect(lateral.end.x).toBeCloseTo(to.x, 3);
  expect(lateral.end.y).toBeCloseTo(to.y, 3);
  expect(fall(lateral)).toBeCloseTo(SLOPE, 5);
  // The elbow and the plumb piece at the foot meet the lateral's end.
  expect(fit(m, "lat-f1").position).toEqual(lateral.end);
  expect(seg(m, "lat-s2").start).toEqual(lateral.end);
  // The stack moved in plan only: every joint between its pieces is at the height it had.
  for (const id of STACK) {
    const now = seg(m, id);
    const was = seg(before, id);
    expect({ x: now.end.x, y: now.end.y }).toEqual(to);
    expect({ x: now.start.x, y: now.start.y }).toEqual(to);
    expect(now.end.z).toBe(was.end.z);
    if (id !== "lat-s2") expect(now.start.z).toBe(was.start.z);
  }
  // Stubs and their takeoffs rode along unchanged.
  for (const id of STUBS) {
    const now = seg(m, id);
    const was = seg(before, id);
    expect(now.start).toEqual({ x: to.x, y: to.y, z: was.start.z });
    expect(now.end.x - now.start.x).toBeCloseTo(was.end.x - was.start.x, 6);
    expect(now.end.z).toBe(was.end.z);
  }
  for (const id of TAKEOFFS) expect(fit(m, id).host?.s).toBe(fit(before, id).host?.s);
  expect(seg(m, "bd-s1")).toEqual(seg(before, "bd-s1"));
  expect(validateModel(m)).toEqual([]);
}

describe("a lateral's takeoff follows its sloped trunk (#1115)", () => {
  const before = stackModel();

  it("the fixture is the redline's: a combination wye on a drain that falls, a lateral at 1/4 in. per foot", () => {
    expect(fit(before, "lat-f2").label).toBe("Combination wye & 1/8 bend");
    expect(fall(seg(before, "bd-s1"))).toBeCloseTo(-SLOPE, 5);
    expect(fall(seg(before, "lat-s1"))).toBeCloseTo(SLOPE, 5);
    expect(validateModel(before)).toEqual([]);
  });

  it("moves the stack and its lateral 1 ft along the drain: the wye slides and drops with the drain, the foot takes up 1/4 in.", () => {
    const m = apply(before, [{ type: "move_elements", ids: [...WHOLE, ...LATERAL], delta: { x: FT, y: 0 } }]);
    expectFitted(m, before, { x: ft(11), y: ft(6) });
    // Downstream the drain is 1/4 in. lower, so the wye and the lateral are, and the plumb piece at the foot is that much longer.
    expect(fit(m, "lat-f2").position.z - fit(before, "lat-f2").position.z).toBeCloseTo(-0.25 * IN, 2);
    expect(seg(m, "lat-s2").start.z - seg(before, "lat-s2").start.z).toBeCloseTo(-0.25 * IN, 2);
    expect(seg(m, "lat-s2").end.z).toBe(seg(before, "lat-s2").end.z);
  });

  it("does the same when the wye and the lateral are left out of the selection, and upstream it rises", () => {
    const m = apply(before, [{ type: "move_elements", ids: WHOLE, delta: { x: -2 * FT, y: 0 } }]);
    expectFitted(m, before, { x: ft(8), y: ft(6) });
    expect(fit(m, "lat-f2").position.z - fit(before, "lat-f2").position.z).toBeCloseTo(0.5 * IN, 2);
  });

  it("moves the stack across the drain: the lateral gets longer on its slope and the wye stays", () => {
    const m = apply(before, [{ type: "move_elements", ids: WHOLE, delta: { x: 0, y: FT } }]);
    expectFitted(m, before, { x: ft(10), y: ft(7) });
    expect(fit(m, "lat-f2")).toEqual(fit(before, "lat-f2"));
    // One foot more lateral at 1/4 in. per foot: its high end is 1/4 in. higher.
    expect(seg(m, "lat-s1").end.z - seg(before, "lat-s1").end.z).toBeCloseTo(0.25 * IN, 2);
  });

  it.each([[4, 0], [0, 4]])("preserves a shallow pitch moving %s ft along and %s ft across the drain", (x, y) => {
    // The project allows 1 mm per metre. A 4 ft slide or extension changes height by 1.2192 mm.
    const initial = stackModel(10, 0.012);
    expect(validateModel(initial)).toEqual([]);
    const moved = apply(initial, [{ type: "move_elements", ids: WHOLE, delta: { x: ft(x), y: ft(y) } }]);
    const lateral = seg(moved, "lat-s1");
    expect(lateral.start.z).toBeCloseTo(seg(initial, "lat-s1").start.z - ft(x) / 1000, 2);
    expect(lateral.start.z).toBe(fit(moved, "lat-f2").position.z);
    expect(lateral.end.z).toBeCloseTo(seg(initial, "lat-s1").end.z + ft(y - x) / 1000, 2);
    expect(lateral.end).toEqual(seg(moved, "lat-s2").start);
    expect(fall(lateral)).toBeCloseTo(0.001, 5);
    expect(validateModel(moved)).toEqual([]);
  });

  it("moves the stack on a diagonal: both at once", () => {
    const m = apply(before, [{ type: "move_elements", ids: WHOLE, delta: { x: FT, y: -FT } }]);
    expectFitted(m, before, { x: ft(11), y: ft(5) });
  });

  it.each([[FT, IN], [FT, -IN], [-FT, IN], [-FT, -IN]])("keeps the lateral fitted when moving %s mm along the drain and %s mm across", (x, y) => {
    const m = apply(before, [{ type: "move_elements", ids: WHOLE, delta: { x, y } }]);
    expectFitted(m, before, { x: ft(10 + x / FT), y: ft(6 + y / FT) });
    // The two slopes both matter even for a small adjustment across the drain.
    expect(seg(m, "lat-s1").end.z - seg(before, "lat-s1").end.z).toBeCloseTo((y - x) * SLOPE, 2);
  });

  it.each([[FT, 0], [0, IN], [-FT, -IN]])("moves the stack by %s, %s mm on a 45° lateral and undoes the real command", (x, y) => {
    // The branch initially runs from (16, 0) to (10, 6) ft. To keep its
    // diagonal in plan, the takeoff must move by x + y along the drain.
    const initial = stackModel(16);
    expect(fit(initial, "lat-f2").family).toBe("dwv.wye");
    const actor = { kind: "human" as const, id: "engineer", name: "Engineer" };
    const now = () => "2026-12-16T00:00:00.000Z";
    const request = { actor, clientSessionId: "move-stack", idempotencyKey: "move-diagonal-stack", baseRevision: initial.revision };
    const edit = planCommit(initial, [], { ...request, command: { type: "move_elements", ids: WHOLE, delta: { x, y } } }, now, []);
    if (!edit.ok) throw new Error(edit.error.message);
    const m = edit.model;
    const lateral = seg(m, "lat-s1");
    const wye = fit(m, "lat-f2");
    expect(wye.position.x).toBeCloseTo(ft(16) + x + y, 2);
    expect(wye.position.y).toBeCloseTo(0, 2);
    expect(wye.position.z).toBeCloseTo(drainZ(m, wye.position.x), 2);
    expect(lateral.end.x).toBeCloseTo(ft(10) + x, 2);
    expect(lateral.end.y).toBeCloseTo(ft(6) + y, 2);
    expect(lateral.start.x - lateral.end.x).toBeCloseTo(lateral.end.y - lateral.start.y, 2);
    expect(fall(lateral)).toBeCloseTo(SLOPE, 5);
    expect(lateral.end).toEqual(seg(m, "lat-s2").start);
    expect(validateModel(m)).toEqual([]);
    const undo = planCommit(m, [], { ...request, idempotencyKey: "undo-diagonal-stack", baseRevision: m.revision, command: { type: "undo", revision: edit.changeset.revision } }, now, [edit.changeset]);
    if (!undo.ok) throw new Error(undo.error.message);
    for (const id of [...STACK, ...STUBS, "lat-s1", "bd-s1"]) {
      const original = seg(initial, id);
      expect(seg(undo.model, id)).toMatchObject({ start: original.start, end: original.end, links: original.links });
    }
    expect(fit(undo.model, "lat-f2").host).toEqual(fit(initial, "lat-f2").host);
    expect(validateModel(undo.model)).toEqual([]);
  });

  it("one undo-sized command: moving there and back restores every piece", () => {
    const there = apply(before, [{ type: "move_elements", ids: WHOLE, delta: { x: FT, y: FT } }]);
    const back = apply(there, [{ type: "move_elements", ids: WHOLE, delta: { x: -FT, y: -FT } }]);
    for (const id of [...STACK, ...STUBS, "lat-s1"]) {
      for (const end of ["start", "end"] as const) for (const k of ["x", "y", "z"] as const) expect(seg(back, id)[end][k]).toBeCloseTo(seg(before, id)[end][k], 2);
    }
    expect(fit(back, "lat-f2").host?.s).toBeCloseTo(fit(before, "lat-f2").host?.s ?? 0, 2);
    expect(validateModel(back)).toEqual([]);
  });

  describe("still refused", () => {
    it("the lateral and its wye moved whole across the drain: that would pull the wye off", () => {
      expect(refusal(before, { type: "move_elements", ids: [...WHOLE, ...LATERAL], delta: { x: 0, y: FT } })).toBe(
        'Combination wye & 1/8 bend (3" PVC) can only slide along its trunk; this would pull it off. Move the trunk, or disconnect the branch first',
      );
    });

    it("the wye alone moved off the drain's line", () => {
      expect(refusal(before, { type: "move_elements", ids: ["lat-f2"], delta: { x: FT, y: 100 } })).toContain("can only slide along its trunk");
    });

    it("a height change on runs with a move across: the slope is the drain's to give, not the caller's", () => {
      expect(refusal(before, { type: "move_elements", ids: WHOLE, delta: { x: FT, y: 0 }, dzMm: -0.25 * IN })).toBe(
        "Move runs up or down, or across, not both in one move; move them across first, then change their height",
      );
    });

    it("the stack lowered alone: its lateral would pull the wye off the level drain (#1377)", () => {
      expect(refusal(before, { type: "move_elements", ids: WHOLE, delta: { x: 0, y: 0 }, dzMm: -0.25 * IN })).toContain("can only slide along its trunk");
    });

    it("a slide past the drain's end, in the kernel's own words", () => {
      expect(refusal(before, { type: "move_elements", ids: WHOLE, delta: { x: -12 * FT, y: 0 } })).toBe(
        "The Combination wye & 1/8 bend (3\" PVC) needs 0'-9 1/2\" of straight 4\" PVC sanitary pipe; it runs into the fitting at the start. Slide it (lat-f2) at least 2'-4 3/4\" toward the end of the pipe (to 0'-4 3/4\" from its start)",
      );
    });
  });
});

describe("collectRiserElements: a whole riser from any one piece (#1115)", () => {
  const m = stackModel();

  it.each(["stk1-s1", "stk2-s1", "vtr-s1", "lat-s2", "stub1-f1", "stub2-s1"])("from %s: the plumb pieces on both levels, their takeoffs and the open stubs", (seed) => {
    const r = collectRiserElements(m.elements, seed as never);
    expect(r.segmentIds).toEqual(STACK);
    expect(r.fittingIds).toEqual([]);
    expect([...r.takeoffIds].sort()).toEqual(TAKEOFFS);
    expect([...r.stubIds].sort()).toEqual(STUBS);
    expect(r.connectedTakeoffIds).toEqual([]);
    expect([...r.elementIds].sort()).toEqual([...WHOLE].sort());
    expect(r.position).toEqual({ x: ft(10), y: ft(6) });
  });

  it("leaves out the elbow at the foot, the lateral, its wye and the drain", () => {
    const ids = collectRiserElements(m.elements, "stk1-s2" as never).elementIds;
    for (const id of [...LATERAL, "bd-s1"]) expect(ids).not.toContain(id);
  });

  it("finds nothing from a piece that is not on a riser", () => {
    expect(collectRiserElements(m.elements, "bd-s1" as never).elementIds).toEqual([]);
    expect(collectRiserElements(m.elements, "lat-s1" as never).elementIds).toEqual([]);
    expect(collectRiserElements(m.elements, "nope" as never).position).toBeNull();
  });

  it("the collected ids are what one move needs", () => {
    const r = collectRiserElements(m.elements, "stub2-s1" as never);
    const moved = apply(m, [{ type: "move_elements", ids: [...r.elementIds], delta: { x: FT, y: 0 } }]);
    expectFitted(moved, m, { x: ft(11), y: ft(6) });
  });
});

describe("edges a reviewer asked to pin (#1115)", () => {
  const before = stackModel();

  it.each([
    { selection: "wye", ids: ["lat-f2"], x: 0, y: 0.009 },
    { selection: "whole lateral", ids: [...WHOLE, ...LATERAL], x: 0, y: 0.009 },
    { selection: "whole lateral", ids: [...WHOLE, ...LATERAL], x: 100, y: 0.009 },
    { selection: "whole lateral", ids: [...WHOLE, ...LATERAL], x: 0, y: 0.011 },
  ])("refuses a transverse push on the $selection (x=$x, y=$y mm)", ({ ids, x, y }) => {
    // This drain lies on the x axis. Rounding a slide along it cannot produce a y component.
    expect(refusal(before, { type: "move_elements", ids, delta: { x, y } })).toContain("can only slide along its trunk");
  });

  it("a move toward the drain that leaves the lateral shorter than a straight piece is refused, naming the length", () => {
    expect(refusal(before, { type: "move_elements", ids: WHOLE, delta: { x: 0, y: -5.9 * FT } })).toBe(
      "3\" PVC sanitary pipe would be 0'-1 3/16\" long, shorter than the 0'-3 1/2\" minimum straight piece",
    );
  });

  it("a move past the drain is refused: the lateral would fold over its wye", () => {
    expect(refusal(before, { type: "move_elements", ids: WHOLE, delta: { x: 0, y: -7 * FT } })).toBe(
      "3\" PVC sanitary pipe doubles back on Combination wye & 1/8 bend (3\" PVC) where they join; the run would fold over itself",
    );
  });

  it("refuses a lateral that clears the nominal straight minimum but overlaps its end fittings", () => {
    const m = angledModel(0, 60, 300);
    const ids = [...collectRiserElements(m.elements, "stk-s1" as never).elementIds];
    // Both fit by node spacing. At 5 ft the two takeouts leave a negative cut length.
    expect(refusal(m, { type: "move_elements", ids, delta: { x: 0, y: -5 * FT } })).toContain("the fittings at its ends need");
    const ok = apply(m, [{ type: "move_elements", ids, delta: { x: 0, y: -4.5 * FT } }]);
    expect(validateModel(ok)).toEqual([]);
  });

  it("a slide upstream that raises the lateral by more than the foot piece can give is refused, and a shorter one is not", () => {
    // The foot piece is 300 mm. 30 ft upstream raises the lateral 7 1/2 in., leaving less room than its two fittings require.
    const m = angledModel(0, 60, 300);
    const ids = [...collectRiserElements(m.elements, "stk-s1" as never).elementIds];
    expect(refusal(m, { type: "move_elements", ids, delta: { x: -30 * FT, y: 0 } })).toBe(
      "3\" PVC sanitary pipe would be 0'-4 5/16\" long, but the fittings at its ends need 0'-10 5/16\"; make it longer or choose tighter fittings",
    );
    // 236.5 mm clears the project minimum of 150 mm but cannot seat a 261.2 mm elbow.
    expect(refusal(m, { type: "move_elements", ids, delta: { x: -10 * FT, y: 0 } })).toContain("the fittings at its ends need");
    const ok = apply(m, [{ type: "move_elements", ids, delta: { x: -6 * FT, y: 0 } }]);
    expect(seg(ok, "lat-s2").end.z - seg(ok, "lat-s2").start.z).toBeCloseTo(300 - 6 * 0.25 * IN, 2);
    expect(validateModel(ok)).toEqual([]);
  });

  it("a short move along a drain that runs at 30 degrees in plan slides the wye, with the wye in the selection", () => {
    // The delta is rounded to 0.001 mm, as the kit sends it, so it is never exactly on the drain's line:
    // 100 mm at 30 degrees misses it by 0.0002 mm, which the old angular test read as leaving the trunk.
    const m = angledModel(30, 60, 400);
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    const delta = { x: r3(100 * Math.cos(Math.PI / 6)), y: r3(100 * Math.sin(Math.PI / 6)) };
    const ids = [...collectRiserElements(m.elements, "stk-s1" as never).elementIds, ...LATERAL];
    const moved = apply(m, [{ type: "move_elements", ids, delta }]);
    const wye = fit(moved, "lat-f2");
    const drain = seg(moved, "bd-s1");
    // Still on the drain: its distance along the trunk grew by the move's length along the slope, and it dropped with it.
    expect((wye.host?.s ?? 0) - (fit(m, "lat-f2").host?.s ?? 0)).toBeCloseTo(100 / Math.cos(Math.atan(SLOPE)), 2);
    expect(wye.position.z - fit(m, "lat-f2").position.z).toBeCloseTo(-100 * SLOPE, 2);
    const t = wye.host ? wye.host.s / Math.hypot(drain.end.x - drain.start.x, drain.end.y - drain.start.y, drain.end.z - drain.start.z) : 0;
    expect(wye.position.x).toBeCloseTo(drain.start.x + t * (drain.end.x - drain.start.x), 2);
    expect(wye.position.y).toBeCloseTo(drain.start.y + t * (drain.end.y - drain.start.y), 2);
    expect(fall(seg(moved, "lat-s1"))).toBeCloseTo(SLOPE, 5);
    expect(validateModel(moved)).toEqual([]);
    // A push that really leaves the line is still refused.
    expect(refusal(m, { type: "move_elements", ids, delta: { x: delta.x, y: delta.y + 1 } })).toContain("can only slide along its trunk");
  });

  it("on a riser with an offset, the position is the lowest piece's and not the named piece's", () => {
    // The pieces from Level 2 up stand 50 mm east and 20 mm north of the ones below: joined end to end, not coaxial.
    const upper = new Set(["stk2-s1", "vtr-s1"]);
    const shift = <P extends { x: number; y: number }>(p: P): P => ({ ...p, x: p.x + 50, y: p.y + 20 });
    const elements = Object.fromEntries(
      Object.entries(before.elements).map(([id, el]) => [id, el.kind === "run_segment" && upper.has(id) ? { ...el, start: shift(el.start), end: shift(el.end) } : el]),
    ) as ModelState["elements"];
    const low = seg(before, "lat-s2").start;
    for (const seed of ["vtr-s1", "stk2-s1", "stub2-s1", "stk1-s1", "lat-s2"]) {
      const r = collectRiserElements(elements, seed as never);
      expect(r.segmentIds).toEqual(STACK);
      expect(r.position).toEqual({ x: low.x, y: low.y });
    }
    // The named upper piece really is somewhere else, so reading its own start would have failed above.
    const named = elements["vtr-s1"];
    expect(named?.kind === "run_segment" && named.start.x).toBe(low.x + 50);
  });

  it("a riser's position is its lowest piece's, whichever piece names it", () => {
    for (const seed of ["vtr-s1", "stub2-s1", "lat-s2"]) {
      const r = collectRiserElements(before.elements, seed as never);
      const lowest = seg(before, r.segmentIds[0] ?? "");
      expect(r.position).toEqual({ x: lowest.start.x, y: lowest.start.y });
    }
  });
});
