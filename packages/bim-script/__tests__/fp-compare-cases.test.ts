/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-compare-cases";
import { runScript, searchReference, sliceModel } from "../src";

test("a script compares unsaved cases and only draws the tree as modeled", async () => {
  for (const query of ["compare cases", "fire_protection.compare_cases"])
    expect(searchReference(query).slice(0, 5).map(r => r.name)).toContain("plumbing.compareWetCases");
  const model: ModelState = { modelId: "script-cases", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const result = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], features), values: {}, scriptHash: "sha512:fp-compare-cases" });
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0, 600));
  const change = { entryPsi: expect.any(Number), marginPsi: expect.any(Number) };
  expect(result.report).toMatchObject([{ label: "Cases", value: [
    { label: "As modeled", change: null, perPsi: null, withheld: null },
    { label: "B at 15 psi", change, perPsi: { headId: "T612-B", fromPsi: 10, toPsi: 15 }, withheld: null },
    { label: "Both at 15 psi", change, perPsi: null, withheld: "SEVERAL_CHANGES" },
  ] }]);
  const edits = result.batches.flatMap(b => b.commands);
  expect(edits.filter(c => c.type === "place_part").map(c => c.partType?.typeValues.fp_min_psi).filter(psi => psi !== undefined).sort()).toEqual([10, 7]);
  expect(edits).toContainEqual(expect.objectContaining({ type: "create_view", props: expect.objectContaining({
    formSchedule: expect.objectContaining({ kind: "fire_protection.minimum_cases", elementId: "ex-fp615" }),
  }) }));
});
