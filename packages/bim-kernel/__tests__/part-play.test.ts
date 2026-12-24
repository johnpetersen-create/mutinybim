import { bounceSpeedMps, exampleFoldingLeaves, interactionAction, levelValue, partInteractions, PartPlay, partTypeDefinitionSchema, partTypeIssues, partTypeProtocolFeatures, PARTS_INTERACTION_GRIPS_FEATURE, PARTS_INTERACTIONS_FEATURE, playInteractions, useStep, type PartTypeDefinition, type PlayablePart } from "../src";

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

  it("stores how a hand holds it, only for a reader that knows, and checks it", () => {
    const grip = { kind: "lever", at: [120, 30, { param: "leaf_width", scale: 0.5 }], out: [0, 1, 0], free: [1, 0, 0], thicknessMm: 22, warmth: 3 };
    const held = (more: object, trigger = "use") => door([{ id: "door", name: "Door", trigger, states, grip: { ...grip, ...more } }] as unknown as PartTypeDefinition["interactions"]);
    expect(partTypeIssues(held({}))).toEqual([]);
    expect(partTypeDefinitionSchema.parse(held({})).interactions?.[0]?.grip).toEqual(grip);
    expect(partTypeProtocolFeatures(held({}))).toContain(PARTS_INTERACTION_GRIPS_FEATURE);
    expect(partTypeProtocolFeatures(door([{ id: "door", name: "Door", trigger: "use", states }]))).not.toContain(PARTS_INTERACTION_GRIPS_FEATURE);
    const why = (def: PartTypeDefinition) => partTypeIssues(def).map((i) => i.message).join("\n");
    expect(why(held({}, "stand"))).toMatch(/isn't used by hand/);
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
