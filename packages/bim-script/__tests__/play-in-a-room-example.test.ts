/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, bindWalkGame, executeCommand, WalkGamePlay, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { runScript, searchReference, sliceModel } from "../src";
import example from "../examples/play-in-a-room";

const empty: ModelState = { modelId: "play", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

it("adds a door, a character that walks through it, a chest that opens for it, and the sheet that shows them", async () => {
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:play-in-a-room" });
  if (out.kind !== "edits") throw new Error(out.kind);
  // One result, so it is kept or dropped as one.
  expect(out.batches).toHaveLength(1);
  const log = JSON.stringify(out.report?.find((r) => r.label === "What happened in 30 seconds")?.value);
  // The caretaker came, so the door and the lid opened, and they were told all is well.
  expect(log).toMatch(/door.*Open.*lid.*Open.*All in order/s);
  const types = out.batches[0]?.commands.map((c) => c.type) ?? [];
  expect(types).toEqual(expect.arrayContaining(["save_part_types", "create_sheet"]));
});

it.each([
  { side: "front", x: 6800, y: 4300 },
  { side: "left", x: 5900, y: 5300 },
])("opens from the $side and shuts only after the last visitor walks away", async ({ x, y }) => {
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:play-in-a-room" });
  if (out.kind !== "edits") throw new Error(out.kind);
  const model = withUpgradePolicy(() => true, () => out.batches.flatMap((batch) => batch.commands).reduce<ModelState>((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(m.revision + 1) };
  }, empty));
  const view = Object.values(model.elements).find((e) => e.kind === "view" && e.props?.walkGame);
  if (view?.kind !== "view" || !view.props?.walkGame) throw new Error("Missing game");
  const game = view.props.walkGame;
  const lid: string[] = [];
  const play = new WalkGamePlay(game, bindWalkGame(game, model.elements), {
    people: ["you", "you"],
    parts: {
      stateOf: () => null, readingOf: () => null,
      send: (_, use, to) => {
        if (use === "lid") lid.push(String(to));
        return null;
      },
    },
  });
  const near = { x, y, z: 0 };
  const far = { x: 5000, y: 4300, z: 0 };
  play.step(0.1, new Map([["you~1", near], ["you~2", far]]));
  expect(lid).toEqual(["Open"]);
  play.step(0.1, new Map([["you~1", near], ["you~2", { x: 7100, y: 4400, z: 0 }]]));
  play.leave("you~1");
  expect(lid).not.toContain("Shut");
  // When the last player disconnects, their stand-in stays until they rejoin.
  play.leave("you~2");
  expect(play.join("you")).toBe("you~2");
  play.step(0.1, new Map([["you~2", far]]));
  expect(lid.filter((action) => action === "Shut")).toHaveLength(1);
});

it.each([
  "game", "character", "NPC", "avatar", "chase", "trampoline", "make a character that chases people", "add an NPC to the building", "let people play in the building",
])('a search for "%s" finds how to make something people can play with', (query) => {
  expect(searchReference(query).slice(0, 6).map((hit) => hit.name)).toContain("Make something people can play with");
});
