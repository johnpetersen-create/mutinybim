/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** A game's rules hear of doors and dials that no game put there, through the one event feed a walk has, each thing once. */
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import { bindWalkGame, exampleFoldingLeaves, PartPlay, simulateWalkGame, usablesOf, WalkGamePlay, walkGameSchema, type UseEvent } from "../src";
import { PackSet, withPackSet } from "../src/packs";
import { twoLevels } from "./a13a-fixtures";

const PACKS = PackSet.create([ARCHITECTURE_PACK, MECHANICAL_PACK]);

/** A plain wall with a plain door in it, and a thermostat: nothing about a game. */
function office() {
  const m = twoLevels("office");
  m.ok({ type: "create_element_type", typeId: "leaf", name: "Leaf", classId: "arch.door", forKinds: ["opening"] });
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } });
  m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", hostId: "wall", s: 1000, side: 1, typeId: "leaf", size: { widthMm: 900, heightMm: 2100 } });
  const { positions: _parked, interactions: _none, ...plain } = exampleFoldingLeaves();
  m.ok({ type: "place_part", partId: "t1", typeId: "t-type", partType: { ...plain, familyName: "Wall thermostat" }, levelId: "L1", position: { x: 2500, y: 500 } });
  return m.head.elements;
}

const game = walkGameSchema.parse({
  version: 1, title: "Warm up",
  bindings: { levels: { floor: "L1" }, parts: { door: "d1", dial: "t1" }, places: { start: { level: "floor", x: 0, y: 1000 } } },
  roles: [{ id: "me", name: "Me", start: "start" }],
  counters: [{ id: "opened", name: "Opened" }, { id: "warm", name: "Warm" }, { id: "mine", name: "By me" }],
  locks: [{ part: "dial", if: [{ kind: "state", part: "door", interaction: "door", state: "Open" }], say: "Open the door first" }],
  rules: [
    { id: "open", when: [{ kind: "state", part: "door", interaction: "door", state: "Open" }], do: [{ kind: "count", counter: "opened", by: 1 }] },
    { id: "warm", when: [{ kind: "reading", part: "dial", interaction: "thermostat", atLeast: 74 }], do: [{ kind: "count", counter: "warm", by: 1 }] },
    { id: "mine", when: [{ kind: "used", part: "door" }], do: [{ kind: "count", counter: "mine", by: 1 }] },
  ],
});

/** One person's walk with the game on, wired as a viewer wires it. */
function walk() {
  const elements = office();
  const events: UseEvent[] = [];
  const parts = new PartPlay((id) => { const uses = usablesOf(elements, id); return uses.length > 0 ? { uses, values: {} } : null; }, () => ["d1", "t1"], (event) => { events.push(event); play.heard(event, "me"); });
  const play: WalkGamePlay = new WalkGamePlay(game, bindWalkGame(game, elements), { parts, people: ["me"] });
  play.step(0.1);
  const counts = () => Object.fromEntries(play.status().counters.map((c) => [c.id, c.value]));
  return { parts, play, events, counts };
}

it("a door and a thermostat each set a rule off, and a lock holds on both", () => {
  withPackSet(PACKS, () => {
    const { parts, play, counts } = walk();
    expect(play.refusal("me", "t1", "thermostat")).toBe("Open the door first");
    expect(parts.use("d1", "door")).toBe(true);
    expect(counts()).toMatchObject({ opened: 1, warm: 0 });
    expect(play.refusal("me", "t1", "thermostat")).toBeNull();
    parts.use("t1", "thermostat");
    expect(counts()).toMatchObject({ warm: 0 });
    parts.use("t1", "thermostat");
    expect(counts()).toMatchObject({ opened: 1, warm: 1 });
  });
});

it("counts someone else's press once however often it is told, and never what a newcomer is told of", () => {
  withPackSet(PACKS, () => {
    const one = walk();
    one.parts.use("d1", "door", 1, "peer");
    one.parts.use("d1", "door", 1, "peer");
    // Two people open it in the same moment: one door opened, though this hand did press.
    one.parts.use("d1", "door", 1);
    expect(one.events.map((e) => [e.cause, e.still ?? false])).toEqual([["peer", false], ["peer", true], ["used", true]]);
    expect(one.counts()).toMatchObject({ opened: 1, mine: 1 });

    const late = walk();
    for (const state of one.parts.states()) expect(late.parts.place(state)).toBe(true);
    // The press that the welcome already covered arrives after it.
    late.parts.use("d1", "door", 1, "peer");
    expect(late.parts.stateOf("d1", "door")).toBe("Open");
    expect(late.counts()).toMatchObject({ opened: 0, mine: 0 });
  });
});

it("a rule turns a dial and opens a door, in a script as on a walk", () => {
  withPackSet(PACKS, () => {
    const auto = walkGameSchema.parse({ ...game, locks: [], rules: [
      { id: "heat", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "set", part: "dial", interaction: "thermostat", to: 80 }] },
      { id: "let-in", when: [{ kind: "reading", part: "dial", interaction: "thermostat", atLeast: 78, atMost: 82 }], do: [{ kind: "set", part: "door", interaction: "door", state: "Open" }] },
      { id: "won", when: [{ kind: "state", part: "door", interaction: "door", state: "Open" }], if: [{ kind: "reading", part: "dial", interaction: "thermostat", atLeast: 80 }], do: [{ kind: "end", won: true }] },
    ] });
    const played = simulateWalkGame(auto, office());
    expect(played.phase).toBe("complete");
    expect(played.log.filter((e) => e.type === "state")).toMatchObject([{ partId: "t1", state: "80" }, { partId: "d1", state: "Open" }]);
  });
});
