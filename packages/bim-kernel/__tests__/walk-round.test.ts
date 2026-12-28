/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { bindWalkGame, readWalkState, WalkGamePlay, walkDistanceMm, walkGameSchema, walkSoundMark, walkSoundsOf, walkStateSize, WalkStateSent, type BimElement, type RunPoint, type WalkGame, type WalkGameState } from "../src";

const part = (id: string, x: number, y: number) => ({ kind: "part", id, typeId: "t", levelId: "floor", position: { x, y }, rotationDeg: 0, values: {} });
const elements = { floor: { kind: "level", id: "floor", name: "Floor", elevationMm: 0 }, pot: part("pot", 4000, 0), key: part("key", 0, 2000) } as unknown as Record<string, BimElement>;
const spot = (x: number, y: number, more = {}) => ({ level: "floor", x, y, ...more });
/** A bit of everything a play has to remember. */
const game: WalkGame = walkGameSchema.parse({
  version: 1, title: "Night shift", scoreEach: true, timeLimitSeconds: 60,
  counters: [{ id: "laps", start: 5 }, { id: "coins", each: true }],
  bindings: {
    levels: { floor: "floor" }, parts: { pot: "pot", key: "key" },
    places: { start: spot(0, 0), stove: spot(9000, 0), pass: spot(9000, 6000), gate: spot(-6000, 0, { radiusMm: 1500 }), a: spot(0, 8000), b: spot(12000, 8000), c: spot(12000, -8000) },
  },
  roles: [
    { id: "player", name: "Player", start: "start", many: 4 },
    { id: "cook", name: "Cook", start: "start", npc: true },
    { id: "guard", name: "Guard", start: "a", npc: true, does: [{ kind: "say", text: "Round we go" }, { kind: "patrol", places: ["b", "c", "a"] }, { kind: "count", counter: "laps", by: 1 }, { kind: "wait", seconds: 3 }] },
    { id: "dog", name: "Dog", start: "c", npc: true, speedMmPerSec: 2500, does: [{ kind: "follow", role: "player" }] },
  ],
  items: [{ part: "pot", name: "Pot" }, { part: "key", name: "Key", team: true }],
  objectives: [
    { id: "cook", label: "Cook", role: "cook", kind: "bring", part: "pot", at: "stove", heightMm: 900, points: 10 },
    { id: "stir", label: "Stir", role: "cook", kind: "stay", at: "stove", seconds: 8, after: ["cook"], points: 5 },
    { id: "plate", label: "Plate", role: "cook", kind: "bring", part: "pot", at: "pass", after: ["stir"], points: 5 },
    { id: "gate", label: "Get out", role: "player", kind: "reach", at: "gate", after: ["plate"], points: 20 },
  ],
  penalties: [{ id: "late", label: "Too slow", points: 3, when: [{ kind: "timer", seconds: 20 }] }],
  rules: [
    { id: "tick", when: [{ kind: "timer", seconds: 5, every: true }], do: [{ kind: "count", counter: "coins", by: 1 }] },
    { id: "wake", when: [{ kind: "enter", place: "gate", role: "player" }], afterSeconds: 4, do: [{ kind: "say", text: "Who is there?" }, { kind: "sound", sound: "alarm" }] },
    { id: "once", when: [{ kind: "enter", place: "gate" }], times: 1, do: [{ kind: "count", counter: "laps", by: 10 }] },
  ],
});
const make = () => new WalkGamePlay(game, bindWalkGame(game, elements), { people: ["player", "player"] });
/** Two people walk about; one passes the gate at 4 s and stands in it from 30 s. */
const feetAt = (t: number) => new Map<string, RunPoint>([
  ["player~1", { x: 3000 * Math.cos(t / 3), y: 3000 * Math.sin(t / 3), z: 0 }],
  ["player~2", { x: t > 4 && t < 6 ? -6000 : t > 30 ? -6000 : -2000, y: 0, z: 0 }],
]);
const STEP = 0.05;
const run = (play: WalkGamePlay, to: number, heard: string[] = []) => {
  while (play.playing() && play.secondsPlayed() < to - 1e-6) {
    for (const effect of play.step(STEP, feetAt(play.secondsPlayed() + STEP))) if (effect.type === "say" || effect.type === "sound" || effect.type === "finished") heard.push(JSON.stringify(effect));
  }
  return heard;
};
const sent = (state: WalkGameState): WalkGameState => {
  const read = readWalkState(JSON.parse(JSON.stringify(state)));
  if (!read) throw new Error("it doesn't read its own state");
  return read;
};
const ending = (play: WalkGamePlay) => {
  const { phase, score, each, counters, objectives, rules, penalties, carrying, elapsedSeconds } = play.status();
  return { phase, score, each, counters, rules, penalties, carrying, done: objectives.map(({ id, state, late }) => ({ id, state, late })), at: Math.round(elapsedSeconds) };
};

describe("going on with someone else's play", () => {
  const whole = make();
  run(whole, 60);

  it.each([0, 1.5, 3, 4.75, 7, 12.3, 19.95, 24, 33])("ends the same when another screen takes over at %s s", (seconds) => {
    const first = make();
    const heard = run(first, seconds);
    const next = make();
    next.restore(sent(first.save()), first.secondsPlayed());
    expect(next.save()).toEqual(first.save());
    run(next, 60, heard);
    expect(ending(next)).toEqual(ending(whole));
    const all = run(make(), 60);
    // Nothing is said twice or left out by the change.
    expect(heard.slice(0, 3)).toEqual(all.slice(0, 3));
    expect(heard).toHaveLength(all.length);
  });

  it("hands over any number of times", () => {
    let play = make();
    for (let t = 1; t < 60 && play.playing(); t += 1.35) {
      run(play, t);
      const next = make();
      next.restore(sent(play.save()), play.secondsPlayed());
      play = next;
    }
    run(play, 60);
    expect(ending(play)).toEqual(ending(whole));
  });

  it("carries on after the building was edited: what is gone is left out, and the rest stays", () => {
    const play = make();
    run(play, 12);
    const { pot: _gone, ...less } = elements;
    const changed: WalkGame = { ...game, rules: (game.rules ?? []).slice(0, 1) };
    const next = new WalkGamePlay(changed, bindWalkGame(changed, less), { people: [] });
    next.restore(sent(play.save()), play.secondsPlayed());
    next.step(STEP, feetAt(12));
    expect(next.players().map((one) => one.id).sort()).toEqual(["cook", "dog", "guard", "player~1", "player~2"]);
    expect(next.status()).toMatchObject({ phase: "playing", each: { "player~2": { coins: 2 } }, counters: [{ id: "laps", value: 15 }, { id: "coins" }] });
  });
});

describe("following a play", () => {
  /** A screen that is told of the other's play about seven times a second. */
  function together(until: number) {
    const [runner, other] = [make(), make()];
    const news = new WalkStateSent();
    other.restore(sent(news.changes(runner.save()).set), 0);
    let bytes = 0;
    let furthest = 0;
    const seen: string[] = [];
    for (let i = 1; runner.playing() && i * STEP < until; i++) {
      const feet = feetAt(i * STEP);
      runner.step(STEP, feet);
      for (const effect of other.follow(STEP, feet)) seen.push(effect.type);
      if (i % 3 === 0 || !runner.playing()) {
        const { set, gone } = news.changes(runner.save());
        if (Object.keys(set).length + gone.length > 0) {
          bytes += JSON.stringify({ set, gone }).length;
          other.apply({ set: sent(set), gone }, runner.secondsPlayed());
        }
      }
      for (const { id, npc } of runner.players()) {
        const [a, b] = [runner.npc(id)?.at, other.npc(id)?.at];
        if (npc && a && b) furthest = Math.max(furthest, walkDistanceMm(a, b));
      }
    }
    for (const effect of other.follow(0)) seen.push(effect.type);
    return { runner, other, bytes, furthest, seen };
  }

  it("shows the same game, with NPCs where they are to within a stride", () => {
    const { runner, other, seen, furthest } = together(60);
    expect(ending(other)).toEqual(ending(runner));
    expect(furthest).toBeLessThan(700);
    expect(seen).toEqual(expect.arrayContaining(["pick", "drop", "done", "penalty", "finished"]));
  });

  it("is told of what changes and not of time passing", () => {
    const { bytes, runner } = together(30);
    expect(bytes / runner.secondsPlayed()).toBeLessThan(900);
    // Nobody but the guard moves here, on one long leg.
    const quiet: WalkGame = { ...game, roles: game.roles.filter((r) => r.id === "guard"), objectives: [], rules: [], penalties: [], items: [] };
    const play = new WalkGamePlay(quiet, bindWalkGame(quiet, elements));
    const news = new WalkStateSent();
    play.step(0.5);
    news.changes(play.save());
    for (let i = 0; i < 40; i++) {
      play.step(0.1);
      const { set } = news.changes(play.save());
      expect(Object.keys(set).filter((key) => !key.startsWith("stats"))).toEqual([]);
    }
  });

  it("does nothing by itself: time runs out only when it is told", () => {
    const other = make();
    other.restore(sent(make().save()), 0);
    for (let i = 0; i < 80; i++) other.follow(1);
    expect(other.status()).toMatchObject({ phase: "playing", score: 0, secondsLeft: 0 });
  });

  it("brings a clock that is a little off round gently, and one that is far off at once", () => {
    const other = make();
    other.restore({}, 10);
    other.apply({ set: {}, gone: [] }, 10.3);
    other.follow(0.5);
    expect(other.secondsPlayed()).toBeCloseTo(10.6, 5);
    for (let i = 0; i < 4; i++) other.follow(0.5);
    expect(other.secondsPlayed()).toBeCloseTo(12.8, 5);
    other.apply({ set: {}, gone: [] }, 20);
    expect(other.secondsPlayed()).toBe(20);
  });
});

describe("what someone else sends", () => {
  it.each([
    ["not an object", 3], ["a counter that is words", { "counter:laps": "many" }], ["a seat with no word on whether it is an NPC", { "seat:cook": ["gate"] }],
    ["an endless time", { "objective:cook": [Infinity, -1, 0, 0] }], ["a rule that fired a negative number of times", { "rule:tick": [-1, 0] }],
  ])("refuses %s", (_what, raw) => {
    expect(readWalkState(raw)).toBeNull();
  });

  it("leaves out an entry from a newer release, and one with a name this game doesn't have", () => {
    const state = sent({ "weather:rain": 1, "counter:laps": 9, "counter:nobody": 2, "item:ghost": "player~1", "seat:nobody": [1], "item:pot": "nobody" });
    expect(Object.keys(state)).not.toContain("weather:rain");
    const play = make();
    play.restore(state, 1);
    expect(play.status()).toMatchObject({ counters: [{ id: "laps", value: 9 }, { id: "coins" }] });
    expect(play.itemAt("pot")).toEqual({ x: 4000, y: 0, z: 0 });
  });

  it("names a sound it knows, and only fingerprints an address", () => {
    const theirs = "https://sounds.example.com/boo.mp3";
    expect([walkSoundMark("alarm"), walkSoundMark(theirs)]).toEqual(["alarm", expect.stringMatching(/^#[0-9a-f]{16}$/)]);
    expect([...walkSoundsOf(game)]).toEqual([]);
    const loud = walkGameSchema.parse({ ...game, rules: [{ id: "boo", when: [{ kind: "timer", seconds: 1 }], do: [{ kind: "sound", sound: theirs }] }] });
    expect(walkSoundsOf(loud).get(walkSoundMark(theirs))).toBe(theirs);
  });
});

describe("how big a round can get", () => {
  it("is known before anyone plays it", () => {
    const play = make();
    let most = 0;
    while (play.playing()) {
      play.step(STEP, feetAt(play.secondsPlayed()));
      most = Math.max(most, JSON.stringify(play.save()).length);
    }
    expect(most).toBeLessThan(walkStateSize(game).bytes);
  });

  it("refuses a game nobody could share, and says what to have less of", () => {
    const team = (many: number) => Array.from({ length: 4 }, (_, i) => ({ id: `team-${i}`, name: "Team", start: "start", many }));
    const counters = Array.from({ length: 32 }, (_, i) => ({ id: `counter-number-${i}`, each: true }));
    const big = { version: 1, title: "Big", counters, bindings: { places: { start: { x: 0, y: 0 } } } };
    expect(walkGameSchema.safeParse({ ...big, roles: team(4) }).success).toBe(true);
    const read = walkGameSchema.safeParse({ ...big, roles: team(32) });
    expect(read.error?.issues.map((i) => i.message).join()).toMatch(/the most is 64 KB in 2048\. Most of it is counters and scores each person has/);
  });
});

it("a full gym: 32 people and 64 NPCs chasing them", () => {
  const many = 32;
  const crowd: WalkGame = walkGameSchema.parse({
    version: 1, title: "Chase", bindings: { places: { start: { x: 0, y: 0 }, far: { x: 30000, y: 30000 } } },
    roles: [{ id: "player", name: "Player", start: "start", many }, ...Array.from({ length: 63 }, (_, i) => ({ id: `ghost-${i}`, name: "Ghost", start: i % 2 ? "start" : "far", npc: true, speedMmPerSec: 1500, does: [i % 3 ? { kind: "follow", role: "player" } : { kind: "patrol", places: ["far", "start"] }] }))],
  });
  const play = new WalkGamePlay(crowd, bindWalkGame(crowd, {}), { people: Array.from({ length: many }, () => "player") });
  const other = new WalkGamePlay(crowd, bindWalkGame(crowd, {}));
  const feet = (t: number) => new Map(Array.from({ length: many }, (_, i): [string, RunPoint] => [`player~${i + 1}`, { x: 15000 + 12000 * Math.sin(t / 5 + i), y: 15000 + 12000 * Math.cos(t / 7 + 2 * i), z: 0 }]));
  const news = new WalkStateSent();
  other.restore(news.changes(play.save()).set, 0);
  const [step, tell, hear, glide]: number[][] = [[], [], [], []];
  const timed = <T>(into: number[] | undefined, work: () => T): T => {
    const from = performance.now();
    const out = work();
    into?.push(performance.now() - from);
    return out;
  };
  let bytes = 0;
  for (let i = 1; i <= 1800; i++) {
    const at = feet(i / 60);
    timed(step, () => play.step(1 / 60, at));
    timed(glide, () => other.follow(1 / 60, at));
    if (i % 8) continue;
    const change = timed(tell, () => news.changes(play.save()));
    bytes += JSON.stringify(change).length;
    timed(hear, () => other.apply(change, play.secondsPlayed()));
  }
  const median = (all: number[] = []) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
  if (process.env.WALK_ROUND_REPORT) process.stdout.write(`round: ${Math.round(bytes / 30)} B/s, whole ${JSON.stringify(play.save()).length} B; ms: step ${median(step).toFixed(3)}, tell ${median(tell).toFixed(3)}, hear ${median(hear).toFixed(3)}, glide ${median(glide).toFixed(3)}\n`);
  expect(bytes / 30).toBeLessThan(25_000);
});
