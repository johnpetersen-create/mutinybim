/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  bindWalkGame, simulateWalkGame, WALK_WORD_POINT, WalkGamePlay, walkGameProblems, walkGameSchema, walkGameStartles, walkIsFor, WalkChaser, readWalkState, WalkRound, WalkStateSent,
  type BimElement, type RunPoint, type UseEvent, type WalkGame, type WalkGameEffect, type WalkRole, type WalkRule, type WalkWordRow,
} from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";

/** Two rooms 10 m wide with a wall between them at x = 5 m, from y = -5 to 5 m, with a door in the middle. A column stands at (2, 2) m. */
const rooms = {
  L1: { kind: "level", id: "L1", name: "Ground", elevationMm: 0 },
  L2: { kind: "level", id: "L2", name: "Upstairs", elevationMm: 4000 },
  wall: { kind: "wall", id: "wall", wallType: "Partition", levelId: "L1", start: { x: 5000, y: -5000 }, end: { x: 5000, y: 5000 }, thickness: 150, height: 3000 },
  door: { kind: "opening", id: "door", hostId: "wall", openingType: "door", offset: 5000, width: 1000, height: 2100, sill: 0 },
} as unknown as Record<string, BimElement>;

const chaser: WalkRole = { id: "it", name: "It", start: "den", npc: true, speedMmPerSec: 1000, chases: { speedMmPerSec: 2000, lookSeconds: 2 } };
const game = (more: Partial<WalkGame> = {}, it: Partial<WalkRole> = {}): WalkGame => {
  const { bindings, ...rest } = more;
  return walkGameSchema.parse({
    version: 1, title: "Round", roles: [{ id: "me", name: "Me", start: "start" }, { ...chaser, ...it }], ...rest,
    bindings: { levels: { floor: "L1" }, ...bindings, places: { start: { level: "floor", x: 0, y: 0 }, den: { level: "floor", x: 4000, y: 0, turnDeg: 180 }, far: { level: "floor", x: 4000, y: 4000 }, ...bindings?.places } },
  });
};
const caught: WalkRule = { id: "caught", when: [{ kind: "near", other: "it", withinMm: 1000, sees: true }], do: [{ kind: "count", counter: "score", by: 1 }, { kind: "move", place: "start" }] };
const on = (x: number, y = 0, more: object = {}) => new Map([["me", { x, y, z: 0, ...more }]]);
const playing = (g: WalkGame) => new WalkGamePlay(g, bindWalkGame(g, rooms), { people: ["me"] });
const swung = (value: number): UseEvent => ({ element: "door", use: "door", value, state: value ? "Open" : "Closed", cause: "used" });
const at = (play: WalkGamePlay): RunPoint => {
  const npc = play.npc("it");
  if (!npc) throw new Error("it is nowhere");
  return npc.at;
};
const run = (play: WalkGamePlay, seconds: number, feet: ReturnType<typeof on>, frame = 0.1): WalkGameEffect[] => {
  const out: WalkGameEffect[] = [];
  for (let t = 0; t < seconds - 1e-9; t += frame) out.push(...play.step(frame, feet));
  return out;
};

describe("who comes near whom", () => {
  const near = (when: object, more: Partial<WalkGame> = {}) => playing(game({ rules: [{ id: "near", when: [{ kind: "near", other: "it", ...when }], do: [{ kind: "say", text: "Near" }] }], ...more }, { chases: undefined }));

  it("tells once, and again only after they part", () => {
    const play = near({ withinMm: 1000 });
    const said = [2000, 3200, 3100, 2900, 2750, 3200, 2000, 3200].map((x) => play.step(0.1, on(x)).length);
    // 2.75 m is 1.25 m off: still not parted, so 3.2 m is no second meeting.
    expect(said).toEqual([0, 1, 0, 0, 0, 0, 0, 1]);
  });

  it("only when they are seen, if the rule asks: not from behind, not through a wall, not on another floor", () => {
    expect(near({ withinMm: 3000, sees: true }).step(0.1, on(1500))).toHaveLength(1);
    // Straight behind it, and farther than anyone is noticed from any side.
    const behind = { bindings: { places: { den: { level: "floor", x: 4000, y: 0, turnDeg: 0 } } } } as Partial<WalkGame>;
    expect(near({ withinMm: 3000, sees: true }, behind).step(0.1, on(1500))).toEqual([]);
    expect(near({ withinMm: 3000 }, behind).step(0.1, on(1500))).toHaveLength(1);
    expect(near({ withinMm: 3000, sees: true }, behind).step(0.1, on(6000, 1500))).toEqual([]);
    expect(near({ withinMm: 5000, sees: true }).step(0.1, new Map([["me", { x: 3500, y: 0, z: 4000 }]]))).toEqual([]);
  });

  it("means the people playing when it names nobody, so two chasers don't catch each other", () => {
    const g = game({ roles: [{ id: "me", name: "Me", start: "start" }, { ...chaser, chases: undefined }, { id: "too", name: "Too", start: "den", npc: true }], rules: [caught, { id: "guide", when: [{ kind: "near", other: "it", role: "too", withinMm: 1000, sees: true }], do: [{ kind: "say", text: "Boo yourself" }] }] });
    const play = playing(g);
    expect(play.step(0.1, on(0))).toEqual([{ type: "say", text: "Boo yourself", seconds: 4 }]);
    expect(play.status().score).toBe(0);
  });

  it("can be asked at any time", () => {
    const g = game({ rules: [{ id: "tick", when: [{ kind: "timer", seconds: 1, every: true }], if: [{ kind: "near", other: "it", role: "me", withinMm: 1500, not: true }], do: [{ kind: "count", counter: "score", by: 1 }] }] }, { chases: undefined });
    const play = playing(g);
    run(play, 2.05, on(0));
    run(play, 2, on(3000));
    expect(play.status().score).toBe(2);
  });
});

describe("a chaser", () => {
  it("goes for whoever it sees, catches them, and the rule sends them back", () => {
    const play = playing(game({ rules: [caught] }));
    const out = run(play, 3, on(0));
    expect(out.filter((e) => e.type === "move")).toMatchObject([{ role: "me", at: { x: 0, y: 0 } }]);
    expect(play.status().score).toBe(1);
  });

  it("runs the same chase on a slow screen as on a fast one", () => {
    const where = [0.02, 0.1, 1.2].map((frame) => { const play = playing(game()); play.step(0, on(0)); run(play, 1.2, on(0), frame); return at(play).x; });
    for (const x of where) expect(x).toBeCloseTo(4000 - 2400, 0);
  });

  it("doesn't see through the wall or a shut door, and does through one that stands open", () => {
    const there = { bindings: { places: { den: { level: "floor", x: 4000, y: 0, turnDeg: 0 } } } } as Partial<WalkGame>;
    const play = playing(game(there));
    run(play, 1, on(8000));
    expect(at(play).x).toBe(4000);
    play.heard(swung(1));
    run(play, 1, on(8000));
    expect(at(play).x).toBeGreaterThan(5500);
    // A door beside the line is no help.
    const aside = playing(game(there));
    aside.heard(swung(1));
    run(aside, 1, on(8000, 4000));
    expect(at(aside).x).toBe(4000);
    // Shut again before it gets there.
    const shut = playing(game(there));
    shut.heard(swung(1));
    shut.heard(swung(0));
    run(shut, 1, on(8000));
    expect(at(shut).x).toBe(4000);
    // This time it has already spotted the player and started through the doorway.
    shut.heard(swung(1));
    run(shut, 0.1, on(8000));
    expect(at(shut).x).toBeGreaterThan(4000);
    shut.heard(swung(0));
    run(shut, 0.7, on(8000));
    expect(at(shut).x).toBeLessThan(5000);
    shut.heard(swung(1));
    run(shut, 1, on(8000));
    expect(at(shut).x).toBeGreaterThan(5000);
  });

  it("goes to where it last saw them, looks about, then goes back to its round", () => {
    const g = game({}, { does: [{ kind: "patrol", places: ["den", "far"] }], start: "den", chases: { speedMmPerSec: 2000, lookSeconds: 2 } });
    const play = playing(g);
    run(play, 0.5, on(1000));
    // Gone behind the wall: out of sight at once.
    const hidden = on(8000, 4500);
    run(play, 2, hidden);
    expect(at(play).x).toBeCloseTo(1000, -1);
    const faced = play.npc("it")?.heading;
    run(play, 1, hidden);
    expect(at(play).x).toBeCloseTo(1000, -1);
    expect(play.npc("it")?.heading).not.toEqual(faced);
    run(play, 20, hidden);
    expect(at(play).x).toBeCloseTo(4000, 0);
  });

  it("can't find someone in a hiding place while what hides them holds", () => {
    const hides = [{ place: "nook", if: [{ kind: "counter" as const, counter: "shut", atLeast: 1 }] }];
    const g = (start: number) => game({ hides, counters: [{ id: "shut", start }], bindings: { places: { nook: { level: "floor", x: 0, y: 0, radiusMm: 500 } } } });
    const hidden = playing(g(1));
    run(hidden, 1, on(0));
    expect(at(hidden).x).toBe(4000);
    const open = playing(g(0));
    run(open, 1, on(0));
    expect(at(open).x).toBeLessThan(2500);
  });

  it("goes round a place it avoids by the aisles, and leaves whoever is on it alone", () => {
    const stage = { stage: { level: "floor", x: 2000, y: 0, sizeMm: { x: 1000, y: 4000 } } };
    const aisles = [{ level: "floor", points: [{ x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }, { x: 0, y: 0 }] }];
    const avoiding = (more: object) => playing(game({ bindings: { places: stage, ...more } }, { chases: { avoids: ["stage"], lookSeconds: 1 } }));
    const round = avoiding({ aisles });
    let most = 0;
    for (let t = 0; t < 100; t++) { round.step(0.1, on(0)); most = Math.max(most, at(round).y); }
    expect(most).toBeCloseTo(3000, 0);
    expect(Math.hypot(at(round).x, at(round).y)).toBeLessThan(601);
    const on2 = avoiding({ aisles });
    run(on2, 2, on(2000));
    expect(at(on2)).toMatchObject({ x: 4000, y: 0 });
    // With no way round it stays, and doesn't stand there for ever once they are gone.
    const none = avoiding({});
    run(none, 1, on(0));
    expect(at(none)).toMatchObject({ x: 4000, y: 0 });
    expect(none.npc("it")?.walking).toBe(true);
    run(none, 2, on(8000));
    expect(none.npc("it")?.walking).toBe(false);
  });

  it("only goes after who the game says", () => {
    const play = playing(game({}, { chases: { roles: ["me"], if: [{ kind: "counter", counter: "score", atLeast: 5 }] } }));
    run(play, 1, on(0));
    expect(at(play).x).toBe(4000);
  });

  it("catches someone once in a slow frame that ends with them back at the start", () => {
    const g = game({ rules: [caught] });
    const play = playing(g);
    play.step(0.1, on(1500));
    let moves = 0;
    for (let i = 0; i < 20 && moves === 0; i++) moves = play.step(0.5, on(1500)).filter((e) => e.type === "move").length;
    expect([moves, play.status().score]).toEqual([1, 1]);
  });

  it("stays itself when a person plays the role", () => {
    const g = game({}, { npc: undefined });
    const play = new WalkGamePlay(g, bindWalkGame(g, rooms), { people: ["me", "it"] });
    play.step(1, new Map([["me", { x: 0, y: 0, z: 0 }], ["it", { x: 4000, y: 0, z: 0 }]]));
    expect(play.npc("it")).toBeNull();
  });
});

describe("a surprise", () => {
  const jump: WalkRule[] = [
    { id: "jump", when: [{ kind: "timer", seconds: 1 }], if: [{ kind: "gentle", not: true }], do: [{ kind: "move", role: "it", before: "me", aheadMm: 1500 }, { kind: "look", atmosphere: { lightingPreset: "night" } }] },
    { id: "gone", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "away", role: "it" }, { kind: "look", atmosphere: { emitterDimmer: 0.2 } }] },
  ];
  const g = game({ rules: jump }, { away: true, chases: undefined });

  it("is nowhere, then right in front of them and facing them, then gone", () => {
    const play = playing(g);
    expect(play.npc("it")).toBeNull();
    const feet = on(0, 0, { facing: { x: 0, y: 1 } });
    expect(run(play, 1.05, feet)).toEqual([
      { type: "move", role: "it", at: { x: 0, y: 1500, z: 0 }, turnDeg: -90, gentle: false },
      { type: "look", atmosphere: { lightingPreset: "night" }, gentle: false },
    ]);
    expect(play.npc("it")).toMatchObject({ at: { x: 0, y: 1500 } });
    expect(run(play, 1, feet)).toEqual([
      { type: "away", role: "it", gentle: false }, { type: "look", atmosphere: { lightingPreset: "night", emitterDimmer: 0.2 }, gentle: false }, { type: "look", atmosphere: { emitterDimmer: 0.2 }, gentle: true },
    ]);
    expect(play.npc("it")).toBeNull();
  });

  it("comes nearer rather than through a wall, and not at all with no room", () => {
    const close = run(playing(g), 1.05, on(3800, 1000, { facing: { x: 1, y: 0 } }));
    expect(close).toMatchObject([{ type: "move", at: { x: 4925 } }, { type: "look" }]);
    expect(run(playing(g), 1.05, on(4600, 1000, { facing: { x: 1, y: 0 } }))).toMatchObject([{ type: "look" }]);
  });

  it("leaves out what a gentle game doesn't want", () => {
    const play = playing(g);
    const shown = run(play, 1.05, on(0));
    // Everyone plays the same round. Each screen leaves out what isn't for its own person.
    expect(shown.filter((e) => walkIsFor(e, false)).map((e) => e.type)).toEqual(["move", "look"]);
    expect(shown.filter((e) => walkIsFor(e, true))).toEqual([]);
    expect(play.npc("it")).toMatchObject({ gentle: false });
    expect([play.lighting(false), play.lighting(true)]).toEqual([{ lightingPreset: "night" }, {}]);
    expect(simulateWalkGame(g, rooms, { maxSeconds: 3, gentle: true }).log.map((e) => e.type)).toEqual(["look"]);
    expect(walkGameStartles(g)).toBe(true);
    expect(walkGameStartles(game())).toBe(false);
  });
});

it("says in words what can't work", () => {
  const wrong = { ...game(), roles: [{ id: "me", name: "Me", start: "start", away: true, chases: { roles: ["me", "who"] } }], hides: [{ place: "nook" }], rules: [{ id: "r", when: [{ kind: "near", other: "nobody" }], do: [{ kind: "move" }, { kind: "away", role: "me" }] }] } as WalkGame;
  expect(walkGameProblems(wrong).map((p) => p.message)).toEqual(expect.arrayContaining([
    expect.stringContaining("can't chase itself"), expect.stringContaining('"who"'), expect.stringContaining("start away"),
    expect.stringContaining('"nook"'), expect.stringContaining('"nobody"'), "say place or before", expect.stringContaining("can't be taken away"),
  ]));
});

it("lets an add-on's own words ask who sees whom, and use the new ones", () => {
  const rows: WalkWordRow[] = [
    { id: "zz.watched", label: "Being watched", use: "if", holds: (word, now) => now.sees(String(word.by), "me") === true && (now.apart(String(word.by), "me") ?? 0) > 2000 },
    { id: "zz.vanish", label: "Vanish", use: "do", does: (word) => [{ kind: "sound", sound: "whoosh" }, { kind: "away", role: String(word.role) }] },
  ];
  const g = game({ rules: [{ id: "shy", when: [{ kind: "timer", seconds: 1 }], if: [{ kind: "zz.watched", by: "it" }], do: [{ kind: "zz.vanish", role: "it" }] }] }, { chases: undefined });
  const play = () => run(playing(g), 1.5, on(0)).map((e) => e.type);
  const pack = definePack({ id: "zz", name: "Games", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(WALK_WORD_POINT, rows)]);
  expect(withPackSet(PackSet.create([pack]), play)).toEqual(["sound", "away"]);
  expect(play()).toEqual([]);
});

it("walks a round that starts where they stand on an aisle", () => {
  const g = game({ bindings: { aisles: [{ level: "floor", points: [{ x: 4000, y: 0 }, { x: 4000, y: 4000 }] }] } }, { chases: undefined, does: [{ kind: "patrol", places: ["far"] }] });
  const play = playing(g);
  run(play, 2, on(0));
  expect(at(play).y).toBeCloseTo(2000, 3);
});

it("hands its mind over as plain data, mid-chase", () => {
  const clear = () => true;
  const go = (mind: WalkChaser, from: RunPoint, seen: readonly { id: string; at: RunPoint }[]) => {
    let at = from;
    for (let i = 0; i < 40; i++) {
      const step = mind.next(at, i < 5 ? seen : [], clear, i / 2);
      if (step && "to" in step) at = step.to;
    }
    return at;
  };
  const home = { x: 0, y: 0, z: 0 };
  const first = new WalkChaser(0, 2);
  first.next(home, [{ id: "me", at: { x: 5000, y: 0, z: 0 } }], clear, 0);
  const second = new WalkChaser(0, 2);
  second.resume(JSON.parse(JSON.stringify(first.state())));
  expect(second.chasing()).toBe("me");
  expect(second.state()).toEqual(first.state());
  // Both finish the chase, look about and go home the same way, and neither changes the other.
  expect(go(second, { x: 1000, y: 0, z: 0 }, [])).toEqual(home);
  expect(first.chasing()).toBe("me");
});

describe("a chase several screens share", () => {
  const news = (state: object) => readWalkState(JSON.parse(JSON.stringify(state)));
  const feet = new Map([["me", { x: 1500, y: 0, z: 0 }]]);

  /** Pages in one walk, each with its own copy of the game. What one says, the others hear a frame later. */
  const walk = (g: WalkGame, ...names: readonly string[]) => {
    const post: (() => void)[] = [];
    const messages: string[] = [];
    const inWalk = new Set(names);
    let now = 0;
    let ids = 0;
    const pages = names.map((name) => new WalkRound(g, {
      fresh: () => new WalkGamePlay(g, bindWalkGame(g, rooms)), reset: () => {},
      send: (said, runs) => {
        if (runs) messages.push(said);
        post.push(() => pages.forEach((other, i) => names[i] !== name && inWalk.has(name) && inWalk.has(names[i] ?? "") && other.hear(name, said, runs, now)));
      },
    }, name, () => `r${++ids}`));
    /** `feet`: where each page's person stands, as everyone sees it. */
    const pass = (seconds: number, feet: ReadonlyMap<string, RunPoint>) => {
      const heard: Record<string, WalkGameEffect[]> = Object.fromEntries(names.map((name) => [name, []]));
      for (let t = 0; t < seconds - 1e-9; t += 0.05) {
        now += 50;
        for (const deliver of post.splice(0)) deliver();
        pages.forEach((page, i) => {
          const name = names[i] ?? "";
          if (inWalk.has(name)) heard[name]?.push(...page.step(0.05, new Map([...feet].map(([who, at]) => [who === name ? "" : who, at])), now));
        });
      }
      return heard;
    };
    /** The browser is closed: nothing more from them, and the others are told. */
    const leave = (name: string) => {
      inWalk.delete(name);
      pages.forEach((page, i) => inWalk.has(names[i] ?? "") && page.gone(name, now));
    };
    return { pages: pages as [WalkRound, WalkRound, ...WalkRound[]], messages, pass, leave, clock: () => now, begin: (i: number) => pages[i]?.begin("me", now) };
  };
  const its = (page: WalkRound) => {
    const play = page.now();
    if (!play) throw new Error("no round here");
    return { at: at(play), chase: play.save()["chase:it"], home: play.save()["trail:it"] };
  };
  /** Several visitors. Whoever is caught is left alone for 3 seconds, and the hall goes dark. */
  const hall = () => game({
    roles: [{ id: "me", name: "Me", start: "start", many: 3 }, { ...chaser, chases: { speedMmPerSec: 1000, if: [{ kind: "counter", counter: "rest", atMost: 0 }] } }],
    counters: [{ id: "rest", each: true }],
    rules: [
      { id: "dark", when: [{ kind: "begin" }], do: [{ kind: "look", atmosphere: { darkness: 0.8 } }] },
      { ...caught, if: [{ kind: "counter", counter: "rest", atMost: 0 }], do: [{ kind: "count", counter: "rest", to: 1 }, ...caught.do] },
      { id: "rested", when: [{ kind: "counter", counter: "rest", atLeast: 1 }], afterSeconds: 3, do: [{ kind: "count", counter: "rest", to: 0 }] },
    ],
  });
  const apart = (p: RunPoint, q: RunPoint) => Math.hypot(p.x - q.x, p.y - q.y);

  it("goes on when someone else takes the round over: who is chased, the way back, who met whom, who is away and the light", () => {
    const g = game({
      roles: [{ id: "me", name: "Me", start: "start" }, { id: "it", name: "It", start: "den", npc: true, chases: { nearMm: 300 } }, { id: "shade", name: "Shade", start: "far", npc: true, away: true }],
      rules: [
        { id: "near", when: [{ kind: "near", other: "it", withinMm: 2000 }], do: [{ kind: "count", counter: "score", by: 1 }] },
        { id: "boo", when: [{ kind: "timer", seconds: 0.5 }], if: [{ kind: "gentle", not: true }], do: [{ kind: "move", role: "shade", place: "far" }, { kind: "look", atmosphere: { darkness: 0.8 } }] },
      ],
    });
    const first = playing(g);
    run(first, 2, feet);
    const state = first.save();
    expect(Object.keys(state).map((key) => key.split(":")[0])).toEqual(expect.arrayContaining(["chase", "trail", "met", "away", "only", "look"]));
    const read = news(state);
    if (!read) throw new Error("the state didn't read");
    const second = playing(g);
    second.restore(read, first.secondsPlayed());
    expect(second.save()).toEqual(state);
    expect(second.npc("shade")).toMatchObject({ gentle: false });
    expect([second.lighting(false), second.lighting(true)]).toEqual([{ darkness: 0.8 }, {}]);
    // They walk off. Both look for them, then go home the same way, and the meeting that was on isn't a second one.
    const gone = new Map([["me", { x: 1500, y: 0, z: 9000 }]]);
    for (const play of [first, second]) run(play, 1, feet);
    expect(second.status().score).toBe(1);
    for (const play of [first, second]) run(play, 12, gone);
    expect(Math.hypot(at(first).x - at(second).x, at(first).y - at(second).y)).toBeLessThan(1);
    expect(at(second).x).toBeCloseTo(4000, -1);
  });

  it("says nothing more while someone it sees stands still", () => {
    const g = game({}, { chases: { nearMm: 300, speedMmPerSec: 1000 } });
    const play = playing(g);
    run(play, 6, feet);
    const sent = new WalkStateSent();
    sent.changes(play.save());
    run(play, 3, feet);
    expect(Object.keys(sent.changes(play.save()).set).filter((key) => /^(chase|trail|npc)/.test(key))).toEqual([]);
  });

  it("tells another screen whom words and sounds are for, wherever they are said", () => {
    const g = game({
      roles: [{ id: "me", name: "Me", start: "start", many: 2 }],
      rules: [
        { id: "soft", when: [{ kind: "timer", seconds: 1 }], if: [{ kind: "gentle" }], do: [{ kind: "say", text: "Hello" }, { kind: "sound", sound: "chime", place: "far" }] },
        { id: "loud", when: [{ kind: "timer", seconds: 1 }], if: [{ kind: "gentle", not: true }], do: [{ kind: "say", text: "Boo", place: "far" }, { kind: "sound", sound: "whoosh" }] },
        { id: "all", when: [{ kind: "timer", seconds: 1 }], do: [{ kind: "sound", sound: "bell", place: "far" }] },
      ],
    });
    const { pages, pass } = walk(g, "a", "b");
    const [a, b] = pages;
    a.begin("me", 0);
    const heard = pass(3, new Map());
    const said = (effects: readonly WalkGameEffect[] = []) => effects.filter((e) => e.type === "say" || e.type === "sound");
    const far = { x: 4000, y: 4000, z: 0 };
    expect(b.running()).toBe(false);
    expect(said(heard.b)).toEqual([
      { type: "say", text: "Hello", seconds: 4, gentle: true }, { type: "sound", sound: "chime", at: far, gentle: true },
      { type: "say", text: "Boo", seconds: 4, at: far, gentle: false }, { type: "sound", sound: "whoosh", gentle: false },
      { type: "sound", sound: "bell", at: far },
    ]);
    expect(said(heard.b)).toEqual(said(heard.a));
  });

  it("keeps private skies off the wire when someone joins and when the light changes", () => {
    const first = { hdriMode: "custom", hdriUri: "/private-sky-one.hdr", darkness: 0.3 } as const;
    const next = { hdriMode: "custom", hdriUri: "/private-sky-two.hdr", darkness: 0.7 } as const;
    const g = game({
      roles: [{ id: "me", name: "Me", start: "start", many: 2 }],
      rules: [
        { id: "first", when: [{ kind: "begin" }], do: [{ kind: "look", atmosphere: first }] },
        { id: "next", when: [{ kind: "timer", seconds: 3 }], if: [{ kind: "gentle" }], do: [{ kind: "look", atmosphere: next }] },
      ],
    });
    const { pages: [owner, other], messages, pass, begin } = walk(g, "a", "b");
    begin(0);
    pass(0.5, new Map());
    begin(1);
    pass(1, new Map());
    const shared = { hdriMode: "auto", hdriUri: null, darkness: 0.3 };
    for (const gentle of [true, false]) {
      expect(owner.now()?.lighting(gentle)).toEqual(first);
      expect(other.now()?.lighting(gentle)).toEqual(shared);
    }
    expect(messages.join("")).toContain("look:bold");
    expect(messages.join("")).not.toContain("private-sky");
    messages.length = 0;
    pass(3, new Map());
    expect(owner.now()?.lighting(true)).toEqual(next);
    expect(other.now()?.lighting(true)).toEqual({ ...shared, darkness: 0.7 });
    expect(other.now()?.lighting(false)).toEqual(shared);
    expect(messages.join("")).toContain("look:gentle");
    expect(messages.join("")).not.toContain("private-sky");
    // An earlier sender might still include its own file. Built-in skies are shared.
    const preset = { hdriMode: "custom", hdriUri: "preset:noon" };
    expect(news({ "look:bold": first, "look:gentle": preset })).toEqual({ "look:bold": shared, "look:gentle": preset });
  });

  it("shows whoever comes in late the same chaser, in the same place, after the same person, in the same light", () => {
    const { pages: [a, b, late], pass, begin } = walk(hall(), "a", "b", "late");
    const feet = new Map([["a", { x: 0, y: 0, z: 9000 }], ["b", { x: 0, y: 0, z: 0 }], ["late", { x: 0, y: 0, z: 9000 }]]);
    begin(0);
    pass(0.5, feet);
    begin(1);
    pass(1, feet);
    expect(its(a).chase).toBeDefined();
    // Heard nothing until now: they open the walk mid-chase.
    begin(2);
    pass(0.5, feet);
    for (const page of [b, late]) {
      expect(page?.running()).toBe(false);
      if (!page) continue;
      expect(apart(its(page).at, its(a).at)).toBeLessThan(150);
      expect(its(page).chase).toEqual(its(a).chase);
      expect(page.now()?.lighting(false)).toEqual({ darkness: 0.8 });
    }
    expect(JSON.stringify(its(a).chase)).toContain(String(b.seat()));
  });

  it("lets only the page that runs the round decide a catch, and tells everyone once", () => {
    const { pages: [a, b], pass, begin, clock } = walk(hall(), "a", "b");
    const start = { x: 0, y: 0, z: 0 };
    begin(0);
    pass(0.5, new Map([["a", { x: -4000, y: 0, z: 0 }]]));
    begin(1);
    pass(0.2, new Map([["a", { x: -4000, y: 0, z: 0 }], ["b", start]]));
    // On b's own page they stand right in front of it. The one who runs the round sees them far away.
    const mine = its(b).at;
    const alone = b.step(0.05, new Map([["", { x: mine.x - 300, y: mine.y, z: 0 }]]), clock());
    expect(alone.filter((e) => e.type === "move")).toEqual([]);
    expect(b.now()?.status().score).toBe(0);
    // Now it does reach them: one catch, the same on both.
    const heard = pass(3.2, new Map([["a", { x: -4000, y: 0, z: 0 }], ["b", start]]));
    const seat = b.seat();
    for (const name of ["a", "b"]) expect(heard[name]?.filter((e) => e.type === "move")).toEqual([expect.objectContaining({ role: seat })]);
    pass(0.2, new Map());
    expect([a, b].map((page) => page.now()?.status().score)).toEqual([1, 1]);
    // And both know they are left alone for now.
    expect(b.now()?.save()).toEqual(a.now()?.save());
  });

  it("goes on with the chase when whoever ran the round leaves in the middle of it", () => {
    const { pages: [a, b], pass, begin, leave } = walk(hall(), "a", "b");
    const feet = new Map([["a", { x: 0, y: 0, z: 9000 }], ["b", { x: 0, y: 0, z: 0 }]]);
    begin(0);
    pass(0.5, feet);
    begin(1);
    pass(1, feet);
    const before = its(a);
    expect(before.chase).toBeDefined();
    leave("a");
    const heard = pass(1, feet);
    expect(b.running()).toBe(true);
    // From where it was, after the same person, and nearer than before.
    expect(JSON.stringify(its(b).chase)).toContain(String(b.seat()));
    expect(its(b).at.x).toBeLessThan(before.at.x - 300);
    expect(apart(its(b).at, before.at)).toBeLessThan(1500);
    expect(heard.b?.filter((e) => e.type === "move")).toEqual([]);
    expect(pass(4, feet).b?.filter((e) => e.type === "move")).toEqual([expect.objectContaining({ role: b.seat() })]);
    expect(b.now()?.status().score).toBe(1);
  });

  it("chases and meets each of several people in one role", () => {
    const g = game({
      roles: [{ id: "me", name: "Me", start: "start", many: 4 }, { id: "it", name: "It", start: "den", npc: true, chases: {} }],
      rules: [{ id: "near", when: [{ kind: "near", other: "it", withinMm: 1500 }], do: [{ kind: "count", counter: "score", by: 1 }, { kind: "move", place: "far" }] }],
    });
    const play = new WalkGamePlay(g, bindWalkGame(g, rooms), { people: ["me", "me"] });
    const [one, two] = play.players().filter((p) => p.role === "me").map((p) => p.id);
    const stand = new Map([[one ?? "", { x: 3000, y: 0, z: 0 }], [two ?? "", { x: 0, y: 0, z: 0 }]]);
    // Only whoever came near is sent off, and is met once although old news of where they stood goes on for a while.
    const moves = run(play, 0.5, stand).filter((e) => e.type === "move");
    expect(moves).toMatchObject([{ role: one }]);
    expect(play.status().score).toBe(1);
  });
});

it("refuses a rule whose answer to a gentle game would change it for everyone", () => {
  const ask = (act: object) => walkGameProblems({ ...game(), rules: [{ id: "r", when: [{ kind: "begin" }], if: [{ kind: "gentle" }], do: [act] }] } as WalkGame).map((p) => p.message);
  expect(ask({ kind: "count", counter: "score", by: 1 })).toEqual([expect.stringContaining("can only say, sound, look")]);
  expect(ask({ kind: "sound", sound: "chime" })).toEqual([]);
});
