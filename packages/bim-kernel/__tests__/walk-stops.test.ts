/** @jest-environment node */
// What a design keeps people from doing: found by trying it, listed at the end, and one way or another to get the job done.
import { bindWalkGame, simulateWalkGame, WalkGamePlay, walkGameSchema, WalkRound, type BimElement, type WalkGame, type WalkGameParts, type WalkStop } from "../src";

const at = (x: number) => ({ x, y: 0, z: 0 });
const cover: WalkStop = { id: "cover", part: "box", interaction: "door", say: "The door needs 30 in. to open. There is 14 in. to the fence.", elementIds: ["fence-1"], needsMm: 762, hasMm: 356, objectives: ["open"] };
const game = (more: Partial<WalkGame> = {}): WalkGame => ({
  version: 1, title: "Job",
  bindings: { parts: { box: "box", inside: "inside" }, places: { van: { x: 0, y: 0 }, up: { x: 5000, y: 0 }, desk: { x: -5000, y: 0 } } },
  roles: [{ id: "me", name: "Me", start: "van" }],
  objectives: [
    { id: "open", label: "Open it", role: "me", kind: "use", part: "box", interaction: "door", state: "Open" },
    { id: "look", label: "Look in", role: "me", kind: "stay", at: "up", seconds: 5, after: ["open"] },
    { id: "ask", label: "Look at the control", role: "me", kind: "reach", at: "desk" },
  ],
  ways: [{ id: "roof", label: "On the roof", objectives: ["open", "look"] }, { id: "in", label: "Inside", objectives: ["ask"] }],
  stops: [cover, { id: "wires", part: "inside", interaction: "lid", say: "Not checked: an add-on moves it.", checked: false }],
  ...more,
});
const elements = Object.fromEntries([["L1", { kind: "level", id: "L1", elevationMm: 0 }], ...["box", "inside"].map((id) => [id, { kind: "part", id, levelId: "L1", position: { x: 0, y: 0 }, rotationDeg: 0 }])]) as unknown as Record<string, BimElement>;
const start = (given: WalkGame, parts?: WalkGameParts) => {
  const play = new WalkGamePlay(walkGameSchema.parse(given), bindWalkGame(given, elements), { people: ["me"], ...(parts ? { parts } : {}) });
  play.step(0.1, new Map([["me", at(1000)]]));
  return play;
};
const states = (play: WalkGamePlay) => play.status().objectives.map((o) => o.state);

it("says what is in the way when someone tries, and nothing before", () => {
  const play = start(game());
  expect(play.status().stops).toMatchObject([{ id: "cover", foundAtSeconds: null }, { id: "wires", checked: false }]);
  expect(play.refusal("me", "box", "door")).toBe(cover.say);
  expect(states(play)).toEqual(["open", "waiting", "open"]);
  expect(play.tried("box", "door")).toBe(true);
  // What waits for it can't be done either. The other way is still there.
  expect(states(play)).toEqual(["stopped", "stopped", "open"]);
  expect(play.status()).toMatchObject({ phase: "playing", ways: [{ state: "stopped" }, { state: "open" }], stops: [{ id: "cover", elementIds: ["fence-1"], needsMm: 762, hasMm: 356, foundAtSeconds: 0.1 }, {}] });
  expect(play.marks("me").map((m) => m.objectiveId)).toEqual(["ask"]);
  play.step(1, new Map([["me", at(-5000)]]));
  expect(play.status()).toMatchObject({ phase: "complete", ways: [{ state: "stopped" }, { state: "done" }] });
});

it("never stops anyone for what couldn't be measured", () => {
  const play = start(game());
  expect(play.refusal("me", "inside", "lid")).toBeNull();
  expect(play.tried("inside", "lid")).toBe(false);
  expect(play.tried("box", "other")).toBe(false);
});

it("is over when no way is left and nothing else is to be tried", () => {
  const { ways: _one, ...only } = game();
  const play = start(only);
  play.tried("box", "door");
  expect(play.status().phase).toBe("playing");
  play.step(1, new Map([["me", at(-5000)]]));
  expect(play.status().phase).toBe("lost");
  // One way of two is enough, whatever is left of the other.
  const inside = start(game());
  inside.step(1, new Map([["me", at(-5000)]]));
  expect(inside.status()).toMatchObject({ phase: "complete", ways: [{ state: "open" }, { state: "done" }] });
});

const side: WalkStop = { id: "side", part: "box", interaction: "door", say: "There is no room to stand there and use it: the fence is in the way.", elementIds: ["fence-1"], objectives: ["left"] };
const either = (order: readonly string[], more: Partial<WalkGame> = {}): WalkGame => ({
  ...game({
    objectives: order.map((id) => ({ id, label: `Open it from the ${id}`, role: "me", kind: "use" as const, part: "box", interaction: "door", state: "Open" })),
    ways: order.map((id) => ({ id, label: id, objectives: [id] })), stops: [side],
  }), ...more,
});

it.each([[["left", "right"]], [["right", "left"]]])("can be opened from the side with room, whichever is said first: %j", (order) => {
  const play = start(either(order));
  expect(play.refusal("me", "box", "door")).toBeNull();
  expect(play.tried("box", "door", "me")).toBe(false);
  play.heard({ element: "box", use: "door", value: 1, state: "Open", cause: "used" } as never, "me");
  const done = play.status();
  expect(done).toMatchObject({ phase: "complete", stops: [{ id: "side", foundAtSeconds: null }] });
  expect(done.objectives.map(({ id, state }) => [id, state])).toEqual(order.map((id) => [id, id === "right" ? "done" : "open"]));
});

it("finds each side when neither has room, and then it is over", () => {
  const play = start(either(["left", "right"], { stops: [side, { ...side, id: "other", say: "The wall is in the way.", objectives: ["right"] }] }));
  expect(play.refusal("me", "box", "door")).toBe(side.say);
  play.tried("box", "door", "me");
  expect(play.status().phase).toBe("playing");
  expect(play.refusal("me", "box", "door")).toBe("The wall is in the way.");
  play.tried("box", "door", "me");
  expect(play.status().phase).toBe("lost");
});

it("doesn't count a cover opened from the other side as done where nobody can stand", () => {
  const play = start(either(["right", "left"], {
    objectives: [
      { id: "right", label: "Open it", role: "me", kind: "use", part: "box", interaction: "door", state: "Open" },
      { id: "look", label: "Look in", role: "me", kind: "reach", at: "up", after: ["right"] },
      { id: "there", label: "Go there", role: "me", kind: "reach", at: "desk" },
      { id: "left", label: "Open it there", role: "me", kind: "use", part: "box", interaction: "door", state: "Open", after: ["there"] },
    ],
    ways: [{ id: "right", label: "Right", objectives: ["right", "look"] }, { id: "left", label: "Left", objectives: ["there", "left"] }],
  }), { stateOf: () => "Open", readingOf: () => null, send: () => null });
  play.heard({ element: "box", use: "door", value: 1, state: "Open", cause: "used" } as never, "me");
  play.step(1, new Map([["me", at(-5000)]]));
  expect(play.status()).toMatchObject({ phase: "playing", ways: [{ state: "open" }, { state: "open" }] });
  expect(states(play)).toEqual(["done", "open", "done", "open"]);
});

it("is found by a game played without a viewer", () => {
  const { ways: _one, ...only } = game({ objectives: game().objectives?.slice(0, 2) ?? [] });
  expect(simulateWalkGame(only, elements)).toMatchObject({ phase: "lost", stops: [{ id: "cover" }, { foundAtSeconds: null }] });
  expect(simulateWalkGame(only, elements).stops?.[0]?.foundAtSeconds).not.toBeNull();
});

it("is found by the computer's people too, when a thing is too heavy to bring", () => {
  const { ways: _ways, ...job } = game({
    carries: {}, items: [{ part: "box", name: "Box", hands: 2, kg: 45, at: "desk" }],
    objectives: [{ id: "bring", label: "Bring it", role: "me", kind: "bring", part: "box", at: "up" }],
    stops: [{ id: "heavy", part: "box", say: "Box weighs 100 lb. You can carry 50 lb.", objectives: ["bring"] }],
  });
  expect(simulateWalkGame(job, elements)).toMatchObject({ phase: "lost", objectives: [{ state: "stopped" }], stops: [{ id: "heavy", foundAtSeconds: expect.any(Number) }] });
});

describe("something light that can't be brought where it should go", () => {
  const stop: WalkStop = { id: "blocked", part: "box", say: "The hatch is 20 in. wide. The box needs 22 in.", objectives: ["bring"] };
  const bring = { id: "bring", label: "Bring it", role: "me", kind: "bring", part: "box", at: "up" } as const;
  const job = (more: Partial<WalkGame> = {}) => { const { ways: _ways, ...rest } = game({ items: [{ part: "box", name: "Box", kg: 1, at: "van" }], objectives: [bring], stops: [stop], ...more }); return rest; };

  it.each([[{}], [{ carries: {} }]])("stays where it is for people and for the computer's people: %j", (carries) => {
    const play = start(job(carries));
    // It looks like anything else until someone tries it.
    expect(play.reachable("me")).toMatchObject({ partId: "box" });
    expect(play.status().stops).toMatchObject([{ foundAtSeconds: null }]);
    expect(play.pickUp("me", "box")).toBe(false);
    expect([play.carriedBy("me"), play.status().phase, states(play)]).toEqual([null, "lost", ["stopped"]]);
    expect(simulateWalkGame(job(carries), elements)).toMatchObject({ phase: "lost", objectives: [{ state: "stopped" }], stops: [{ id: "blocked", foundAtSeconds: expect.any(Number) }] });
  });

  it("can't be taken once someone found it either, while something else is left to do", () => {
    const play = start(job({ objectives: [bring, { id: "ask", label: "Ask", role: "me", kind: "reach", at: "desk" }] }));
    expect([play.pickUp("me", "box"), play.pickUp("me", "box"), play.status().phase]).toEqual([false, false, "playing"]);
  });

  it("can be taken when nobody could measure it, when it only can't be stood up, or when it also goes somewhere else", () => {
    const free: Partial<WalkGame>[] = [
      { stops: [{ ...stop, checked: false }] }, { stops: [{ ...stop, objectives: [] }] },
      // Not open yet, and still theirs to bring.
      { objectives: [bring, { id: "ask", label: "Ask", role: "me", kind: "reach", at: "desk" }, { ...bring, id: "there", at: "desk", after: ["ask"] }] },
    ];
    for (const more of free) {
      const play = start(job(more));
      expect([play.pickUp("me", "box"), play.carriedBy("me")?.partId]).toEqual([true, "box"]);
    }
    expect(simulateWalkGame(job(free[0]), elements).phase).toBe("complete");
    expect(simulateWalkGame(job(free[1]), elements).phase).toBe("complete");
  });
});

it("is found for everyone in the round", () => {
  const given = walkGameSchema.parse(game({ roles: [{ id: "me", name: "Me", start: "van", many: 2 }] }));
  const line: (() => void)[] = [];
  let now = 0;
  const rounds: WalkRound[] = [0, 1].map((i) => new WalkRound(given, {
    fresh: () => new WalkGamePlay(given, bindWalkGame(given, elements)), reset: () => undefined,
    send: (said, runs) => line.push(() => rounds.forEach((to, n) => { if (n !== i) to.hear(`page${i}`, said, runs, now); })),
  }, `page-${i}`, () => `r${i}`));
  const run = (seconds: number) => {
    for (const end = now + seconds * 1000; now < end;) {
      now += 50;
      for (const say of line.splice(0)) say();
      rounds.forEach((r) => r.step(0.05, new Map([["", at(1000)]]), now));
    }
  };
  const [here, there] = rounds;
  here?.begin("me", 0);
  run(1);
  there?.begin("me", now);
  run(1);
  expect(there?.tried("inside", "lid", now)).toBe(false);
  expect(there?.tried("box", "door", now)).toBe(true);
  run(1);
  for (const round of rounds) {
    const play = round.now();
    expect(play && states(play)).toEqual(["stopped", "stopped", "open"]);
    expect(play?.status().stops?.[0]?.foundAtSeconds).toBeGreaterThan(1);
  }
});

it("names only what the game has", () => {
  const broken = walkGameSchema.safeParse(game({ ways: [{ id: "x", label: "X", objectives: ["none"] }], stops: [{ ...cover, part: "gone" }] }));
  expect(broken.error?.issues.map(({ path, message }) => `${path.join(".")}: ${message}`)).toEqual([`ways.0.objectives.0: the game has no objective "none"`, `stops.0.part: "gone" isn't in bindings.parts`]);
});
