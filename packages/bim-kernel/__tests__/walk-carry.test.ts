/** @jest-environment node */
// What one person carries at once: hands, weight, and how many trips the rest takes.
import { bindWalkGame, carryRefusal, carryRefusalText, tripsFor, WalkGamePlay, walkGameSchema, WalkRound, type BimElement, type WalkGameEffect, type WalkCarryLoad, type WalkGame } from "../src";

const at = (x: number, y = 0) => ({ x, y, z: 0 });
const THINGS = { bag: { hands: 1, kg: 8 }, spare: { hands: 1, kg: 9 }, rungs: { hands: 2, kg: 16 }, block: { hands: 2, kg: 40 }, meter: { hands: 0, kg: 1 } } as const satisfies Record<string, WalkCarryLoad>;
const names = Object.keys(THINGS) as (keyof typeof THINGS)[];
/** Everything lies at the start, and the bag and the spare are wanted 9 m away. */
const job = (more: Partial<WalkGame> = {}): WalkGame => ({
  version: 1, title: "Job", carries: {},
  bindings: { parts: Object.fromEntries(names.map((n) => [n, n])), places: { van: { x: 0, y: 0 }, site: { x: 9000, y: 0 } } },
  roles: [{ id: "me", name: "Me", start: "van" }],
  items: names.map((part) => ({ part, name: part, at: "van", ...THINGS[part] })),
  objectives: (["bag", "spare"] as const).map((part) => ({ id: part, label: part, role: "me", kind: "bring" as const, part, at: "site" })),
  ...more,
});
function start(game: WalkGame, options: ConstructorParameters<typeof WalkGamePlay>[2] = { people: ["me"] }): WalkGamePlay {
  const elements = Object.fromEntries([["L1", { kind: "level", id: "L1", elevationMm: 0 }], ...names.map((id) => [id, { kind: "part", id, levelId: "L1", position: { x: 0, y: 0 }, rotationDeg: 0 }])]) as unknown as Record<string, BimElement>;
  const play = new WalkGamePlay(walkGameSchema.parse(game), bindWalkGame(game, elements), options);
  play.step(0.1, new Map([["me", at(0)]]));
  return play;
}
const held = (play: WalkGamePlay) => play.allCarriedBy("me").map(({ partId }) => partId);

it("takes as much as two hands and a back can, and says what stops the rest", () => {
  const play = start(job());
  expect([play.pickUp("me", "bag"), play.pickUp("me", "spare"), play.pickUp("me", "meter")]).toEqual([true, true, true]);
  expect(held(play)).toEqual(["bag", "spare", "meter"]);
  expect(play.pickUp("me", "rungs")).toBe(false);
  expect(play.status().carrying).toEqual({ me: "bag, spare, meter" });
  expect(play.reachable("me")).toBeNull();
  expect(play.tooMuch("me")?.refusal.why).toBeDefined();
});

it("retains capacity defaults when optional script inputs are undefined", () => {
  const game = walkGameSchema.parse({ ...job(), carries: { hands: undefined, kg: undefined } });
  const play = start(game);
  expect(play.pickUp("me", "block")).toBe(false);
  expect(play.pickUp("me", "bag")).toBe(true);
  expect(play.pickUp("me", "rungs")).toBe(false);
  const limits = game.carries!;
  expect(carryRefusal(limits, [{ hands: 1, kg: 1 }], THINGS.rungs)?.why).toBe("hands");
  expect(tripsFor(limits, [THINGS.block, THINGS.bag, THINGS.spare])).toEqual({ trips: [[1, 2]], never: [0] });
});

it("offers the one of several that they look at, near or not", () => {
  const play = start(job());
  expect(play.reachable("me", ({ name }) => name === "rungs")?.partId).toBe("rungs");
  expect(play.reachable("me", ({ name }) => name === "block")).toBeNull();
  expect(play.tooMuch("me", ({ name }) => name === "block")).toMatchObject({ partId: "block", refusal: { why: "weight" } });
});

it("sets down what is wanted there first, and only what is asked for", () => {
  const play = start(job());
  for (const part of ["bag", "spare", "meter"]) play.pickUp("me", part);
  expect(play.carriedBy("me")?.partId).toBe("meter");
  play.step(0.1, new Map([["me", at(9000)]]));
  expect(play.carriedBy("me")?.partId).toBe("bag");
  play.putDown("me");
  expect(held(play)).toEqual(["spare", "meter"]);
  play.putDown("me", undefined, "meter");
  expect(held(play)).toEqual(["spare"]);
  play.putDown("me");
  expect(play.status()).toMatchObject({ phase: "complete", carrying: {} });
});

it("lets go of nothing it was asked to put down but nobody holds", () => {
  const play = start(job());
  play.pickUp("me", "bag");
  expect(play.putDown("me", undefined, "spare")).toBe(false);
  expect(held(play)).toEqual(["bag"]);
});

it("keeps to one thing at a time in a game that doesn't say", () => {
  const { carries: _none, ...plain } = job();
  const play = start(plain);
  expect([play.pickUp("me", "block"), play.pickUp("me", "meter")]).toEqual([true, false]);
  expect([play.reachable("me"), play.tooMuch("me")]).toEqual([null, null]);
});

it("is the same for whoever follows the round", () => {
  const one = start(job()), other = start(job());
  one.pickUp("me", "bag");
  one.pickUp("me", "spare");
  other.restore(one.save(), one.secondsPlayed());
  expect(held(other)).toEqual(["bag", "spare"]);
  one.putDown("me", undefined, "bag");
  other.restore(one.save(), one.secondsPlayed());
  expect(held(other)).toEqual(["spare"]);
});

it("sets down the same thing first on every page, whatever order they were taken in", () => {
  const one = start(job()), other = start(job());
  for (const part of ["meter", "spare", "bag"]) one.pickUp("me", part);
  other.restore(one.save(), one.secondsPlayed());
  expect(held(other)).toEqual(["meter", "spare", "bag"]);
  // One that has it goes on from what changed, and whoever takes the round over tells it on.
  const before = one.save();
  one.putDown("me");
  one.putDown("me", undefined, "meter");
  one.pickUp("me", "meter");
  const now = one.save();
  other.apply({ set: now, gone: Object.keys(before).filter((key) => !Object.hasOwn(now, key)) }, one.secondsPlayed());
  expect(held(other)).toEqual(["spare", "meter"]);
  const third = start(job());
  third.restore(other.save(), other.secondsPlayed());
  expect(held(third)).toEqual(["spare", "meter"]);
  // With nothing named, away from where any of it is wanted.
  for (const play of [one, other, third]) expect([play.putDown("me"), held(play)]).toEqual([true, ["spare"]]);
});

it("leaves what the computer's people couldn't carry, and has them do what they can", () => {
  const bring = (part: string) => ({ id: part, label: part, role: "me", kind: "bring" as const, part, at: "site" });
  const play = start(job({ objectives: [bring("block"), bring("bag")] }), {});
  const walked = () => play.status().roles.map((r) => r.walkedMm);
  for (let i = 0; i < 600; i++) play.step(0.05);
  const then = walked();
  for (let i = 0; i < 600; i++) play.step(0.05);
  // They don't go back and forth for it either.
  expect([walked(), play.status().carrying]).toEqual([then, {}]);
  expect(play.status().objectives.map(({ id, state }) => [id, state])).toEqual([["block", "open"], ["bag", "done"]]);
});

it("leans a thing on its foot for every page, until someone takes it", () => {
  const game = job({ objectives: [{ id: "up", label: "Stand it up", role: "me", kind: "bring", part: "rungs", at: "site" }, { id: "bag", label: "bag", role: "me", kind: "bring", part: "bag", at: "site" }] });
  const elements = Object.fromEntries([["L1", { kind: "level", id: "L1", elevationMm: 0 }], ...names.map((id) => [id, { kind: "part", id, levelId: "L1", position: { x: 0, y: 0 }, rotationDeg: 0 }])]) as unknown as Record<string, BimElement>;
  const line: (() => void)[] = [];
  let now = 0;
  const heard: WalkGameEffect[][] = [[], []];
  const rounds: WalkRound[] = [0, 1].map((i) => new WalkRound(game, {
    fresh: () => new WalkGamePlay(game, bindWalkGame(game, elements)), reset: () => undefined,
    send: (said, runs) => line.push(() => rounds.forEach((to, n) => { if (n !== i) to.hear(`page${i}`, said, runs, now); })),
  }, `page-${i}`, () => `r${i}`));
  const [here, there] = rounds;
  let feet = at(0);
  const run = (seconds: number) => {
    for (const end = now + seconds * 1000; now < end;) {
      now += 50;
      for (const say of line.splice(0)) say();
      rounds.forEach((r, i) => heard[i]?.push(...r.step(0.05, new Map(i === 1 ? [["", feet]] : []), now)));
    }
  };
  here?.begin(null, 0);
  run(1);
  there?.begin("me", now);
  run(1);
  there?.pickUp("rungs", feet, now);
  run(1);
  feet = at(8000);
  run(1);
  heard.forEach((list) => { list.length = 0; });
  const stands = { at: at(9500, 200), turnDeg: 0, tiltDeg: 75.5 };
  expect(there?.leanIt("rungs", feet, stands, now)).toBe(true);
  run(1);
  for (const list of heard) {
    expect(list.filter((e) => e.type === "drop").at(-1)).toMatchObject({ partId: "rungs", at: stands.at, leans: { turnDeg: 0, tiltDeg: 75.5 } });
  }
  // Its foot is in the place that wanted it.
  expect(there?.now()?.status().objectives[0]?.state).toBe("done");
  expect(here?.now()?.save()).toMatchObject({ "leans:rungs": [0, 75.5], "item:rungs": [9500, 200, 0, 0] });
  there?.pickUp("rungs", at(9000), now);
  run(1);
  expect(here?.now()?.save()).not.toHaveProperty(["leans:rungs"]);
  // Nobody stands a thing up across the yard.
  there?.leanIt("rungs", at(9000), { ...stands, at: at(30_000) }, now);
  run(1);
  expect(here?.now()?.save()).not.toHaveProperty(["leans:rungs"]);
});

it("counts trips with a game's own rules, for a person a script walks", () => {
  const game = job({
    counters: [{ id: "trips", label: "Trips" }],
    rules: [{ id: "trip", when: [{ kind: "leave", place: "van", role: "me" }], do: [{ kind: "count", counter: "trips", by: 1 }] }],
  });
  const fetch = (...parts: string[]) => [...parts.map((part) => ({ kind: "pick" as const, part })), ...parts.map(() => ({ kind: "drop" as const, place: "site" }))];
  const trips = (list: ReturnType<typeof fetch>) => {
    const play = start(game, { acts: { me: list } });
    for (let i = 0; i < 1200 && play.playing(); i++) play.step(0.05);
    return [play.status().phase, play.status().counters[0]?.value];
  };
  expect(trips(fetch("bag", "spare"))).toEqual(["complete", 1]);
  expect(trips([...fetch("bag"), ...fetch("spare")])).toEqual(["complete", 2]);
});

it("says whether a second trip would help", () => {
  expect(carryRefusal({}, [], THINGS.block)).toEqual({ why: "weight", needs: 40, has: 23, alone: true });
  expect(carryRefusal({}, [THINGS.bag], THINGS.rungs)).toEqual({ why: "hands", needs: 2, has: 1, alone: false });
  expect(carryRefusal({}, [THINGS.rungs], { hands: 0, kg: 9 })).toEqual({ why: "weight", needs: 9, has: 7, alone: false });
  expect(carryRefusal({}, [], { hands: 3 })).toEqual({ why: "hands", needs: 3, has: 2, alone: true });
  expect(carryRefusal({ kg: 50 }, [], THINGS.block)).toBeNull();
  // Nobody has said what it weighs.
  expect(carryRefusal({}, [THINGS.rungs], { hands: 0 })).toBeNull();
});

it("says so with both numbers, in the project's units", () => {
  const says = (load: WalkCarryLoad, held: readonly WalkCarryLoad[] = [], units: "imperial" | "metric" = "imperial") => {
    const refusal = carryRefusal({}, held, load);
    return refusal && carryRefusalText("The spare", refusal, units);
  };
  expect(says(THINGS.block)).toBe("The spare weighs 89 lb. You can carry 50 lb");
  expect(says({ kg: 9 }, [{ hands: 1, kg: 16 }], "metric")).toBe("The spare weighs 9 kg. You can carry 7 kg more");
  expect(says(THINGS.rungs, [THINGS.meter, THINGS.bag])).toBe("The spare takes two hands, and you have one hand free");
  expect(says({ hands: 3 })).toBe("The spare takes 3 hands, and one person has two hands");
});

it("finds the fewest trips, and what never goes", () => {
  expect(tripsFor({}, [])).toEqual({ trips: [], never: [] });
  expect(tripsFor({}, names.map((n) => THINGS[n]))).toEqual({ trips: [[2, 4], [0, 1]], never: [3] });
  // Heaviest first, each where it fits, would take three: 6 + 3, 5 + 2 + 2, 2.
  const kg = [6, 5, 3, 2, 2, 2].map((each) => ({ hands: 0, kg: each }));
  expect(tripsFor({ kg: 10 }, kg).trips).toHaveLength(2);
  // Long lists stay quick, and every thing goes once.
  const many = Array.from({ length: 200 }, (_, i) => ({ hands: 1, kg: 1 + (i * 7) % 20 }));
  const { trips } = tripsFor({}, many);
  expect(trips.flat().sort((a, b) => a - b)).toEqual(many.map((_, i) => i));
  for (const trip of trips) expect(trip.reduce((sum, i) => sum + (many[i]?.kg ?? 0), 0)).toBeLessThanOrEqual(23);
});
