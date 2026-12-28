/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, executeCommand, walkStart, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { runScript, searchReference, sliceModel } from "../src";
import example from "../examples/meeting-lobby";

const run = (model: ModelState) => runScript(example, {
  slice: sliceModel(model, example.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "sha256:meeting-lobby",
});

it("builds a room with eight distinct Walk arrivals and never adds another over an existing building", async () => {
  const empty: ModelState = { modelId: "personal", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const start = executeCommand(empty, { type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 });
  if (!start.ok) throw new Error(start.error.message);
  const out = await run(start.model);
  if (out.kind !== "edits") throw new Error(out.kind);
  expect(out.batches).toHaveLength(1);
  const model = withUpgradePolicy(() => true, () => out.batches.flatMap((batch) => batch.commands).reduce<ModelState>((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(m.revision + 1) };
  }, start.model));
  const kinds = Object.values(model.elements).map((e) => e.kind);
  expect(kinds.filter((kind) => kind === "level")).toHaveLength(1);
  expect(kinds.filter((kind) => kind === "wall")).toHaveLength(4);
  expect(kinds).toEqual(expect.arrayContaining(["slab", "ceiling", "sheet"]));
  const arrivals = Array.from({ length: 8 }, (_, place) => walkStart(model.elements, { place }));
  expect(arrivals.every((start) => start && start.at.x > 400 && start.at.x < 8600 && start.at.y > 400 && start.at.y < 6600)).toBe(true);
  expect(new Set(arrivals.map((start) => JSON.stringify(start?.at))).size).toBe(8);
  const again = await run(model);
  if (again.kind !== "edits") throw new Error(again.kind);
  expect(again.batches.flatMap((batch) => batch.commands)).toHaveLength(0);
  expect(JSON.stringify(again)).toContain("press Meet");
});

it.each(["personal lobby", "OAC meeting", "project review"])("finds the meeting workflow for %s", (query) => {
  expect(searchReference(query)[0]?.name).toBe("Meet in a project or make a personal meeting lobby");
});
