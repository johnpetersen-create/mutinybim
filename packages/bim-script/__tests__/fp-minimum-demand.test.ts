/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, elementsOfKind, evaluateFormSchedule, executeCommand, gatedRecordFeatures, sheetProof, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-minimum-demand";
import { runScript, searchReference, sliceModel } from "../src";

test("the script kit declares a metric sprinkler and prints its saved per-outlet minimum", async () => {
  const empty: ModelState = { modelId: "script-fp", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  expect(searchReference("sprinkler minimum pressure").slice(0, 5).map(r => r.name)).toContain("parts.fpDeviceType");
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const result = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], features), values: {}, scriptHash: "sha256:fp-minimum" });
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0, 600));
  const m = withUpgradePolicy(() => true, () => result.batches.reduce((model, command) => {
    const applied = executeCommand(model, command);
    if (!applied.ok) throw Error(applied.error.message);
    return { ...applied.model, revision: asRevision(model.revision + 1) };
  }, empty));
  const view = elementsOfKind(m.elements, "view").find(v => v.props?.formSchedule);
  const form = view?.props?.formSchedule;
  if (!form) throw Error("Missing sprinkler schedule");
  expect(evaluateFormSchedule(m, form).grid.rows).toEqual([["EX-FP-1", "ex-fp-s1", "sprinkler", "5.55", "7.25", "14.94"]]);
  const sheet = elementsOfKind(m.elements, "sheet")[0];
  if (!sheet) throw Error("Missing sheet");
  expect(sheetProof(m, sheet.id, { projectName: "Sample" }).findings).toEqual([]);
});
