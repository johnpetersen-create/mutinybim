// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The two example games with a chase, `haunted-gym` and `hide-and-seek`: both
 * can be won and lost, and the haunted one plays in a hall that already stands
 * with somebody else doing the chasing.
 */
import { asRevision, DEFAULT_SETTINGS, elementsOfKind, executeCommand, setPartMeshProvider, withUpgradePolicy, type ModelState, type WalkGame } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { installedFirstPartyPacks } from "@permitzip/bim-pack";
import { serverProtocol } from "@permitzip/bim-sync";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import haunted from "../examples/haunted-gym";
import seek from "../examples/hide-and-seek";
import { runScript, sliceModel, type ScriptDefinition, type ScriptOutput } from "../src";

const packs = PackSet.create([...installedFirstPartyPacks()]);
const empty: ModelState = { modelId: "chase", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

/** The script as anyone runs it: every parameter left as it comes. */
const play = (script: ScriptDefinition, model: ModelState, given: Readonly<Record<string, string>> = {}) => {
  const values = Object.fromEntries(Object.entries(script.manifest.parameters).flatMap(([key, p]) => ("default" in p && p.default !== undefined ? [[key, p.default]] : [])));
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: { ...values, ...given }, scriptHash: "sha256:chase", packs });
};
const reported = (out: ScriptOutput, label: string) => out.report?.find((r) => r.label === label)?.value;
function applied(model: ModelState, out: ScriptOutput): ModelState {
  if (out.kind !== "edits") throw new Error(out.kind);
  return withUpgradePolicy(() => true, () => out.batches.flatMap((b) => b.commands).reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, model));
}
const gameOf = (model: ModelState): WalkGame => {
  const game = elementsOfKind(model.elements, "view").find((v) => v.props?.walkGame)?.props?.walkGame;
  if (!game) throw new Error("no game was saved");
  return game;
};

it("builds the haunted gym, and it can be won, lost and played gently", async () => {
  const out = await play(haunted, empty);
  expect(reported(out, "Played well")).toMatchObject({ ended: "complete" });
  expect(reported(out, "Walking straight up to one")).toMatchObject({ tagged: expect.any(Number) });
  expect(reported(out, "The shadow appears: ordinary play, gentle play")).toEqual([true, false]);
  const game = gameOf(applied(empty, out));
  expect(game.roles.filter((r) => r.chases)).toHaveLength(2);
  expect(Object.values(game.bindings.parts ?? {})).not.toContain("");
});

it("plays the haunted game in a hall that already stands, with somebody else chasing", async () => {
  const built = applied(empty, await play(haunted, empty));
  const { parts = {}, places = {}, levels = {} } = gameOf(built).bindings;
  // Another hall gives its own ids and places as text, in metres.
  const gymPlaces = Object.entries(places).map(([name, p]) => {
    if (!p) throw new Error(`no place ${name}`);
    const [x, y, z, long, wide] = [p.x, p.y, p.z ?? 0, p.sizeMm?.x ?? 0, p.sizeMm?.y ?? 0].map((mm) => mm / 1000);
    return `${name}=${x},${y}${z ? `,${z}` : ""}${long ? `:${long}x${wide}` : ""}`;
  }).filter((text) => !text.startsWith("place-") && !text.startsWith("wardrobe")).join(";");
  const gymParts = Object.entries(parts).map(([name, id]) => `${name}=${id}`).join(";");
  const [level] = Object.values(levels);
  const out = await play(haunted, built, { name: "Robots at closing time", gymLevel: level ?? "", gymParts, gymPlaces, mascot: "builtin:avatar-robot@1", ghost: "builtin:avatar-dragon@1" });
  expect(reported(out, "Played well")).toMatchObject({ seconds: expect.any(Number) });
  const again = applied(built, out);
  const games = elementsOfKind(again.elements, "view").flatMap((v) => v.props?.walkGame ?? []);
  expect(games).toHaveLength(2);
  expect(games.map((g) => g.roles.find((r) => r.chases)?.avatar)).toEqual(expect.arrayContaining(["builtin:avatar-robot@1", "example.haunt-mascot"]));
});

it("plays hide and seek with the same words", async () => {
  const out = await play(seek, empty);
  expect(reported(out, "Behind the hedge, then home")).toMatchObject({ ended: "complete", found: 0 });
  expect(reported(out, "Standing in the open")).toMatchObject({ found: expect.any(Number) });
});
