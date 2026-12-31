/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-study-forms";
import { runScript, searchReference, sliceModel } from "../src";

test("a synthetic wet study places three bound forms on FP-606", async () => {
  expect(searchReference("fp_loss_detail").slice(0,5).map(r=>r.name)).toContain("documents.formSchedule");
  const model: ModelState = {modelId:"script-forms",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES),...gatedRecordFeatures()])];
  const result = await runScript(example,{slice:sliceModel(model,example.manifest.reads,[],features),values:{},scriptHash:"sha512:fp-study-forms"});
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0,600));
  const edits = result.batches.flatMap(b => b.commands);
  expect(edits).toContainEqual(expect.objectContaining({type:"create_sheet",number:"FP-606"}));
  for(const kind of ["fp_balanced_study","fp_loss_detail","fp_minimum_demand"]) {
    expect(edits).toContainEqual(expect.objectContaining({type:"create_view",props:expect.objectContaining({
      formSchedule:expect.objectContaining({kind,elementId:"ex-fp606"}),
    })}));
  }
  expect(result.report).toMatchObject([{label:"Working study",value:{receipt:{
    snapshotDigest:expect.stringMatching(/^sha512:/),
    studyDigest:expect.stringMatching(/^sha512:/),
    resultDigest:expect.stringMatching(/^sha512:/),
  }}}]);
});
