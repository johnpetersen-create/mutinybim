// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Sheet G-448, on its own: its game with a chase can be won, standing where
 * the robot looks gets you tagged, and the shut wardrobe hides you.
 */
import { asRevision, DEFAULT_SETTINGS, executeCommand, simulateWalkGame, walkGameProblems, withUpgradePolicy, type Command, type ModelState, type WalkMove } from "@permitzip/bim-kernel";
import { showcaseChaseGameSheet } from "../src/seed/showcase-chase-game";

const commands: readonly Command[] = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, ...showcaseChaseGameSheet()];
const model = withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, command) => {
  const result = executeCommand(m, command);
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
}, { modelId: "chase", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
const view = model.elements["view-g448-chase-game"];
const game = view?.kind === "view" ? view.props?.walkGame : undefined;
if (!game) throw new Error("G-448 should hold a game");

const play = (visitor: readonly WalkMove[], maxSeconds = 180) => simulateWalkGame(game, model.elements, { maxSeconds, people: { visitor } });
const hide = { kind: "patrol", places: ["in-wardrobe"] } as const;
const shut = { kind: "use", part: "wardrobe", interaction: "door", state: "Shut" } as const;

it("can be won by hiding each time the robot comes by", () => {
  expect(walkGameProblems(game)).toEqual([]);
  const won = play([
    hide, shut, { kind: "wait", seconds: 17 },
    { kind: "use", part: "main", interaction: "main", state: "On" },
    hide, { kind: "wait", seconds: 9 }, { kind: "patrol", places: ["mat"] },
  ]);
  expect(won).toMatchObject({ phase: "complete", missing: [], counters: [{ id: "tags", value: 0 }] });
  // Dark, then lit again.
  expect(won.log.flatMap((e) => (e.type === "look" ? [e.atmosphere.darkness] : []))).toEqual([0.8, 0]);
});

it("finds someone who leaves the wardrobe open, and nobody in a shut one", () => {
  const wait = { kind: "wait", seconds: 40 } as const;
  const tags = [[hide, wait], [hide, shut, wait]].map((visitor) => play(visitor, 40).counters[0]?.value ?? 0);
  expect(tags[0]).toBeGreaterThan(0);
  expect(tags[1]).toBe(0);
});
