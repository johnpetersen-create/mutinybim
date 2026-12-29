import { bounceSpeedMps, exampleFoldingLeaves, interactionAction, levelValue, movedByHand, partInteractions, PartPlay, partTypeDefinitionSchema, partTypeIssues, partTypeProtocolFeatures, PARTS_INTERACTION_GRIPS_FEATURE, PARTS_INTERACTIONS_3_FEATURE, PARTS_INTERACTIONS_FEATURE, playInteractions, useStep, type PartTypeDefinition, type PlayablePart } from "../src";

const leaves = exampleFoldingLeaves();
const states = [{ name: "Flat", action: "Close", values: { fold_q: 0 } }, { name: "Folded", action: "Open", values: { fold_q: 1 } }];
const LINK = { name: "link", label: "Works with", kind: "text" as const };

function door(interactions: PartTypeDefinition["interactions"]): PartTypeDefinition {
  return { ...leaves, instanceParams: [...leaves.instanceParams, LINK], interactions };
}

function playing(parts: Record<string, PlayablePart>) {
  const reads = { find: 0, ids: 0 };
  const play = new PartPlay((id) => { reads.find++; return parts[id] ?? null; }, () => { reads.ids++; return Object.keys(parts); });
  return { play, reads };
}

describe("what a part type lets people do in a walk", () => {
  it("stores interactions, asks a peer to read them, and keeps fields a newer version added", () => {
    const def = door([{ id: "door", name: "Door", trigger: "use", states, sound: "creak" }]);
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeDefinitionSchema.parse(def).interactions).toEqual(def.interactions);
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_INTERACTIONS_FEATURE);
    expect(partTypeProtocolFeatures(leaves)).not.toContain(PARTS_INTERACTIONS_FEATURE);
  });

  it("keeps a water outlet bound to a numeric control on the fixture", () => {
    const tap = (param: string) => door([{ id: "tap", name: "Tap", trigger: "use", states,
      waterJet: { param, fromMm: [0, 0, 200], toMm: [0, 0, 0], diameterMm: 8, flightSeconds: 0.15 } }]);
    expect(partTypeIssues(tap("fold_q"))).toEqual([]);
    expect(partTypeDefinitionSchema.parse(tap("fold_q")).interactions).toEqual(tap("fold_q").interactions);
    for (const param of ["link", "missing"]) {
      expect(partTypeIssues(tap(param))).toContainEqual(expect.objectContaining({ field: "interactions.tap.waterJet.param" }));
    }
  });

  it("stores how a hand holds it, only for a reader that knows, and checks it", () => {
    const grip = { kind: "lever", at: [120, 30, { param: "leaf_width", scale: 0.5 }], out: [0, 1, 0], free: [1, 0, 0], thicknessMm: 22, warmth: 3 };
    const held = (more: object, trigger = "use") => door([{ id: "door", name: "Door", trigger, states, grip: { ...grip, ...more } }] as unknown as PartTypeDefinition["interactions"]);
    expect(partTypeIssues(held({}))).toEqual([]);
    expect(partTypeDefinitionSchema.parse(held({})).interactions?.[0]?.grip).toEqual(grip);
    expect(partTypeProtocolFeatures(held({}))).toContain(PARTS_INTERACTION_GRIPS_FEATURE);
    expect(partTypeProtocolFeatures(door([{ id: "door", name: "Door", trigger: "use", states }]))).not.toContain(PARTS_INTERACTION_GRIPS_FEATURE);
    const why = (def: PartTypeDefinition) => partTypeIssues(def).map((i) => i.message).join("\n");
    expect(why(held({}, "stand"))).toMatch(/isn't used by hand/);
    expect(why(held({ along: [0, 0, 1] }, "climb"))).toBe("");
    expect(why(held({}, "climb"))).toMatch(/which way its grip runs/);
    // Carrying it moves nothing, so a grip is all it says, and it has to.
    const carried = (more: object) => door([{ id: "carry", name: "Handle", trigger: "carry", ...more }] as unknown as PartTypeDefinition["interactions"]);
    expect(partTypeIssues(carried({ grip }))).toEqual([]);
    expect(why(carried({}))).toMatch(/where a hand holds it/);
    expect(why(held({ kind: "hook", free: undefined }))).toMatch(/free side/);
    expect(why(held({ at: [0, 0, { param: "nowhere" }] }))).toMatch(/nowhere/);
    // A kind this version doesn't know is still kept; a direction that is none is not.
    expect(partTypeDefinitionSchema.safeParse(held({ kind: "acme.pedal" })).success).toBe(true);
    expect(partTypeDefinitionSchema.safeParse(held({ out: [0, 0, 0] })).success).toBe(false);
  });

  it("opens a part made before interactions existed between its parked positions, unless the list is empty", () => {
    expect(partInteractions(leaves)).toMatchObject([{ trigger: "use", states: [{ values: { fold_q: 0 } }, { values: { fold_q: 1 } }] }]);
    expect(partInteractions(leaves)).toBe(partInteractions(leaves));
    expect(partInteractions({ ...leaves, interactions: [] })).toEqual([]);
  });

  it("lets a part, or one body of it, be made for climbing", () => {
    const net = door([{ id: "net", name: "Climbing net", trigger: "climb" }]);
    expect(partTypeIssues(net)).toEqual([]);
    expect(playInteractions(net)).toHaveLength(1);
  });

  it.each([
    ["a value the part can't hold", [{ id: "a", name: "Door", trigger: "use", states: [states[0], { name: "Too far", values: { fold_q: 4 } }] }], /Too far/],
    ["a parameter that redraws a body", [{ id: "a", name: "Door", trigger: "use", states: [states[0], { name: "Wide", values: { leaf_width: 5 } }] }], /Wide/],
    ["a body the part doesn't have", [{ id: "a", name: "Door", trigger: "use", body: "handle", states }], /handle/],
    ["the same id twice", [{ id: "a", name: "Door", trigger: "use", states }, { id: "a", name: "Again", trigger: "use", states }], /twice/],
    ["nothing to do", [{ id: "a", name: "Door", trigger: "use" }], /does nothing/],
    ["a link that isn't a text parameter", [{ id: "a", name: "Door", trigger: "use", states, signal: "fold_q" }], /text/],
    ["moving something it hasn't got", [{ id: "a", name: "Lever", trigger: "use", states, moves: ["leaf"] }], /Lever moves leaf, which the part doesn't have \(it has a\)/],
    ["moving itself", [{ id: "a", name: "Lever", trigger: "use", states, moves: ["a"] }], /Lever moves itself/],
    ["moving what only running moves", [{ id: "a", name: "Lever", trigger: "use", states, moves: ["b"] }, { id: "b", name: "Fan", trigger: "run", states }], /Fan, which moves only while the part runs/],
    ["a listener with no link", [{ id: "a", name: "Gate", trigger: "signal", states }], /signal/],
  ])("refuses %s", (_why, interactions, message) => {
    const issues = partTypeIssues(door(interactions as PartTypeDefinition["interactions"]));
    expect(issues.map((i) => i.message).join("\n")).toMatch(message);
  });
});

describe("PartPlay", () => {
  it("moves a used part between its states and leaves the model alone", () => {
    const values = Object.freeze({ fold_q: 0 });
    const def = door([{ id: "door", name: "Door", trigger: "use", states, seconds: 1 }]);
    const { play } = playing({ d: { definition: def, values } });
    const [use] = playInteractions(def);
    if (!use) throw new Error("the door can be used");
    expect(interactionAction(use, play.stateIndex("d", use))).toBe("Open");
    expect(play.use("d", "door")).toBe(true);
    expect(interactionAction(use, play.stateIndex("d", use))).toBe("Close");
    expect(play.step(0.5)).toEqual({ moved: ["d"], settled: false });
    expect(play.valuesOf("d").fold_q).toBeCloseTo(0.5);
    // Turned round halfway: it goes back from where it is, never jumping to an end.
    play.use("d", "door");
    play.step(0.01);
    expect(play.valuesOf("d").fold_q).toBeCloseTo(0.5, 2);
    expect(play.step(5)).toEqual({ moved: ["d"], settled: true });
    expect(play.valuesOf("d").fold_q).toBe(0);
    expect(play.step(1)).toEqual({ moved: [], settled: false });
    expect(values).toEqual({ fold_q: 0 });
  });

  it("draws it setting off when a hand gets there, though it is used at once", () => {
    const def = door([{ id: "door", name: "Door", trigger: "use", states, seconds: 1 }]);
    const { play } = playing({ d: { definition: def, values: {} } });
    const [use] = playInteractions(def);
    if (!use) throw new Error("the door can be used");
    play.use("d", "door", undefined, "used", undefined, 0.2);
    expect(play.stateIndex("d", use)).toBe(1);
    expect(play.step(0.15).moved).toEqual([]);
    expect(play.leadOf("d")).toBeCloseTo(0.75);
    expect(play.valuesOf("d").fold_q ?? 0).toBe(0);
    play.step(0.55);
    expect(play.valuesOf("d").fold_q).toBeCloseTo(0.5);
    expect(play.leadOf("d")).toBe(1);
    play.step(0.5);
    expect(play.valuesOf("d").fold_q).toBe(1);
  });

  it("runs a timed return on the visible clock even when the motion step is limited", () => {
    const def = door([{ id: "press", name: "Button", trigger: "use", states, seconds: 0.1, returnAfterSeconds: 1 }]);
    const { play } = playing({ b: { definition: def, values: {} } });
    play.use("b", "press");
    play.step(0.25, undefined, undefined, 0.9);
    expect(play.valuesOf("b").fold_q).toBe(1);
    play.step(0.25, undefined, undefined, 0.31);
    play.step(0.11);
    expect(play.valuesOf("b").fold_q).toBe(0);
  });

  it("goes back by itself after a press", () => {
    const def = door([{ id: "press", name: "Button", trigger: "use", states, seconds: 0.1, returnAfterSeconds: 1 }]);
    const { play } = playing({ b: { definition: def, values: {} } });
    play.use("b", "press");
    play.step(0.1);
    expect(play.valuesOf("b").fold_q).toBe(1);
    play.step(0.5);
    expect(play.valuesOf("b").fold_q).toBe(1);
    for (let i = 0; i < 10; i++) play.step(0.1);
    expect(play.valuesOf("b").fold_q).toBe(0);
  });

  it("goes only as far as the way is clear, waits there, and goes on by the same path", () => {
    const def = door([{ id: "door", name: "Door", trigger: "use", states, seconds: 1 }]);
    const { play } = playing({ d: { definition: def, values: { fold_q: 0 } } });
    play.use("d", "door");
    const free = playing({ d: { definition: def, values: { fold_q: 0 } } }).play;
    free.use("d", "door");
    const asked: number[][] = [];
    let clear = 0.5;
    const step = () => play.step(0.4, undefined, (id, use, at) => {
      expect([id, use.id]).toEqual(["d", "door"]);
      asked.push([0, 0.5, 1].map((share) => Number(at(share).fold_q)));
      return clear;
    });
    step();
    free.step(0.2);
    // Asked about where it is, partway and at the end of the step, and it goes the half it may.
    expect(asked[0]).toEqual([0, free.valuesOf("d").fold_q, expect.any(Number)]);
    expect(play.valuesOf("d").fold_q).toBe(free.valuesOf("d").fold_q);
    clear = 0;
    // Nothing to draw again while it waits.
    for (let i = 0; i < 10; i++) expect(step()).toEqual({ moved: [], settled: false });
    expect(play.valuesOf("d").fold_q).toBe(free.valuesOf("d").fold_q);
    clear = 1;
    step();
    free.step(0.4);
    expect(play.valuesOf("d").fold_q).toBeCloseTo(Number(free.valuesOf("d").fold_q));
    step();
    expect(play.valuesOf("d").fold_q).toBe(1);
  });

  it("asks once for everything one use moves, and not about what a mover draws or where someone else says it stands", () => {
    const both = [{ name: "Flat", values: { fold_q: 0, tilt: 0 } }, { name: "Folded", values: { fold_q: 1, tilt: 10 } }];
    const def = door([
      { id: "door", name: "Door", trigger: "use", states: both, seconds: 1 },
      { id: "shutter", name: "Shutter", trigger: "use", mover: "shutter", states: [{ name: "Shut", values: { open: 0 } }, { name: "Open", values: { open: 1 } }], seconds: 1 },
    ]);
    const { play } = playing({ d: { definition: def, values: { fold_q: 0, tilt: 0 } } });
    const clear = jest.fn(() => 0);
    play.use("d", "shutter");
    play.step(2, undefined, clear);
    expect(clear).not.toHaveBeenCalled();
    expect(play.valuesOf("d").open).toBe(1);
    play.use("d", "door");
    play.step(0.5, undefined, clear);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(play.valuesOf("d")).toMatchObject({ fold_q: 0, tilt: 0 });
    const joined = playing({ d: { definition: def, values: { fold_q: 0, tilt: 0 } } }).play;
    joined.place({ element: "d", use: "door", value: 1 });
    joined.step(0.02, undefined, clear);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(joined.valuesOf("d")).toMatchObject({ fold_q: 1, tilt: 10 });
  });

  it("knows a part moved by hand from one worked by a button", () => {
    const [byHand] = playInteractions(door([{ id: "door", name: "Door", trigger: "use", states }]));
    const [byLeaf] = playInteractions(door([{ id: "door", name: "Door", trigger: "use", body: "first", states }]));
    const [still] = playInteractions(door([{ id: "door", name: "Door", trigger: "use", body: "first", states: [{ name: "Off", values: { lit: 0 } }, { name: "On", values: { lit: 1 } }] }]));
    if (!byHand || !byLeaf || !still) throw new Error("each can be used");
    expect([byHand, byLeaf, still].map((use) => movedByHand(leaves, {}, use))).toEqual([true, true, false]);
  });

  it("turns a level a step at a time to its limit, and says a value below nothing as it is", () => {
    const level = { param: "tilt", min: -28, max: 28, step: 14, start: -28 };
    const events: number[] = [];
    const part = { definition: door([{ id: "tilt", name: "Tilt", trigger: "use", seconds: 0, level }]), values: {} };
    const play = new PartPlay((id) => (id === "a" ? part : null), () => ["a"], (e) => events.push(e.value));
    for (let i = 0; i < 5; i++) expect(play.use("a", "tilt")).toBe(true);
    expect(events).toEqual([-14, 0, 14, 28, 28]);
    play.use("a", "tilt", -14);
    expect(events.at(-1)).toBe(-14);
  });

  it("reaches a limit no step lands on, stays there, and comes back by the last step", () => {
    const level = { param: "tilt", min: 0, max: 10, step: 8, start: 0 };
    const events: number[] = [];
    const part = { definition: door([{ id: "tilt", name: "Tilt", trigger: "use", seconds: 0, level }]), values: {} };
    const use = part.definition.interactions?.[0];
    if (!use) throw new Error("the part has its use");
    const play = new PartPlay((id) => (id === "a" ? part : null), () => ["a"], (e) => events.push(e.value));
    // What a walk does: works out where it goes, and says so.
    for (const turn of [1, 1, 1, -1, -1, -1]) play.use("a", "tilt", useStep(use, events.at(-1) ?? 0, turn));
    expect(events).toEqual([8, 10, 10, 8, 0, 0]);
    // And with nothing said.
    for (let i = 0; i < 3; i++) play.use("a", "tilt");
    expect(events.slice(6)).toEqual([8, 10, 10]);
    for (const [value, held] of [[3, 0], [5, 8], [8.9, 8], [9.1, 10], [10, 10], [99, 10], [-9, 0]] as const) {
      expect(levelValue(level, value)).toBe(held);
      expect(levelValue(level, held)).toBe(held);
    }
  });

  it("keeps a level moving under quick presses, once a hand has reached it", () => {
    const level = { param: "tilt", min: 0, max: 100, step: 1, start: 0 };
    const part = { definition: door([{ id: "tilt", name: "Tilt", trigger: "use", seconds: 0.2, level }]), values: {} };
    const play = new PartPlay((id) => (id === "a" ? part : null), () => ["a"]);
    const seen: number[] = [];
    // Pressed again every tenth of a second, and a hand takes 0.16 s to get there.
    for (let i = 1; i <= 10; i++) {
      play.use("a", "tilt", i, "used", undefined, 0.16);
      play.step(0.1);
      seen.push(Number(play.valuesOf("a").tilt ?? 0));
    }
    expect(seen[0]).toBe(0);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1] ?? 0);
    play.step(0.3);
    expect(play.valuesOf("a").tilt).toBe(10);
  });

  it("links parts by the value of their signal parameter", () => {
    const button = door([{ id: "press", name: "Button", trigger: "use", signal: "link", states, returnAfterSeconds: 0 }]);
    const lever = door([{ id: "lever", name: "Lever", trigger: "use", signal: "link", states }]);
    const gate = door([{ id: "gate", name: "Gate", trigger: "signal", signal: "link", states, seconds: 0 }]);
    const { play } = playing({
      button: { definition: button, values: { link: "yard" } },
      lever: { definition: lever, values: { link: "yard" } },
      loose: { definition: button, values: {} },
      gate: { definition: gate, values: { link: "yard" } },
      other: { definition: gate, values: { link: "roof" } },
      unlinked: { definition: gate, values: {} },
    });
    const at = (id: string) => { play.step(0.01); return play.valuesOf(id).fold_q ?? 0; };
    play.use("button", "press");
    expect(at("gate")).toBe(1);
    play.step(2);
    play.use("button", "press");
    expect(at("gate")).toBe(0);
    // A switch that stays says which state, so two of them can't end up opposite.
    play.use("lever", "lever");
    expect(at("gate")).toBe(1);
    play.use("loose", "press");
    expect(at("gate")).toBe(1);
    expect(at("other")).toBe(0);
    expect(at("unlinked")).toBe(0);
  });

  it("moves what a use names on its own part, and nothing on a second part of the type", () => {
    const own: PartTypeDefinition["interactions"] = [
      { id: "lever", name: "Lever", trigger: "use", moves: ["leaf"], seconds: 0, returnAfterSeconds: 0, states: [{ name: "Level", values: { lever: 0 } }, { name: "Turned", values: { lever: 1 } }] },
      { id: "leaf", name: "Leaf", trigger: "signal", states, seconds: 0 },
    ];
    const base = door(own), params = [...base.instanceParams, { name: "lever", label: "Lever", kind: "number" as const, min: 0, max: 1, default: 0 }];
    const def: PartTypeDefinition = { ...base, instanceParams: params };
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeDefinitionSchema.parse(def).interactions).toEqual(own);
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_INTERACTIONS_3_FEATURE);
    expect(partTypeProtocolFeatures(door([{ id: "a", name: "Door", trigger: "use", states }]))).not.toContain(PARTS_INTERACTIONS_3_FEATURE);
    const { play, reads } = playing({ a: { definition: def, values: {} }, b: { definition: def, values: {} } });
    play.use("a", "lever");
    expect(play.reachedBy("a", "lever")).toEqual([{ element: "a", use: "leaf", value: 1 }]);
    for (let i = 0; i < 3; i++) play.step(0.1);
    expect([play.valuesOf("a"), play.valuesOf("b")]).toEqual([{ lever: 0, fold_q: 1 }, {}]);
    // Nothing else in the model is asked whether it listens.
    expect(reads.ids).toBe(0);
    play.use("b", "lever");
    play.use("a", "lever");
    for (let i = 0; i < 3; i++) play.step(0.1);
    expect([play.valuesOf("a").fold_q, play.valuesOf("b").fold_q]).toEqual([0, 1]);
    // Told by both a signal and its own part, it moves once.
    const signalled = own.map((i) => ({ ...i, signal: "link" }));
    const both = playing({ a: { definition: { ...def, interactions: signalled }, values: { link: "x" } }, b: { definition: { ...def, interactions: signalled }, values: { link: "x" } } }).play;
    both.use("a", "lever");
    both.step(0.1);
    expect([both.valuesOf("a").fold_q, both.valuesOf("b").fold_q]).toEqual([1, 1]);
  });

  it("stands someone who joins where the others are when two uses move one value, and keeps what they worked themselves", () => {
    const bolt = (more: Record<string, number> = {}) => [{ name: "In", values: { fold_q: 0, ...(more.turned === undefined ? {} : { turned: 0 }) } }, { name: "Out", values: { fold_q: 1, ...more } }];
    const base = door([{ id: "key", name: "Key", trigger: "use", states: bolt() }, { id: "thumb", name: "Thumbturn", trigger: "use", states: bolt({ turned: 1 }) }, { id: "bell", name: "Bell", trigger: "use", seconds: 0, returnAfterSeconds: 1, states: [{ name: "Up", values: { bell: 0 } }, { name: "Down", values: { bell: 1 } }] }]);
    const part = { definition: base, values: {} };
    const here = playing({ d: part }).play, late = playing({ d: part }).play;
    here.use("d", "thumb");
    here.use("d", "bell");
    const said = here.states();
    // The key stands where the thumbturn put the bolt, but nobody used it.
    expect(said.map(({ use }) => use)).toEqual(["thumb", "bell"]);
    expect([{ element: "d", use: "key", value: 1 }, ...said].map((state) => late.place(state))).toEqual([true, true, true]);
    late.step(0.6);
    expect(late.valuesOf("d")).toMatchObject({ fold_q: 1, turned: 1, bell: 1 });
    // Someone else arrives and everyone hears it again: the bell's wait doesn't start over.
    for (const state of said) late.place(state);
    late.step(0.6);
    late.step(0.1);
    expect(late.valuesOf("d").bell).toBe(0);
    // An account that says otherwise comes too late, and so does any once they worked it themselves.
    expect(late.place({ element: "d", use: "key", value: 0 })).toBe(false);
    late.use("d", "key");
    expect(late.place({ element: "d", use: "thumb", value: 1 })).toBe(false);
    late.step(1);
    expect(late.valuesOf("d").fold_q).toBe(0);
  });

  it.each([["first", ["stay", "spring"]], ["last", ["spring", "stay"]]])("tells someone who joins what was used, not what only shares its value, with the one that stays listed %s", (_which, order) => {
    const uses = { stay: { id: "stay", name: "Latch", trigger: "use" as const, states }, spring: { id: "spring", name: "Button", trigger: "use" as const, states, returnAfterSeconds: 1 } };
    const part = { definition: door(order.map((id) => (id === "stay" ? uses.stay : uses.spring))), values: {} };
    for (const [used, ends] of [["stay", 1], ["spring", 0]] as const) {
      const here = playing({ d: part }).play, late = playing({ d: part }).play;
      here.use("d", used);
      expect(here.states()).toEqual([{ element: "d", use: used, value: 1 }]);
      for (const state of here.states()) late.place(state);
      for (const play of [here, late]) for (let i = 0; i < 50; i++) play.step(0.1);
      expect([here.valuesOf("d").fold_q, late.valuesOf("d").fold_q]).toEqual([ends, ends]);
    }
  });

  it("leaves a bolt out for someone who joins when what threw it has moved on and a button shares it", () => {
    // Its turn is set back at once, as a key's is, so the key no longer stands in the state it was put in.
    const key: NonNullable<PartTypeDefinition["interactions"]>[number] = { id: "key", name: "Key", trigger: "use", moves: ["home"], states: [{ name: "Out", values: { fold_q: 1 } }, { name: "Turned to draw", values: { fold_q: 0, spun: 1 } }, { name: "In", values: { fold_q: 0 } }, { name: "Turned to throw", values: { fold_q: 1, spun: 1 } }] };
    const home = { id: "home", name: "Key, upright", trigger: "signal" as const, seconds: 0, states: [{ name: "Upright", values: { spun: 0 } }, { name: "Again", values: { spun: 0 } }] };
    const base = door([{ id: "button", name: "Button", trigger: "use", states, returnAfterSeconds: 1 }, key, home]);
    const part = { definition: { ...base, instanceParams: [...base.instanceParams, { name: "spun", label: "Spun", kind: "number" as const, min: 0, max: 1, default: 0 }] }, values: {} };
    expect(partTypeIssues(part.definition)).toEqual([]);
    const here = playing({ d: part }).play, late = playing({ d: part }).play;
    here.use("d", "key");
    expect(here.states()).toEqual([{ element: "d", use: "key", value: 0 }]);
    for (const state of here.states()) late.place(state);
    for (const play of [here, late]) for (let i = 0; i < 50; i++) play.step(0.1);
    expect([here.valuesOf("d").fold_q, late.valuesOf("d").fold_q]).toEqual([1, 1]);
  });

  it("shares a parameter only the destination sets, leaving another state's control alone", () => {
    const base = door([
      { id: "press", name: "Button", trigger: "use", moves: ["catch"] },
      { id: "catch", name: "Catch", trigger: "signal", states: [
        { name: "Ready", values: { fold_q: 0 } },
        { name: "Set", values: { fold_q: 0, held: 1 } },
        { name: "Test", values: { lamp: 1 } },
      ] },
      { id: "light", name: "Light", trigger: "use", states: [{ name: "Off", values: { lamp: 0 } }, { name: "On", values: { lamp: 1 } }] },
    ]);
    const params = ["held", "lamp"].map((name) => ({ name, label: name, kind: "number" as const, min: 0, max: 1, default: 0 }));
    const part = { definition: { ...base, instanceParams: [...base.instanceParams, ...params] }, values: {} };
    expect(partTypeIssues(part.definition)).toEqual([]);
    const here = playing({ d: part }).play, late = playing({ d: part }).play;
    here.use("d", "press");
    here.step(1);
    expect(here.atHome("d")).toBe(false);
    expect(here.states()).toEqual([{ element: "d", use: "catch", value: 1 }]);
    late.use("d", "light");
    for (const state of here.states()) expect(late.place(state)).toBe(true);
    late.step(1);
    expect(late.valuesOf("d")).toMatchObject({ held: 1, lamp: 1 });
    const home = playing({ d: { ...part, values: { held: 1 } } }).play;
    home.use("d", "press");
    home.step(1);
    expect(home.atHome("d")).toBe(true);
    expect(home.states()).toEqual([]);
  });

  it("replays each target of a button even if the next target changes a shared value", () => {
    const base = door([
      { id: "press", name: "Button", trigger: "use", moves: ["catch", "reset"] },
      { id: "catch", name: "Catch", trigger: "signal", states: [{ name: "Ready", values: { fold_q: 0 } }, { name: "Set", values: { fold_q: 1, held: 1 } }] },
      { id: "reset", name: "Reset", trigger: "signal", states },
    ]);
    const definition: PartTypeDefinition = { ...base, instanceParams: [...base.instanceParams, { name: "held", label: "Held", kind: "number", min: 0, max: 1, default: 0 }] };
    expect(partTypeIssues(definition)).toEqual([]);
    const part = { definition, values: { fold_q: 0, held: 0 } };
    const here = playing({ d: part }).play, there = playing({ d: part }).play;
    here.use("d", "press");
    const reached = here.reachedBy("d", "press");
    there.use("d", "press", 0, "peer", reached);
    for (const play of [here, there]) play.step(1);
    expect(here.valuesOf("d")).toEqual({ fold_q: 0, held: 1 });
    expect(there.valuesOf("d")).toEqual(here.valuesOf("d"));
    expect(reached.map(({ use, value }) => [use, value])).toEqual([["catch", 1], ["reset", 0]]);
  });

  it("says which state a signal sent something to, when an earlier one has the same values", () => {
    const gate = door([{ id: "gate", name: "Gate", trigger: "signal", signal: "link", states: [...states, { name: "Folded still", values: { fold_q: 1 } }] }]);
    const lever = door([{ id: "lever", name: "Lever", trigger: "use", signal: "link", states: [...states, { name: "Held", values: { fold_q: 0.5 } }] }]);
    const { play } = playing({ lever: { definition: lever, values: { link: "yard" } }, gate: { definition: gate, values: { link: "yard" } } });
    play.use("lever", "lever", 2);
    expect(play.reachedBy("lever", "lever")).toEqual([{ element: "gate", use: "gate", value: 2 }]);
  });

  it("costs the parts that move, not the parts in the model", () => {
    const def = door([{ id: "door", name: "Door", trigger: "use", states, seconds: 10 }]);
    const parts = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`p${i}`, { definition: def, values: {} }]));
    const { play, reads } = playing(parts);
    play.use("p7", "door");
    reads.find = 0;
    for (let i = 0; i < 60; i++) play.step(1 / 60);
    expect(reads).toEqual({ find: 0, ids: 0 });
  });

  it("forgets a part that was deleted or retyped, and keeps one that only moved", () => {
    const def = door([{ id: "door", name: "Door", trigger: "use", states, seconds: 0 }]);
    const parts: Record<string, PlayablePart> = { gone: { definition: def, values: {} }, kept: { definition: def, values: {} }, retyped: { definition: def, values: {} } };
    const { play } = playing(parts);
    for (const id of Object.keys(parts)) play.use(id, "door");
    play.step(0.1);
    delete parts.gone;
    parts.retyped = { definition: { ...def }, values: {} };
    parts.kept = { definition: def, values: { link: "new" } };
    play.modelChanged();
    expect(play.usedIds()).toEqual(["kept"]);
    expect(play.valuesOf("kept")).toEqual({ link: "new", fold_q: 1 });
  });
});

it("throws a person to the height it says", () => {
  const speed = bounceSpeedMps(2400);
  expect((speed * speed) / (2 * 9.80665)).toBeCloseTo(2.4);
});

it("goes to a state by name, says why when it can't, and tells of every change whatever caused it", () => {
  const button = door([{ id: "press", name: "Button", trigger: "use", states, seconds: 0, returnAfterSeconds: 1, signal: "link" }]);
  const gate = door([{ id: "gate", name: "Gate", trigger: "signal", states: [...states, { name: "Beyond", values: { fold_q: 9 } }], seconds: 0, signal: "link" }]);
  const values = { link: "A" };
  const parts: Record<string, PlayablePart> = { button: { definition: button, values }, gate: { definition: gate, values } };
  const told: string[] = [];
  const play = new PartPlay((id) => parts[id] ?? null, () => Object.keys(parts), ({ element, use, state, cause }) => told.push(`${element} ${use} ${state} ${cause}`));
  expect(play.stateOf("button", "press")).toBe("Flat");
  expect(play.send("button", "press", "Folded")).toBeNull();
  // Already there: nothing changes, and nobody is told.
  expect(play.send("button", "press", "Folded")).toBeNull();
  for (let i = 0; i < 30; i++) play.step(0.1);
  expect(told).toEqual(expect.arrayContaining(["button press Folded sent", "gate gate Folded signal", "button press Flat returned"]));
  expect(told.filter((t) => t.startsWith("button press Folded"))).toHaveLength(1);
  expect([play.send("shed", "press"), play.send("button", "knob"), play.send("button", "press", "Ajar"), play.send("gate", "gate", "Beyond")]).toEqual([
    "the model no longer has it", 'it has no "knob" that can be used while walking', 'Button has no state "Ajar"', expect.stringMatching(/can't reach "Beyond": a joint would pass its limit/),
  ]);
});
