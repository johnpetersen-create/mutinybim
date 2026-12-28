/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * What an add-on lets people use has a longer id than a door's, with colons in
 * it. A round says it to everyone, keeps it while a rule waits, takes it back,
 * and counts it when it says how big a game can get.
 */
import {
  bindWalkGame, readWalkState, readWalkStateKey, WALK_STATE_NAME_MAX_CHARS, WALK_USE_MAX_CHARS, WALK_WORD_POINT, walkGameSchema, WalkGamePlay, WalkRound, walkStateKey, walkStateSize, walkUseSchema,
  type BimElement, type WalkGame, type WalkGameParts, type WalkGameState, type WalkWordRow,
} from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";

const LIGHTS = "power:way:c1";
const LONGEST = `power:way:${"c".repeat(WALK_USE_MAX_CHARS - 10)}`;
const OFF = "O".repeat(WALK_STATE_NAME_MAX_CHARS);
const PART = `p${"a".repeat(39)}`;
const elements = {
  floor: { kind: "level", id: "floor", name: "Floor", elevationMm: 0 },
  panel: { kind: "part", id: "panel", typeId: "t", levelId: "floor", position: { x: 0, y: 0 }, rotationDeg: 0, values: {} },
} as unknown as Record<string, BimElement>;
const make = (part: string, more: Partial<WalkGame>): WalkGame => walkGameSchema.parse({
  version: 1, title: "Lights out", roles: [{ id: "player", name: "Player", start: "start", many: 2 }],
  bindings: { levels: { floor: "floor" }, parts: { [part]: "panel" }, places: { start: { level: "floor", x: 0, y: 0 } } }, ...more,
});
const lightsOut = (part: string, use: string, state = "Off") => make(part, { rules: [{ id: "out", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "set", part, interaction: use, state }] }] });

/** The parts of one page: whatever was sent, stands. */
function pageOf() {
  const at = new Map<string, string>();
  const parts: WalkGameParts = {
    stateOf: (id, use) => at.get(`${id} ${use}`) ?? null,
    readingOf: () => null,
    send: (id, use, to) => { at.set(`${id} ${use}`, String(to)); return null; },
  };
  return { at, parts };
}
const wired = (state: WalkGameState) => readWalkState(JSON.parse(JSON.stringify(state)));
const play = (game: WalkGame, parts: WalkGameParts) => new WalkGamePlay(game, bindWalkGame(game, elements), { people: ["player"], parts });
const steps = (of: WalkGamePlay, seconds: number) => { for (let i = 0; i < seconds * 10; i++) of.step(0.1); };

it("reads an entry's name back whole, colons and all", () => {
  expect(readWalkStateKey(walkStateKey("part", "panel", LIGHTS))).toEqual({ kind: "part", name: "panel", more: LIGHTS });
  expect(readWalkStateKey(walkStateKey("counter", "coins", "player~2"))).toEqual({ kind: "counter", name: "coins", more: "player~2" });
  expect(["phase", "score:x", ""].map(readWalkStateKey)).toEqual([{ kind: "phase", name: "", more: "" }, null, null]);
});

it.each([["an ordinary breaker", "panel", LIGHTS, "Off"], ["the longest ids there can be", PART, LONGEST, OFF]])("stands %s where the game put it, on another page", (_, part, use, state) => {
  const game = lightsOut(part, use, state);
  const [here, there] = [pageOf(), pageOf()];
  const first = play(game, here.parts);
  steps(first, 3);
  const said = wired(first.save());
  expect(said?.[walkStateKey("part", part, use)]).toBe(state);
  play(game, there.parts).restore(said ?? {}, 3);
  expect([...there.at]).toEqual([[`panel ${use}`, state]]);
});

describe("two pages in one round", () => {
  function round(game: WalkGame) {
    const pages = [pageOf(), pageOf()];
    const line: (() => void)[] = [];
    let now = 0;
    const rounds: WalkRound[] = pages.map(({ parts }, i) => new WalkRound(game, {
      fresh: () => new WalkGamePlay(game, bindWalkGame(game, elements), { parts }),
      reset: () => undefined,
      send: (said, runs) => line.push(() => rounds.forEach((to, n) => { if (n !== i) to.hear(`page${i}`, said, runs, now); })),
    }, `page-${i}`, () => `r${i}`));
    const run = (seconds: number) => {
      for (const end = now + seconds * 1000; now < end;) {
        now += 50;
        for (const say of line.splice(0)) say();
        for (const r of rounds) r.step(0.05, new Map(), now);
      }
    };
    rounds[0]?.begin("player", 0);
    return { pages, rounds, run };
  }

  it("turns a breaker off for both, and lets go of it for both when it stands nowhere", () => {
    const { pages: [here, there], rounds, run } = round(lightsOut(PART, LONGEST, OFF));
    const key = walkStateKey("part", PART, LONGEST);
    run(4);
    expect(there?.at.get(`panel ${LONGEST}`)).toBe(OFF);
    expect(rounds[1]?.now()?.save()).toHaveProperty([key]);
    // Between two states it stands in none, so the entry goes.
    here?.at.clear();
    there?.at.clear();
    run(2);
    expect(rounds.map((r) => r.now()?.save()[key])).toEqual([undefined, undefined]);
    // The other page read that update too: it is still in the round.
    expect(rounds[1]?.now()?.secondsPlayed()).toBeGreaterThan(5);
  });
});

describe("a rule that waits", () => {
  const rows: WalkWordRow[] = [{ id: "zz.name_it", label: "Say what was used", use: "do", does: (_, __, event) => [{ kind: "say", text: `${event.interaction} ${event.state}` }] }];
  const pack = definePack({ id: "zz", name: "Games", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(WALK_WORD_POINT, rows)]);
  const waits = (word: { readonly kind: string }) => make(PART, { rules: [{ id: "later", when: [{ kind: "used", part: PART }], afterSeconds: 3, do: [word as never] }] });
  const used = { element: "panel", use: LONGEST, value: 1, state: OFF, cause: "used" } as const;

  it("goes on elsewhere with all an add-on's word asks for", () => {
    withPackSet(PackSet.create([pack]), () => {
      const game = waits({ kind: "zz.name_it" });
      const first = play(game, pageOf().parts);
      steps(first, 1);
      first.heard(used, "player~1");
      const next = play(game, pageOf().parts);
      const said = wired(first.save());
      expect(said).not.toBeNull();
      next.restore(said ?? {}, 1);
      const heard: string[] = [];
      for (let i = 0; i < 40; i++) for (const effect of next.step(0.1)) if (effect.type === "say") heard.push(effect.text);
      expect(heard).toEqual([`${LONGEST} ${OFF}`]);
    });
  });

  it("keeps only who did it when that is all it asks, so waiting takes little room", () => {
    const [plain, asking] = [waits({ kind: "say", text: "Boo" } as never), waits({ kind: "zz.name_it" })];
    const first = play(plain, pageOf().parts);
    steps(first, 1);
    first.heard(used, "player~1");
    expect(Object.entries(first.save()).filter(([key]) => key.startsWith("waits:")).map(([, value]) => value)).toEqual([["later", expect.any(Number), { kind: "used", role: "player~1" }]]);
    expect(walkStateSize(plain).bytes).toBeLessThan(walkStateSize(asking).bytes / 3);
  });
});

describe("how big a round can get", () => {
  const circuits = (count: number, use: (n: number) => string) => {
    const ways = Array.from({ length: count }, (_, n) => use(n));
    // Eight in a rule is the most.
    return make(PART, { rules: Array.from({ length: Math.ceil(count / 8) }, (_, r) => ({ id: `out-${r}`, when: [{ kind: "timer" as const, seconds: 1 }], do: ways.slice(r * 8, r * 8 + 8).map((interaction) => ({ kind: "set" as const, part: PART, interaction, state: OFF })) })) });
  };

  it("counts every circuit a game turns off, at the length of its id", () => {
    const game = circuits(42, (n) => `${LONGEST.slice(0, -2)}${10 + n}`);
    const at = play(game, pageOf().parts);
    steps(at, 2);
    const state = at.save();
    expect(Object.keys(state).filter((key) => key.startsWith("part:"))).toHaveLength(42);
    expect(JSON.stringify(state).length).toBeLessThan(walkStateSize(game).bytes);
    expect(walkStateSize(game).bytes).toBeLessThan(2 * JSON.stringify(state).length);
  });

  it("counts a rule that waits because of something with the longest id", () => {
    const rule = { id: "later", when: [{ kind: "used" as const, part: PART }], afterSeconds: 3, do: [{ kind: "zz.name_it" }] };
    const game = make(PART, { rules: [rule as never] });
    const event = { kind: "used", role: "player~1000", part: PART, interaction: LONGEST, state: OFF };
    const full = Object.fromEntries(Array.from({ length: 128 }, (_, n) => [`waits:${n}`, ["later", 7199.99, event]]));
    expect(wired(full)).toEqual(full);
    expect(JSON.stringify(full).length).toBeLessThan(walkStateSize(game).bytes);
  });
});

it("takes an id as long as people can be told of, and no longer", () => {
  expect([LONGEST, `${LONGEST}c`].map((id) => walkUseSchema.safeParse(id).success)).toEqual([true, false]);
});
