/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  bindWalkGame, exampleFoldingLeaves, isWalkSoundAddress, simulateWalkGame, WALK_WORD_POINT, walkCourseGame, WalkGamePlay, walkGameSchema, walkWordRowProblems,
  type BimElement, type PartTypeDefinition, type WalkGame, type WalkRule, type WalkWordRow,
} from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";

const leaves = exampleFoldingLeaves();
const states = [{ name: "Shut", action: "Open", values: { fold_q: 0 } }, { name: "Open", action: "Shut", values: { fold_q: 1 } }];
const part = (interactions: PartTypeDefinition["interactions"]): PartTypeDefinition => ({ ...leaves, instanceParams: [...leaves.instanceParams, { name: "link", label: "Works with", kind: "text" }], interactions });
/** Doors at 2 m, 4 m, … along a corridor, each a real part whose leaf folds. */
function corridor(types: Record<string, PartTypeDefinition>): Record<string, BimElement> {
  const out: Record<string, unknown> = { L1: { kind: "level", id: "L1", elevationMm: 3000 } };
  Object.entries(types).forEach(([id, definition], i) => {
    out[`${id}-type`] = { kind: "part_type", id: `${id}-type`, definition };
    out[id] = { kind: "part", id, typeId: `${id}-type`, levelId: "L1", position: { x: 2000 * (i + 1), y: 0 }, offsetMm: 0, rotationDeg: 90, values: { link: "gate" } };
  });
  return out as Record<string, BimElement>;
}
const door = part([{ id: "door", name: "Door", trigger: "use", states, seconds: 0 }]);
const game = (more: Partial<WalkGame>): WalkGame => {
  const { bindings, ...rest } = more;
  return walkGameSchema.parse({
    version: 1, title: "Round", roles: [{ id: "me", name: "Me", start: "start" }], ...rest,
    bindings: { levels: { floor: "L1" }, ...bindings, places: { start: { level: "floor", x: 0, y: 0 }, hall: { level: "floor", x: 5000, y: 0, sizeMm: { x: 2000, y: 1000 } }, ...bindings?.places } },
  });
};
const on = (x: number, y = 0) => new Map([["me", { x, y, z: 3000 }]]);
const rule = (id: string, when: WalkRule["when"][number], ...todo: WalkRule["do"]): WalkRule => ({ id, when: [when], do: todo });
const playing = (g: WalkGame, elements: Record<string, BimElement> = corridor({})) => new WalkGamePlay(g, bindWalkGame(g, elements), { people: ["me"] });

describe("the games that could not be made before", () => {
  const vault = game({
    bindings: { parts: { door: "door", key: "key" } },
    items: [{ part: "key", name: "Key" }],
    locks: [{ part: "door", if: [{ kind: "holds", part: "key" }], say: "You need the key" }],
    objectives: [{ id: "in", label: "Open the vault", role: "me", kind: "use", part: "door", interaction: "door", state: "Open" }],
  });
  const model = corridor({ door, key: part([]) });

  it("a door that opens only while you carry the key", () => {
    const play = playing(vault, model);
    play.step(0.1, on(4000));
    expect(play.refusal("me", "door", "door")).toBe("You need the key");
    play.pickUp("me");
    expect(play.refusal("me", "door", "door")).toBeNull();
    play.putDown("me");
    expect(play.refusal("me", "door", "door")).toBe("You need the key");

    const tries = [{ kind: "use", part: "door", interaction: "door", state: "Open" }] as const;
    expect(simulateWalkGame(vault, model, { people: { me: tries }, maxSeconds: 60 }).phase).toBe("playing");
    const done = simulateWalkGame(vault, model, { people: { me: [{ kind: "pick", part: "key" }, ...tries] }, maxSeconds: 60 });
    expect(done.phase).toBe("complete");
    expect(done.log.map((e) => e.type)).toEqual(["pick", "state", "done", "finished"]);
    // Nobody fetches the key for an NPC sent to open it, and the game says why it stands there.
    expect(simulateWalkGame(vault, model, { maxSeconds: 60 }).objectives).toMatchObject([{ state: "open", stuck: "You need the key" }]);
  });

  it("lights out at 60 seconds, at that moment however slow the screen", () => {
    const lights = game({ bindings: { parts: { lights: "lights" } }, rules: [rule("out", { kind: "timer", seconds: 60 }, { kind: "set", part: "lights", interaction: "door", state: "Open" }, { kind: "say", text: "Lights out" }), rule("tick", { kind: "timer", seconds: 25, every: true }, { kind: "count", counter: "score", by: 1 })] });
    const { log, rules } = simulateWalkGame(lights, corridor({ lights: door }), { maxSeconds: 80 });
    expect(log).toMatchObject([{ type: "state", partId: "lights", state: "Open", atSeconds: expect.closeTo(60) }, { type: "say", text: "Lights out" }]);
    expect(rules).toEqual([{ id: "out", fired: 1, stopped: false }, { id: "tick", fired: 3, stopped: false }]);
    const slow = playing(lights);
    slow.step(80, on(0));
    expect(slow.status()).toMatchObject({ score: 3, rules: [{ fired: 1 }, { fired: 3 }] });
  });

  it("an alarm when you enter a room, once each time, and quiet when you leave", () => {
    const play = playing(game({ rules: [rule("in", { kind: "enter", place: "hall" }, { kind: "sound", sound: "alarm", place: "hall" }), rule("out", { kind: "leave", place: "hall", role: "me" }, { kind: "say", text: "Gone" })] }));
    const heard = [0, 3900, 4100, 5900, 6100, 5000].flatMap((x) => play.step(0.1, on(x)));
    expect(heard).toEqual([{ type: "sound", sound: "alarm", at: { x: 5000, y: 0, z: 3000 } }, { type: "say", text: "Gone", seconds: 4 }, { type: "sound", sound: "alarm", at: { x: 5000, y: 0, z: 3000 } }]);
    // Straight through between two frames is in and out; along the wall outside is neither.
    expect(play.step(0.1, on(7000)).map((e) => e.type)).toEqual(["say"]);
    expect([on(7000, 600), on(4500, 600), on(6500, 600)].flatMap((foot) => play.step(0.3, foot))).toEqual([]);
  });

  it("a gate that opens after three switches, whichever comes first", () => {
    const names = ["one", "two", "three"];
    const all = game({
      bindings: { parts: { one: "one", two: "two", three: "three", gate: "gate" } },
      rules: [{ id: "all", when: names.map((p) => ({ kind: "state", part: p, interaction: "door", state: "Open" })), if: names.map((p) => ({ kind: "state", part: p, interaction: "door", state: "Open" })), do: [{ kind: "set", part: "gate", interaction: "door", state: "Open" }, { kind: "end", won: true }] }],
    });
    const switches = corridor({ one: door, two: door, three: door, gate: door });
    const people = (order: string[]) => ({ me: order.map((p) => ({ kind: "use" as const, part: p, interaction: "door", state: "Open" })) });
    expect(simulateWalkGame(all, switches, { people: people(["three", "one"]), maxSeconds: 60 }).phase).toBe("playing");
    const { phase, log } = simulateWalkGame(all, switches, { people: people(["three", "one", "two"]) });
    expect(phase).toBe("complete");
    expect(log.at(-2)).toMatchObject({ type: "state", partId: "gate", state: "Open" });
  });
});

describe("rules", () => {
  it("count, wait, fire a set number of times, and look at `if` when the wait is over", () => {
    const play = playing(game({ counters: [{ id: "laps", label: "Laps" }], rules: [
      rule("lap", { kind: "enter", place: "hall" }, { kind: "count", counter: "laps", by: 1 }),
      { id: "hurry", when: [{ kind: "enter", place: "hall" }], if: [{ kind: "inside", place: "hall", role: "me" }], afterSeconds: 2, times: 1, do: [{ kind: "say", text: "Still here?" }] },
      rule("two", { kind: "counter", counter: "laps", atLeast: 2 }, { kind: "end", won: false }),
    ] }));
    play.step(1, on(5000));
    play.step(0.5, on(0));
    expect(play.step(2, on(0))).toEqual([]);
    expect(play.status()).toMatchObject({ phase: "playing", counters: [{ id: "laps", label: "Laps", value: 1 }] });
    expect(play.step(0.1, on(5000))).toEqual([{ type: "finished", phase: "lost" }]);
  });

  it("move a person, who is then in the place they were put", () => {
    const play = playing(game({ bindings: { places: { cell: { level: "floor", x: 50_000, y: 0, turnDeg: 180 } } }, rules: [
      rule("caught", { kind: "enter", place: "hall" }, { kind: "move", place: "cell" }), rule("jailed", { kind: "enter", place: "cell" }, { kind: "say", text: "Caught" })] }));
    expect(play.step(0.1, on(5000))).toEqual([{ type: "move", role: "me", at: { x: 50_000, y: 0, z: 3000 }, turnDeg: 180 }, { type: "say", text: "Caught", seconds: 4 }]);
    expect(play.step(0.1, on(50_000))).toEqual([]);
  });

  it("that set each other off forever are stopped, named, and don't take the rest with them", () => {
    const play = playing(game({ counters: [{ id: "a" }, { id: "b" }], rules: [
      rule("ping", { kind: "counter", counter: "a", atLeast: 1 }, { kind: "count", counter: "a", to: 0 }, { kind: "count", counter: "b", to: 1 }),
      rule("pong", { kind: "counter", counter: "b", atLeast: 1 }, { kind: "count", counter: "b", to: 0 }, { kind: "count", counter: "a", to: 1 }),
      rule("start", { kind: "enter", place: "hall" }, { kind: "count", counter: "a", to: 1 }),
      rule("tick", { kind: "timer", seconds: 1, every: true }, { kind: "count", counter: "score", by: 1 }),
    ] }));
    play.step(0.1, on(5000));
    expect(play.status().rules).toMatchObject([{ id: "ping", fired: 16, stopped: true }, { id: "pong", fired: 16, stopped: false }, { id: "start", stopped: false }, { id: "tick", stopped: false }]);
    play.step(3, on(5000));
    expect(play.status().score).toBe(3);
  });

  it("bound what one event can start, however they fan out", () => {
    const all = Array.from({ length: 16 }, (_, i) => `c${i}`);
    const play = playing(game({ counters: all.map((id) => ({ id })), rules: Array.from({ length: 128 }, (_, i) => rule(`r${i}`, { kind: "counter", counter: `c${i % 16}`, atLeast: 1 }, ...[1, 2, 3, 4].flatMap((n) => [{ kind: "count" as const, counter: `c${(i + n) % 16}`, to: 0 }, { kind: "count" as const, counter: `c${(i + n) % 16}`, to: 1 }])) ).slice(0, 127).concat(rule("go", { kind: "begin" }, { kind: "count", counter: "c0", to: 1 })) }));
    const started = performance.now();
    play.step(0.1, on(0));
    expect(play.status().rules.reduce((n, r) => n + r.fired, 0)).toBeLessThanOrEqual(512);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("never fire on a name with nothing behind it, whichever way a condition is put", () => {
    const play = playing(game({ bindings: { parts: { gone: null }, places: { nowhere: null } }, rules: [
      { id: "not", when: [{ kind: "begin" }], if: [{ kind: "state", part: "gone", interaction: "door", state: "Open", not: true }], do: [{ kind: "say", text: "no" }] },
      { id: "place", when: [{ kind: "begin" }], if: [{ kind: "inside", place: "nowhere", not: true }], do: [{ kind: "say", text: "no" }] },
      rule("act", { kind: "begin" }, { kind: "set", part: "gone", interaction: "door" }, { kind: "say", text: "no", place: "nowhere" }, { kind: "say", text: "yes" }),
    ] }));
    expect(play.step(0.1, on(0))).toEqual([{ type: "say", text: "yes", seconds: 4 }]);
    expect(play.status().missing).toEqual(['part "gone"', 'place "nowhere"']);
  });

  it("move a part by its own signal and hear the part that answered", () => {
    const button = part([{ id: "press", name: "Button", trigger: "use", signal: "link", states, returnAfterSeconds: 0.5 }]);
    const gate = part([{ id: "gate", name: "Gate", trigger: "signal", signal: "link", states }]);
    const g = game({ bindings: { parts: { button: "button", gate: "gate" } }, rules: [
      rule("press", { kind: "begin" }, { kind: "set", part: "button", interaction: "press", state: "Open" }), rule("opened", { kind: "state", part: "gate", interaction: "gate", state: "Open" }, { kind: "end", won: true })] });
    expect(simulateWalkGame(g, corridor({ button, gate }))).toMatchObject({ phase: "complete" });
  });
});

describe("a door that never opens", () => {
  const opens = game({ bindings: { parts: { door: "door" } }, objectives: [{ id: "open", label: "Open it", role: "me", kind: "use", part: "door", interaction: "door", state: "Open" }] });
  it.each([
    ["has no such interaction", part([]), /has no "door"/],
    ["has no such state", part([{ id: "door", name: "Door", trigger: "use", states: [states[0]!, { name: "Ajar", values: { fold_q: 0.5 } }] }]), /no state "Open"/],
    ["would pass its joint's limit", part([{ id: "door", name: "Door", trigger: "use", states: [states[0]!, { name: "Open", values: { fold_q: 9 } }] }]), /can't reach "Open"/],
  ])("is found by simulating it: it %s", (_why, type, message) => {
    expect(simulateWalkGame(opens, corridor({ door }), { maxSeconds: 30 }).phase).toBe("complete");
    const stuck = simulateWalkGame(opens, corridor({ door: type }), { maxSeconds: 30 });
    expect(stuck).toMatchObject({ phase: "playing", objectives: [{ state: "open", stuck: expect.stringMatching(message) }] });
  });
});

describe("an NPC with no objective", () => {
  it("walks its round, says its line each time, and stops for nothing it can't do", () => {
    const g = game({ bindings: { places: { a: { level: "floor", x: 0, y: 0 }, b: { level: "floor", x: 1400, y: 0 } } }, roles: [{ id: "me", name: "Me", start: "start" }, { id: "host", name: "Host", start: "a", npc: true, avatar: "robot", does: [{ kind: "patrol", places: ["b", "a"] }, { kind: "juggle" as "wait", seconds: 1 }, { kind: "say", text: "Welcome" }, { kind: "wait", seconds: 1 }] }] });
    const play = new WalkGamePlay(g, bindWalkGame(g, corridor({})), { people: ["me", "host"] });
    const said = Array.from({ length: 65 }, () => play.step(0.1)).flat();
    expect(said).toEqual([{ type: "say", text: "Welcome", seconds: 4, role: "host" }, { type: "say", text: "Welcome", seconds: 4, role: "host" }]);
    expect(play.npc("host")?.at).toMatchObject({ x: expect.closeTo(700, -1) });
  });

  it("does a list that takes no time once, and follows someone at arm's length", () => {
    const g = game({ roles: [{ id: "me", name: "Me", start: "start" }, { id: "greeter", name: "Greeter", start: "hall", does: [{ kind: "say", text: "Hi" }] }, { id: "dog", name: "Dog", start: "start", does: [{ kind: "follow", role: "me", nearMm: 1000 }] }] });
    const play = playing(g);
    const said = Array.from({ length: 50 }, () => play.step(0.1, on(6000))).flat();
    expect(said).toHaveLength(1);
    expect(play.npc("dog")).toMatchObject({ at: { x: expect.closeTo(5000) } });
  });
});

describe("where a game is", () => {
  it("follows the level and the part it is measured from", () => {
    const g = game({ bindings: { parts: { desk: "desk" }, places: { behind: { part: "desk", x: 1000, y: 0, z: 100, turnDeg: 10 } } } });
    expect(bindWalkGame(g, corridor({ desk: door })).places.get("behind")).toMatchObject({ at: { x: expect.closeTo(2000), y: expect.closeTo(1000), z: 3100 }, turnDeg: 100, faces: true });
  });

  it("costs the places nearby, not the ones far off", () => {
    const far = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`p${i}`, { level: "floor", x: 100_000 + 5000 * i, y: 0 }]));
    const g = game({ bindings: { places: far }, rules: Object.keys(far).map((place) => rule(place, { kind: "enter", place }, { kind: "count", counter: "score", by: 1 })) });
    const bound = bindWalkGame(g, corridor({}));
    const looked = jest.spyOn(bound.places, "get");
    const play = new WalkGamePlay(g, bound, { people: ["me"] });
    looked.mockClear();
    for (let i = 0; i < 100; i++) play.step(1 / 60, on(i));
    expect(looked).not.toHaveBeenCalled();
    play.step(0.1, on(105_000));
    expect(play.status().score).toBe(1);
  });
});

it("says once that someone came in, and once that they left", () => {
  const by = (id: string, kind: "enter" | "leave") => rule(id, { kind, place: "hall" }, { kind: "say", text: kind });
  const play = playing(game({ rules: [by("in", "enter"), by("out", "leave")] }));
  const said = [3000, 4500, 5000, 7000, 7500, 4600, 3900, 3000].map((x) => play.step(0.5, on(x)).flatMap((e) => (e.type === "say" ? [e.text] : [])));
  expect(said).toEqual([[], ["enter"], [], ["leave"], [], ["enter"], ["leave"], []]);
});

describe("an add-on's words", () => {
  const rows: WalkWordRow[] = [
    { id: "zz.any_door", label: "Any door opens", use: "when", happens: (_, e) => e.kind === "state" && e.state === "Open" },
    { id: "zz.late", label: "It is late", use: "if", holds: (word, now) => now.seconds() > Number(word.after) },
    { id: "zz.ovation", label: "Ovation", use: "do", does: () => [{ kind: "sound", sound: "cheer" }, { kind: "say", text: "Bravo" }] },
    { id: "zz.broken", label: "Broken", use: "if", holds: () => { throw new Error("no"); } },
  ];
  const pack = definePack({ id: "zz", name: "Games", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(WALK_WORD_POINT, rows)]);
  const g = game({ bindings: { parts: { door: "door" } }, rules: [
    rule("open", { kind: "timer", seconds: 5 }, { kind: "set", part: "door", interaction: "door" }),
    { id: "cheer", when: [{ kind: "zz.any_door" }], if: [{ kind: "zz.late", after: 3 }], do: [{ kind: "zz.ovation" }] },
    { id: "broken", when: [{ kind: "zz.any_door" }], if: [{ kind: "zz.broken" }], do: [{ kind: "end" }] },
  ] });

  it("work in its games, and wait quietly where it isn't installed", () => {
    const run = () => simulateWalkGame(g, corridor({ door }), { maxSeconds: 8 }).log.map((e) => e.type);
    expect(withPackSet(PackSet.create([pack]), run)).toEqual(["state", "sound", "say"]);
    expect(run()).toEqual(["state"]);
  });

  it("are checked before the add-on loads", () => {
    expect(walkWordRowProblems(rows)).toEqual([]);
    expect(walkWordRowProblems([rows[0]!, rows[0]!, { id: "zz.x", label: "", use: "do" } as unknown as WalkWordRow])).toEqual(["walk word zz.any_door is declared twice", "walk word zz.x has no label", "walk word zz.x: does must be a function"]);
  });
});

it("plays a saved course as places to reach in order, with a guide ahead", () => {
  const course = walkCourseGame({ version: 1, radiusMm: 500, checkpoints: [{ x: 0, y: 0, z: 0, label: "A" }, { x: 3000, y: 0, z: 0, label: "B" }, { x: 6000, y: 0, z: 0, label: "C" }], guide: { name: "Scout", speedMmPerSec: 1000 } });
  expect(walkGameSchema.parse(course)).toEqual(course);
  const play = new WalkGamePlay(course, bindWalkGame(course, {}), { people: ["walker"], jumpMm: Infinity });
  const foot = (x: number) => new Map([["walker", { x, y: 0, z: 0 }]]);
  for (let i = 0; i < 40; i++) play.step(0.1, foot(0));
  expect(play.npc("guide")).toMatchObject({ at: { x: 3000 }, walking: false });
  play.step(0.1, foot(9000));
  play.step(0.1, foot(9000));
  expect(play.status().objectives.map((o) => o.state)).toEqual(["done", "done", "open"]);
});

it("fetches a sound only from a public https address", () => {
  for (const good of ["https://example.com/a.mp3", "https://cdn.example.co.uk/b.ogg?x=1"]) expect(isWalkSoundAddress(good)).toBe(true);
  for (const bad of ["http://example.com/a.mp3", "https://10.0.0.1/a", "https://localhost/a", "https://printer.local/a", "https://me:pw@example.com/a", "https://example.com:8443/a", "https://[::1]/a", "data:audio/mp3;base64,AAAA", "javascript:alert(1)", "bell"]) expect(isWalkSoundAddress(bad)).toBe(false);
});

describe("one thing at a time", () => {
  const step = (id: string, kind: "used" | "state", after: string[] = []) => ({ id, label: id, role: "me", kind: "event" as const, after, when: [kind === "used" ? { kind, part: "door" } : { kind, part: "door", interaction: "door", state: "Open" }] });
  const done = (play: WalkGamePlay) => play.status().objectives.map((o) => o.state);
  const press = { element: "door", use: "door", value: 1, state: "Open", cause: "used" } as const;

  it.each<[string, "used" | "state", "used" | "state"]>([["on the same button", "used", "used"], ["on where it went, then on the press", "state", "used"], ["on the press, then on where it went", "used", "state"]])("one press does one step of two, %s", (_how, first, second) => {
    const play = playing(game({ bindings: { parts: { door: "door" } }, objectives: [step("one", first), step("two", second, ["one"])] }), corridor({ door }));
    play.heard(press, "me");
    expect(done(play)).toEqual(["done", "open"]);
    play.heard(press, "me");
    expect(done(play)).toEqual(["done", "done"]);
  });

  it("a use someone was asked for isn't also the step after it, whoever's hand it is", () => {
    const g = game({ bindings: { parts: { door: "door" } }, objectives: [{ id: "one", label: "one", role: "me", kind: "use", part: "door", interaction: "door" }, step("two", "used", ["one"])] });
    const play = playing(g, corridor({ door }));
    play.heard(press, "me");
    expect(done(play)).toEqual(["done", "open"]);
    const once = simulateWalkGame(g, corridor({ door }), { maxSeconds: 20, people: { me: [{ kind: "use", part: "door", interaction: "door" }] } });
    expect(once.objectives.map((o) => o.state)).toEqual(["done", "open"]);
  });

  it("what a step sets off still counts for the next", () => {
    const play = playing(game({ bindings: { parts: { door: "door" } }, objectives: [{ ...step("one", "used"), points: 5 }, { id: "rich", label: "Rich", role: "me", kind: "event", after: ["one"], when: [{ kind: "counter", counter: "score", atLeast: 5 }] }] }), corridor({ door }));
    play.heard(press, "me");
    expect(done(play)).toEqual(["done", "done"]);
  });
});

it("puts a thing where it was told to though the person stops short of it, and by hand goes by where they stand", () => {
  const g = game({
    bindings: { parts: { key: "key" }, places: { shelf: { level: "floor", x: 5000, y: 0, radiusMm: 300 } } },
    items: [{ part: "key", name: "Key" }],
    objectives: [{ id: "shelve", label: "Shelve it", role: "me", kind: "bring", part: "key", at: "shelf" }],
    counters: [{ id: "shelved" }],
    rules: [rule("there", { kind: "drop", part: "key", place: "shelf" }, { kind: "count", counter: "shelved", by: 1 })],
  });
  const model = corridor({ key: part([]) });
  const told = simulateWalkGame(g, model, { maxSeconds: 60, people: { me: [{ kind: "pick", part: "key" }, { kind: "drop", place: "shelf" }] } });
  expect(told).toMatchObject({ phase: "complete", counters: [{ value: 1 }] });
  expect(told.log.find((e) => e.type === "drop")).toMatchObject({ at: { x: 5000, y: 0 } });

  const hand = playing(g, model);
  hand.step(0.1, on(2000));
  expect(hand.pickUp("me")).toBe(true);
  hand.step(1, on(4400));
  hand.putDown("me");
  expect(hand.status()).toMatchObject({ phase: "playing", counters: [{ value: 0 }] });
  hand.pickUp("me");
  hand.step(1, on(4800));
  hand.putDown("me");
  hand.step(0.1, on(4800));
  expect(hand.status()).toMatchObject({ phase: "complete", counters: [{ value: 1 }] });
});

it("simulates up to the last moment asked for and no further", () => {
  const g = game({ rules: [rule("late", { kind: "timer", seconds: 0.1 }, { kind: "end", won: true })] });
  const until = (maxSeconds: number) => { const { phase, elapsedSeconds } = simulateWalkGame(g, corridor({}), { maxSeconds }); return [phase, Math.round(elapsedSeconds * 1000)]; };
  expect([until(0.05), until(0.099), until(0.1), until(0.25)]).toEqual([["playing", 50], ["playing", 99], ["complete", 100], ["complete", 100]]);
});

it("walks a round that starts where they stand on an aisle", () => {
  const g = game({
    bindings: { places: { near: { level: "floor", x: 0, y: 0 }, far: { level: "floor", x: 0, y: 4000 } }, aisles: [{ level: "floor", points: [{ x: 0, y: 0 }, { x: 0, y: 4000 }] }] },
    roles: [{ id: "me", name: "Me", start: "near" }, { id: "host", name: "Host", start: "near", npc: true, speedMmPerSec: 1000, does: [{ kind: "patrol", places: ["far"] }] }],
  });
  const play = playing(g, corridor({}));
  for (let i = 0; i < 20; i++) play.step(0.1, on(0));
  expect(play.npc("host")?.at.y).toBeCloseTo(2000, 3);
});

it.each([1200, 1000, 5400])("walks a round past a corner of the aisles, starting %d mm along", (x) => {
  // 5600 mm to the corner is 40 steps to the last digit, and rounding leaves a sliver of it over.
  const g = game({
    bindings: {
      places: { near: { level: "floor", x, y: 3000 }, far: { level: "floor", x: 6800, y: 4300 } },
      aisles: [{ level: "floor", points: [{ x: 1000, y: 3000 }, { x: 6800, y: 3000 }] }, { level: "floor", points: [{ x: 6800, y: 1200 }, { x: 6800, y: 4300 }] }],
    },
    roles: [{ id: "me", name: "Me", start: "start" }, { id: "host", name: "Host", start: "near", npc: true, speedMmPerSec: 1400, does: [{ kind: "patrol", places: ["far"] }, { kind: "say", text: "Here" }] }],
  });
  const play = playing(g, corridor({}));
  let at: unknown = null;
  for (let i = 0; i < 100 && !at; i++) if (play.step(0.1, on(0)).some((e) => e.type === "say")) at = play.npc("host")?.at;
  expect(at).toMatchObject({ x: expect.closeTo(6800, 3), y: expect.closeTo(4300, 3) });
});
