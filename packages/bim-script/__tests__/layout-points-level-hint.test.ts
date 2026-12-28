/**
 * @jest-environment node
 *
 * documents.layoutPoints names the real cause when its level isn't found. A
 * script that already reads the levels was told "Add levels: true to reads"
 * on a model with no "Level 1" (the layout-points example on an empty model),
 * which sends the author after a setting they already have. With the levels
 * read, the refusal now lists the levels there are (or says there are none
 * yet and how to make one); only a script that didn't read the levels is
 * told to read them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, freezeElements, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { sliceReader } from "../src/slice";
import { defineScript, documents, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

const empty: ModelState = { modelId: "layout-points-level-hint", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function withLevels(...names: string[]): ModelState {
  let model = empty;
  names.forEach((name, i) => {
    const made = withFeatures(() => executeCommand(model, { type: "create_level", levelId: `L${i + 1}`, name, elevationMm: i * 3000 }));
    if (!made.ok) throw new Error(made.error.message);
    model = made.model;
  });
  return model;
}

async function layoutOn(model: ModelState, reads: ScriptReads, level = "Level 1") {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      ctx.report("Points", documents.layoutPoints(ctx, { level, include: ["grid_intersections", "sleeves"] }).points.length);
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
  return withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:layout-points-level-hint" }));
}

const reading: ScriptReads = { levels: true, kinds: ["site", "grid", "wall", "opening"] };

describe("documents.layoutPoints: a level that isn't found", () => {
  it("on a model with no levels, says there are none and how to make one, not to read the levels it already reads", async () => {
    const run = layoutOn(empty, reading);
    await expect(run).rejects.toThrow(/none yet \(make one with building\.level\)/);
    await expect(layoutOn(empty, reading)).rejects.not.toThrow(/Add levels: true to reads/);
  });

  it("on a model with other levels, lists them", async () => {
    await expect(layoutOn(withLevels("Ground", "Roof"), reading)).rejects.toThrow(/L1 \("Ground"\), L2 \("Roof"\)/);
  });

  it("still tells a script that didn't read the levels to read them", async () => {
    await expect(layoutOn(withLevels("Level 1"), { kinds: ["grid", "wall", "opening"] })).rejects.toThrow(/Add levels: true to reads/);
  });

  it("still finds the level by name or id when it is there", async () => {
    await expect(layoutOn(withLevels("Level 1"), reading)).resolves.toBeDefined();
    await expect(layoutOn(withLevels("Level 1"), reading, "L1")).resolves.toBeDefined();
    await expect(layoutOn(withLevels("Level 1"), reading, " level 1 ")).resolves.toBeDefined();
  });
});

it("uses the current kind index for levels, listed kinds and part types without enumerating the working copy", () => {
  const model = withLevels("Ground", "Roof");
  const slice = sliceModel(model, { ...reading, partTypes: ["*"] }, [], SERVER_FEATURES);
  const elements = freezeElements(model.elements);
  let current = { ...model, elements };
  const reader = sliceReader(slice, () => current);
  const values = jest.spyOn(Object, "values");
  try {
    expect(reader.levels().map((l) => l.name)).toEqual(["Ground", "Roof"]);
    expect(reader.ofKind("level")).toHaveLength(2);
    expect(reader.partTypes()).toEqual([]);
    expect(values.mock.calls.some(([record]) => record === elements)).toBe(false);
    current = { ...model, elements: freezeElements(empty.elements) };
    expect(reader.levels()).toEqual([]);
    expect(() => reader.ofKind("door")).toThrow(/reads/);
  } finally {
    values.mockRestore();
  }
});
