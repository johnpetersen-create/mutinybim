/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { bindWalkGame, isWalkSeatOf, simulateWalkGame, WalkGamePlay, walkGameProblems, walkGameSchema, walkRoleOf, type BimElement, type RunPoint, type WalkGame, type WalkGameEffect } from "../src";

const floor = { floor: { kind: "level", id: "floor", name: "Floor", elevationMm: 0 } } as unknown as Record<string, BimElement>;
const thing = (id: string) => ({ [id]: { kind: "part", id, typeId: "t", levelId: "floor", position: { x: 1000, y: 0 }, rotationDeg: 0, values: {} } }) as unknown as Record<string, BimElement>;
const at = (x: number, y = 0): RunPoint => ({ x, y, z: 0 });
const feet = (who: Record<string, number>) => new Map(Object.entries(who).map(([id, x]) => [id, at(x)]));
const game = (more: Partial<WalkGame> = {}): WalkGame => {
  const { bindings, ...rest } = more;
  return walkGameSchema.parse({
    version: 1, title: "Round", roles: [{ id: "player", name: "Player", start: "start", many: 3 }], ...rest,
    bindings: { levels: { floor: "floor" }, ...bindings, places: { start: { level: "floor", x: 0, y: 0 }, far: { level: "floor", x: 5000, y: 0 }, ...bindings?.places } },
  });
};
const playing = (g: WalkGame, people: string[] = [], elements = floor) => new WalkGamePlay(g, bindWalkGame(g, elements), { people });
const types = (effects: readonly WalkGameEffect[]) => effects.map((e) => e.type);

describe("several people in one role", () => {
  it("seats as many as the role takes, each by their own name, and no one twice", () => {
    const play = playing(game());
    expect(play.players()).toEqual([{ id: "player~1", role: "player", name: "Player", npc: true }]);
    // The first takes over from the NPC.
    expect([play.join("player"), play.join("player"), play.join("player"), play.join("player")]).toEqual(["player~1", "player~2", "player~3", null]);
    expect(play.free()).toEqual([]);
    play.leave("player~2");
    expect(play.join("player")).toBe("player~4");
    expect([walkRoleOf("player~4"), isWalkSeatOf("player", "player~4"), isWalkSeatOf("player~1", "player~4"), isWalkSeatOf("play", "player~4")]).toEqual(["player", true, false, false]);
  });

  it("keeps a role one person plays under its own name", () => {
    const play = playing(game({ roles: [{ id: "me", name: "Me", start: "start" }, { id: "host", name: "Host", start: "far", npc: true }] }));
    expect(play.free()).toEqual(["me"]);
    expect([play.join("host"), play.join("me"), play.join("me")]).toEqual([null, "me", null]);
  });

  it("tells who did what, and lets a rule mean anyone in the role", () => {
    const g = game({ rules: [{ id: "in", when: [{ kind: "enter", place: "far", role: "player" }], do: [{ kind: "move", place: "start" }] }] });
    const play = playing(g, ["player", "player"]);
    play.step(0.1, feet({ "player~1": 0, "player~2": 4000 }));
    const moved = play.step(0.1, feet({ "player~1": 0, "player~2": 4900 }));
    expect(moved).toMatchObject([{ type: "move", role: "player~2" }]);
  });

  it("shares the role's objectives, and two people waiting there are no faster than one", () => {
    const g = game({ objectives: [{ id: "wait", label: "Wait", role: "player", kind: "stay", at: "far", seconds: 4 }] });
    const play = playing(g, ["player", "player"]);
    for (let i = 0; i < 20; i++) play.step(0.1, feet({ "player~1": 5000, "player~2": 5000 }));
    expect(play.status().objectives[0]?.progress).toBeCloseTo(0.5, 5);
    for (let i = 0; i < 21; i++) play.step(0.1, feet({ "player~1": 5000, "player~2": 0 }));
    expect(play.status().phase).toBe("complete");
  });

  it("an NPC follows the nearest of them", () => {
    const g = game({ roles: [{ id: "player", name: "Player", start: "start", many: 2 }, { id: "dog", name: "Dog", start: "start", npc: true, speedMmPerSec: 1000, does: [{ kind: "follow", role: "player", nearMm: 500 }] }] });
    const play = playing(g, ["player", "player"]);
    for (let i = 0; i < 10; i++) play.step(0.1, feet({ "player~1": -9000, "player~2": 6000 }));
    expect(play.npc("dog")?.at.x).toBeCloseTo(1000, 3);
  });
});

describe("what is each person's own, and what is everybody's", () => {
  const point: WalkGame["rules"] = [{ id: "point", when: [{ kind: "enter", place: "far" }], do: [{ kind: "count", counter: "score", by: 1 }] }, { id: "top", when: [{ kind: "counter", counter: "score", atLeast: 2 }], do: [{ kind: "say", text: "Two" }] }];
  const inOut = (play: WalkGamePlay, who: string, other: string) => [...play.step(0.1, feet({ [who]: 5000, [other]: 0 })), ...play.step(0.1, feet({ [who]: 0, [other]: 0 }))];

  it("one score for everybody unless the game says otherwise", () => {
    const play = playing(game({ rules: point }), ["player", "player"]);
    inOut(play, "player~1", "player~2");
    expect(types(inOut(play, "player~2", "player~1"))).toEqual(["say"]);
    expect(play.status().score).toBe(2);
    expect(play.status().each).toBeUndefined();
  });

  it("a score each: a rule reads the score of whoever set it off", () => {
    const play = playing(game({ rules: point, scoreEach: true }), ["player", "player"]);
    expect(types([...inOut(play, "player~1", "player~2"), ...inOut(play, "player~2", "player~1")])).toEqual([]);
    expect(types(inOut(play, "player~2", "player~1"))).toEqual(["say"]);
    expect(play.status()).toMatchObject({ score: 3, each: { "player~1": { score: 1 }, "player~2": { score: 2 } } });
  });

  it("a thing is held by who carries it, or by all when the game says it is the team's", () => {
    const held = (team: boolean) => {
      const g = game({ bindings: { parts: { key: "key", door: "door" } }, items: [{ part: "key", name: "Key", team }], locks: [{ part: "door", if: [{ kind: "holds", part: "key" }] }] });
      const play = playing(g, ["player", "player"], { ...floor, ...thing("key"), ...thing("door") });
      play.step(0.1, feet({ "player~1": 1000, "player~2": 4000 }));
      expect(play.pickUp("player~1")).toBe(true);
      return [play.refusal("player~1", "door", "open"), play.refusal("player~2", "door", "open")];
    };
    expect(held(false)).toEqual([null, "Locked"]);
    expect(held(true)).toEqual([null, null]);
  });
});

describe("coming and going halfway", () => {
  const g = game({
    bindings: { parts: { key: "key" } }, items: [{ part: "key", name: "Key" }],
    roles: [{ id: "cook", name: "Cook", start: "start", speedMmPerSec: 1000 }, { id: "player", name: "Player", start: "start", many: 2 }],
    objectives: [{ id: "go", label: "Go", role: "cook", kind: "reach", at: "far" }, { id: "then", label: "Then", role: "cook", kind: "stay", at: "start", seconds: 2, after: ["go"] }],
  });
  const model = { ...floor, ...thing("key") };

  it("someone takes over from the NPC where it stands, and it goes on from where they stop", () => {
    const play = playing(g, [], model);
    for (let i = 0; i < 20; i++) play.step(0.1);
    expect(play.join("cook")).toBe("cook");
    expect(play.step(0)).toMatchObject([{ type: "move", role: "cook", at: { x: expect.closeTo(2000) } }]);
    expect(play.npc("cook")).toBeNull();
    for (let i = 0; i < 10; i++) play.step(0.1, feet({ cook: 3000 }));
    play.leave("cook");
    for (let i = 0; i < 9; i++) play.step(0.1);
    expect(play.npc("cook")?.at.x).toBeCloseTo(3900, 0);
    for (let i = 0; i < 90; i++) play.step(0.1);
    expect(play.status().phase).toBe("complete");
  });

  it.each(["free", "busy", "left", "replaced"] as const)("undo restores a deleted item only to its original free hand (%s)", (hand) => {
    const both = game({ bindings: { parts: { key: "key", bag: "bag" } }, items: [{ part: "key", name: "Key" }, { part: "bag", name: "Bag" }] });
    const full = { ...model, ...thing("bag") };
    const play = playing(both, ["player", "player"], full);
    const id = "player~2";
    play.step(0.1, feet({ [id]: 1000 }));
    expect(play.pickUp(id, "key")).toBe(true);
    const absent = { ...floor, ...thing("bag") };
    const removed = playing(both, [], absent);
    removed.goOnFrom(play);
    expect(removed.carriedBy(id)).toBeNull();
    const next = playing(both, [], absent);
    next.restore(removed.save(), removed.secondsPlayed());
    next.step(0.1, feet({ [id]: 1000 }));
    if (hand === "busy") expect(next.pickUp(id, "bag")).toBe(true);
    if (hand === "left") next.leave(id);
    const undo = playing(hand === "replaced" ? game({ items: both.items ?? [], bindings: { parts: { key: "different", bag: "bag" } } }) : both, [], { ...full, ...thing("different") });
    undo.goOnFrom(next);
    expect(undo.carriedBy(id)?.partId ?? null).toBe(hand === "free" ? "key" : hand === "busy" ? "bag" : null);
    if (hand === "free") expect(undo.itemAt("key")).toBeNull();
    else expect(undo.itemAt("key")).toEqual(at(1000));
    if (hand === "left") expect(undo.players().some((p) => p.id === id)).toBe(false);
  });

  it("whoever leaves puts down what they carry", () => {
    const play = playing(g, ["cook", "player", "player"], model);
    play.step(0.1, feet({ cook: 1000, "player~1": 0, "player~2": 1000 }));
    expect(play.pickUp("player~2")).toBe(true);
    play.step(0.1, feet({ cook: 1000, "player~1": 0, "player~2": 3000 }));
    play.leave("player~2");
    expect(play.itemAt("key")).toMatchObject({ x: 3000 });
    expect(play.players().map((p) => p.id)).toEqual(["cook", "player~1"]);
    // An NPC that takes over with something nobody asked for would be stuck holding it.
    play.step(0.1, feet({ cook: 3000, "player~1": 0 }));
    expect(play.pickUp("cook")).toBe(true);
    play.leave("cook");
    expect(play.itemAt("key")).toMatchObject({ x: 3000 });
  });
});

it("says so when a role is both an NPC's and many people's", () => {
  expect(walkGameProblems({ ...game(), roles: [{ id: "a", name: "A", start: "start", npc: true, many: 2 }] })).toMatchObject([{ path: ["roles", 0, "many"] }]);
  expect(simulateWalkGame(game(), floor, { maxSeconds: 1 }).phase).toBe("playing");
});
