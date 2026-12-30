/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  bindWalkGame, DEFAULT_SETTINGS, readWalkState, stopShort, walkStateSize, VIEW_WALK_GAME_FEATURE, WalkAisles, WalkGamePlay, walkGameSchema,
  applyChangeset, asRevision, canonicalJson, commandSchema, planCommit, toDocumentRecord, withUpgradePolicy,
  type BimElement, type ModelState, type WalkGame, type WalkGameEffect, type WalkGameObjective, type WalkGamePlayOptions, type WalkPlace,
} from "../src";

const at = (x: number, y = 0, z = 0) => ({ x, y, z });
const feet = (role: string, x: number, y = 0, z = 0) => new Map([[role, at(x, y, z)]]);
type Objective = WalkGameObjective;
/** Places named for how far east they are. */
const places = (...xs: number[]): Record<string, WalkPlace> => Object.fromEntries(xs.map((x) => [`x${x}`, { x, y: 0 }]));
/** Parts whose ids are the game's own names for them. */
const model = (...ids: string[]) => Object.fromEntries([["L1", { kind: "level", id: "L1", elevationMm: 0 }], ...ids.map((id) => [id, { kind: "part", id, levelId: "L1", position: { x: 0, y: 0 }, rotationDeg: 0 }])]) as unknown as Record<string, BimElement>;
/** Parts that go wherever they are sent. */
const obliging = { stateOf: () => null, readingOf: () => null, send: () => null };
/** What `PartPlay` tells when someone uses a part. */
const used = (play: WalkGamePlay, role: string, element: string, use: string, state?: string) => play.heard({ element, use, value: 0, ...(state !== undefined ? { state } : {}), cause: "used" }, role);
function playOf(game: WalkGame, options: WalkGamePlayOptions = {}): WalkGamePlay {
  const elements = model(...Object.keys(game.bindings.parts ?? {}));
  return new WalkGamePlay(walkGameSchema.parse(game), bindWalkGame(game, elements), { parts: obliging, ...options });
}

/** A cook heats a pan and plates; a runner takes the plate out. */
const dinner: WalkGame = {
  version: 1, title: "Dinner",
  bindings: { parts: { range: "range", plate: "plate" }, places: places(0, 2000, 2600, 3000, 4000, 9000) },
  roles: [{ id: "cook", name: "Cook", start: "x0", speedMmPerSec: 1000 }, { id: "runner", name: "Runner", start: "x4000", speedMmPerSec: 2000 }],
  items: [{ part: "plate", name: "Plate", at: "x3000" }],
  objectives: [
    { id: "heat", label: "Turn on the range", role: "cook", kind: "use", at: "x2600", part: "range", interaction: "knob", state: "On", points: 10 },
    { id: "sear", label: "Sear", role: "cook", kind: "stay", at: "x2000", seconds: 5, points: 20, after: ["heat"] },
    { id: "serve", label: "Take it out", role: "runner", kind: "bring", at: "x9000", part: "plate", heightMm: 750, points: 30, after: ["sear"] },
  ],
};
const only = (objectives: Objective[], more: Partial<WalkGame> = {}): WalkGame =>
  ({ version: 1, title: "Round", bindings: { places: places(0, 1000, 1200, 5000, 9000, 90_000) }, roles: [{ id: "me", name: "Me", start: "x0" }], objectives, ...more });
const reach = (id: string, x: number, more: Partial<Extract<Objective, { kind: "reach" }>> = {}): Objective =>
  ({ id, label: id, role: "me", kind: "reach", at: `x${x}`, ...more });
const kinds = (effects: readonly WalkGameEffect[]) => effects.map((e) => e.type);
const states = (play: WalkGamePlay) => Object.fromEntries(play.status().objectives.map((o) => [o.id, o.state]));

describe("a saved game", () => {
  it("is accepted whole, and refused in words where it can't be played", () => {
    expect(walkGameSchema.parse(dinner)).toEqual(dinner);
    const [heat, sear, serve] = dinner.objectives ?? [];
    if (!heat || !sear || !serve) throw new Error("three objectives");
    const cases: [Partial<WalkGame>, RegExp][] = [
      [{ objectives: [heat, { ...sear, role: "host" }, serve] }, /no role "host"/],
      [{ objectives: [{ ...heat, after: ["sear"] }, sear, serve] }, /earlier in the list/],
      [{ objectives: [{ ...heat, after: ["heat"] }, sear, serve] }, /earlier in the list/],
      [{ objectives: [heat, { ...sear, id: "heat" }, serve] }, /used twice/],
      [{ items: [] }, /isn't one of the game's items/],
      [{ roles: [...dinner.roles, { id: "host", name: "Host", start: "door" }] }, /"door" isn't in bindings.places/],
      [{ objectives: [Object.assign({}, heat, { part: "oven" }), sear, serve] }, /"oven" isn't in bindings.parts/],
      [{ bindings: { ...dinner.bindings, places: { ...dinner.bindings.places, odd: { level: "floor", x: 0, y: 0 } } } }, /"floor" isn't in bindings.levels/],
      [{ rules: [{ id: "r", when: [{ kind: "counter", counter: "coins", atLeast: 1 }], do: [{ kind: "end" }] }] }, /no counter "coins"/],
      [{ rules: [{ id: "r", when: [{ kind: "counter", counter: "score" }], do: [{ kind: "end" }] }] }, /atLeast, atMost or both/],
      [{ rules: [{ id: "r", when: [{ kind: "begin" }], do: [{ kind: "count", counter: "score", by: 1, to: 2 }] }] }, /by or to/],
      [{ objectives: [{ ...heat, latePoints: 5 }, sear, serve] }, /withinSeconds/],
      [{ penalties: [{ id: "p", label: "P", points: 1, role: "guest", when: [{ kind: "enter", place: "x0" }] }] }, /no role "guest"/],
      [{ bindings: { ...dinner.bindings, aisles: Array.from({ length: 4 }, (_, n) => ({ points: Array.from({ length: 25 }, (_, i) => at(i * 100, n)) })) } }, /at most 96 points/],
    ];
    for (const [patch, message] of cases) {
      const parsed = walkGameSchema.safeParse({ ...dinner, ...patch });
      expect(parsed.error?.issues.map((i) => i.message).join("\n")).toMatch(message);
    }
  });

  it.each([
    [{ version: 2 }], [{ title: " " }], [{ title: "x".repeat(65) }], [{ timeLimitSeconds: 0 }], [{ timeLimitSeconds: 7201 }],
    [{ bindings: { places: places(Infinity) } }], [{ bindings: { places: places(...Array.from({ length: 129 }, (_, i) => i)) } }],
    [{ objectives: [{ ...dinner.objectives?.[0], kind: "No Such Kind" }] }], [{ objectives: Array.from({ length: 65 }, (_, i) => ({ ...dinner.objectives?.[0], id: `o${i}` })) }],
    [{ rules: Array.from({ length: 129 }, (_, i) => ({ id: `r${i}`, when: [{ kind: "begin" }], do: [{ kind: "end" }] })) }],
    [{ rules: [{ id: "r", when: [{ kind: "begin" }], do: [{ kind: "sound", sound: "http://10.0.0.1/a.mp3" }] }] }],
    [{ rules: [{ id: "r", when: [{ kind: "begin" }], do: [{ kind: "say", text: "x".repeat(201) }] }] }],
    [{ newer: "x".repeat(200_000) }],
  ])("stays bounded: %j", (patch) => {
    expect(walkGameSchema.safeParse({ ...dinner, ...patch }).success).toBe(false);
  });

  it("keeps what a newer release wrote, and leaves it alone", () => {
    const newer = {
      ...dinner, weather: "snow",
      objectives: [...(dinner.objectives ?? []), { id: "sing", label: "Sing", role: "cook", kind: "perform", song: "any" }],
      rules: [{ id: "r", when: [{ kind: "acme.smoke", ppm: 5 }], if: [{ kind: "acme.night" }], do: [{ kind: "acme.sprinkle" }] }],
    };
    expect(walkGameSchema.parse(newer)).toEqual(newer);
    const play = playOf(walkGameSchema.parse(newer));
    for (let i = 0; i < 400; i++) play.step(0.05);
    // Everything it knows is done, and the rest waits without stopping anything.
    expect(states(play)).toEqual({ heat: "done", sear: "done", serve: "done", sing: "open" });
    expect(play.status()).toMatchObject({ phase: "playing", rules: [{ id: "r", fired: 0, stopped: false }], objectives: [{}, {}, {}, { stuck: expect.stringMatching(/doesn't know/) }] });
  });

  it("goes to another project by filling in its names, and plays on without the ones left empty", () => {
    const half = { ...dinner, bindings: { ...dinner.bindings, parts: { range: null, plate: "plate" }, places: { ...dinner.bindings.places, x2000: { level: "floor", x: 0, y: 0 } }, levels: { floor: "gone" } } };
    const play = playOf(half);
    for (let i = 0; i < 100; i++) play.step(0.1);
    expect(play.status().missing).toEqual(['level "floor"', 'part "range"', 'place "x2000"']);
    expect(play.status().objectives[0]).toMatchObject({ state: "open", stuck: expect.stringContaining('"range"') });
    expect(play.playing()).toBe(true);
  });
});

describe("a person playing", () => {
  it("reaches a place with their feet, on its own storey, once", () => {
    const play = playOf(only([reach("door", 1000, { points: 5 })], { bindings: { places: { x0: { x: 0, y: 0 }, x1000: { x: 1000, y: 0, radiusMm: 500 } } } }), { people: ["me"] });
    expect(play.step(0.1, feet("me", 1000, 0, 3000))).toEqual([]);
    expect(play.step(0.1, feet("me", 400))).toEqual([]);
    expect(kinds(play.step(0.1, feet("me", 600)))).toEqual(["done", "finished"]);
    expect(play.status()).toMatchObject({ phase: "complete", score: 5, elapsedSeconds: expect.closeTo(0.3) });
    expect(play.step(1, feet("me", 600))).toEqual([]);
  });

  it("does ordered objectives one at a time, and free ones in any order", () => {
    const list = [reach("a", 1000), reach("b", 5000), reach("c", 9000)];
    const ordered = playOf(only(list, { ordered: true }), { people: ["me"] });
    ordered.step(0.1, feet("me", 9000));
    expect(states(ordered)).toEqual({ a: "open", b: "waiting", c: "waiting" });
    ordered.step(0.1, feet("me", 1000));
    expect(states(ordered)).toEqual({ a: "done", b: "open", c: "waiting" });
    expect(ordered.marks("me")).toMatchObject([{ objectiveId: "b", at: at(5000), fetch: false }]);
    const free = playOf(only(list), { people: ["me"] });
    free.step(0.1, feet("me", 9000));
    expect(states(free)).toEqual({ a: "open", b: "open", c: "done" });
  });

  it("uses a part into the state asked for, and isn't asked again for one already there", () => {
    const ovens = { bindings: { parts: { oven: "oven" }, places: places(0, 9000) } };
    const use = (id: string, state?: string, after?: string[]): Objective => ({ id, label: id, role: "me", kind: "use", at: "x0", part: "oven", interaction: "door", ...(state ? { state } : {}), ...(after ? { after } : {}) });
    const play = playOf(only([use("open", "Open"), use("any"), reach("away", 9000, { after: ["open"] }), use("still-open", "Open", ["away"])], ovens), { people: ["me"], parts: { ...obliging, stateOf: () => "Open" } });
    // Open from the start: done at once. One use then does one job.
    expect(states(play)).toMatchObject({ open: "done", any: "open" });
    used(play, "someone", "oven", "door", "Open");
    used(play, "me", "fridge", "door", "Open");
    expect(states(play)).toMatchObject({ any: "open" });
    used(play, "me", "oven", "door", "Closed");
    expect(states(play)).toMatchObject({ any: "done" });
    play.step(0.1, feet("me", 9000));
    expect(play.status().phase).toBe("complete");

    const shut = playOf(only([use("open", "Open")], ovens), { people: ["me"], parts: { ...obliging, stateOf: () => "Closed" } });
    used(shut, "me", "oven", "door", "Closed");
    expect(shut.playing()).toBe(true);
    used(shut, "me", "oven", "door", "Open");
    expect(shut.playing()).toBe(false);
  });

  it("carries one thing at a time and sets it in place, or wherever they stand", () => {
    const play = playOf(only([{ id: "serve", label: "Serve", role: "me", kind: "bring", part: "plate", at: "x9000", heightMm: 750 }],
      { bindings: { parts: { plate: "plate", cup: "cup" }, places: places(0, 1000, 1200, 9000) }, items: [{ part: "plate", name: "Plate", at: "x1000" }, { part: "cup", name: "Cup", at: "x1200" }] }), { people: ["me"] });
    expect(play.pickUp("me")).toBe(false);
    play.step(0.1, feet("me", 0));
    expect(play.reachable("me")).toEqual({ partId: "plate", name: "Plate", at: at(1000) });
    expect(play.pickUp("me")).toBe(true);
    expect(play.pickUp("me")).toBe(false);
    expect(play.itemAt("plate")).toBeNull();
    expect(play.status().carrying).toEqual({ me: "Plate" });
    expect(play.step(0.1, feet("me", 2500))).toEqual([{ type: "pick", role: "me", partId: "plate" }]);
    play.putDown("me");
    expect(play.step(0.1, feet("me", 2500))).toEqual([{ type: "drop", role: "me", partId: "plate", at: at(2500) }]);
    expect(play.playing()).toBe(true);
    play.pickUp("me");
    play.step(0.1, feet("me", 8500));
    play.putDown("me");
    expect(play.status().phase).toBe("complete");
    expect(play.step(0.1)).toMatchObject([{ type: "drop", at: at(9000, 0, 750) }, { type: "done" }, { type: "finished" }]);
    expect(play.itemAt("plate")).toEqual(at(9000));
  });

  it("counts time in a place, and keeps it while they step out", () => {
    const play = playOf(only([{ id: "mix", label: "Mix", role: "me", kind: "stay", at: "x0", seconds: 2 }]), { people: ["me"] });
    play.step(1, feet("me", 0));
    play.step(5, feet("me", 9000));
    expect(play.status().objectives[0]).toMatchObject({ state: "open", progress: 0.5 });
    play.step(1, feet("me", 0));
    expect(play.status()).toMatchObject({ phase: "complete", roles: [{ workingSeconds: 2, walkedMm: 0 }] });
  });

  it("takes points for entering a place once each time, for a wrong use, and for being late", () => {
    const play = playOf(only([reach("end", 9000, { points: 10, withinSeconds: 1, latePoints: 4 })], { penalties: [
      { id: "line", label: "Crossed the hot line", points: 3, when: [{ kind: "enter", place: "x5000" }] },
      { id: "alarm", label: "Pulled the alarm", points: 50, when: [{ kind: "used", part: "alarm", interaction: "pull" }] },
    ], bindings: { parts: { alarm: "alarm" }, places: places(0, 5000, 9000) } }), { people: ["me"] });
    for (const x of [5000, 5100, 5000, 0, 5000]) play.step(0.5, feet("me", x));
    used(play, "me", "alarm", "pull");
    expect(play.status()).toMatchObject({ score: -56, penalties: [{ times: 2 }, { times: 1 }] });
    play.step(0.5, feet("me", 9000));
    expect(play.status()).toMatchObject({ score: -50, objectives: [{ late: true }] });
  });

  it("stops at the time limit, and pays for seconds left", () => {
    const game = only([reach("end", 9000, { points: 10 })], { timeLimitSeconds: 10, pointsPerSecondLeft: 2 });
    const slow = playOf(game, { people: ["me"] });
    expect(slow.step(60, feet("me", 0))).toEqual([{ type: "finished", phase: "time_up" }]);
    expect(slow.status()).toMatchObject({ phase: "time_up", score: 0, secondsLeft: 0, elapsedSeconds: 10 });
    slow.step(1, feet("me", 9000));
    expect(slow.status().score).toBe(0);
    const quick = playOf(game, { people: ["me"] });
    quick.step(3.5, feet("me", 9000));
    expect(quick.status()).toMatchObject({ phase: "complete", score: 10 + 6 * 2 });
  });

  it("measures walking, but not a jump to another place", () => {
    const play = playOf(only([reach("end", 90_000)]), { people: ["me"] });
    for (const x of [0, 500, 1000, 1000, 60_000, 60_500]) play.step(0.5, feet("me", x));
    expect(play.status().roles[0]).toMatchObject({ npc: false, walkedMm: 1500, walkingSeconds: 1.5 });
  });
});

describe("NPCs", () => {
  it("play a whole game by themselves, and say what it cost each of them", () => {
    const play = playOf(dinner);
    const effects: WalkGameEffect[] = [];
    for (let i = 0; i < 400 && play.playing(); i++) effects.push(...play.step(0.05));
    expect(effects.filter((e) => e.type !== "done")).toEqual([
      { type: "pick", role: "runner", partId: "plate" },
      { type: "drop", role: "runner", partId: "plate", at: at(9000, 0, 750) },
      { type: "finished", phase: "complete" },
    ]);
    const { score, elapsedSeconds, roles } = play.status();
    // The cook stops 600 short of the range, 2 m off, and is already where the searing is. The runner fetches from 600 off, then 5.4 m more.
    expect(score).toBe(60);
    expect(roles).toMatchObject([
      { id: "cook", npc: true, walkedMm: expect.closeTo(2000), walkingSeconds: expect.closeTo(2), workingSeconds: expect.closeTo(5), done: 2 },
      { id: "runner", walkedMm: expect.closeTo(400 + 4800), done: 1 },
    ]);
    expect(roles[1]?.waitingSeconds).toBeCloseTo(7);
    expect(elapsedSeconds).toBeCloseTo(7 + 2.6);
  });

  it("give the same answer whatever the frame rate, every time", () => {
    const run = (step: number) => {
      const play = playOf(dinner);
      while (play.playing()) play.step(step);
      return play.status();
    };
    const [fast, slow] = [run(0.1), run(1 / 20)];
    expect(fast.phase).toBe("complete");
    expect(fast.elapsedSeconds).toBeCloseTo(slow.elapsedSeconds);
    expect(fast.roles[1]?.walkedMm).toBeCloseTo(slow.roles[1]?.walkedMm ?? 0, 3);
    expect(run(0.1)).toEqual(fast);
  });

  it("wait for the person who took the other role, and fetch a thing from where that person left it", () => {
    const play = playOf(dinner, { people: ["cook"] });
    expect(play.npc("cook")).toBeNull();
    play.step(1, feet("cook", 2600));
    play.pickUp("cook");
    used(play, "cook", "range", "knob", "On");
    play.step(5, feet("cook", 2000));
    expect(states(play)).toMatchObject({ sear: "done", serve: "open" });
    // The cook still holds the plate.
    play.step(3, feet("cook", 2000));
    expect(play.npc("runner")).toMatchObject({ at: at(4000), carrying: null });
    play.putDown("cook");
    play.step(1, feet("cook", 2000));
    expect(play.npc("runner")).toMatchObject({ at: at(2600 + 600), carrying: "plate" });
    while (play.playing()) play.step(0.1, feet("cook", 2000));
    expect(play.status().phase).toBe("complete");
  });

  it("walk the aisles, joined where they cross, and stop at a counter", () => {
    const aisles = new WalkAisles([[at(0), at(10_000)], [at(6000, -4000), at(6000, 4000)], [at(0, 0, 3000), at(9000, 0, 3000)]]);
    expect(aisles.route(at(1000, 200), at(6300, 3500))).toEqual([at(1000), at(6000), at(6000, 3500), at(6300, 3500)]);
    // Close by, or on a storey with no way down: straight there.
    expect(aisles.route(at(1000, 900), at(1500, 900))).toEqual([at(1500, 900)]);
    expect(aisles.route(at(1000), at(6000, 0, 3000))).toEqual([at(6000, 0, 3000)]);
    // A pass between two aisles is reached from whichever side is the shorter walk, though the other is nearer it.
    const pass = new WalkAisles([[at(0), at(9000)], [at(0, 2000), at(9000, 2000)], [at(0), at(0, 2000)]]);
    expect(pass.route(at(8000), at(5000, 1100)).at(-2)).toEqual(at(5000));
    expect(pass.route(at(8000, 2000), at(5000, 900)).at(-2)).toEqual(at(5000, 2000));
    // But nobody cuts a corner to save a step.
    expect(pass.route(at(4000), at(200, 1000))).toEqual([at(4000), at(0), at(0, 1000), at(200, 1000)]);
    expect(new WalkAisles([]).route(at(0), at(5))).toEqual([at(5)]);
    expect(stopShort(at(0), [at(1000), at(1000, 200)], 600)).toEqual([at(600)]);
    expect(stopShort(at(0), [at(100)], 600)).toEqual([]);
  });

  it("joins the worst aisles a game can save without holding up a frame", () => {
    const zig = (n: number, turn: (i: number) => ReturnType<typeof at>) => Array.from({ length: n }, (_, i) => turn(i));
    const lines = [zig(32, (i) => at(i * 100, i % 2 ? 9000 : 0)), zig(32, (i) => at(i % 2 ? 9000 : 0, i * 100)), zig(32, (i) => at(i % 2 ? 9000 : 0, 5000 + i * 90))];
    const started = performance.now();
    const route = new WalkAisles(lines).route(at(0), at(3000, 8000));
    expect(route.length).toBeGreaterThan(2);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("on a view", () => {
  const create = { type: "create_3d_view", viewId: "v", name: "Kitchen" };
  const initial: ModelState = { modelId: "game", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  function save(head: ModelState, command: unknown, supports = true) {
    const decision = withUpgradePolicy((f) => supports && f === VIEW_WALK_GAME_FEATURE, () => planCommit(head, [], {
      actor: { id: "a", name: "Avery", kind: "human" }, idempotencyKey: `game-${head.revision}`, baseRevision: head.revision, command: commandSchema.parse(command),
    }, () => "2026-12-23T10:00:00.000Z"));
    if (!decision.ok) throw new Error(decision.error.message);
    expect(canonicalJson(applyChangeset(head, decision.changeset))).toBe(canonicalJson(decision.model));
    return decision.model;
  }
  function view(model: ModelState, id = "v") {
    const v = model.elements[id];
    if (v?.kind !== "view") throw new Error("Missing view");
    return v;
  }
  const set = (walkGame: unknown, viewId = "v") => ({ type: "set_view_properties", viewId, props: { walkGame } });

  it("is saved, kept through other edits, copied, cleared and undone, and only where peers can store it", () => {
    const made = save(initial, create, false);
    expect(() => save(made, set(dinner), false)).toThrow(/walk game/);
    const saved = save(made, set(dinner));
    expect(view(saved).props?.walkGame).toEqual(dinner);
    const renamed = save(saved, { type: "rename_view", viewId: "v", name: "Line" }, false);
    expect(view(renamed).props?.walkGame).toEqual(dinner);
    const copy = { type: "duplicate_view", viewId: "v", newViewId: "copy" };
    expect(() => save(renamed, copy, false)).toThrow(/walk game/);
    expect(view(save(renamed, copy), "copy").props?.walkGame).toEqual(dinner);
    const cleared = save(renamed, set(null), false);
    expect(view(cleared).props?.walkGame).toBeUndefined();
    const undo = { type: "restore_document_elements", items: [{ elementId: "v", expectedVersion: view(cleared).version, before: toDocumentRecord(view(renamed)) }] };
    expect(() => save(cleared, undo, false)).toThrow(/walk game/);
    expect(view(save(cleared, undo)).props?.walkGame).toEqual(dinner);
  });

  it("is refused on a plan, and when it is wrong", () => {
    const plan = save(initial, { type: "create_view", viewId: "v", name: "Plan", viewType: "detail" });
    expect(() => save(plan, set(dinner))).toThrow(/3D view/);
    expect(commandSchema.safeParse(set({ ...dinner, items: [] })).success).toBe(false);
  });
});

describe("aimed throws", () => {
  const toss = { target: "x4000", radiusMm: 115, openingMm: 229, heightMm: 2440,
    speedMmPerSec: 7100, releaseMm: 1700, bounce: 0.7, edgeMm: 10, returnSeconds: 3 };
  const game: WalkGame = {
    version: 1, title: "Practice",
    bindings: { parts: { ball: "ball" }, places: places(0, 4000, 9000) },
    roles: [{ id: "me", name: "Player", start: "x0" }],
    items: [{ part: "ball", name: "Ball", at: "x0", toss }],
    objectives: [{ kind: "reach", role: "me", id: "exit", at: "x9000", label: "Exit" }],
    rules: [
      { id: "hit", when: [{ kind: "through", part: "ball" }], do: [{ kind: "count", counter: "score", by: 2 }] },
      { id: "miss", when: [{ kind: "miss", part: "ball" }], do: [{ kind: "count", counter: "score", by: -1 }] },
    ],
  };
  it.each([1, 10, 180])("counts only a descent through the opening, at %i steps", (n) => {
    const play = playOf(game, { people: ["me"] });
    play.step(0, feet("me", 0));
    expect(play.toss("me", "ball", 0, 59)).toBe(false);
    expect(play.pickUp("me", "ball")).toBe(true);
    expect(play.toss("me", "ball", NaN, 59)).toBe(false);
    expect(play.toss("me", "ball", 0, 59)).toBe(true);
    expect(play.pickUp("me", "ball")).toBe(false);
    expect(play.status().score).toBe(0);
    for (let i = 0; i < n; i++) play.step(3.01 / n, feet("me", 0));
    expect(play.status().score).toBe(2);
    expect(play.pickUp("me", "ball")).toBe(true);
    expect(play.toss("me", "ball", 30, 59)).toBe(true);
    play.step(3.1, feet("me", 0));
    expect(play.status().score).toBe(1);
    expect(play.itemAt("ball")).toEqual(at(0));
  });
  it("sends orientation to spectators, including spin-only frames and reset", () => {
    const runner = playOf(game, { people: ["me"] });
    runner.step(0, feet("me", 0));
    runner.pickUp("me", "ball");
    runner.toss("me", "ball", 0, 59);
    const first = runner.step(0.2, feet("me", 0)).filter(e => e.type === "drop").at(-1);
    const frame = runner.save();
    expect(frame["spin:ball"]).toBeDefined();
    expect(readWalkState(frame)).toEqual(frame);
    expect(JSON.stringify(frame).length).toBeLessThan(walkStateSize(game).bytes);
    const guest = playOf(game, { people: ["me"] });
    guest.restore(frame, 0.2);
    const shown = guest.follow(0).filter(e => e.type === "drop").at(-1);
    expect(shown?.spin?.[1]).toBeCloseTo(first?.spin?.[1] ?? 10, 3);
    guest.apply({ set: { "spin:ball": [0, 10000, 0, 0] }, gone: [] }, 0.21);
    expect(guest.follow(0)).toContainEqual(expect.objectContaining({ type: "drop", spin: [0, 1, 0, 0] }));
    guest.apply({ set: {}, gone: ["spin:ball"] }, 0.22);
    const reset = guest.follow(0).filter(e => e.type === "drop");
    expect(reset).toHaveLength(1);
    expect(reset[0]?.spin).toBeUndefined();
    runner.step(3, feet("me", 0));
    expect(runner.save()["spin:ball"]).toBeUndefined();
    expect(readWalkState({ "spin:ball": [0, 0, 0, 0] })).toBeNull();
    expect(readWalkState({ "spin:ball": [10000, 10000, 0, 0] })).toBeNull();
  });
  it("discards an old shot when another runner takes over", () => {
    const play = playOf(game, { people: ["me"] });
    play.step(0, feet("me", 0));
    const before = play.save();
    expect(play.pickUp("me", "ball")).toBe(true);
    expect(play.toss("me", "ball", 0, 59)).toBe(true);
    play.step(0.2, feet("me", 0));
    // The other runner still has the ball on the floor. Take over again after the old shot would have landed.
    play.restore(before, 0.2);
    play.follow(3, feet("me", 0));
    play.step(0, feet("me", 0));
    expect(play.status().score).toBe(0);
    expect(play.pickUp("me", "ball")).toBe(true);
  });
  const drill: WalkGame = {
    ...game, roles: [...game.roles, { id: "partner", name: "Partner", start: "x4000" }],
    items: [{ part: "ball", name: "Ball", at: "x0", toss: { ...toss, handling: {
      passSpeedMmPerSec: 8500, pushMmPerSec: 5000, reachMm: 680, replySeconds: 0.4,
    } } }],
    rules: [
      { id: "loss", when: [{ kind: "turnover", part: "ball" }], do: [{ kind: "count", counter: "score", by: -1 }] },
      { id: "handle", when: [{ kind: "dribble", part: "ball" }], do: [{ kind: "count", counter: "score", by: 1 }] },
    ],
  };
  function begin(pitch: number, heading = 0, people = ["me"]) {
    const play = playOf(drill, { people });
    play.step(0, feet("me", 0));
    expect(play.pickUp("me", "ball")).toBe(true);
    expect(play.toss("me", "ball", heading, pitch)).toBe(true);
    return play;
  }
  it("requires staying with the bounce to regain control", () => {
    const play = begin(-35);
    play.step(0.2, feet("me", 0));
    expect(play.carriedBy("me")).toBeNull();
    play.step(0.4, feet("me", 600));
    expect(play.carriedBy("me")?.partId).toBe("ball");
    expect(play.status().score).toBe(1);
    const lost = begin(-35);
    lost.step(3.1, feet("me", 2400));
    expect(lost.status().score).toBe(-1);
    expect(lost.carriedBy("me")).toBeNull();
  });
  it("lets a partner catch and return, and a wide pass turn over", () => {
    const play = begin(0);
    play.step(0.55, feet("me", 0));
    expect(play.carriedBy("partner")?.partId).toBe("ball");
    play.step(0.5, feet("me", 0));
    expect(play.carriedBy("partner")).toBeNull();
    play.step(0.55, feet("me", 0));
    expect(play.carriedBy("me")?.partId).toBe("ball");
    const lost = begin(0, 20);
    lost.step(3.2, feet("me", 0));
    expect(lost.status().score).toBe(-1);
  });
  it.each([1, 8, 96])("returns the partner's pass within the same elapsed time in %i frames", (frames) => {
    const play = begin(0);
    for (let i = 0; i < frames; i++) play.step(1.6 / frames, feet("me", 0));
    expect(play.carriedBy("me")?.partId).toBe("ball");
    expect(play.carriedBy("partner")).toBeNull();
    expect(play.status().score).toBe(0);
  });
  it.each([15, 60, 120])("returns a pass to a player who backs up before release at %i Hz", (hz) => {
    const play = begin(0);
    // At 8.5 m/s the level-ground range is 7.36 m. A 6.9 m pass needs
    // more elevation than the gesture band used to select a chest pass.
    for (let frame = 1; frame <= 2 * hz; frame++) {
      play.step(1 / hz, feet("me", -Math.min(2900, 4000 * frame / hz)));
    }
    expect(play.carriedBy("me")?.partId).toBe("ball");
    expect(play.status().score).toBe(0);
  });
  it("lets a return fall short beyond range and miss a player who changes lanes", () => {
    for (const [x, y] of [[-6500, 0], [-2900, 2200]] as const) {
      const play = begin(0);
      play.step(0.9, feet("me", x));
      play.step(3.2, feet("me", x, y));
      expect(play.carriedBy("me")).toBeNull();
      expect(play.status().score).toBe(-1);
    }
  });
  it("keeps the runner's promised return through a handoff and a heartbeat", () => {
    const old = begin(0);
    old.step(0.55, feet("me", 0));
    const state = old.save();
    expect(state["reply:ball"]).toEqual(["partner", "me", expect.any(Number)]);
    const encoded = JSON.stringify(state);
    expect(encoded.length).toBeLessThan(walkStateSize(drill).bytes);
    const read = readWalkState(JSON.parse(encoded));
    if (!read) throw new Error("Could not read the return pass");
    const next = playOf(drill, { people: ["me"] });
    next.restore(read, 0.55);
    next.apply({ set: {}, gone: [] }, 0.55);
    next.step(1.05, feet("me", 0));
    expect(next.carriedBy("me")?.partId).toBe("ball");
    expect(next.save()["reply:ball"]).toBeUndefined();
  });
  it("does not invent a return for a legacy state or replay a superseded pass", () => {
    const play = begin(0);
    play.step(0.55, feet("me", 0));
    const legacy = { ...play.save() };
    delete legacy["reply:ball"];
    expect(readWalkState(legacy)).toEqual(legacy);
    play.restore(legacy, 0.55);
    play.step(1.05, feet("me", 0));
    expect(play.carriedBy("partner")?.partId).toBe("ball");
    expect(play.status().score).toBe(0);
  });
  it("rejects out-of-range handling and malformed return instructions", () => {
    const item = drill.items?.[0];
    const handling = item?.toss?.handling;
    if (!item || !handling) throw new Error("Expected the drill to have handling");
    const point = { seconds: 0, aheadMm: 220, belowMm: 110, sideMm: 90 };
    for (const bad of [{ replySeconds: 4.1 }, { reachMm: 1101 }, { follow: [point, point] }]) {
      const invalid = { ...item, toss: { ...item.toss, handling: { ...handling, ...bad } } };
      expect(walkGameSchema.safeParse({ ...drill, items: [invalid] }).success).toBe(false);
    }
    expect(readWalkState({ "reply:ball": ["partner", "me", -1] })).toBeNull();
    expect(readWalkState({ "reply:ball": ["partner", "me", Infinity] })).toBeNull();
  });
  it("leaves possession with a human receiver", () => {
    const play = begin(0, 0, ["me", "partner"]);
    play.step(2, feet("partner", 4000));
    expect(play.carriedBy("partner")?.partId).toBe("ball");
  });
  it("rejects unknown targets, impossible openings and unbounded speeds", () => {
    for (const bad of [{ target: "missing" }, { radiusMm: 230 }, { speedMmPerSec: Infinity }]) {
      expect(walkGameSchema.safeParse({ ...game, items: [{ part: "ball", name: "Ball", toss: { ...toss, ...bad } }] }).success).toBe(false);
    }
  });
});
