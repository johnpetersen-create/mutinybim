/** What people can use in a walk, whichever add-on says so, and what a model may change about it. */
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import {
  asElementId, draftElements, DRIVE_USE_ID, exampleFoldingLeaves, freezeElements, levelValue, PartPlay, partTypeIssues, partTypeProtocolFeatures, PARTS_BEHAVIORS_FEATURE, PARTS_INTERACTIONS_2_FEATURE, rideOn, USABLE_SOURCE_POINT, UsableIndex, usablesOf, usableSourceRowProblems, useFraction, usePrompt,
  type BimElement, type PartTypeDefinition, type PlayablePart, type Usable, type UsableSourceRow, type UseEvent,
} from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { twoLevels } from "./a13a-fixtures";

const PACKS = PackSet.create([ARCHITECTURE_PACK, MECHANICAL_PACK]);
const line = (y: number, x = 5000) => ({ kind: "line" as const, start: { x: 0, y }, end: { x, y } });

/** Two walls with two doors each; every door is of one type. */
function fourDoors() {
  const m = twoLevels("usables");
  m.ok({ type: "create_element_type", typeId: "leaf", name: "Leaf", classId: "arch.door", forKinds: ["opening"] });
  for (const [wall, y] of [["w1", 0], ["w2", 6000]] as const) {
    m.ok({ type: "create_element", elementId: wall, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: line(y) });
    for (const [n, s] of [[1, 1000], [2, 3500]] as const) {
      m.ok({ type: "create_hosted", elementId: `${wall}-d${n}`, kind: "opening", openingType: "door", hostId: wall, s, side: 1, typeId: "leaf", size: { widthMm: 900, heightMm: 2100 } });
    }
  }
  return m;
}

const played = (uses: Readonly<Record<string, readonly Usable[]>>) => {
  const events: UseEvent[] = [];
  const parts: Record<string, PlayablePart> = Object.fromEntries(Object.entries(uses).map(([id, list]) => [id, { uses: list, values: {} }]));
  return { events, play: new PartPlay((id) => parts[id] ?? null, () => Object.keys(parts), (e) => events.push(e)) };
};
const two = (extra: Partial<Usable> = {}): Usable => ({ id: "flap", name: "Flap", trigger: "use", seconds: 1, states: [{ name: "Shut", values: { q: 0 } }, { name: "Open", values: { q: 1 } }], ...extra });

describe("where usables come from", () => {
  it("asks again only about what an edit touched", () => {
    withPackSet(PACKS, () => {
      const m = fourDoors();
      const index = new UsableIndex();
      index.read(m.head.elements);
      expect([...index.ids()].sort()).toEqual(["w1-d1", "w1-d2", "w2-d1", "w2-d2"]);
      expect(index.usesOf("w1-d1")).toMatchObject([{ id: "door", trigger: "use", mover: "door", aim: { missMm: 800 } }]);
      const before = index.usesOf("w2-d1");
      m.ok({ type: "set_element_values", elementIds: ["w1-d1"], values: { "use.name": "Vault" } });
      index.read(m.head.elements);
      expect(index.asked).toBe(1);
      expect(index.usesOf("w1-d1")[0]?.name).toBe("Vault");
      expect(index.usesOf("w2-d1")).toBe(before);
      // Both doors hang on this wall, so they read it.
      m.ok({ type: "set_element_thickness", elementIds: ["w1"], thicknessMm: 250 });
      index.read(m.head.elements);
      expect(index.asked).toBe(2);
      index.read(m.head.elements);
      expect(index.usesOf("w2-d1")).toBe(before);
    });
  });

  it.each([200, 4000])("looks at what an edit changed and nothing else, among %i doors", (count) => {
    withPackSet(PACKS, () => {
      let looked = 0;
      const counted = (el: BimElement): BimElement => new Proxy(el, { get(target, key, receiver): unknown { looked++; return Reflect.get(target, key, receiver); } });
      const { elements } = fourDoors().head;
      const door = elements[asElementId("w1-d1")];
      if (!door) throw new Error("the door was placed");
      const many: Record<string, BimElement> = {};
      for (const [id, el] of Object.entries(elements)) many[id] = counted(el);
      for (let i = 0; i < count; i++) many[`d-${i}`] = counted({ ...door, id: asElementId(`d-${i}`) });
      const index = new UsableIndex();
      const before = freezeElements(many);
      index.read(before);
      const kept = index.usesOf("d-6");
      const next = draftElements(before);
      next["d-7"] = counted({ ...door, id: asElementId("d-7"), version: 9 });
      delete next["d-8"];
      const after = freezeElements(next);
      looked = 0;
      index.read(after);
      expect([index.asked, index.usesOf("d-7").length, index.usesOf("d-8").length]).toEqual([1, 1, 0]);
      expect(index.usesOf("d-6")).toBe(kept);
      expect(looked).toBeLessThan(80);
    });
  });

  it("lists getting on a part that is driven, which the use settings leave alone", () => {
    withPackSet(PACKS, () => {
      const m = fourDoors();
      const { positions: _p, interactions: _i, ...plain } = exampleFoldingLeaves();
      const drive = { kind: "drive", name: "Cart", seat: { x: 0, y: 0, z: 500 }, topSpeedMmPerSec: 2000, accelerationMmPerSec2: 1500, turnDegPerSec: 90 };
      m.ok({ type: "place_part", partId: "cart", typeId: "cart-type", partType: { ...plain, behaviors: [drive] }, levelId: "L1", position: { x: 0, y: 2000 } });
      expect(usablesOf(m.head.elements, "cart")).toEqual([{ id: DRIVE_USE_ID, name: "Cart", trigger: "use" }]);
      expect(m.refused({ type: "set_element_values", elementIds: ["cart"], values: { "use.name": "Truck" } })).toMatch(/something to drive/);
    });
  });

  it("takes an outside add-on's answer for its own kinds, and lets one that fails say nothing", () => {
    const row = (id: string, ofElement: UsableSourceRow["ofElement"]): UsableSourceRow => ({ id, label: "Walls that slide", kinds: ["wall"], ofElement });
    const outside = (r: UsableSourceRow) => definePack({ id: "slides", name: "Sliding walls (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(USABLE_SOURCE_POINT, [r])]);
    const m = withPackSet(PACKS, fourDoors);
    const works = PackSet.create([ARCHITECTURE_PACK, outside(row("slides.walls", () => [two()]))]);
    expect(withPackSet(works, () => usablesOf(m.head.elements, "w1"))).toMatchObject([{ id: "flap" }]);
    const throws = PackSet.create([ARCHITECTURE_PACK, outside(row("slides.walls", () => { throw new Error("no"); }))]);
    withPackSet(throws, () => {
      expect(usablesOf(m.head.elements, "w1")).toEqual([]);
      expect(usablesOf(m.head.elements, "w1-d1")).toHaveLength(1);
    });
    expect(usableSourceRowProblems([{ id: "slides.none", label: "", kinds: [] }])).toHaveLength(3);
  });

  it("lets a part type that says what its parts do win over an add-on that goes by its name", () => {
    const leaves = exampleFoldingLeaves();
    const typed = (interactions?: PartTypeDefinition["interactions"]): PartTypeDefinition => ({ ...leaves, familyName: "Wall thermostat", ...(interactions ? { interactions } : {}) });
    withPackSet(PACKS, () => {
      const usesWith = (partType: PartTypeDefinition) => {
        const m = twoLevels("thermostats");
        m.ok({ type: "place_part", partId: "t", typeId: "t-type", partType, levelId: "L1", position: { x: 0, y: 0 } });
        return usablesOf(m.head.elements, "t").map((u) => u.id);
      };
      const { positions: _parked, ...plain } = typed();
      expect(usesWith(plain)).toEqual(["thermostat"]);
      expect(usesWith({ ...plain, interactions: [] })).toEqual([]);
      expect(usesWith({ ...plain, interactions: [{ id: "dial", name: "Dial", trigger: "use", level: { param: "dial", min: 0, max: 10, step: 1, start: 5 } }] })).toEqual(["dial"]);
    });
  });
});

describe("use.* values", () => {
  it("reach every element of a type, and an element's own value wins", () => {
    withPackSet(PACKS, () => {
      const m = fourDoors();
      m.ok({ type: "set_element_values", elementIds: ["leaf"], values: { "use.return_after_seconds": 5, "use.name": "Closer" } });
      m.ok({ type: "set_element_values", elementIds: ["w1-d1"], values: { "use.name": "Vault", "use.by_hand": false } });
      const use = (id: string) => usablesOf(m.head.elements, id)[0];
      expect(use("w2-d2")).toMatchObject({ name: "Closer", trigger: "use", returnAfterSeconds: 5 });
      expect(use("w1-d1")).toMatchObject({ name: "Vault", trigger: "signal", returnAfterSeconds: 5 });
      m.ok({ type: "set_element_values", elementIds: ["w1-d1"], values: { "use.name": null, "use.by_hand": null } });
      expect(use("w1-d1")).toMatchObject({ name: "Closer", trigger: "use" });
    });
  });

  it("say what a part goes along with, whether or not it does anything itself, and only on a part", () => {
    withPackSet(PACKS, () => {
      const m = fourDoors();
      const { positions: _p, interactions: _i, ...plain } = exampleFoldingLeaves();
      m.ok({ type: "place_part", partId: "hw", typeId: "hw-type", partType: { ...plain, behaviors: [{ kind: "rides", bodies: [{ body: "ground", stays: true }] }] }, levelId: "L1", position: { x: 0, y: 2000 } });
      expect(rideOn(m.head.elements, "w1-d1", "hw")).toBeNull();
      m.ok({ type: "set_element_values", elementIds: ["hw"], values: { "use.rides_on": "w1-d1" } });
      const ride = rideOn(m.head.elements, "w1-d1", "hw");
      expect(ride?.of("ground")).toBe("stays");
      expect(ride?.of("leaf")).toBeNull();
      m.ok({ type: "set_element_values", elementIds: ["hw"], values: { "use.rides_piece": "leaf" } });
      expect(rideOn(m.head.elements, "w1-d1", "hw")?.of("ground")).toEqual({ piece: "leaf" });
      expect(m.refused({ type: "set_element_values", elementIds: ["hw"], values: { "use.name": "Hinges" } })).toMatch(/nothing to use/i);
      expect(m.refused({ type: "set_element_values", elementIds: ["w1"], values: { "use.rides_on": "w1-d1" } })).toMatch(/nothing/i);
      const riding = (bodies: readonly Record<string, unknown>[]) => ({ ...plain, behaviors: [{ kind: "rides", bodies }] });
      expect(partTypeProtocolFeatures(riding([{ stays: true }]))).toContain(PARTS_BEHAVIORS_FEATURE);
      expect(partTypeIssues(riding([{ body: "nope" }]))).toMatchObject([{ message: expect.stringMatching(/no body or feature nope/) }]);
      expect(partTypeIssues(riding([{ stays: true, piece: "leaf" }]))).toMatchObject([{ message: expect.stringMatching(/not both/) }]);
    });
  });

  it("are refused when they are saved, in words that say what to write", () => {
    withPackSet(PACKS, () => {
      const m = fourDoors();
      const set = (values: Record<string, string | number | boolean>, id = "w1-d1") => m.refused({ type: "set_element_values", elementIds: [id], values });
      expect(set({ "use.colour": "red" })).toMatch(/use\.colour isn't a setting.*use\.by_hand/);
      expect(set({ "use.return_after_seconds": 601 })).toMatch(/seconds from 0 to 600/);
      expect(set({ "use.by_hand": "no" }, "leaf")).toMatch(/true or false/);
      expect(set({ "use.name": "Wall" }, "w1")).toMatch(/nothing/i);
      expect(m.refused({ type: "create_element_type", typeId: "bad", name: "Bad", values: { "use.seconds": -1 } })).toMatch(/0 to 60/);
      m.ok({ type: "lock_elements", elementIds: ["w1-d1"], state: "existing", reason: "As built" });
      expect(set({ "use.name": "Vault" })).toMatch(/lock|existing/i);
    });
  });
});

describe("playing any usable", () => {
  it("waits, then moves, and holds back while a person stands in the way", () => {
    const { play } = played({ a: [two({ delaySeconds: 0.5, clearMm: 700 })] });
    play.use("a", "flap");
    play.step(0.4);
    expect(play.valuesOf("a").q).toBeUndefined();
    play.step(0.2);
    play.step(2);
    expect(play.valuesOf("a").q).toBe(1);
    play.use("a", "flap");
    for (let i = 0; i < 20; i++) play.step(0.1, () => true);
    expect(play.valuesOf("a").q).toBe(1);
    for (let i = 0; i < 20; i++) play.step(0.1, () => false);
    expect(play.valuesOf("a").q).toBe(0);
    expect(play.atHome("a")).toBe(true);
  });

  it("turns a level within its own limits and step", () => {
    const dial = two({ id: "dial", name: "Dial", states: undefined, level: { param: "v", min: 0, max: 1, step: 0.1, start: 0.3, unit: " bar" } });
    const { play, events } = played({ a: [dial] });
    play.use("a", "dial");
    expect(play.valueOf("a", dial)).toBe(0.4);
    play.use("a", "dial", 99);
    expect(events.map((e) => e.value)).toEqual([0.4, 1]);
    play.step(2);
    expect(useFraction(dial, play.valuesOf("a"))).toBe(1);
    expect(usePrompt(dial, 1, "D-1")).toContain("D-1");
    expect(levelValue({ param: "v", min: 60, max: 85, step: 1, start: 72 }, 32)).toBe(60);
  });

  it("tells one plain event for each thing that happens, and says where everything stands", () => {
    const { play, events } = played({
      button: [two({ id: "press", name: "Button", link: "yard", returnAfterSeconds: 0.1, seconds: 0.1 })],
      gate: [two({ trigger: "signal", hears: "yard" })],
    });
    play.use("button", "press");
    play.step(0.3);
    play.step(0.3);
    expect(events).toEqual([
      { element: "button", use: "press", value: 1, state: "Open", cause: "used" },
      { element: "gate", use: "flap", value: 1, state: "Open", cause: "signal" },
      { element: "button", use: "press", value: 0, state: "Shut", cause: "returned" },
    ]);
    expect(JSON.parse(JSON.stringify(events))).toEqual(events);
    expect(play.states()).toEqual([{ element: "gate", use: "flap", value: 1 }]);
    // Someone who joins stands it there at once, hears no event for it, and keeps what they used themselves.
    const late = played({ gate: [two({ trigger: "signal", hears: "yard" })] });
    expect(late.play.place({ element: "gate", use: "flap", value: 1 })).toBe(true);
    late.play.step(0.01);
    expect(late.play.valuesOf("gate").q).toBe(1);
    expect(late.events).toEqual([]);
    expect(late.play.place({ element: "gate", use: "flap", value: 0 })).toBe(false);
    expect(late.play.place({ element: "gate", use: "flap", value: 7 })).toBe(false);
  });

  it("restores every use of one thing, and leaves the ones used here as they are", () => {
    const param = (name: string) => ({ states: [{ name: "Off", values: { [name]: 0 } }, { name: "On", values: { [name]: 1 } }] });
    const panel = { panel: [two({ id: "left", ...param("l") }), two({ id: "right", ...param("r") }), two({ id: "main", ...param("m") })] };
    const here = played(panel).play;
    for (const id of ["left", "right", "main"]) here.use("panel", id);
    const late = played(panel).play;
    late.use("panel", "main");
    late.use("panel", "main");
    expect(here.states().map((state) => late.place(state))).toEqual([true, true, false]);
    late.step(1);
    expect(late.valuesOf("panel")).toMatchObject({ l: 1, r: 1, m: 0 });
  });

  it("moves nothing twice for someone who already heard where a press left things, whichever they hear first", () => {
    const yard = { button: [two({ id: "press", link: "yard", returnAfterSeconds: 0, seconds: 0 })], gate: [two({ trigger: "signal", hears: "yard", seconds: 0 })] };
    const here = played(yard).play;
    const settle = (play: typeof here) => { for (let i = 0; i < 3; i++) play.step(0.1); return play.valuesOf("gate").q ?? 0; };
    const before = here.states();
    here.use("button", "press");
    const reached = here.reachedBy("button", "press");
    expect(reached).toEqual([{ element: "gate", use: "flap", value: 1 }]);
    const after = here.states();
    expect(settle(here)).toBe(1);
    for (const heardFirst of [before, after]) {
      const late = played(yard);
      for (const state of heardFirst) late.play.place(state);
      late.play.use("button", "press", 1, "peer", reached);
      expect(settle(late.play)).toBe(1);
      late.play.use("button", "press", 1, "peer", reached);
      expect(settle(late.play)).toBe(1);
      expect(late.events.filter((e) => e.element === "gate")).toHaveLength(heardFirst === before ? 1 : 0);
    }
    // Shut again, then an account from before that arrives late.
    here.use("button", "press");
    const shut = played(yard).play;
    shut.use("button", "press", 1, "peer", here.reachedBy("button", "press"));
    expect(after.filter((s) => s.element === "gate").map((s) => shut.place(s))).toEqual([false]);
    expect(settle(shut)).toBe(0);
  });

  it("needs signals as well as states: two presses say open and shut, though the button ends where it began both times", () => {
    const { play } = played({ button: [two({ id: "press", link: "yard", returnAfterSeconds: 0, seconds: 0 })], gate: [two({ trigger: "signal", hears: "yard", seconds: 0 })] });
    const press = () => { play.use("button", "press"); for (let i = 0; i < 3; i++) play.step(0.1); };
    press();
    const once = { button: play.valuesOf("button").q, gate: play.valuesOf("gate").q };
    press();
    const twice = { button: play.valuesOf("button").q, gate: play.valuesOf("gate").q };
    expect([once, twice]).toEqual([{ button: 0, gate: 1 }, { button: 0, gate: 0 }]);
  });
});

it("stores the newer interaction fields, asks a peer to read them, and refuses ones that can't work", () => {
  const { positions: _parked, ...leaves } = exampleFoldingLeaves();
  const withOne = (interaction: object): PartTypeDefinition => ({ ...leaves, interactions: [{ id: "a", name: "A", trigger: "use", ...interaction }] });
  const level = { param: "reading", min: 0, max: 10, step: 1, start: 5 };
  expect(partTypeIssues(withOne({ level }))).toEqual([]);
  expect(partTypeProtocolFeatures(withOne({ level }))).toContain(PARTS_INTERACTIONS_2_FEATURE);
  expect(partTypeProtocolFeatures(withOne({ states: [{ name: "a", values: { fold_q: 0 } }, { name: "b", values: { fold_q: 1 } }] }))).not.toContain(PARTS_INTERACTIONS_2_FEATURE);
  expect(partTypeIssues(withOne({ level, states: [{ name: "a", values: { fold_q: 0 } }, { name: "b", values: { fold_q: 1 } }] }))).not.toEqual([]);
  expect(partTypeIssues(withOne({ level, how: { a: 1 } }))).not.toEqual([]);
});

it("uses the same target wording on ordinary controls without losing short marks", () => {
  const button: Usable = {
    id: "button", trigger: "use", name: "Pump",
    states: [{ name: "Idle", values: { on: 0 } }, { name: "Active", action: "Start pump now", values: { on: 1 } }],
  };
  expect(usePrompt(button, 0)).toBe("Start pump now");
  expect(usePrompt({ ...button, name: "A" }, 0)).toBe("Start pump now · A");
  expect(usePrompt({ ...button, name: " idle " }, 1)).toBe("Idle");
});
