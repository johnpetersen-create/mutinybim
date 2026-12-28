/**
 * @jest-environment node
 *
 * What each edit does to a wall's recesses (issue #2365). They stay beside the doors on their wall, nothing stored is
 * trimmed, and an edit that leaves one uncut says so. No command writes a recess yet, so the walls are given theirs directly.
 */
import {
  applyChangeset, asRevision, commandSchema, executeCommand, planCommit, recessNotes, recessProblems, wallCutsOf, withUpgradePolicy,
  type Changeset, type ModelState, type Vec2, type Wall, type WallCut, type WallRecess,
} from "../src";
import { openingOverRecess } from "../src/hosting/recess-problems";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const recess = (over: Partial<WallRecess> = {}): WallRecess => ({ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 1800, bottomMm: 500, topMm: 1500, depthMm: 100, ...over });
/** One that runs to an end of its wall. */
const atEnd = (from = 5200): WallRecess => { const { toMm: _to, ...rest } = recess({ fromMm: from }); return rest; };
const atStart = (to = 800): WallRecess => { const { fromMm: _from, ...rest } = recess({ toMm: to }); return rest; };
const wallOf = (m: ModelState, id = "w-1"): Wall => {
  const el = element(m, id);
  if (el.kind !== "wall") throw new Error(`${id} is not a wall`);
  return el;
};
const stored = (m: Log, id = "w-1"): WallRecess => wallOf(m.head, id).cuts?.[0] as WallRecess;
const along = (m: Log, id = "w-1"): [number, number] => [stored(m, id).fromMm as number, stored(m, id).toMm as number];
/** What is cut out of the wall, along it. */
const cutAt = (m: Log): number[][] => wallCutsOf(m.head.elements, wallOf(m.head)).recesses.map((c) => [c.a, c.b]);
const offset = (m: Log, id = "d"): number => {
  const o = element(m.head, id);
  if (o.kind !== "opening") throw new Error(`${id} is not an opening`);
  return o.offset;
};
/** The recess's ends in plan. */
const inPlan = (m: Log, id = "w-1"): Vec2[] => {
  const w = wallOf(m.head, id);
  const len = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
  return along(m, id).map((s) => ({ x: w.start.x + ((w.end.x - w.start.x) * s) / len, y: w.start.y + ((w.end.y - w.start.y) * s) / len }));
};

/** Store cuts on a wall as a merge would leave them, with no command to check them. */
function store(m: Log, cuts: readonly WallCut[], id = "w-1"): void {
  m.head = { ...m.head, elements: { ...m.head.elements, [id]: { ...wallOf(m.head, id), cuts } } };
}
const said = (cs: Changeset, before: ModelState, m: Log): readonly string[] => recessNotes(before, m.head, cs.elements.map((e) => e.id));

/** The command's own answer: its summary, or why it was refused. */
const answer = (model: ModelState, command: Record<string, unknown>): readonly string[] => {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  return res.ok ? res.summary ?? [] : [res.error.message];
};

/** South w-1 (west to east), east w-2, north w-3, west w-4, 200 thick and 3000 high. */
function room(cuts: readonly WallCut[] = [recess()]): Log {
  const m = twoLevels("wall-cut-edits");
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }], closed: true, size: { thicknessMm: 200, heightMm: 3000 } });
  store(m, cuts);
  return m;
}
const door = (s: number, id = "d", extra: Record<string, unknown> = {}) => ({ type: "create_hosted", elementId: id, kind: "opening", openingType: "door", mark: id.toUpperCase(), hostId: "w-1", s, side: 1, size: { widthMm: 900, heightMm: 2100 }, ...extra });
const drag = (end: "start" | "end", to: Vec2, more: Record<string, unknown> = {}) => ({ type: "move_line_end", elementId: "w-1", end, to, ...more });
const place = (start: Vec2, end: Vec2) => ({ type: "set_element_placement", elementId: "w-1", placement: { kind: "line", levelId: "L1", start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } });

describe("two recesses on a turning wall", () => {
  const turn = drag("end", { x: 6000, y: 4500 }, { disjoin: true });
  const second = { id: "second", fromMm: 1900, toMm: 2700 };
  it("names both same-face recesses after the turn and clears the overlap on undo", () => {
    const m = room([recess(), recess(second)]);
    const before = m.head;
    const cs = m.ok(turn);
    // Projecting their centres along (0.8, 0.6) keeps both widths and leaves an 80 mm overlap.
    expect(cutAt(m)).toEqual([[720, 1520], [1440, 2240]]);
    expect(said(cs, before, m)).toEqual(["Recess r in Wall w-1 now overlaps recess second on the same face"]);
    expect(recessProblems(m.head.elements, wallOf(m.head))).toMatchObject([{ problem: "recess", cutId: "r", otherCutId: "second" }]);
    m.ok({ type: "undo", revision: cs.revision });
    expect(cutAt(m)).toEqual([[1000, 1800], [1900, 2700]]);
    expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
  });

  it("leaves touching edges, touching heights and separated faces clear", () => {
    for (const other of [
      recess({ ...second, fromMm: 2000, toMm: 2800 }),
      recess({ ...second, bottomMm: 1500, topMm: 2000 }),
      recess({ ...second, face: "right", depthMm: 50 }),
    ]) {
      const m = room([recess(), other]);
      const before = m.head;
      expect(said(m.ok(turn), before, m)).toEqual([]);
      expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
    }
  });
});

describe("a recess when its wall's end slides", () => {
  it("replays an older change as it was saved, without shifting the recess again", () => {
    const m = room();
    const start = m.head;
    const cs = m.ok(drag("start", { x: 500, y: 0 }));
    const older: Changeset = { ...cs, elements: cs.elements.map((el) => (el.id === "w-1" ? { ...el, cuts: [recess()] } as Wall : el)) };
    expect(wallOf(applyChangeset(start, older)).cuts).toEqual([recess()]);
    expect(wallOf(applyChangeset(start, cs))).toEqual(wallOf(m.head));
  });

  it.each([
    ["a neighbour moved", { type: "move_wall", wallId: "w-4", delta: { x: 500, y: 0 } }],
    ["neighbours moved together", { type: "move_elements", ids: ["w-4"], delta: { x: 500, y: 0 } }],
    ["a neighbour's end dragged", { type: "move_line_end", elementId: "w-4", end: "end", to: { x: 500, y: 0 } }],
    ["its own start dragged", drag("start", { x: 500, y: 0 })],
  ])("%s: it stays in plan, as far from the door as before, and Undo restores the record", (_name, command) => {
    const m = room();
    m.ok(door(4000));
    const before = wallOf(m.head);
    const cs = m.ok(command);
    expect(wallOf(m.head).start.x).toBe(500);
    expect(along(m)).toEqual([500, 1300]);
    expect(offset(m) - along(m)[1]).toBe(4000 - 1800);
    m.ok({ type: "undo", revision: cs.revision });
    const { version: _a, authoredRev: _b, ...now } = wallOf(m.head);
    const { version: _c, authoredRev: _d, ...was } = before;
    expect(now).toEqual(was);
  });

  it.each([
    ["the wall it stops on moves", "tee", { type: "move_wall", wallId: "w-4", delta: { x: -500, y: 0 } }],
    ["both its ends follow in one move", "w-1", { type: "move_elements", ids: ["w-4", "w-2"], delta: { x: 500, y: 0 } }],
    ["a neighbour turns it", "w-1", { type: "move_wall", wallId: "w-4", delta: { x: 0, y: 700 } }],
    ["a neighbour moves askew", "w-1", { type: "move_wall", wallId: "w-4", delta: { x: 500, y: 300 } }],
    ["it is moved with an end held", "tee", { type: "move_wall", wallId: "tee", delta: { x: 500, y: 300 } }],
  ])("keeps its distance from the door when %s", (_name, host, command) => {
    const m = room([]);
    m.ok({ type: "create_element", elementId: "tee", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 100, y: 2000 }, end: { x: 4000, y: 2000 } }, size: { thicknessMm: 200, heightMm: 3000 } });
    m.ok(door(2800, "d", { hostId: host }));
    store(m, [recess()], host);
    const before = m.head;
    m.ok(command);
    expect(m.head.elements[host]).not.toEqual(before.elements[host]);
    expect(offset(m) - along(m, host)[1]).toBeCloseTo(2800 - 1800, 6);
    expect(along(m, host)[1] - along(m, host)[0]).toBeCloseTo(800, 6);
  });

  it("stays beside the door on a slanted wall whose neighbour moves", () => {
    const m = twoLevels("slanted-neighbour");
    const make = (id: string, start: Vec2, end: Vec2) => m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: 3000 } });
    make("w-1", { x: 0, y: 0 }, { x: 6000, y: 2500 });
    make("w-4", { x: 0, y: 4000 }, { x: 0, y: 0 });
    m.ok(door(3000));
    store(m, [recess()]);
    const was = wallOf(m.head).start;
    for (const x of [300, -170, 410]) m.ok({ type: "move_wall", wallId: "w-4", delta: { x, y: 0 } });
    expect(wallOf(m.head).start).not.toEqual(was);
    expect(Math.abs(offset(m) - along(m)[1] - (3000 - 1800))).toBeLessThan(0.01);
  });

  it("leaves it alone when only the end slides, or the whole wall moves", () => {
    const m = room();
    m.ok({ type: "move_wall", wallId: "w-2", delta: { x: 700, y: 0 } });
    m.ok({ type: "move_wall", wallId: "w-1", delta: { x: 0, y: 300 } });
    expect(along(m)).toEqual([1000, 1800]);
  });

  it("keeps all of it when an end passes into it or past it, so dragging back restores it", () => {
    for (const [end, near, far, home] of [["start", 1400, 2500, 0], ["end", 1400, 700, 6000]] as const) {
      const m = room();
      const before = m.head;
      const into = m.ok(drag(end, { x: near, y: 0 }));
      expect(said(into, before, m)).toEqual(["Recess r in Wall w-1 now runs past the edge of the wall, so only part of it is cut"]);
      expect(wallCutsOf(m.head.elements, wallOf(m.head)).recesses[0]).toMatchObject(end === "start" ? { a: 0, b: 400 } : { a: 1000, b: 1400 });
      const partly = m.head;
      const past = m.ok(drag(end, { x: far, y: 0 }));
      expect(said(past, partly, m)).toEqual(["Recess r in Wall w-1 is no longer cut, because it is past the edge of the wall; it is kept, and comes back if it fits again"]);
      const gone = m.head;
      const back = m.ok(drag(end, { x: home, y: 0 }));
      expect(said(back, gone, m)).toEqual(["Recess r in Wall w-1 is cut again"]);
      expect(along(m)).toEqual([1000, 1800]);
    }
  });

  it("keeps one that runs to an end of the wall running to it, and its other side in plan, through any drags", () => {
    const toEnd = room([atEnd()]);
    for (const x of [5500, 5000, 5201, 6500, 6000]) toEnd.ok(drag("end", { x, y: 0 }));
    toEnd.ok({ type: "move_wall", wallId: "w-2", delta: { x: 500, y: 0 } });
    expect(stored(toEnd)).toEqual(atEnd());
    expect(cutAt(toEnd)).toEqual([[5200, 6500]]);
    toEnd.ok(drag("end", { x: 5000, y: 0 }));
    expect(wallCutsOf(toEnd.head.elements, wallOf(toEnd.head)).unfit).toEqual([{ id: "r", reason: "outside_wall" }]);
    const toStart = room([atStart()]);
    for (const x of [500, 1000, -400]) toStart.ok(drag("start", { x, y: 0 }));
    expect(stored(toStart)).toEqual(atStart(1200));
    expect(cutAt(toStart)).toEqual([[0, 1200]]);
    toStart.ok(drag("start", { x: 0, y: 0 }));
    expect(stored(toStart)).toEqual(atStart());
    const whole = room([recess({ fromMm: undefined, toMm: undefined })]);
    whole.ok(drag("start", { x: 500, y: 0 }));
    expect(cutAt(whole)).toEqual([[0, 5500]]);
  });

  it("treats one whose number is the wall's length as any other", () => {
    const m = room([recess({ fromMm: 5000, toMm: 6000 })]);
    m.ok(drag("end", { x: 6500, y: 0 }));
    expect(along(m)).toEqual([5000, 6000]);
    m.ok(drag("end", { x: 5500, y: 0 }));
    m.ok(drag("end", { x: 6000, y: 0 }));
    expect(stored(m)).toEqual(recess({ fromMm: 5000, toMm: 6000 }));
  });

  it("says it runs past the edge when that first happens, not at every further drag", () => {
    const m = room();
    const notes = [1700, 1600, 1500, 1750].map((x) => { const before = m.head; return said(m.ok(drag("end", { x, y: 0 })), before, m).length; });
    expect(notes).toEqual([1, 0, 0, 0]);
  });

  it("stays in plan on the same face when the end is dragged past the other end", () => {
    const m = room([recess({ fromMm: 1000, toMm: 1800, face: "left" })]);
    m.ok(drag("start", { x: 7000, y: 0 }, { disjoin: true }));
    expect(stored(m)).toMatchObject({ fromMm: 5200, toMm: 6000, face: "right" });
    expect(inPlan(m).map((p) => p.x).sort((a, b) => a - b)).toEqual([1000, 1800]);
    m.ok(drag("start", { x: 0, y: 0 }, { disjoin: true }));
    expect(stored(m)).toEqual(recess());
  });

  it("isn't stretched over the wall by an end that is dragged past the other", () => {
    for (const [end, past, home, cut] of [["start", 7000, 0, atEnd()], ["start", 7000, 0, atStart()], ["end", -1000, 6000, atEnd()], ["end", -1000, 6000, atStart()]] as const) {
      const m = room([cut]);
      const was = cutAt(m);
      m.ok(drag(end, { x: past, y: 0 }, { disjoin: true }));
      expect(cutAt(m)).toEqual([]);
      m.ok(drag(end, { x: home, y: 0 }, { disjoin: true }));
      expect(cutAt(m)).toEqual(was);
      expect(stored(m).face).toBe("left");
    }
    const whole = room([recess({ fromMm: undefined, toMm: undefined })]);
    whole.ok(drag("start", { x: 7000, y: 0 }, { disjoin: true }));
    expect([cutAt(whole), stored(whole).face]).toEqual([[[0, 1000]], "right"]);
  });

  it("holds its place on a slanted wall to the rounding of its ends", () => {
    const m = twoLevels("slanted");
    const at = (s: number): Vec2 => ({ x: s * Math.cos(0.37), y: s * Math.sin(0.37) });
    m.ok({ type: "create_element", elementId: "w-1", kind: "wall", levelId: "L1", placement: { kind: "line", start: at(0), end: at(6000) }, size: { thicknessMm: 200, heightMm: 3000 } });
    store(m, [recess()]);
    const was = inPlan(m);
    for (const s of [321.7, -88.13, 500]) m.ok(drag("start", at(s)));
    inPlan(m).forEach((p, i) => expect(Math.hypot(p.x - (was[i] as Vec2).x, p.y - (was[i] as Vec2).y)).toBeLessThan(0.005));
  });
});

describe("a recess when its wall turns or is placed again", () => {
  it("is measured by its middle along a dragged wall, as doors are", () => {
    const m = room([recess({ fromMm: 1000, toMm: 1800 })]);
    m.ok(door(4000));
    m.ok(drag("end", { x: 6000, y: 2500 }, { disjoin: true }));
    const cos = 6000 / Math.hypot(6000, 2500);
    const [from, to] = along(m);
    expect((from + to) / 2).toBeCloseTo(1400 * cos, 2);
    expect(to - from).toBeCloseTo(800, 2);
    expect(offset(m)).toBe(Math.round(4000 * cos));
  });

  it("keeps its other side as far from the end that stayed still, however often the wall is turned there and back", () => {
    const longer = Math.hypot(6000, 3000) - 6000;
    for (const [end, away, home] of [["end", { x: 6000, y: 3000 }, { x: 6000, y: 0 }], ["start", { x: 0, y: 3000 }, { x: 0, y: 0 }]] as const) {
      for (const cut of [atEnd(), atStart()]) {
        const m = room([cut]);
        const side = (cut.fromMm ?? cut.toMm) as number;
        for (let i = 0; i < 4; i++) {
          m.ok(drag(end, away, { disjoin: true }));
          const at = end === "end" ? side : side + longer;
          const [a, b] = cutAt(m)[0] as [number, number];
          expect(a).toBeCloseTo(cut.fromMm === undefined ? 0 : at, 2);
          expect(b).toBeCloseTo(cut.toMm === undefined ? 6000 + longer : at, 2);
          m.ok(drag(end, home, { disjoin: true }));
        }
        expect(stored(m)).toEqual(cut);
      }
    }
  });

  it("doesn't jump when a dragged end leaves the wall's line by a little", () => {
    for (const cut of [atEnd(), atStart(), recess()]) for (const [end, x] of [["end", 7000], ["end", 5500], ["start", 500], ["start", -500]] as const) {
      const after = (y: number): number[] => { const m = room([cut]); m.ok(drag(end, { x, y }, { disjoin: true })); return cutAt(m)[0] as number[]; };
      const straight = after(0);
      for (const y of [0.0005, 0.001, 1, -1]) after(y).forEach((v, i) => expect(Math.abs(v - (straight[i] as number))).toBeLessThan(0.01));
    }
  });

  it("stays clear of a door that a straight drag leaves clear", () => {
    for (const y of [0, 1]) {
      const m = room([atStart()]);
      m.ok(door(1300));
      const before = m.head;
      expect(said(m.ok(drag("start", { x: 500, y })), before, m)).toEqual([]);
      expect(offset(m)).toBe(800);
      expect(cutAt(m)[0]?.[0]).toBe(0);
      expect(cutAt(m)[0]?.[1]).toBeCloseTo(300, 2);
    }
  });

  it("ends in the same place whether its end is dragged or follows a neighbour", () => {
    for (const cut of [atEnd(), atStart()]) for (const y of [0, 1]) {
      const dragged = room([cut]);
      dragged.ok(drag("end", { x: 7000, y }));
      const followed = room([cut]);
      followed.ok({ type: "move_wall", wallId: "w-2", delta: { x: 1000, y } });
      expect(wallOf(followed.head).end).toEqual(wallOf(dragged.head).end);
      expect(stored(followed)).toEqual(stored(dragged));
      expect(stored(dragged)).toEqual(cut);
    }
  });

  it("keeps its other side on a slanted wall dragged to whole millimetres", () => {
    const m = twoLevels("slanted-end");
    m.ok({ type: "create_element", elementId: "w-1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 2500 } }, size: { thicknessMm: 200, heightMm: 3000 } });
    store(m, [atEnd(5700)]);
    m.ok(drag("end", { x: 7000, y: 2917 }));
    expect(stored(m)).toEqual(atEnd(5700));
    m.ok(drag("start", { x: 1000, y: 417 }));
    expect(stored(m).fromMm).toBeCloseTo(5700 + Math.hypot(6000, 2500) - Math.hypot(7000, 2917), 2);
  });

  it("keeps its distance from the start when a neighbour turns the wall, as doors do", () => {
    const m = room();
    m.ok(door(4000));
    m.ok({ type: "move_line_end", elementId: "w-2", end: "start", to: { x: 6500, y: -600 } });
    expect(wallOf(m.head).end).toEqual({ x: 6500, y: -600 });
    expect([along(m), offset(m)]).toEqual([[1000, 1800], 4000]);
  });

  it("stays where it stood when the wall's start and end trade places", () => {
    const m = room();
    m.ok(place({ x: 6000, y: 0 }, { x: 0, y: 0 }));
    expect(stored(m)).toEqual(recess({ face: "right", fromMm: 4200, toMm: 5000 }));
    m.ok(place({ x: 0, y: 0 }, { x: 6000, y: 0 }));
    expect(stored(m)).toEqual(recess());
    for (const [cut, swapped] of [[atEnd(), atStart()], [atStart(), atEnd()]] as const) {
      store(m, [cut]);
      m.ok(place({ x: 6000, y: 0 }, { x: 0, y: 0 }));
      expect(stored(m)).toEqual({ ...swapped, face: "right" });
      m.ok(place({ x: 0, y: 0 }, { x: 6000, y: 0 }));
    }
  });

  it("knows a swap when the ends are a hair off, or the wall is kept to one side of its line", () => {
    const m = room();
    m.ok(place({ x: 6000, y: 0.002 }, { x: 0, y: 0 }));
    expect(along(m)).toEqual([4200, 5000]);
    const line = (start: Vec2, end: Vec2) => { const c = place(start, end); return { ...c, placement: { ...c.placement, lateral: "left" } }; };
    const side = room([]);
    side.ok(line({ x: 0, y: 0 }, { x: 6000, y: 0 }));
    store(side, [recess()]);
    const was = wallOf(side.head).start;
    side.ok(line({ x: 6000, y: 0 }, { x: 0, y: 0 }));
    expect(Math.abs(wallOf(side.head).end.y - was.y)).toBeCloseTo(200, 3);
    expect(stored(side)).toEqual(recess({ face: "right", fromMm: 4200, toMm: 5000 }));
    // One that is laid somewhere else, or not turned round, is no swap.
    const away = room();
    away.ok(place({ x: 6000, y: 900 }, { x: 0, y: 900 }));
    expect(along(away)).toEqual([1000, 1800]);
    for (const [start, end] of [[6000, 500], [5500, 0]] as const) {
      const shorter = room();
      shorter.ok(place({ x: start, y: 0 }, { x: end, y: 0 }));
      expect(along(shorter)).toEqual([1000, 1800]);
    }
    // A wall about as long as it is thick, turned round one end, isn't swapped. Swapped end for end, it is.
    for (const length of [150, 200, 390]) for (const [start, end, swapped] of [[0, -length, false], [length, 0, true]] as const) {
      const short = room([]);
      short.ok(place({ x: 0, y: 0 }, { x: length, y: 0 }));
      store(short, [recess({ fromMm: 20, toMm: 60 })]);
      short.ok(place({ x: start, y: 0 }, { x: end, y: 0 }));
      expect(stored(short)).toEqual(swapped ? recess({ face: "right", fromMm: length - 60, toMm: length - 20 }) : recess({ fromMm: 20, toMm: 60 }));
    }
    // Shorter than it is thick, both its ends stay near each other.
    const stub = room([]);
    stub.ok(place({ x: 0, y: 0 }, { x: 150, y: 0 }));
    store(stub, [recess({ fromMm: 20, toMm: 60 })]);
    stub.ok(place({ x: 30, y: 0 }, { x: 180, y: 0 }));
    expect(stored(stub)).toEqual(recess({ fromMm: 20, toMm: 60 }));
  });
});

describe("a recess when its wall changes size or type", () => {
  it.each([
    ["thinner", { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 90 }, "it would leave almost no wall behind it", { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 200 }],
    ["lower", { ...place({ x: 0, y: 0 }, { x: 6000, y: 0 }), heightMm: 400 }, "it is past the edge of the wall", { ...place({ x: 0, y: 0 }, { x: 6000, y: 0 }), heightMm: 3000 }],
    ["a curtain wall", { type: "set_element_values", elementIds: ["w-1"], values: { "architecture.wall_function": "CURTAIN" } }, "the wall is a curtain or glazed wall", { type: "set_element_values", elementIds: ["w-1"], values: { "architecture.wall_function": null } }],
  ])("%s: the edit lands, says so, keeps it, and undoing it by hand brings it back", (_name, command, why, undo) => {
    const m = room();
    const before = m.head;
    const cs = m.ok(command);
    expect(said(cs, before, m)).toEqual([`Recess r in Wall w-1 is no longer cut, because ${why}; it is kept, and comes back if it fits again`]);
    expect(stored(m)).toEqual(recess());
    m.ok(undo);
    expect(wallCutsOf(m.head.elements, wallOf(m.head)).recesses).toHaveLength(1);
  });

  it("says so for a type edit that reaches the walls of that type, naming the first five", () => {
    const m = room();
    m.ok({ type: "create_element_type", typeId: "wt", name: "Type", forKinds: ["wall"] });
    for (let i = 0; i < 7; i++) {
      m.ok({ type: "create_element", elementId: `t${i}`, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 10_000 + i * 1000 }, end: { x: 5000, y: 10_000 + i * 1000 } }, size: { thicknessMm: 200, heightMm: 3000 } });
      m.ok({ type: "set_element_type", elementIds: [`t${i}`], typeId: "wt" });
      store(m, [recess()], `t${i}`);
    }
    const lines = answer(m.head, { type: "set_element_values", elementIds: ["wt"], values: { "architecture.wall_function": "CURTAIN" } }).filter((line) => /recess/i.test(line));
    expect(lines).toHaveLength(6);
    expect(lines[0]).toMatch(/^Recess r in Wall t0 is no longer cut, because the wall is a curtain or glazed wall/);
    expect(lines[5]).toBe("2 more changes to recesses; run the model checks to see which don't fit");
  });

  it("says so when a lowered level brings the wall's top down over it, and not again at the next edit", () => {
    const m = room();
    m.ok({ type: "set_element_placement", elementId: "w-1", placement: { kind: "line", levelId: "L1", topLevelId: "L2", topOffsetMm: 0, start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } });
    const before = m.head;
    const cs = m.ok({ type: "update_level", levelId: "L2", elevationMm: 1200 });
    expect(said(cs, before, m)).toEqual(["Recess r in Wall w-1 now runs past the edge of the wall, so only part of it is cut"]);
    expect(stored(m)).toEqual(recess());
    expect(answer(m.head, { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 220 }).filter((line) => /recess/i.test(line))).toEqual([]);
  });

  it("says so in the command's own answer, once per batch and only about how it ends", () => {
    const m = room();
    const thin = { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 90 };
    const thick = { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 200 };
    const notes = (steps: readonly Record<string, unknown>[]) => answer(m.head, { type: "batch_edits", commands: steps }).filter((line) => line.startsWith("Recess"));
    expect(notes([thin])).toHaveLength(1);
    expect(notes([thin, { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 80 }])).toHaveLength(1);
    expect(notes([thin, thick])).toEqual([]);
  });
});

describe("a wall copied to another level", () => {
  const copy = (ids: readonly string[]) => ({ type: "copy_to_levels", ids, targets: [{ levelId: "L2", idMap: Object.fromEntries(ids.map((id) => [id, `${id}-up`])) }] });

  it("takes its recesses along, each as stored, and an edit to the copy leaves the first wall alone", () => {
    const cuts = [recess(), { ...atEnd(), id: "e" }, recess({ id: "off", fromMm: 5000, toMm: 7000, face: "right" }), { id: "g", kind: "groove" }];
    const m = room(cuts);
    m.ok(door(4000));
    // The copy's recesses are new to the model, so the two it doesn't cut are named.
    expect(answer(m.head, copy(["w-1", "d"])).filter((line) => line.startsWith("Recess"))).toEqual([
      expect.stringMatching(/^Recess off in Wall w-1-up isn't cut, because it would leave almost no wall behind it/),
      expect.stringMatching(/^Recess g in Wall w-1-up isn't cut, because this version doesn't know that kind of cut/),
    ]);
    m.ok(copy(["w-1", "d"]));
    expect(wallOf(m.head, "w-1-up").cuts).toEqual(cuts);
    expect(wallCutsOf(m.head.elements, wallOf(m.head, "w-1-up"))).toEqual(wallCutsOf(m.head.elements, wallOf(m.head)));
    m.ok({ type: "move_line_end", elementId: "w-1-up", end: "start", to: { x: 500, y: 0 } });
    expect(along(m, "w-1-up")).toEqual([500, 1300]);
    expect(wallOf(m.head).cuts).toEqual(cuts);
  });
});

describe("a door and a recess in each other's way", () => {
  const refusal = "Recess r in Wall w-1 and door D would overlap; keep them clear of each other, or move or resize one of them first";
  /** A door over the recess, as a merge would leave it. */
  const overlapping = (): Log => { const m = room([]); m.ok(door(1200)); store(m, [recess()]); return m; };

  it("refuses a door added, moved or widened over a recess, and takes one beside it", () => {
    const m = room();
    expect(m.refused(door(1200))).toBe(refusal);
    m.ok(door(2250));
    expect(m.refused({ type: "move_elements", ids: ["d"], delta: { x: -100, y: 0 } })).toBe(refusal);
    expect(m.refused({ type: "set_opening_size", elementIds: ["d"], widthMm: 1000 })).toBe(refusal);
    m.ok({ type: "set_opening_size", elementIds: ["d"], widthMm: 800 });
  });

  it("takes an opening above or below it, and one that only a corner of the hole's box reaches", () => {
    const m = room([recess({ bottomMm: 0, topMm: 900 })]);
    m.ok(door(1400, "o", { openingType: "window", size: { widthMm: 900, heightMm: 900 }, values: { "opening.sill_mm": 900 } }));
    const round = { openingType: "opening", size: { widthMm: 1000, heightMm: 1000 }, values: { "opening.shape": "round", "opening.sill_mm": 1000 } };
    const corner = room([recess({ fromMm: 1000, toMm: 1800, bottomMm: 0, topMm: 1100 })]);
    corner.ok(door(2240, "o", round));
    const under = room([recess({ fromMm: 1000, toMm: 1800, bottomMm: 0, topMm: 1100 })]);
    expect(under.refused(door(1700, "o", round))).toContain("Recess r in Wall w-1 and opening O would overlap");
  });

  it("judges each step of a batch on its own, so it answers as the same steps one by one do", () => {
    const move = (x: number, y = 0) => ({ type: "move_elements", ids: ["d"], delta: { x, y } });
    const thick = (thicknessMm: number) => ({ type: "set_element_thickness", elementIds: ["w-1"], thicknessMm });
    const turn = drag("end", { x: 6000, y: 3000 }, { disjoin: true });
    const cases: readonly (readonly [readonly ({ readonly type: string } & Readonly<Record<string, unknown>>)[], number | null])[] = [
      // The step that is refused, or null when all of it lands.
      [[move(-750), move(-800), move(1600)], 2],
      [[move(-750), move(100)], null],
      [[turn, move(5, 2)], null],
      [[turn, { type: "set_opening_size", elementIds: ["d"], widthMm: 890 }], null],
      [[thick(201), move(-1000)], 2],
      [[thick(90), door(1200, "e"), thick(200)], null],
      [[thick(210), door(1200, "e")], 2],
      [[{ type: "delete_elements", ids: ["d"], policy: "cascade" }, door(1200), thick(210)], 2],
    ];
    for (const [steps, at] of cases) {
      const single = room();
      const batch = room();
      for (const m of [single, batch]) m.ok(door(3000));
      if (steps[0] === turn) for (const m of [single, batch]) m.ok(move(-750));
      const alone = steps.findIndex((step) => !single.submit(step).ok);
      expect(alone).toBe(at === null ? -1 : at - 1);
      const res = batch.submit({ type: "batch_edits", commands: steps });
      expect(res.ok ? null : res.message).toEqual(at === null ? null : expect.stringMatching(new RegExp(`^Step ${at} of ${steps.length} .*would overlap`)));
      if (res.ok) expect(recessProblems(batch.head.elements, wallOf(batch.head))).toEqual(recessProblems(single.head.elements, wallOf(single.head)));
    }
  });

  it("can't be walked over the recess beside an edit to the wall in the same batch", () => {
    const m = room();
    m.ok(door(2250));
    const step = (i: number) => ({ type: "batch_edits", commands: [{ type: "move_elements", ids: ["d"], delta: { x: -1, y: 0 } }, { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 201 + (i % 2) }] });
    m.ok(step(0));
    expect(m.refused(step(1))).toContain("would overlap");
    expect(offset(m)).toBe(2249);
  });

  it("lands a type edit that lowers windows over it, and says so; giving one window that type is refused", () => {
    const words = "Recess r in Wall w-1 now overlaps window D";
    const sill = (id: string, mm: number) => ({ type: "set_element_values", elementIds: [id], values: { "opening.sill_mm": mm } });
    const make = (typeId: string, mm: number) => [{ type: "create_element_type", typeId, name: typeId, forKinds: ["opening"] }, sill(typeId, mm)];
    const m = room();
    for (const command of [...make("high", 1600), ...make("low", 1000)]) m.ok(command);
    m.ok(door(1400, "d", { openingType: "window", size: { widthMm: 900, heightMm: 900 }, typeId: "high" }));
    expect(answer(m.head, sill("high", 1000))).toContain(words);
    expect(answer(m.head, { type: "batch_edits", commands: [{ type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 210 }, sill("high", 1000)] })).toContain(words);
    expect(m.refused({ type: "set_element_type", elementIds: ["d"], typeId: "low" })).toContain("window D would overlap");
    expect(m.refused(sill("d", 1000))).toContain("window D would overlap");
  });

  it("lands a wall's own drag when its door's fill sits off the middle of the hole", () => {
    const m = room([]);
    m.ok(door(2250));
    m.ok({ type: "set_element_values", elementIds: ["d"], values: { "opening.fill_offset_mm": 60 } });
    store(m, [recess()]);
    const before = m.head;
    expect(said(m.ok(drag("end", { x: 6000, y: 2500 }, { disjoin: true })), before, m)).toEqual(["Recess r in Wall w-1 now overlaps door D"]);
  });

  it("lets a model that already has an overlap be edited, and the overlap made smaller but not larger", () => {
    const m = overlapping();
    m.ok({ type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 220 });
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: -300, y: 0 } });
    m.ok({ type: "move_elements", ids: ["d"], delta: { x: -100, y: 0 } });
    expect(m.refused({ type: "move_elements", ids: ["d"], delta: { x: 50, y: 0 } })).toBe(refusal);
    m.ok({ type: "set_opening_size", elementIds: ["d"], widthMm: 800 });
    m.ok({ type: "move_elements", ids: ["d"], delta: { x: 2500, y: 0 } });
  });

  it("never lets small steps walk a door over a recess", () => {
    const m = room();
    m.ok(door(2250));
    const step = { type: "move_elements", ids: ["d"], delta: { x: -1, y: 0 } };
    m.ok(step);
    for (let i = 0; i < 3; i++) expect(m.refused(step)).toBe(refusal);
    expect(offset(m)).toBe(2249);
    const wide = room([]);
    wide.ok(door(1980));
    store(wide, [recess({ fromMm: 500, toMm: 2000, bottomMm: 900, topMm: 930 })]);
    expect(wide.refused({ type: "move_elements", ids: ["d"], delta: { x: -10, y: 0 } })).toBe(refusal);
  });

  it("lands an edit to the wall that brings the two together, and says so once", () => {
    const words = "Recess r in Wall w-1 now overlaps door D";
    // Turned by its end: the two keep different distances.
    const turnedWall = room();
    turnedWall.ok(door(2250));
    let before = turnedWall.head;
    expect(said(turnedWall.ok(drag("end", { x: 6000, y: 2500 }, { disjoin: true })), before, turnedWall)).toEqual([words]);
    before = turnedWall.head;
    expect(said(turnedWall.ok(drag("end", { x: 6000, y: 3500 }, { disjoin: true })), before, turnedWall)).toEqual([]);
    // Swapped: a door keeps its distance from the start.
    const swapped = room();
    swapped.ok(door(4600));
    before = swapped.head;
    expect(said(swapped.ok(place({ x: 6000, y: 0 }, { x: 0, y: 0 })), before, swapped)).toEqual([words]);
    // A neighbour and a door moved in one command: the wall between them changed too.
    const both = room();
    both.ok(door(500));
    before = both.head;
    expect(said(both.ok({ type: "move_elements", ids: ["w-4", "d"], delta: { x: 700, y: 0 } }), before, both)).toEqual([words]);
  });

  it("doesn't mistake rounding for an overlap: a dragged wall's doors go to the whole millimetre, its recesses don't", () => {
    for (const m of [room(), overlapping()]) {
      if (!m.head.elements.d) m.ok(door(2250));
      for (const x of [500.4, 0, 250.6, 0.4]) m.ok(drag("start", { x, y: 0 }));
    }
  });

  it("refuses an overlap of 2 mm, and leaves one within a door's rounding out of the check", () => {
    const m = room();
    expect(answer(m.head, door(2248))).toEqual([expect.stringMatching(/^Recess r in Wall w-1 and door D would overlap/)]);
    store(m, [recess({ toMm: 1800.5 })]);
    m.ok(door(2250));
    expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
  });

  it("doesn't blame the edit that brings back a recess a door was put over meanwhile", () => {
    const m = room();
    m.ok({ type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 90 });
    m.ok(door(1200));
    expect(answer(m.head, { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 200 }).slice(1)).toEqual(["Recess r in Wall w-1 is cut again", "Recess r in Wall w-1 now overlaps door D"]);
    const glazed = room();
    const as = (value: string | null) => ({ type: "set_element_values", elementIds: ["w-1"], values: { "architecture.wall_function": value } });
    glazed.ok(as("CURTAIN"));
    glazed.ok(door(1200));
    expect(answer(glazed.head, as(null)).slice(1)).toEqual(["Recess r in Wall w-1 is cut again", "Recess r in Wall w-1 now overlaps door D"]);
  });

  it("lands a merge that brings a door and a recess together, and says so in the check", () => {
    const m = room([]);
    m.ok(door(1200));
    const record = { ...wallOf(m.head), cuts: [recess()] };
    const res = executeCommand(m.head, { type: "merge_branch_part" } as never, { mergeLanding: { writes: [{ elementId: record.id, record }], add: [], remove: [] } } as never);
    if (!res.ok) throw new Error(res.error.message);
    expect(recessProblems(res.model.elements, record).map((p) => p.problem)).toEqual(["opening"]);
  });

  it("never refuses an Undo that puts an overlap back", () => {
    const m = overlapping();
    const cs = m.ok({ type: "move_elements", ids: ["d"], delta: { x: 2500, y: 0 } });
    m.ok({ type: "undo", revision: cs.revision });
    expect(offset(m)).toBe(1200);
    // This one lists only the door as changed, and still says so.
    const sized = m.ok({ type: "set_opening_size", elementIds: ["d"], heightMm: 400 });
    expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
    const before = m.head;
    expect(said(m.ok({ type: "undo", revision: sized.revision }), before, m)).toEqual(["Recess r in Wall w-1 now overlaps door D"]);
  });

  it("is told the wall didn't change by every edit to only a door or window: its record stays the same object", () => {
    const start = room([]);
    start.ok({ type: "create_element_type", typeId: "t", name: "T", forKinds: ["opening"] });
    start.ok(door(3000));
    store(start, [recess()]);
    const at = (s: number) => ({ type: "set_element_placement", elementId: "d", placement: { kind: "point", levelId: "L1", position: { x: s, y: 0 }, offsetMm: 0, rotationDeg: 0 } });
    const rehost = (added: Record<string, unknown>) => [{ type: "delete_elements", ids: ["d"], policy: "cascade" }, added];
    const edits: Record<string, Record<string, unknown>> = {
      move: { type: "move_elements", ids: ["d"], delta: { x: 100, y: 0 } },
      resize: { type: "set_opening_size", elementIds: ["d"], widthMm: 800, heightMm: 2000 },
      retype: { type: "set_element_type", elementIds: ["d"], typeId: "t" },
      values: { type: "set_element_values", elementIds: ["d"], values: { "opening.sill_mm": 50 } },
      // No command moves an opening to another wall: it is removed and added again under the same id.
      rehost: { type: "batch_edits", commands: rehost(door(2000, "d", { hostId: "w-3" })) },
      add: door(4200, "e"),
      remove: { type: "delete_elements", ids: ["d"], policy: "cascade" },
    };
    // As saved and loaded again, no record is the object it was, which is why only the state just before counts.
    for (const model of [start.head, JSON.parse(JSON.stringify(start.head)) as ModelState]) for (const [name, command] of Object.entries(edits)) for (const batch of [false, true]) {
      const parsed = commandSchema.parse(batch ? { type: "batch_edits", commands: [...((command.commands as Record<string, unknown>[] | undefined) ?? [command]), { type: "set_element_values", elementIds: ["w-3"], values: { "x.note": "a" } }] } : command);
      const res = withUpgradePolicy(() => true, () => executeCommand(model, parsed));
      if (!res.ok) throw new Error(`${name}: ${res.error.message}`);
      const d = res.model.elements.d;
      expect([name, res.model.elements["w-1"] === model.elements["w-1"], name === "add" || d !== model.elements.d]).toEqual([name, true, true]);
    }
    const moved = (model: ModelState, ...commands: Record<string, unknown>[]) => answer(model, commands.length > 1 ? { type: "batch_edits", commands } : commands[0]!);
    const loaded = JSON.parse(JSON.stringify(start.head)) as ModelState;
    // An opening can't be placed like a wall can, so that is no way past the check.
    expect(moved(loaded, at(1200))).toEqual(["Door D sits in its wall; move it along the wall instead of placing it"]);
    expect(moved(loaded, { type: "move_elements", ids: ["d"], delta: { x: -1800, y: 0 } })).toEqual([refusal]);
    // From another wall onto the recess, alone and as the second step.
    expect(moved(loaded, ...rehost(door(2000, "d", { hostId: "w-3" })), ...rehost(door(1200)))).toEqual([`Step 4 of 4 (create hosted): ${refusal}`]);
  });

  it("still refuses a door moved over it when that brings the wall's own record up to date", () => {
    const m = room([]);
    m.ok(door(2250));
    m.ok({ type: "create_element", elementId: "f", kind: "slab", levelId: "L2", placement: { kind: "area", outline: [{ x: -500, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 4500 }, { x: -500, y: 4500 }] }, size: { thicknessMm: 200 } });
    store(m, [recess()]);
    const with1 = (over: Record<string, unknown>): ModelState => JSON.parse(JSON.stringify({ ...m.head, elements: { ...m.head.elements, "w-1": { ...wallOf(m.head), ...over } } })) as ModelState;
    const { placement } = wallOf(m.head);
    const models = {
      "saved by an older version": with1({ schemaVersion: 1 }),
      "saved without a version": with1({ schemaVersion: undefined, classId: undefined, classSource: undefined }),
      "run up to a floor, its height out of date": with1({ height: 2900, placement: { ...placement, topSurface: { to: "structure" } } }),
    };
    const move = (x: number) => ({ type: "move_elements", ids: ["d"], delta: { x, y: 0 } });
    for (const [name, model] of Object.entries(models)) {
      const clear = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(move(100))));
      if (!clear.ok) throw new Error(`${name}: ${clear.error.message}`);
      // The case is real: the wall's record is rewritten by moving only its door.
      expect([name, clear.model.elements["w-1"] === model.elements["w-1"]]).toEqual([name, false]);
      expect([name, answer(model, move(-300))]).toEqual([name, [refusal]]);
      expect([name, answer(model, { type: "batch_edits", commands: [move(100), move(-400)] })]).toEqual([name, [`Step 2 of 2 (move elements): ${refusal}`]]);
    }
  });

  it("says so when a deleted type drops its window onto it", () => {
    const m = room([]);
    for (const command of [{ type: "create_element_type", typeId: "t", name: "T", forKinds: ["opening"] }, { type: "set_element_values", elementIds: ["t"], values: { "opening.sill_mm": 1700 } }]) m.ok(command);
    m.ok(door(1400, "d", { openingType: "window", size: { widthMm: 900, heightMm: 900 }, typeId: "t" }));
    store(m, [recess()]);
    expect(recessProblems(m.head.elements, wallOf(m.head))).toEqual([]);
    expect(answer(m.head, { type: "delete_elements", ids: ["t"], policy: "cascade" })).toContain("Recess r in Wall w-1 now overlaps window D");
  });

  it("isn't refused at the end of a batch for what a type edit in it did", () => {
    const sill = (ids: readonly string[], mm: number) => ({ type: "set_element_values", elementIds: ids, values: { "opening.sill_mm": mm } });
    const m = room();
    for (const command of [{ type: "create_element_type", typeId: "t", name: "T", forKinds: ["opening"] }, sill(["t"], 1600)]) m.ok(command);
    const win = (s: number, id: string, extra: Record<string, unknown> = {}) => door(s, id, { openingType: "window", size: { widthMm: 900, heightMm: 900 }, ...extra });
    m.ok(win(1400, "d", { typeId: "t" }));
    m.ok(win(3500, "e"));
    const words = "Recess r in Wall w-1 now overlaps window D";
    expect(answer(m.head, { type: "batch_edits", commands: [sill(["t"], 1000), { type: "move_elements", ids: ["d"], delta: { x: 300, y: 0 } }] })).toContain(words);
    // A window listed as changed whose own record is the same isn't one this command changed.
    const lowered = m.ok(sill(["t"], 1000));
    const before = { ...m.head, elements: { ...m.head.elements, t: { ...element(m.head, "t"), values: { "opening.sill_mm": 1600 } } } } as ModelState;
    expect(lowered.elements.map((e) => e.id)).toEqual(["t"]);
    expect(openingOverRecess(before, m.head, ["d", "t"] as never)).toBeNull();
    m.ok(sill(["t"], 1600));
    // One command that changes the type and another window: that window isn't in the way.
    expect(answer(m.head, sill(["t", "e"], 1000))).toContain(words);
  });

  it("checks the wall's height where the recess is, including a step exactly at its end", () => {
    const { head } = room();
    const point = (atMm: number, topMm: number) => ({ atMm, baseMm: 0, topMm });
    const profiled = (end: number, top: number): ModelState => {
      const bodyProfile = [point(0, top), point(end, top), point(end, 3000), point(6000, 3000)];
      return { ...head, elements: { ...head.elements, "w-1": { ...wallOf(head), bodyProfile } } };
    };
    // The recess runs from 1000 to 1800, and from 500 to 1500 above its foot.
    const lowered = profiled(1800, 400);
    expect(wallCutsOf(lowered.elements, wallOf(lowered))).toEqual({ recesses: [], unfit: [{ id: "r", reason: "outside_wall" }] });
    expect(recessNotes(head, lowered, [wallOf(head).id])).toEqual([expect.stringContaining("is no longer cut")]);
    const partly = profiled(1400, 400);
    expect(recessNotes(head, partly, [wallOf(head).id])).toEqual([expect.stringContaining("only part of it is cut")]);
    const whole = profiled(1000, 400);
    expect(recessProblems(whole.elements, wallOf(whole))).toEqual([]);
  });

  it("reports a top that only clips the low end of a recess on a slope", () => {
    const { head } = room();
    // The wall top rises from 1400 to 1720 across the 1500 high head of the recess.
    const bodyProfile = [{ atMm: 0, baseMm: 0, topMm: 1000 }, { atMm: 6000, baseMm: 0, topMm: 3400 }];
    const wall = { ...wallOf(head), bodyProfile };
    expect(recessProblems({ ...head.elements, "w-1": wall }, wall).map((p) => p.problem)).toEqual(["cut_off"]);
  });

  it("reads both at their own place on a sloping foot", () => {
    const foot = { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 1200, topMm: 4200 }] };
    const m = room([]);
    m.ok(door(3000, "o", { openingType: "window", size: { widthMm: 1000, heightMm: 500 }, values: { "opening.sill_mm": 1000 } }));
    // The window's foot is at 600, so it runs from 1600 to 2100 above the level. This recess's foot is at 520.
    const at = (bottomMm: number, topMm: number) => recessProblems({ ...m.head.elements, "w-1": { ...wallOf(m.head), ...foot, cuts: [recess({ fromMm: 2500, toMm: 2700, bottomMm, topMm })] } }, { ...wallOf(m.head), ...foot, cuts: [recess({ fromMm: 2500, toMm: 2700, bottomMm, topMm })] });
    expect(at(200, 1070)).toEqual([]);
    expect(at(200, 1090)).toHaveLength(1);
  });
});

describe("a recess beside a step in the wall's height", () => {
  const beside = (bodyProfile: Wall["bodyProfile"], cut: Partial<WallRecess>) => {
    const m = room([recess(cut)]);
    m.head = { ...m.head, elements: { ...m.head.elements, "w-1": { ...wallOf(m.head), bodyProfile } } } as ModelState;
    return recessProblems(m.head.elements, wallOf(m.head)).map((p) => p.problem);
  };
  // The top drops from 3000 to 1000 at 1800; or the foot rises to 1200 there.
  const top = [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 1800, baseMm: 0, topMm: 3000 }, { atMm: 1800, baseMm: 0, topMm: 1000 }, { atMm: 6000, baseMm: 0, topMm: 1000 }];
  const foot = [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 1800, baseMm: 0, topMm: 3000 }, { atMm: 1800, baseMm: 1200, topMm: 3000 }, { atMm: 6000, baseMm: 1200, topMm: 3000 }];

  it("isn't cut off when it ends a hair past the step, on either side, and is from there on", () => {
    for (const profile of [top, foot]) {
      expect(beside(profile, { toMm: 1800 })).toEqual([]);
      expect(beside(profile, { toMm: 1800.02 })).toEqual([]);
      expect(beside(profile, { toMm: 1800.9 })).toEqual([]);
      expect(beside(profile, { toMm: 1802 })).toEqual(["cut_off"]);
    }
    const rises = [{ atMm: 0, baseMm: 0, topMm: 1000 }, { atMm: 1800, baseMm: 0, topMm: 1000 }, { atMm: 1800, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 0, topMm: 3000 }];
    expect(beside(rises, { fromMm: 1799.98, toMm: 2500 })).toEqual([]);
    expect(beside(rises, { fromMm: 1798, toMm: 2500 })).toEqual(["cut_off"]);
  });
});

describe("two recesses in one face", () => {
  const SAYS = "Recess r in Wall w-1 now overlaps recess s on the same face";
  const second = (over: Partial<WallRecess> = {}): WallRecess => recess({ id: "s", fromMm: 1900, toMm: 2700, ...over });
  const found = (m: Log) => recessProblems(m.head.elements, wallOf(m.head)).filter((p) => p.problem === "recess").map((p) => [p.cutId, p.otherCutId, p.words]);
  /** Turns w-1 to 4 in 5 of its length along x: each middle moves in by a fifth, and each recess keeps its size. */
  const turn = drag("end", { x: 6000, y: 4500 }, { disjoin: true });

  it("says it once: neither a further drag nor another edit repeats it, or is held up by it", () => {
    const m = room([recess(), second()]);
    expect(answer(m.head, turn)).toEqual([expect.any(String), SAYS]);
    m.ok(turn);
    expect(answer(m.head, drag("end", { x: 6000, y: 4600 }))).toEqual([expect.any(String)]);
    expect(answer(m.head, { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 220 })).toEqual([expect.any(String)]);
    expect(answer(m.head, door(4000))).toHaveLength(1);
  });

  it("finds each pair once, whatever order and depth they have", () => {
    const three = [recess(), second({ fromMm: 1700, depthMm: 40 }), second({ id: "t", fromMm: 2600, toMm: 3000 })];
    expect(found(room(three))).toEqual([["r", "s", expect.any(String)], ["s", "t", expect.any(String)]]);
    const m = room([recess(), second()]);
    m.ok(turn);
    const before = m.head;
    store(m, [...(wallOf(m.head).cuts ?? [])].reverse());
    expect(recessNotes(before, m.head, ["w-1"])).toEqual([]);
  });

  it("compares what is cut: not above a sloping top, and each from its own foot on a sloping one", () => {
    const on = (bodyProfile: Wall["bodyProfile"], cuts: readonly WallCut[]) => {
      const m = room(cuts);
      m.head = { ...m.head, elements: { ...m.head.elements, "w-1": { ...wallOf(m.head), bodyProfile } } } as ModelState;
      return found(m);
    };
    // The top falls from 3000 to 1000. Where the two cross, from 4000 to 4500, it is under 1667.
    const falling = [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 0, topMm: 1000 }];
    const pair = (bottomMm: number) => [recess({ fromMm: 1000, toMm: 4500, bottomMm, topMm: 2000 }), second({ fromMm: 4000, toMm: 4800, bottomMm: 500, topMm: 2000 })];
    expect(on(falling, pair(1700))).toEqual([]);
    expect(on(falling, pair(1200))).toHaveLength(1);
    expect(on(undefined, pair(1700))).toHaveLength(1);
    // The foot rises 1 in 5, so the middles' feet are 200 apart: at one height above it, the second is 200 higher.
    const rising = [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 1200, topMm: 4200 }];
    const stacked = (topMm: number) => [recess({ fromMm: 1000, toMm: 3000, bottomMm: 500, topMm }), second({ fromMm: 2000, toMm: 4000, bottomMm: 1000, topMm: 1500 })];
    expect(on(rising, stacked(1200))).toEqual([]);
    expect(on(rising, stacked(1210))).toHaveLength(1);
    expect(on(undefined, stacked(1200))).toHaveLength(1);
  });

  it("says so for one that is cut again and after a merge, and nothing new for a neighbour's pull or a swap", () => {
    // Too deep for the wall until it is made thicker.
    const thin = room([recess(), second({ fromMm: 1700, depthMm: 250 })]);
    expect(found(thin)).toEqual([]);
    expect(answer(thin.head, { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 300 }).slice(1)).toEqual(["Recess s in Wall w-1 is cut again", SAYS]);
    // A neighbour that turns the wall leaves both as far from its start as they were.
    const pulled = room([recess(), second()]);
    const pull = { type: "move_line_end", elementId: "w-2", end: "start", to: { x: 6000, y: 4500 } };
    pulled.ok({ type: "move_line_end", elementId: "w-2", end: "end", to: { x: 6000, y: 8000 }, disjoin: true });
    expect(answer(pulled.head, pull)).toHaveLength(1);
    pulled.ok(pull);
    expect(wallOf(pulled.head).end).toEqual({ x: 6000, y: 4500 });
    expect(found(pulled)).toEqual([]);
    // Trading ends keeps an overlap that was there, and says nothing new.
    const swapped = room([recess(), second({ fromMm: 1700 })]);
    expect(answer(swapped.head, place({ x: 6000, y: 0 }, { x: 0, y: 0 }))).toHaveLength(1);
    swapped.ok(place({ x: 6000, y: 0 }, { x: 0, y: 0 }));
    expect(found(swapped)).toHaveLength(1);
    const merged = room([recess()]);
    const record = { ...wallOf(merged.head), cuts: [recess(), second({ fromMm: 1700 })] };
    const res = executeCommand(merged.head, { type: "merge_branch_part" } as never, { mergeLanding: { writes: [{ elementId: record.id, record }], add: [], remove: [] } } as never);
    if (!res.ok) throw new Error(res.error.message);
    expect(recessProblems(res.model.elements, record).map((p) => p.problem)).toEqual(["recess"]);
  });
});

describe("two people editing at once", () => {
  /** `second` was sent from the revision before `first` landed. */
  const race = (first: Record<string, unknown>, second: Record<string, unknown>): ModelState | string => {
    const m = room();
    const base = m.head.revision;
    const send = (command: Record<string, unknown>, who: string) => withUpgradePolicy(() => true, () => planCommit(m.head, m.log.filter((cs) => cs.revision > base),
      { idempotencyKey: `race-${who}`, baseRevision: asRevision(base), actor: { id: who, name: who, kind: "human" }, command: commandSchema.parse(command) }, () => "2026-12-23T00:00:00.000Z", m.log));
    for (const [command, who] of [[first, "Ana"], [second, "Ben"]] as const) {
      const d = send(command, who);
      if (!d.ok) return d.error.message;
      m.head = d.model;
      m.log.push(d.changeset);
    }
    return m.head;
  };
  const slide = { type: "move_wall", wallId: "w-4", delta: { x: 500, y: 0 } };
  const thin = { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 180 };

  it("ends the same whichever edit lands first", () => {
    for (const [a, b] of [[slide, thin], [thin, slide]] as const) {
      const end = race(a, b);
      if (typeof end === "string") throw new Error(end);
      expect(wallOf(end).cuts).toEqual([recess({ fromMm: 500, toMm: 1300 })]);
    }
  });

  it("still refuses the second of two that move the same wall's ends, as before", () => {
    expect(race(slide, drag("end", { x: 6500, y: 0 }))).toMatch(/^Ana changed w-1/);
  });

  it("measures a door added from the old revision against where the recess is now", () => {
    // The recess ends at 1800 in the old revision and at 1300 after the slide.
    const doorAt = (s: number) => ({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "D", hostId: "w-1", s, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    expect(race(slide, doorAt(1700))).toContain("would overlap");
    expect(race(slide, doorAt(1800))).not.toEqual(expect.any(String));
    expect(race(thin, doorAt(1800))).toContain("would overlap");
  });
});

describe("what a check can say about a wall's recesses", () => {
  const problems = (m: Log) => recessProblems(m.head.elements, wallOf(m.head)).map(({ cutId, problem, words, otherId }) => [cutId, problem, words, ...(otherId ? [otherId] : [])]);

  it("is quiet when each is cut whole and clear", () => {
    const m = room([recess(), recess({ id: "end", fromMm: 5000, toMm: 6000 })]);
    m.ok(door(3000));
    expect(problems(m)).toEqual([]);
    expect(problems(room([]))).toEqual([]);
  });

  it("copes with anything in the list, and a damaged number isn't one left out", () => {
    for (const bad of [null, 5, "x", {}, { kind: "recess" }]) {
      const m = room([bad as unknown as WallCut, recess()]);
      expect(answer(m.head, { type: "set_element_thickness", elementIds: ["w-1"], thicknessMm: 220 })).toHaveLength(1);
      expect(problems(m)).toEqual([[null, "not_cut", "isn't cut, because it can't be read"]]);
      m.ok(drag("end", { x: 1500, y: 0 }));
      m.ok(drag("start", { x: 500, y: 0 }));
      expect(wallOf(m.head).cuts).toEqual([bad, recess({ fromMm: 500, toMm: 1300 })]);
    }
    for (const broken of [null, "0", Number.NaN]) for (const key of ["fromMm", "toMm"]) {
      const m = room([{ ...recess(), [key]: broken } as unknown as WallCut]);
      const was = wallOf(m.head).cuts;
      expect(problems(m)).toEqual([["r", "not_cut", "isn't cut, because it can't be read"]]);
      m.ok(drag("start", { x: 500, y: 0 }));
      expect(wallOf(m.head).cuts).toEqual(was);
    }
  });

  it("names each kind of trouble", () => {
    const m = room([]);
    m.ok(door(1200));
    store(m, [recess(), recess({ id: "past", fromMm: 5500, toMm: 6400 }), recess({ id: "deep", fromMm: 3000, toMm: 3500, depthMm: 199 }), { id: "new", kind: "chase" }]);
    expect(problems(m)).toEqual([
      ["deep", "not_cut", "isn't cut, because it would leave almost no wall behind it"],
      ["new", "not_cut", "isn't cut, because this version doesn't know that kind of cut"],
      ["past", "cut_off", "runs past the edge of the wall, so only part of it is cut"],
      ["r", "opening", "overlaps door D", "d"],
    ]);
  });

  it("finds a wall that stops where the recess is, on its own face and at its height", () => {
    // w-1 runs east, so its left face looks north, into the room.
    const tee = (x: number, y: number, face: "left" | "right", more: Partial<WallRecess> = {}, lean = 0) => {
      const m = room([recess({ face, fromMm: 2000, toMm: 3000, ...more })]);
      m.ok({ type: "create_element", elementId: "tee", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x, y: Math.sign(y) * 100 }, end: { x: x + lean, y } }, size: { thicknessMm: 100, heightMm: 2000 } });
      return problems(m).map((p) => [p[1], p[3]]);
    };
    expect(tee(2500, 2000, "left")).toEqual([["wall", "tee"]]);
    expect(tee(2500, 2000, "right")).toEqual([]);
    expect(tee(2500, -2000, "right")).toEqual([["wall", "tee"]]);
    expect(tee(3049, 2000, "left")).toEqual([["wall", "tee"]]);
    expect(tee(3051, 2000, "left")).toEqual([]);
    expect(tee(2500, 2000, "left", { bottomMm: 2000, topMm: 2500 })).toEqual([]);
    // Leaning 45 degrees, it is 141 wide where it meets the face.
    expect(tee(3060, 2000, "left", {}, 1900)).toEqual([["wall", "tee"]]);
    expect(tee(3080, 2000, "left", {}, 1900)).toEqual([]);
  });
});
