import { PartPlay, exampleFoldingLeaves, playInteractions, useStep, type OrderedUse, type ParamValue } from "@permitzip/bim-kernel";
import { workingDoor, bigLock, workedValue } from "../../bim-first-party/src/seed/showcase-door-hardware-parts";

import { hasLocalControls, MAX_WALK_ACTIONS } from "@permitzip/bim-kernel";

const uses = ["key", "thumbturn", "inside_lever", "outside_lever"];
const fixtures: readonly Record<string, ParamValue>[] = [{}, {bolt: 0}, {bolt: 1}];
const make = (definition = workingDoor(), values: Record<string, ParamValue> = {}) =>
  new PartPlay((id) => id === "p" ? { definition, values } : null, () => ["p"], undefined, undefined, hasLocalControls);
const step = (play: PartPlay, n: number) => { for (let i = 0; i < n; i++) play.step(1 / 30); };
const read = (play: PartPlay, def = workingDoor()) => ({
  bolt: 25 - workedValue(def, play.valuesOf("p"), "bolt_back"),
  latch: 19 - workedValue(def, play.valuesOf("p"), "latch_back"),
  // The big lock has no leaf, so read its stored open parameter if present.
  leaf: play.valuesOf("p").open ?? 0,
});
function work(p: PartPlay, def: ReturnType<typeof workingDoor>, use: string, origin: string, at: number) {
  const u = def.interactions!.find((x) => x.id === use)!;
  const value = useStep(u, p.valueOf("p", u));
  const action: OrderedUse = { element: "p", use, value, order: { at, origin, seq: 1 }, lead: .16 };
  expect(p.orderedUse(action, "used")).toBe(true);
  return p.orderedActions().find((x) => x.order.origin === origin)!;
}
describe("ordered independent shared play", () => {
  it("converges concurrently used lock and lever, in both delivery orders and late join", () => {
    const def = workingDoor();
    const a = make(def), b = make(def);
    const key = work(a, def, "key", "a", 1000);
    const lever = work(b, def, "inside_lever", "b", 1000);
    expect(a.orderedUse(lever)).toBe(true);
    expect(b.orderedUse(key)).toBe(true);
    const join = make(def);
    for (const action of [lever, key, lever]) join.orderedUse(action, "join");
    for (const p of [a,b,join]) step(p, 300);
    expect(read(a, def)).toEqual(read(b, def));
    expect(read(a, def)).toEqual(read(join, def));
    expect(join.orderedActions()).toHaveLength(2);
  });
  it("does not reopen a settled door when a walker arrives after a quiet interval", () => {
    const def = workingDoor();
    const host = make(def), immediate = make(def), late = make(def);
    const now = jest.spyOn(Date, "now").mockReturnValue(1000);
    const angle = (p: PartPlay) => workedValue(def, p.valuesOf("p"), "leaf_turn");
    try {
      work(host, def, "inside_lever", "first", Date.now());
      for (const action of host.orderedActions()) immediate.orderedUse(action, "join");
      now.mockReturnValue(5000);
      for (const p of [host, immediate]) {
        step(p, 120);
        expect(angle(p)).toBeCloseTo(90, 5);
      }
      now.mockReturnValue(11000);
      for (const p of [host, immediate]) {
        step(p, 180);
        expect(angle(p)).toBeCloseTo(0, 5);
      }
      // A fresh walker has no local elapsed time before receiving this greeting.
      // The last action is ten seconds old and no new hand has touched the part.
      const greeting = host.orderedActions();
      expect(greeting).toHaveLength(1);
      for (const action of greeting) late.orderedUse(action, "join");
      now.mockReturnValue(15000);
      step(host, 120);
      step(late, 120);
      expect(angle(host)).toBeCloseTo(0, 5);
      expect(angle(late)).toBeCloseTo(0, 5);
    } finally {
      now.mockRestore();
    }
  });

  it("keeps the age of a greeting out of live actions and duplicate identities", () => {
    const def = workingDoor(), host = make(def), late = make(def), next = make(def);
    const action = work(host, def, "inside_lever", "first", 1000);
    step(host, 300);
    const [old] = host.orderedActions();
    if (!old) throw new Error("Missing greeting");
    expect(old.elapsedMs).toBe(10000);
    expect(late.orderedUse(old, "join")).toBe(true);
    expect(late.orderedUse(action, "join")).toBe(false);
    step(late, 30);
    expect(late.orderedActions()).toEqual([{ ...old, elapsedMs: 11000 }]);
    expect(next.orderedUse(old, "peer")).toBe(true);
    step(next, 120);
    expect(workedValue(def, next.valuesOf("p"), "leaf_turn")).toBeCloseTo(90, 5);
    for (const elapsedMs of [-1, Infinity, 1.5, Number.MAX_SAFE_INTEGER]) {
      const fresh = make(def);
      expect(fresh.orderedUse({ ...action, elapsedMs }, "join")).toBe(false);
      expect(fresh.orderedActions()).toEqual([]);
    }
    // A new action gets its full wait even when clocks differ.
    const follow = { ...old, order: { ...old.order, at: 2100, seq: 2 } };
    expect(late.orderedUse(follow, "peer")).toBe(true);
    step(late, 120);
    expect(workedValue(def, late.valuesOf("p"), "leaf_turn")).toBeCloseTo(90, 5);
  });

  it("converges the 576 overlapping input/lead controls", () => {
    let n = 0;
    for (const def of [workingDoor(), bigLock()]) for (const values of fixtures) for (const x of uses) for (const y of uses) for (const gap of [0,1,5,15,30,60]) {
      const a = make(def, values), b = make(def, values);
      const ax = work(a, def, x, "a", 1000);
      for (const p of [a,b]) step(p, gap);
      const by = work(b, def, y, "b", 1000 + Math.round(gap*1000/30));
      expect(a.orderedUse(by)).toBe(true);
      expect(b.orderedUse(ax)).toBe(true);
      for (const p of [a,b]) step(p, 300);
      expect({case: [x,y,gap], values:read(a,def)}).toEqual({case: [x,y,gap], values:read(b,def)});
      n++;
    }
    expect(n).toBe(576);
  });
});

it("drops a lost ordered journal without resetting current motion or disabling ordinary use", () => {
  const def = workingDoor(), p = make(def), control = make(def);
  const action = work(p, def, "key", "a", 1000);
  control.orderedUse(action);
  for (const play of [p,control]) step(play, 4);
  const halfway = p.valuesOf("p");
  p.stopOrdering();
  expect(p.valuesOf("p")).toEqual(halfway);
  expect(p.orderedActions()).toEqual([]);
  expect(p.hasOrdered("p")).toBe(false);
  expect(p.orderingAvailable()).toBe(false);
  expect(p.canOrder("p")).toBe(false);
  for (const play of [p,control]) step(play, 300);
  expect(read(p,def)).toEqual(read(control,def));
  expect(p.orderedUse({...action,order:{...action.order,seq:2}})).toBe(false);
  expect(p.use("p","inside_lever")).toBe(true);
});

it("orders equivalent custom mechanisms by local signal dependencies, independent of names", () => {
  for (const definition of [workingDoor(),bigLock()]) {
    expect(make(definition).canOrder("p")).toBe(true);
    expect(hasLocalControls({definition,values:{}}, playInteractions(definition))).toBe(true);
    const modified = [...playInteractions(definition), {id:"other",name:"Other",trigger:"use" as const}];
    expect(hasLocalControls({definition,values:{}},modified)).toBe(false);
  }
  const fold = exampleFoldingLeaves();
  expect(make(fold).canOrder("p")).toBe(false);
  expect(hasLocalControls({definition:fold,values:{}},playInteractions(fold))).toBe(false);
  const custom = { ...workingDoor(), source: fold.source };
  expect(hasLocalControls({definition:custom,values:{}},playInteractions(custom))).toBe(true);
});

it("ages a complete matching greeting in either order, without fast-forwarding a newer press", () => {
  const def = workingDoor(), host = make(def);
  work(host, def, "inside_lever", "first", 1000);
  const young = host.orderedActions();
  step(host, 300);
  const settled = host.orderedActions();
  for (const snapshots of [[young, settled], [settled, young]]) {
    const replica = make(def);
    for (const snapshot of snapshots) replica.joinOrdered(snapshot);
    step(replica, 120);
    expect(workedValue(def, replica.valuesOf("p"), "leaf_turn")).toBeCloseTo(0);
    const newer = work(replica, def, "inside_lever", "next", 12000);
    replica.joinOrdered(settled);
    replica.joinOrdered([{ ...newer, elapsedMs: 10000 }]); // incomplete prefix
    step(replica, 120);
    expect(workedValue(def, replica.valuesOf("p"), "leaf_turn")).toBeCloseTo(90);
  }
});

it("bounds even unreachable inputs and keeps controls usable when the room switches to state greetings", () => {
  const def = workingDoor();
  const play = new PartPlay(() => ({ definition: def, values: {} }), () => ["p"], undefined,
    () => ({ accepts: () => false, close: () => {} }));
  for (let seq = 1; seq <= MAX_WALK_ACTIONS; seq++) {
    expect(play.orderedUse({ element: "p", use: "inside_lever", value: 1, lead: .16,
      order: { at: seq, seq, origin: "peer", eye: [100, 0, 100] } })).toBe(false);
  }
  expect(play.orderedActions()).toEqual([]);
  expect(play.orderingAvailable()).toBe(false);
  expect(play.use("p", "inside_lever", 1, "used")).toBe(true);
  step(play, 120);
  expect(workedValue(def, play.valuesOf("p"), "leaf_turn")).toBeCloseTo(90);
});

it("rebuilds each custom mechanism once per complete greeting, even with renamed controls", () => {
  const def = workingDoor();
  const custom = { ...def, source: exampleFoldingLeaves().source, interactions: (def.interactions ?? []).map(u => ({
    ...u, id: "site_" + u.id, ...(u.moves ? { moves: u.moves.map(id => "site_" + id) } : {}),
  })) };
  const host = make(custom);
  for (let i = 0; i < 12; i++) work(host, custom, i % 2 ? "site_inside_lever" : "site_key", "peer" + i, 1000 + 500 * i);
  step(host, 300);
  let opened = 0, inspected = 0, closed = 0;
  const replica = new PartPlay(() => ({ definition: custom, values: {} }), () => ["p"], undefined, () => {
    opened++;
    return { accepts: () => { inspected++; return true; }, close: () => { closed++; } };
  }, hasLocalControls);
  const history = host.orderedActions();
  replica.joinOrdered(history);
  replica.joinOrdered(history);
  expect([opened, inspected, closed]).toEqual([1, 12, 1]);
  step(replica, 300);
  expect(read(replica, custom)).toEqual(read(host, custom));
});
