/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, validateModel, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/opposed-pipe-branches";
import { runScript, searchReference, sliceModel } from "../src";

const empty: ModelState = { modelId: "script-opposed", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

test("the example joins each pair of opposed branches to one cross", async () => {
  const result = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], features), values: {}, scriptHash: "sha256:opposed" });
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0, 900));
  const after = withUpgradePolicy(() => true, () => result.batches.reduce<ModelState>((m, command) => {
    const applied = executeCommand(m, command);
    if (!applied.ok) throw Error(applied.error.message);
    return { ...applied.model, revision: asRevision(m.revision + 1) };
  }, empty));
  const crosses = Object.values(after.elements).flatMap((e) => (e.kind === "run_fitting" && e.host ? [{ family: e.family, sizes: e.ports.map((p) => (p.size.shape === "pipe" ? Math.round((p.size.nominalMm / 25.4) * 1000) / 1000 : 0)) }] : []));
  expect(crosses).toEqual(expect.arrayContaining([{ family: "pipe.gas.cross", sizes: [1, 0.75] }, { family: "pipe.cross", sizes: [2, 1.5] }]));
  expect(crosses).toHaveLength(2);
  expect(validateModel(after)).toEqual([]);
});

test("a search for the reported problem finds how to do it", () => {
  expect(searchReference("two branches opposite sides of a pipe main same point cross").slice(0, 8).map((r) => r.name)).toContain("routes.branch");
});
