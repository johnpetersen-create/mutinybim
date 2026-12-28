import { asElementId, draftElements, EFFECT_SOURCE_POINT, EffectGraph, EffectIndex, EffectRun, exampleFoldingLeaves, freezeElements, effectLinksOf, PartPlay, partTypeIssues, UsableIndex, type BimElement, type EffectNode, type EffectRead, type EffectSourceRow, type EffectUse, type PartTypeDefinition, type Usable, type UseEvent } from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { twoLevels } from "./a13a-fixtures";

const read = (nodes: readonly EffectNode[], uses: readonly EffectUse[] = [], more: Partial<EffectRead> = {}): EffectRead => ({ nodes, uses, handles: [], ...more });
const supply = (elementId: string, node: string): EffectUse => ({ elementId: asElementId(elementId), node, as: "supply", without: "Nothing here" });
const control = (elementId: string, node: string): EffectUse => ({ elementId: asElementId(elementId), node, as: "control" });
const node = (id: string, ...from: string[]): EffectNode => ({ id, name: id, from });
/** A run of a graph, with its handles turned by where they are. */
class Turned extends EffectRun {
  constructor(readonly of: EffectGraph) { super(of); }
  turn(elementId: string, on: boolean, position?: number): boolean {
    const found = this.of.handle(elementId, position);
    if (found) this.put(found.node, on);
    return found !== undefined;
  }
}
const handle = (elementId: string, at: string, position?: number) => ({ elementId: asElementId(elementId), node: at, name: at, ...(position === undefined ? {} : { positions: [position] }) });

describe("what follows what", () => {
  it("turns off everything after a source, says why, and puts it back", () => {
    const run = new Turned(new EffectGraph([
      read([node("lamp-way", "board"), node("board", "main"), node("main")], [supply("lamp", "lamp-way"), supply("board", "main")], { handles: [handle("board", "lamp-way", 3), handle("main", "main")] }),
    ]));
    const seen: string[][] = [];
    run.onChange((ids) => seen.push([...ids].sort()));
    expect(run.isRunning("lamp")).toBe(true);
    expect(run.turn("main", false)).toBe(true);
    expect([run.isRunning("lamp"), run.isSupplied("board"), run.without("lamp")]).toEqual([false, false, "Nothing here"]);
    expect(run.because("lamp")).toEqual(["main"]);
    run.turn("board", false, 3);
    run.turn("main", true);
    expect([run.isRunning("lamp"), run.isSupplied("board")]).toEqual([false, true]);
    run.turn("board", true, 3);
    expect(run.isRunning("lamp")).toBe(true);
    expect(seen).toEqual([["board", "lamp"], ["board"], ["lamp"]]);
  });

  it("knows nothing about an element no add-on mentions, and turns nothing at a position it doesn't have", () => {
    const run = new Turned(new EffectGraph([read([node("a")], [supply("lamp", "a"), supply("chair", "gone")], { handles: [handle("board", "a", 1)] })]));
    expect([run.isRunning("chair"), run.isSupplied("chair"), run.without("chair"), run.because("chair")]).toEqual([null, true, null, []]);
    expect([run.turn("board", false), run.turn("board", false, 2), run.turn("chair", false)]).toEqual([false, false, false]);
    expect(run.isRunning("lamp")).toBe(true);
  });

  it("keeps the supply and the control of an element apart", () => {
    const run = new Turned(new EffectGraph([read([node("way"), node("switch")], [control("lamp", "switch"), supply("lamp", "way")], { handles: [handle("wall", "switch"), handle("board", "way", 1)] })]));
    run.turn("wall", false);
    expect([run.isRunning("lamp"), run.isSupplied("lamp"), run.without("lamp")]).toEqual([false, true, null]);
    run.turn("board", false, 1);
    run.turn("wall", true);
    expect([run.isRunning("lamp"), run.isSupplied("lamp")]).toEqual([false, false]);
  });

  it("follows one of several, and lets either of two switches change the same thing", () => {
    const run = new Turned(new EffectGraph([read(
      [node("a"), node("b"), { id: "either", name: "either", from: ["a", "b"], rule: "any" }, { id: "both", name: "both", from: ["a", "b"], rule: "each" }],
      [supply("board", "either"), control("lamp", "both")], { handles: [handle("a", "a"), handle("b", "b")] },
    )]));
    const now = () => [run.isRunning("board"), run.isRunning("lamp")];
    expect(now()).toEqual([true, true]);
    run.turn("a", false);
    expect(now()).toEqual([true, false]);
    run.turn("b", false);
    expect(now()).toEqual([false, true]);
    run.turn("a", true);
    expect(now()).toEqual([true, false]);
  });

  it("starts off what waits for a call", () => {
    const run = new Turned(new EffectGraph([read([{ id: "call", name: "Call", startsOff: true }], [control("fan", "call")], { handles: [handle("wall", "call")] })]));
    expect([run.isRunning("fan"), run.because("fan")]).toEqual([false, ["Call"]]);
    run.turn("wall", true);
    expect(run.isRunning("fan")).toBe(true);
  });

  it("leaves out the link that closes a circle, names it, and still settles", () => {
    const graph = new EffectGraph([read([node("a", "c"), node("b", "a"), node("c", "b"), node("after", "c")], [supply("lamp", "after")], { handles: [handle("a", "a")] })]);
    expect(graph.loops).toHaveLength(1);
    const run = new Turned(graph);
    expect(run.isRunning("lamp")).toBe(true);
    run.turn("a", false);
    expect(run.isRunning("lamp")).toBe(false);
  });

  it("keeps what someone turned off through an edit to the model", () => {
    const said = (lamps: string[]) => read([node("way")], lamps.map((id) => supply(id, "way")), { handles: [handle("board", "way", 1)] });
    const graph = new EffectGraph();
    const edit = (piece: string, stated: EffectRead | null) => {
      graph.state(piece, stated);
      return graph.settle();
    };
    edit("a", said(["one"]));
    const run = new Turned(graph);
    const told: string[][] = [];
    run.onChange((ids) => told.push([...ids].sort()));
    const follow = (piece: string, stated: EffectRead | null) => {
      const done = edit(piece, stated);
      if (done) run.follow(done);
    };
    run.turn("board", false, 1);
    follow("a", said(["one", "two"]));
    expect([run.isRunning("one"), run.isRunning("two")]).toEqual([false, false]);
    expect([...run.stopped()].sort()).toEqual(["one", "two"]);
    // Something stated elsewhere, the way itself gone, and then back.
    follow("b", read([node("other")], [supply("three", "other")]));
    follow("a", null);
    expect([run.isRunning("one"), run.isRunning("three")]).toEqual([null, true]);
    follow("a", said(["two"]));
    expect([run.isRunning("two"), run.isRunning("one")]).toEqual([false, null]);
    expect(told).toEqual([["one"], ["two"], ["one", "two"], ["two"]]);
  });

  it("visits only what follows from a change, however large the model", () => {
    const nodes = [node("root")];
    const uses: EffectUse[] = [];
    for (let board = 0; board < 100; board++) {
      nodes.push(node(`b${board}`, "root"));
      for (let way = 0; way < 40; way++) {
        nodes.push(node(`b${board}.${way}`, `b${board}`));
        uses.push(supply(`lamp${board}.${way}`, `b${board}.${way}`));
      }
    }
    const graph = new EffectGraph([read(nodes, uses, { handles: [handle("board7", "b7.3", 3), handle("board7", "b7")] })]);
    const run = new Turned(graph);
    run.turn("board7", false, 3);
    expect(run.visited).toBe(2);
    run.turn("board7", false);
    // The board, its 40 ways and their lamps.
    expect(run.visited).toBe(81);
    expect(graph.reach("b7")).toHaveLength(40);
  });
});

const two = (extra: Partial<Usable> = {}): Usable => ({ id: "flap", name: "Flap", trigger: "use", seconds: 1, states: [{ name: "Off", values: { q: 0 } }, { name: "On", values: { q: 1 } }], ...extra });

/** One thing people use, on a way of its own, and a wall switch for the same way. */
function playing(uses: readonly Usable[]) {
  const run = new Turned(new EffectGraph([read([node("way")], [supply("part", "way")], { handles: [handle("part", "way", 5), handle("wall", "way")] })]));
  const events: UseEvent[] = [];
  const play = new PartPlay((id) => (id === "part" ? { uses, values: {} } : null), () => ["part"], (e) => events.push(e));
  play.connect(run);
  return { run, play, events };
}

describe("what people use, joined to what the model's links turn on and off", () => {
  it("moves a motor only while it is supplied, by hand or by a signal", () => {
    const { run, play } = playing([two({ id: "motor", needsSupply: true, hears: "go" }), two({ id: "crank", states: [{ name: "Down", values: { c: 0 } }, { name: "Up", values: { c: 1 } }] }), two({ id: "button", states: undefined, link: "go" })]);
    run.turn("wall", false);
    expect([play.use("part", "motor"), play.use("part", "crank")]).toEqual([false, true]);
    play.use("part", "button");
    expect(play.states()).toEqual([{ element: "part", use: "crank", value: 1 }]);
    run.turn("wall", true);
    play.use("part", "button");
    expect(play.states().map((s) => s.use)).toEqual(["motor", "crank"]);
  });

  it.each([
    ["a state that is off", two({ turns: { off: "Off" }, works: { node: "way", startsOff: false }, states: [{ name: "On", values: { q: 0 } }, { name: "Off", values: { q: 1 } }] }), 1],
    ["anywhere but where a level starts", two({ states: undefined, level: { param: "set", min: 0, max: 9, step: 1, start: 4 }, works: { node: "way", startsOff: false } }), 7],
  ])("turns what it works, both ways, from %s", (_what, use, to) => {
    const { run, play } = playing([use]);
    play.use("part", "flap", to);
    expect(run.isSupplied("part")).toBe(false);
    play.use("part", "flap", use.level?.start ?? 0);
    expect(run.isSupplied("part")).toBe(true);
  });

  it("turns nodes by what someone who was here first says, and by what was used before the links were known", () => {
    const works = two({ turns: { off: "On" }, works: { node: "way", startsOff: false } });
    const joined = playing([works]);
    joined.play.place({ element: "part", use: "flap", value: 1 });
    expect(joined.run.isSupplied("part")).toBe(false);
    const late = playing([works]);
    late.play.connect(null);
    late.play.use("part", "flap", 1);
    expect(late.run.isSupplied("part")).toBe(true);
    late.play.connect(late.run);
    expect(late.run.isSupplied("part")).toBe(false);
  });

  it("turns nothing when it is told again where something stands, or of a use that only shares its value", () => {
    const works = two({ turns: { off: "On" }, works: { node: "way", startsOff: false } });
    const { run, play } = playing([works]);
    play.place({ element: "part", use: "flap", value: 1 });
    // Another switch on the same node has turned it back on since.
    run.put("way", true);
    expect(play.place({ element: "part", use: "flap", value: 1 })).toBe(true);
    expect(run.isSupplied("part")).toBe(true);
    // The one used turns nothing; the one beside it would, and nobody used it.
    const plain = two({ id: "plain" });
    for (const uses of [[plain, works], [works, plain]]) {
      const here = playing(uses), late = playing(uses);
      here.play.use("part", "plain", 1);
      for (const state of here.play.states()) late.play.place(state);
      expect([here.run.isSupplied("part"), late.run.isSupplied("part")]).toEqual([true, true]);
    }
  });

  it("goes round while it runs, rests where it stops, and goes on from there", () => {
    const { run, play } = playing([two({ id: "blades", trigger: "run", seconds: 2 })]);
    expect(play.step(1)).toEqual({ moved: [], settled: false });
    expect(play.started("part")).toBe(true);
    play.step(0.5);
    expect(play.valuesOf("part").q).toBeCloseTo(0.25);
    play.step(1.75);
    expect(play.valuesOf("part").q).toBeCloseTo(0.125);
    expect(play.goingRound()).toEqual(["part"]);
    run.turn("wall", false);
    expect(play.step(1)).toEqual({ moved: [], settled: true });
    expect(play.step(1)).toEqual({ moved: [], settled: false });
    expect(play.valuesOf("part").q).toBeCloseTo(0.125);
    run.turn("wall", true);
    play.step(0.5);
    expect(play.valuesOf("part").q).toBeCloseTo(0.375);
    // Nobody near enough to see it: it stops, and somebody coming near sets it going.
    play.rest("part");
    play.step(1);
    expect([play.goingRound(), play.states()]).toEqual([[], []]);
    expect(play.started("part")).toBe(true);
  });

  it("stands in its last state while it runs and in its first while it doesn't", () => {
    const { run, play, events } = playing([two({ trigger: "follow" })]);
    // It ran before anyone came near, so that is no news.
    expect([play.started("part"), events.length]).toEqual([true, 0]);
    run.turn("wall", false);
    run.turn("wall", true);
    play.step(1);
    expect(events.map((e) => [e.state, e.cause])).toEqual([["Off", "signal"], ["On", "signal"]]);
    expect(play.valuesOf("part").q).toBe(1);
    // Whoever joins works it out from the links, so it isn't told.
    expect(play.states()).toEqual([]);
  });

  it.each([
    ["an off state it doesn't have", { id: "a", name: "Lever", trigger: "use", turns: { off: "Shut" } }, /Shut.*Shut|off in its state/],
    ["following with nothing to stand in", { id: "a", name: "Fan", trigger: "run", signal: "link", states: undefined }, /moves while the part runs/],
  ])("refuses %s", (_why, interaction, message) => {
    const type: PartTypeDefinition = { ...exampleFoldingLeaves(), interactions: [{ states: [{ name: "Off", values: { fold_q: 0 } }, { name: "On", values: { fold_q: 1 } }], ...interaction }] };
    expect(partTypeIssues(type).map((i) => i.message).join("\n")).toMatch(message);
  });
});

describe("links in a model", () => {
  const row = (more: Partial<EffectSourceRow>): EffectSourceRow => ({ id: "ways.ways", label: "Ways", kinds: ["wall"], read: (el) => (el.id === "w1" ? read([node("way-1"), node("way-2")], [supply("w2", "way-1")], { handles: [handle("w1", "way-1", 1), handle("w1", "way-2", 2)] }) : null), ...more });
  const withRow = <T>(r: EffectSourceRow, work: () => T) => withPackSet(PackSet.create([definePack({ id: "ways", name: "Ways (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(EFFECT_SOURCE_POINT, [r])])]), work);
  function walls() {
    const m = twoLevels("effects");
    for (const [id, y] of [["w1", 0], ["w2", 3000], ["w3", 6000]] as const) {
      m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 5000, y } } });
    }
    const { positions: _p, interactions: _i, ...still } = exampleFoldingLeaves();
    for (const [id, x] of [["bell", 0], ["lever", 2000], ["plain", 4000]] as const) {
      const states = [{ name: "Up", values: { fold_q: 0 } }, { name: "Down", values: { fold_q: 1 } }];
      m.ok({ type: "place_part", partId: id, typeId: `${id}-type`, partType: { ...still, ...(id === "lever" ? { interactions: [{ id: "arm", name: "Arm", trigger: "use", states }] } : {}) }, levelId: "L1", position: { x, y: 9000 } });
    }
    return m;
  }

  it("refreshes hand and signal settings on a linked lever after an edit and undo", () => {
    withRow(row({}), () => {
      const m = walls();
      m.ok({ type: "set_element_values", elementIds: ["bell"], values: { "use.follows": "lever#arm" } });
      const [uses, index] = [new UsableIndex(), new EffectIndex()];
      const read = (elements: typeof m.head.elements) => {
        uses.read(elements);
        index.read(elements, uses);
        expect(uses.usesOf("lever")).toEqual(effectLinksOf(elements).uses.usesOf("lever"));
        return uses.usesOf("lever")[0];
      };
      const original = m.head.elements;
      expect(read(original)).toMatchObject({ trigger: "use", works: { node: "use:lever:arm" } });
      m.ok({ type: "set_element_values", elementIds: ["lever"], values: { "use.by_hand": false, "use.hears": "call" } });
      expect(read(m.head.elements)).toMatchObject({ trigger: "signal", hears: "call" });
      expect(read(original)).toMatchObject({ trigger: "use" });
    });
  });

  it("makes a handle nothing works yet into something people use, called by its place", () => {
    withRow(row({}), () => {
      const m = walls();
      const { uses, graph } = effectLinksOf(m.head.elements);
      expect(uses.usesOf("w1")).toMatchObject([{ id: "way:1", trigger: "use", works: { node: "way-1" } }, { id: "way:2", works: { node: "way-2" } }]);
      const run = new EffectRun(graph);
      const play = new PartPlay((id) => ({ uses: uses.usesOf(id), values: {} }), () => uses.ids());
      play.connect(run);
      play.use("w1", "way:1");
      expect([run.isRunning("w2"), run.without("w2"), run.because("w2")]).toEqual([false, "Nothing here", ["way-1"]]);
      expect(play.states()).toEqual([{ element: "w1", use: "way:1", value: 1 }]);
    });
  });

  it("lets a script tie one element to another, or to one thing on it", () => {
    withRow(row({}), () => {
      const m = walls();
      const follow = (id: string, target: string | null) => m.ok({ type: "set_element_values", elementIds: [id], values: { "use.follows": target } });
      const after = (element: string, use?: string) => {
        const { uses, graph } = effectLinksOf(m.head.elements);
        const run = new EffectRun(graph);
        const play = new PartPlay((id) => ({ uses: uses.usesOf(id), values: {} }), () => uses.ids());
        play.connect(run);
        const was = run.isRunning("bell");
        play.use(element, use ?? uses.usesOf(element)[0]?.id ?? "");
        return [was, run.isRunning("bell")];
      };
      follow("bell", "lever");
      expect(after("lever")).toEqual([false, true]);
      follow("bell", "lever#arm");
      expect(after("lever")).toEqual([false, true]);
      follow("bell", "w1#2");
      expect([after("w1", "way:1"), after("w1", "way:2")]).toEqual([[true, true], [true, false]]);
      follow("bell", "w1#way:2");
      expect(effectLinksOf(m.head.elements).graph.unstated).toEqual([]);
      expect([after("w1", "way:1"), after("w1", "way:2")]).toEqual([[true, true], [true, false]]);
      // What only runs, and has nothing to turn on it.
      follow("bell", "w2");
      expect(after("w1", "way:1")).toEqual([true, false]);
      follow("bell", "w1#9");
      expect(effectLinksOf(m.head.elements).graph.unstated).toEqual([expect.stringMatching(/bell follows "9" on w1/)]);
      follow("bell", null);
      expect(effectLinksOf(m.head.elements).graph.has("bell")).toBe(false);
    });
  });

  /** Parts that name the part they are fed from. */
  const fedBy: EffectSourceRow = {
    id: "ways.fed", label: "Ways", kinds: ["part"],
    read(el, elements) {
      const from = el.kind === "part" ? el.values["ways.from"] : undefined;
      if (typeof from !== "string") return null;
      const way = (id: string) => `ways:${id}`;
      return { nodes: [{ id: way(el.id), name: el.id, from: [way(from)] }, { id: way(from), name: elements[asElementId(from)]?.id ?? "gone" }], uses: [supply(el.id, way(el.id))], handles: [handle(from, way(from))] };
    },
  };

  const place = (elements: Readonly<Record<string, BimElement>>, changes: Readonly<Record<string, BimElement | null>>) => {
    const next = draftElements(elements);
    for (const [id, el] of Object.entries(changes)) {
      if (el) next[asElementId(id)] = el;
      else delete next[asElementId(id)];
    }
    return freezeElements(next);
  };

  it("asks an add-on again only about what an edit touched, and keeps what nothing changed", () => {
    const asked = jest.fn(fedBy.read);
    withRow({ ...fedBy, read: (...of) => asked(...of) }, () => {
      const { elements: start } = walls().head;
      const { plain, w3 } = start as Record<string, BimElement>;
      const fed = (id: string, from?: string) => ({ ...plain, id: asElementId(id), values: from ? { "ways.from": from } : {} } as BimElement);
      let elements = place(start, { bell: fed("bell", "plain") });
      const [uses, index] = [new UsableIndex(), new EffectIndex()];
      const edit = (changes: Readonly<Record<string, BimElement | null>>) => {
        asked.mockClear();
        elements = place(elements, changes);
        uses.read(elements);
        return [[...(index.read(elements, uses)?.items ?? [])].map(({ id }) => id).sort(), asked.mock.calls.map(([el]) => el.id).sort()];
      };
      edit({});
      const before = uses.usesOf("plain");
      expect(before).toHaveLength(1);
      // A wall, which it doesn't read.
      expect(edit({ w3: { ...w3, version: 9 } as BimElement })).toEqual([[], []]);
      // The part that feeds the bell: asked about both, and they say the same.
      expect(edit({ plain: { ...fed("plain"), version: 9 } })).toEqual([[], ["bell", "plain"]]);
      expect(edit({ lever: fed("lever", "plain") })).toEqual([["running:lever", "ways:lever"], ["lever"]]);
      expect(uses.usesOf("plain")[0]).toBe(before[0]);
      edit({ lever: fed("lever", "bell"), bell: fed("bell") });
      expect([uses.usesOf("plain"), uses.usesOf("bell").length, index.graph.has("bell"), index.graph.has("lever")]).toEqual([[], 1, false, true]);
    });
  });

  it.each([200, 4000])("looks at what an edit changed and what follows it, in a model of %i", (count) => {
    const asked = jest.fn(fedBy.read);
    withRow({ ...fedBy, read: (...of) => asked(...of) }, () => {
      const m = walls();
      let looked = 0;
      const counted = (el: BimElement): BimElement => new Proxy(el, { get(target, key, receiver): unknown { looked++; return Reflect.get(target, key, receiver); } });
      const { plain, bell } = m.head.elements as Record<string, BimElement>;
      const part = (id: string, from: string) => counted({ ...plain, id: asElementId(id), values: { "ways.from": from } } as BimElement);
      const many: Record<string, BimElement> = {};
      for (const [id, el] of Object.entries(m.head.elements)) many[id] = el === bell ? el : counted(el);
      // Boards on one main, with ten lamps each.
      for (let i = 0; i < count; i++) many[`lamp-${i}`] = part(`lamp-${i}`, `board-${Math.floor(i / 10)}`);
      for (let i = 0; i < count / 10; i++) many[`board-${i}`] = part(`board-${i}`, "plain");
      const [uses, index] = [new UsableIndex(), new EffectIndex()];
      let elements = freezeElements(many);
      const read = () => { looked = 0; uses.read(elements); return index.read(elements, uses); };
      read();
      const run = new EffectRun(index.graph);
      run.put("ways:board-3", false);
      const edit = (id: string, el: BimElement | null) => {
        elements = place(elements, { [id]: el });
        asked.mockClear();
        const done = read();
        if (done) run.follow(done);
        return [asked.mock.calls.length, run.visited, looked < 400];
      };
      // Onto the board that is off, and another off the model.
      expect(edit("lamp-7", part("lamp-7", "board-3"))).toEqual([1, 2, true]);
      expect([run.isRunning("lamp-7"), run.isRunning("lamp-8")]).toEqual([false, true]);
      expect(edit("lamp-31", null)[2]).toBe(true);
      expect([run.isRunning("lamp-31"), run.isRunning("lamp-32")]).toEqual([null, false]);
      const [again, , few] = edit("board-3", part("board-3", "board-0"));
      expect([again, few]).toEqual([11, true]);
      expect(run.because("lamp-7")).toEqual(["board-3"]);
      looked = 0;
      expect([index.read(elements, uses), looked]).toEqual([null, 0]);
    });
  });

  it("gives the same answer after a run of edits as reading the model afresh", () => {
    withRow(fedBy, () => {
      const m = walls();
      const { plain } = m.head.elements as Record<string, BimElement>;
      const part = (id: string, values: Record<string, string>) => ({ ...plain, id: asElementId(id), values } as BimElement);
      let seed = 7;
      const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
      const [uses, index] = [new UsableIndex(), new EffectIndex()];
      let elements = freezeElements({ ...m.head.elements });
      uses.read(elements);
      index.read(elements, uses);
      const run = new EffectRun(index.graph);
      const threw = new Map<string, boolean>();
      let circles = 0;
      for (let i = 0; i < 300; i++) {
        const id = `p${pick(12)}`;
        elements = place(elements, { [id]: pick(5) === 0 ? null : part(id, { ...(pick(4) ? { "ways.from": `p${pick(12)}` } : {}), ...(pick(4) ? {} : { "use.follows": `p${pick(12)}` }) }) });
        uses.read(elements);
        const edit = index.read(elements, uses);
        if (edit) run.follow(edit);
        const node = `ways:p${pick(12)}`;
        threw.set(node, pick(2) === 0);
        run.put(node, threw.get(node) ?? true);

        const [freshUses, fresh] = [new UsableIndex(), new EffectIndex()];
        freshUses.read(elements);
        fresh.read(elements, freshUses);
        const late = new EffectRun(fresh.graph);
        for (const [at, on] of threw) late.put(at, on);
        circles += fresh.graph.loops.length;
        const told = (u: UsableIndex, g: EffectGraph, r: EffectRun) => ({
          loops: g.loops, unstated: g.unstated, stopped: [...r.stopped()].sort(),
          parts: Array.from({ length: 12 }, (_, n) => `p${n}`).map((p) => [p, r.isRunning(p), r.isSupplied(p), u.usesOf(p).map((use) => [use.id, use.works]), g.handlesOf(p)]),
        });
        expect(told(uses, index.graph, run)).toEqual(told(freshUses, fresh.graph, late));
      }
      expect(circles).toBeGreaterThan(20);
    });
  });

  it("says so when an add-on fails, and links nothing for it", () => {
    withRow(row({ read: () => { throw new Error("no"); } }), () => {
      const { graph } = effectLinksOf(walls().head.elements);
      expect([[...graph.elements()], graph.unstated.length, graph.unstated[0]]).toEqual([[], 3, expect.stringMatching(/Ways couldn't be read/)]);
    });
  });
});

describe("an edit while people walk", () => {
  it("keeps a use that is still the same, and puts back one that went", () => {
    const [stays, goes] = [two({ id: "a" }), two({ id: "b", states: [{ name: "Off", values: { r: 0 } }, { name: "On", values: { r: 1 } }] })];
    let uses: readonly Usable[] = [stays, goes];
    const play = new PartPlay(() => ({ uses, values: {} }), () => ["part"]);
    play.use("part", "a", 1);
    play.use("part", "b", 1);
    play.step(1);
    uses = [stays, two({ id: "c" })];
    play.modelChanged();
    // The new one shares its value, and nobody has used it.
    expect([play.valuesOf("part"), play.states().map((s) => s.use)]).toEqual([{ q: 1 }, ["a"]]);
  });
});
