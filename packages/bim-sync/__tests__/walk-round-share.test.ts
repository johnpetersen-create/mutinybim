/**
 * @jest-environment node
 *
 * Several pages in one round of a game, over the hub's own lease and a line
 * that is slow, drops, repeats or reorders what is sent.
 */
import { bindWalkGame, WalkGamePlay, walkGameSchema, WalkRound, type BimElement, type RunPoint, type WalkGame, type WalkGameEffect, WALK_SAY_MAX_CHARS } from "@permitzip/bim-kernel";
import { MAX_WALK_ROUND_ASK_CHARS, MAX_WALK_ROUND_CHARS, WALK_ROUND_QUIET_MS } from "../src";
import { WalkLeases } from "../src/walk-leases";

const part = (id: string, x: number) => ({ kind: "part", id, typeId: "t", levelId: "floor", position: { x, y: 0 }, rotationDeg: 0, values: {} });
const elements = { floor: { kind: "level", id: "floor", name: "Floor", elevationMm: 0 }, lamp: part("lamp", 2000) } as unknown as Record<string, BimElement>;
const make = (more: Partial<WalkGame> = {}): WalkGame => walkGameSchema.parse({
  version: 1, title: "Keep the lamp", timeLimitSeconds: 600, counters: [{ id: "ticks" }],
  bindings: { levels: { floor: "floor" }, parts: { lamp: "lamp" }, places: { start: { level: "floor", x: 0, y: 0 }, far: { level: "floor", x: 30000, y: 0 }, gate: { level: "floor", x: 9000, y: 0 } } },
  roles: [{ id: "player", name: "Player", start: "start", many: 3 }, { id: "ghost", name: "Ghost", start: "far", npc: true, does: [{ kind: "patrol", places: ["start", "far"] }] }],
  items: [{ part: "lamp", name: "Lamp" }],
  objectives: [{ id: "out", label: "Get out with it", role: "player", kind: "bring", part: "lamp", at: "gate", points: 10 }],
  rules: [{ id: "tick", when: [{ kind: "timer", seconds: 1, every: true }], do: [{ kind: "count", counter: "ticks", by: 1 }] }, { id: "in", when: [{ kind: "enter", place: "gate" }], do: [{ kind: "say", text: "Well done" }] }],
  ...more,
});

type Way = "drop" | "twice" | "late";
interface Page {
  readonly name: string;
  readonly round: WalkRound;
  readonly seen: WalkGameEffect[];
  at: RunPoint;
  resets: number;
  stalledUntil: number;
  gone: boolean;
  /** Whether it has read all it needs to carry out the rules. */
  ready: boolean;
  /** The game as this page has it. */
  game: WalkGame;
}

/** A walk with a hub in the middle. Every message takes `lagMs` each way. */
function walk(game = make(), lagMs = 40, guests: readonly string[] = []) {
  const leases = new WalkLeases(WALK_ROUND_QUIET_MS);
  const pages: Page[] = [];
  const line: { due: number; order: number; run: () => void }[] = [];
  let now = 0;
  let order = 0;
  let bytes = 0;
  let longest = 0;
  /** What to do to a message on its way to someone. */
  let trouble: (to: string, said: string) => Way | null = () => null;
  /** Everyone who ran the round, in order, as the hub has it. */
  const ran: string[] = [];
  let memberRan = false;
  const post = (due: number, run: () => void) => { line.push({ due, order: order++, run }); };
  const deliver = (from: string, said: string, runs: boolean) => {
    for (const to of pages) {
      if (to.name === from || to.gone) continue;
      const way = trouble(to.name, said);
      if (way === "drop") continue;
      bytes += said.length;
      const hear = () => { if (!to.gone) to.round.hear(from, said, runs, now); };
      post(now + lagMs + (way === "late" ? 300 : 0), hear);
      if (way === "twice") post(now + lagMs + 90, hear);
    }
  };
  const enter = (name: string, x = 0): Page => {
    const page: Page = {
      name, seen: [], at: { x, y: 0, z: 0 }, resets: 0, stalledUntil: -1, gone: false, ready: true, game,
      round: new WalkRound(game, {
        fresh: () => new WalkGamePlay(page.game, bindWalkGame(page.game, elements)),
        reset: () => { page.resets++; },
        guest: (who) => guests.includes(who || name),
        ready: () => page.ready,
        send: (said, runs) => post(now + lagMs, () => {
          expect(said.length).toBeLessThanOrEqual(runs ? MAX_WALK_ROUND_CHARS : MAX_WALK_ROUND_ASK_CHARS);
          if (page.gone) return;
          if (!runs) leases.free("game", name, now);
          else {
            // As the hub does: a guest never says how a round stands that a member ran, while one is here.
            memberRan &&= pages.some((p) => !p.gone && !guests.includes(p.name));
            if (memberRan && guests.includes(name)) return;
            if (!leases.hold("game", name, now, guests.includes(name) ? 0 : 1)) return;
            memberRan ||= !guests.includes(name);
          }
          longest = Math.max(longest, JSON.stringify(said).length);
          if (runs && ran.at(-1) !== name) ran.push(name);
          deliver(name, said, runs);
        }),
      }, `page-${name}`, () => `r${order}`),
    };
    pages.push(page);
    return page;
  };
  const STEP = 1000 / 60;
  const run = (seconds: number) => {
    for (const end = now + seconds * 1000; now < end;) {
      now += STEP;
      line.sort((a, b) => a.due - b.due || a.order - b.order);
      while (line[0] && line[0].due <= now) line.shift()?.run();
      for (const page of pages) {
        if (page.gone || page.stalledUntil > now) continue;
        const feet = new Map(pages.flatMap((p): [string, RunPoint][] => (p.gone ? [] : [[p === page ? "" : p.name, p.at]])));
        page.seen.push(...page.round.step(STEP / 1000, feet, now));
      }
    }
  };
  const leave = (page: Page) => {
    page.gone = true;
    leases.leave(page.name);
    for (const other of pages) if (!other.gone) post(now + lagMs, () => { other.round.gone(page.name, now); });
  };
  /** Someone saves the game anew, and it reaches one page or all of them. */
  const change = (next: WalkGame, only?: string) => {
    for (const page of pages) {
      if (only !== undefined && page.name !== only) continue;
      page.game = next;
      page.round.change(next, now);
    }
  };
  return { enter, run, leave, change, ran, clock: () => now, bytes: () => bytes, longest: () => longest, trouble: (t: typeof trouble) => { trouble = t; }, stall: (page: Page, ms: number) => { page.stalledUntil = now + ms; } };
}

const seats = (...pages: Page[]) => pages.map((p) => p.round.seat());
const ticks = (page: Page) => page.round.now()?.status().counters[0]?.value;
/** The same round everywhere, to within what is on its way. */
function same(...pages: Page[]) {
  const [first, ...rest] = pages.map(({ round }) => {
    const { phase, score, carrying, objectives, rules } = round.now()?.status() ?? {};
    return { id: round.round(), phase, score, carrying, done: objectives?.map((o) => o.state), fired: rules?.[1], players: round.now()?.players().filter((p) => !p.npc).map((p) => p.id).sort() };
  });
  for (const other of rest) expect(other).toEqual(first);
}

it("puts everyone who is there in the round, without their asking", () => {
  const w = walk();
  const [a, b] = [w.enter("a"), w.enter("b")];
  w.run(1);
  expect(a.round.now()).toBeNull();
  a.round.begin("player", w.clock());
  w.run(3);
  expect(seats(a, b)).toEqual(["player~1", "player~2"]);
  expect([a.round.running(), b.round.running(), b.round.others(), a.resets, b.resets]).toEqual([true, false, 1, 1, 1]);
  expect(a.round.seatOf("b")).toBe("player~2");
  expect(b.round.seatOf("a")).toBe("player~1");
  same(a, b);
});

it("lets someone who comes in halfway play on from where it stands", () => {
  const w = walk();
  const a = w.enter("a");
  a.round.begin("player", 0);
  w.run(10.5);
  const b = w.enter("b");
  w.run(0.7);
  expect(b.round.seat()).toBe("player~2");
  expect(ticks(b)).toBe(ticks(a));
  // What people opened before they came is told to them another way, and stays as it is.
  expect(b.resets).toBe(0);
  const [there, here] = [a, b].map((p) => p.round.now()?.npc("ghost")?.at.x ?? NaN);
  expect(Math.abs((there ?? 0) - (here ?? 0))).toBeLessThan(300);
  same(a, b);
});

it("gives a thing two people take at once to one of them", () => {
  for (const lag of [5, 40, 200]) {
    const w = walk(make(), lag);
    const [a, b, c] = [w.enter("a", 1800), w.enter("b", 1900), w.enter("c", 2100)];
    a.round.begin("player", 0);
    w.run(3);
    expect(b.round.pickUp("lamp", b.at, w.clock())).toBe(true);
    expect(c.round.pickUp("lamp", c.at, w.clock())).toBe(true);
    w.run(2);
    const has = [a, b, c].map((p) => p.round.now()?.carriedBy(b.round.seat() ?? "")?.partId ?? null);
    expect(has).toEqual(["lamp", "lamp", "lamp"]);
    expect(c.round.now()?.carriedBy(c.round.seat() ?? "")).toBeNull();
    same(a, b, c);
    // It is set down where they stood, for whoever comes next.
    b.at = { x: 5000, y: 0, z: 0 };
    w.run(0.5);
    b.round.putDown("lamp", b.at, w.clock());
    w.run(1);
    expect(a.round.now()?.itemAt("lamp")).toEqual({ x: 5000, y: 0, z: 0 });
    same(a, b, c);
  }
});

describe("a page that is still reading what the rules work", () => {
  it("begins a round once it has, and not if its person stopped meanwhile", () => {
    for (const stops of [false, true]) {
      const w = walk();
      const a = w.enter("a");
      a.ready = false;
      a.round.begin("player", w.clock());
      w.run(3);
      expect([a.round.now(), a.round.opening(), a.resets]).toEqual([null, true, 0]);
      if (stops) a.round.stop(w.clock());
      a.ready = true;
      w.run(1);
      expect([a.round.now() !== null, a.round.opening(), a.resets]).toEqual([!stops, false, stops ? 0 : 1]);
    }
  });

  it.each([["asked first", 0], ["asked after the round began", 2]])("comes into someone else's round and begins none, when it %s", (_, wait) => {
    const w = walk();
    const [a, b] = [w.enter("a"), w.enter("b")];
    a.ready = false;
    if (wait === 0) a.round.begin("player", w.clock());
    w.run(1);
    b.round.begin("player", w.clock());
    w.run(wait);
    if (wait > 0) a.round.begin("player", w.clock());
    w.run(1);
    const id = b.round.round();
    expect([a.round.round(), a.round.opening()]).toEqual([id, false]);
    a.ready = true;
    w.run(3);
    expect([a.round.round(), b.round.round(), a.resets, b.resets]).toEqual([id, id, 1, 1]);
    expect(seats(a, b)).toEqual(["player~2", "player~1"]);
    expect(w.ran).toEqual(["b"]);
    same(a, b);
  });

  it("ends in one round when two wait and are ready at once", () => {
    const w = walk();
    const [a, b] = [w.enter("a"), w.enter("b")];
    for (const page of [a, b]) {
      page.ready = false;
      page.round.begin("player", w.clock());
    }
    w.run(1);
    a.ready = b.ready = true;
    w.run(3);
    expect(w.ran).toHaveLength(1);
    expect(seats(a, b).sort()).toEqual(["player~1", "player~2"]);
    same(a, b);
  });

  it("only watches a round that arrives after its person stopped", () => {
    const w = walk();
    const [a, b] = [w.enter("a"), w.enter("b")];
    b.round.begin("player", w.clock());
    w.run(2);
    a.ready = false;
    a.round.stop(w.clock());
    w.run(1);
    expect(seats(a, b)).toEqual([null, "player~1"]);
  });

  it("leaves going on to someone who has read it", () => {
    const w = walk();
    const [a, b, c] = [w.enter("a"), w.enter("b"), w.enter("c")];
    a.round.begin("player", w.clock());
    w.run(3);
    b.ready = false;
    w.leave(a);
    w.run(5);
    expect([b.round.running(), c.round.running()]).toEqual([false, true]);
    same(b, c);
  });

  it("starts over once it has, when someone asks for another", () => {
    const w = walk(make({ timeLimitSeconds: 10 }));
    const [a, b] = [w.enter("a"), w.enter("b")];
    a.round.begin("player", w.clock());
    w.run(12);
    expect(a.round.now()?.playing()).toBe(false);
    a.ready = false;
    b.round.begin("player", w.clock());
    w.run(1);
    expect(a.resets).toBe(1);
    a.ready = true;
    w.run(1);
    expect([a.resets, a.round.now()?.playing(), b.round.now()?.playing()]).toEqual([2, true, true]);
    same(a, b);
  });
});

it.each(["leaves", "hides their page"] as const)("goes on within two seconds when the one who runs it %s, and nothing starts over", (how) => {
  const w = walk();
  const [a, b, c] = [w.enter("a", 1800), w.enter("b", 1800), w.enter("c", 1800)];
  a.round.begin("player", 0);
  w.run(8);
  b.round.pickUp("lamp", b.at, w.clock());
  w.run(1);
  const [id, before] = [a.round.round(), ticks(b) ?? 0];
  if (how === "leaves") w.leave(a);
  else {
    a.round.hide(true, w.clock());
    w.stall(a, 60_000);
  }
  w.run(0.5);
  expect([b.round.running(), c.round.running()]).toEqual([true, false]);
  w.run(4);
  expect(b.round.round()).toBe(id);
  expect(ticks(b)).toBeGreaterThanOrEqual(before + 4);
  expect(b.round.now()?.carriedBy("player~2")?.partId).toBe("lamp");
  expect(b.round.now()?.players().filter((p) => !p.npc)).toHaveLength(how === "leaves" ? 2 : 3);
  same(b, c);
  expect(w.ran).toEqual(["a", "b"]);
});

it("does not swap back and forth when the one who runs it stalls for two seconds", () => {
  const w = walk();
  const [a, b, c] = [w.enter("a"), w.enter("b"), w.enter("c")];
  a.round.begin("player", 0);
  w.run(5);
  for (let i = 0; i < 3; i++) {
    w.stall(a, 2000);
    w.run(6);
  }
  // Once. Then `a` is only a player, and their stalls cost nobody anything.
  expect(w.ran).toEqual(["a", "b"]);
  expect([a, b, c].map((p) => p.round.running())).toEqual([false, true, false]);
  expect(seats(a, b, c)).toEqual(["player~1", "player~2", "player~3"]);
  same(a, b, c);
});

it("goes on when the line of the one who runs it is lost without a word", () => {
  const w = walk();
  const [a, b] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(5);
  w.stall(a, 1e9);
  w.run(2);
  expect(b.round.running()).toBe(true);
});

it.each([["drop", 3], ["twice", 2], ["late", 3]] as const)("ends up the same when messages are lost, repeated or out of order: %s", (way, every) => {
  const w = walk(make(), 60);
  const [a, b, c] = [w.enter("a", 1900), w.enter("b", 1900), w.enter("c", 1900)];
  let n = 0;
  w.trouble(() => (++n % every === 0 ? way : null));
  a.round.begin("player", 0);
  w.run(4);
  b.round.pickUp("lamp", b.at, w.clock());
  w.run(4);
  b.at = { x: 9000, y: 0, z: 0 };
  w.run(1);
  b.round.putDown("lamp", b.at, w.clock());
  w.run(5);
  w.trouble(() => null);
  w.run(2);
  same(a, b, c);
  expect(c.round.now()?.status()).toMatchObject({ phase: "complete", score: 10 });
  expect(w.ran).toEqual(["a"]);
});

it("plays again with everyone in it, whoever asks, once it is over", () => {
  const w = walk(make({ timeLimitSeconds: 5 }));
  const [a, b] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(3);
  // Not while it is being played.
  b.round.begin("player", w.clock());
  w.run(1);
  const first = a.round.round();
  expect(b.round.round()).toBe(first);
  w.run(3);
  expect(b.round.now()?.playing()).toBe(false);
  b.round.begin("player", w.clock());
  w.run(1);
  expect(b.round.round()).not.toBe(first);
  expect([b.resets, seats(a, b).every(Boolean), ticks(b) ?? 9]).toEqual([2, true, expect.any(Number)]);
  expect(ticks(b)).toBeLessThan(2);
  same(a, b);
});

it("lets someone sit out, watch when it is full, and take the seat that comes free", () => {
  const w = walk();
  const [a, b, c, d] = [w.enter("a"), w.enter("b"), w.enter("c"), w.enter("d")];
  a.round.begin("player", 0);
  w.run(2);
  expect(seats(a, b, c, d).filter(Boolean)).toHaveLength(3);
  const last = [b, c, d].find((p) => p.round.waits());
  expect(last?.round.now()?.playing()).toBe(true);
  // The one who runs it sits out too: they go on running it, and watch.
  a.round.stop(w.clock());
  w.run(1);
  expect([a.round.seat(), a.round.waits(), a.round.running(), last?.round.seat()]).toEqual([null, false, true, expect.stringContaining("player~")]);
  same(a, b, c, d);
});

it("is over for good when the last one stops", () => {
  const w = walk();
  const a = w.enter("a");
  a.round.begin("player", 0);
  w.run(2);
  a.round.stop(w.clock());
  expect(a.round.now()).toBeNull();
  w.run(3);
  expect(a.round.now()).toBeNull();
});

it("two who begin at the same moment are in one round", () => {
  const w = walk();
  const [a, b] = [w.enter("a"), w.enter("b")];
  w.run(1);
  a.round.begin("player", w.clock());
  b.round.begin("player", w.clock());
  w.run(2);
  same(a, b);
  expect(seats(a, b).sort()).toEqual(["player~1", "player~2"]);
});

it("everyone hears what is said once, and nobody trusts what they can't read", () => {
  const w = walk();
  const [a, b] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(1);
  b.at = { x: 9000, y: 0, z: 0 };
  w.run(1);
  for (const page of [a, b]) expect(page.seen.filter((e) => e.type === "say").map((e) => e.type === "say" && e.text)).toEqual(["Well done"]);
  const before = JSON.stringify(b.round.now()?.status());
  for (const bad of ["", "{", "[]", "{\"r\":1}", JSON.stringify({ r: b.round.round(), n: 1e12, t: 4 }), JSON.stringify({ r: "x", n: 1, t: -1, all: 1, set: {} })]) {
    b.round.hear("a", bad, true, w.clock());
    a.round.hear("b", bad, false, w.clock());
  }
  expect(JSON.stringify(b.round.now()?.status())).toBe(before);
});

it("says little: a quiet round costs a beat", () => {
  const w = walk(make({ rules: [], objectives: [], roles: [{ id: "player", name: "Player", start: "start", many: 3 }] }));
  const [a] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(5);
  const before = w.bytes();
  w.run(10);
  expect((w.bytes() - before) / 10).toBeLessThan(150);
});

it("a guest runs it while only guests are there, and a member who comes in takes over", () => {
  const w = walk(make(), 40, ["g", "h"]);
  const [g, h] = [w.enter("g"), w.enter("h")];
  g.round.begin("player", 0);
  w.run(5);
  expect([g.round.running(), h.round.running()]).toEqual([true, false]);
  const id = g.round.round();
  const m = w.enter("m");
  w.run(2);
  expect([g, h, m].map((p) => p.round.running())).toEqual([false, false, true]);
  expect(m.round.round()).toBe(id);
  same(g, h, m);
  w.run(5);
  expect(w.ran).toEqual(["g", "m"]);
});

it("a guest who plays while a member is there plays in a round that member's page runs", () => {
  const w = walk(make(), 40, ["g", "h"]);
  const [g, m] = [w.enter("g"), w.enter("m")];
  w.run(1);
  g.round.begin("player", w.clock());
  expect(g.round.now()).toBeNull();
  w.run(2);
  expect(w.ran).toEqual(["m"]);
  // The member only watches, until they want to play.
  expect(seats(g, m)).toEqual(["player~1", null]);
  same(g, m);
  m.round.begin("player", w.clock());
  w.run(1);
  expect(seats(g, m)).toEqual(["player~1", "player~2"]);
  // Their page stalls: a guest's never puts its own in the place of a round a member runs.
  const h = w.enter("h");
  w.run(1);
  const before = ticks(h) ?? 0;
  w.stall(m, 2500);
  w.run(4);
  expect(w.ran).toEqual(["m"]);
  expect(ticks(h)).toBeGreaterThan(before);
  same(g, h, m);
  // Only guests are left.
  w.leave(m);
  w.run(4);
  expect(w.ran).toEqual(["m", "g"]);
  same(g, h);
});

it("a guest whose members' pages never begin it plays anyway", () => {
  const w = walk(make(), 40, ["g"]);
  const [g, m] = [w.enter("g"), w.enter("m")];
  w.stall(m, 60_000);
  w.run(1);
  w.trouble(() => "drop");
  g.round.begin("player", w.clock());
  w.run(5);
  expect([g.round.seat(), m.round.now()]).toEqual(["player~1", null]);
});

it("a guest can't speak for somebody else's page, or take more than one seat", () => {
  const w = walk(make(), 40, ["g", "h"]);
  const [m, g] = [w.enter("m"), w.enter("g")];
  w.enter("h");
  m.round.begin("player", 0);
  w.run(2);
  const seated = m.round.now()?.players().filter((p) => !p.npc).map((p) => p.id);
  expect(seated).toHaveLength(3);
  // The one the round is told about: `g` says it is `h`, and wants to stop.
  m.round.hear("g", JSON.stringify({ me: "page-h", did: [[99, "out", ""]] }), false, w.clock());
  // And the names of pages nobody has.
  for (let i = 0; i < 40; i++) m.round.hear("g", JSON.stringify({ me: `made-up-${i}`, did: [[1, "in", "player"]] }), false, w.clock());
  expect(m.round.seatOf("h")).toBe("player~3");
  expect(m.round.others()).toBe(2);
  w.run(3);
  expect(m.round.now()?.players().filter((p) => !p.npc)).toHaveLength(3);
  expect(g.round.seat()).not.toBeNull();
  same(m, g);
});

it("sends a big round in pieces that a guest may send too", () => {
  const ghosts = Array.from({ length: 63 }, (_, i) => ({ id: `ghost-with-quite-a-long-name-${i}`, name: "Ghost", start: "far", npc: true, does: [{ kind: "patrol" as const, places: ["start", "far"] }] }));
  const w = walk(make({ roles: [{ id: "player", name: "Player", start: "start", many: 5 }, ...ghosts], counters: Array.from({ length: 30 }, (_, i) => ({ id: `counter-with-quite-a-long-name-${i}` })),
    rules: Array.from({ length: 120 }, (_, i) => ({ id: `rule-with-quite-a-long-name-${i}`, when: [{ kind: "timer" as const, seconds: 1 }], do: [{ kind: "count" as const, counter: `counter-with-quite-a-long-name-${i % 30}`, by: 7 }] })) }));
  const pages = Array.from({ length: 6 }, (_, i) => w.enter(`p${i}`));
  const [a, b] = pages;
  if (!a || !b) throw new Error("nobody came");
  a.round.begin("player", 0);
  w.run(3);
  w.trouble(((n) => () => (++n % 5 === 0 ? "drop" : null))(0));
  w.run(3);
  w.trouble(() => null);
  w.run(3);
  same(...pages);
  expect(JSON.stringify(a.round.now()?.save()).length).toBeGreaterThan(20_000);
  expect(w.longest()).toBeLessThan(46 * 1024);
});

it("whatever it is told, a play has no more people than its roles take", () => {
  const w = walk();
  const [a, b] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(2);
  const set = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`seat:player~${i + 10}`, [0]]));
  b.round.hear("a", JSON.stringify({ r: a.round.round(), n: 1000, t: 3, all: 1, set, who: [] }), true, w.clock());
  expect(b.round.now()?.players().length).toBeLessThanOrEqual(4);
});

it("goes on when someone changes the game: the score and clock stand, and who is new is there for everybody", () => {
  const w = walk();
  const [a, b] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(5);
  const [id, seats] = [a.round.round(), [a.round.seat(), b.round.seat()]];
  const [ticks, seconds] = [a.round.now()?.status().counters, a.round.now()?.secondsPlayed() ?? 0];
  const next = make({ roles: [...make().roles, { id: "chaser", name: "Chaser", start: "far", npc: true, does: [{ kind: "patrol", places: ["far", "start"] }] }] });
  // One page has the change before the other.
  w.change(next, "b");
  w.run(0.3);
  w.change(next, "a");
  w.run(2);
  same(a, b);
  expect([a.round.round(), [a.round.seat(), b.round.seat()]]).toEqual([id, seats]);
  for (const { round } of [a, b]) {
    expect(round.now()?.secondsPlayed()).toBeGreaterThan(seconds + 1);
    expect(round.now()?.npc("chaser")).toBeTruthy();
    expect(round.now()?.npc("ghost")).toBeTruthy();
  }
  const before = a.round.now()?.npc("chaser")?.at;
  w.run(2);
  expect(a.round.now()?.npc("chaser")?.at).not.toEqual(before);
  expect(a.round.now()?.status().counters.at(-1)?.value).toBeGreaterThan(ticks?.at(-1)?.value ?? Infinity);
  // Without the role someone is in, they get another.
  w.change(make({ roles: [{ id: "keeper", name: "Keeper", start: "start", many: 3 }], objectives: [], items: [], rules: [] }));
  w.run(2);
  same(a, b);
  expect([a.round.seat(), b.round.seat()].map((seat) => seat?.startsWith("keeper"))).toEqual([true, true]);
});

it("hands off a saved game when its runner leaves before sending the new state", () => {
  const w = walk();
  const [a, b] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(5);
  const [id, seat] = [b.round.round(), b.round.seat()];
  const before = ticks(b) ?? 0;
  w.change(make({ title: "Keep playing" }));
  w.leave(a);
  w.run(3);
  expect(w.ran).toEqual(["a", "b"]);
  expect([b.round.round(), b.round.seat()]).toEqual([id, seat]);
  expect(b.round.others()).toBe(0);
  expect(ticks(b)).toBeGreaterThan(before);
});

it("shows the words that were said, also while one page has a newer copy of the game than the other", () => {
  const talk = (...lines: string[]) => make({ rules: lines.map((text, i) => ({ id: `line-${i}`, when: [{ kind: "timer" as const, seconds: 1, every: true }], do: [{ kind: "say" as const, text }] })) });
  const w = walk(talk("Run", "Hide"));
  const [a, b] = [w.enter("a"), w.enter("b")];
  a.round.begin("player", 0);
  w.run(2.5);
  const lines = (page: Page) => page.seen.splice(0).flatMap((e) => (e.type === "say" ? [e.text] : []));
  expect(new Set([...lines(a), ...lines(b)])).toEqual(new Set(["Run", "Hide"]));
  const next = talk("Somebody new", "Hide", "Run");
  for (const first of ["a", "b"]) {
    w.change(next, first);
    w.run(3);
    expect(lines(b)).toEqual(lines(a));
  }
  w.run(2);
  expect(new Set(lines(b))).toEqual(new Set(["Somebody new", "Hide", "Run"]));
});

it("sends no sound's address, and makes none that its own copy of the game doesn't", () => {
  const theirs = "https://sounds.example.com/boo.mp3";
  const w = walk(make({ rules: [{ id: "boo", when: [{ kind: "timer", seconds: 1, every: true }], do: [{ kind: "sound", sound: theirs }] }] }));
  const [a, b] = [w.enter("a"), w.enter("b")];
  let told = "";
  w.trouble((_to, said) => { told += said; return null; });
  a.round.begin("player", 0);
  w.run(2.5);
  expect(told).toContain('"say"');
  expect(told).not.toContain("example.com");
  const sounds = () => b.seen.splice(0).flatMap((e) => (e.type === "sound" ? [e.sound] : []));
  expect(new Set(sounds())).toEqual(new Set([theirs]));
  const tell = (...say: unknown[]) => { b.round.hear("a", JSON.stringify({ r: a.round.round(), n: 1000, t: 3, all: 1, set: {}, who: [], say }), true, w.clock()); };
  tell(["https://elsewhere.example.com/track", 0, ""], ["#0123456789abcdef", 0, ""], ["<b>".repeat(600), 5, ""]);
  w.run(0.02);
  const heard = b.seen.splice(0);
  expect(heard.filter((e) => e.type === "sound")).toEqual([]);
  // Longer than any line may be: cut. It stays plain text.
  expect(heard.flatMap((e) => (e.type === "say" ? [e.text] : []))).toEqual(["<b>".repeat(600).slice(0, WALK_SAY_MAX_CHARS)]);
});
