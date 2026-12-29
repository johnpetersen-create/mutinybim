/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-fitting-loss";
import { runScript, searchReference, sliceModel } from "../src";

test("a wet study exposes three explicitly authored fitting losses on FP-608", async () => {
  expect(searchReference("fitting loss").slice(0,5).map(r=>r.name)).toContain("plumbing.wetTree");
  const model: ModelState = {modelId:"script-tee",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES),...gatedRecordFeatures()])];
  const result = await runScript(example,{slice:sliceModel(model,example.manifest.reads,[],features),values:{},scriptHash:"sha512:fp-fitting-loss"});
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0,600));
  const edits = result.batches.flatMap(b => b.commands);
  expect(edits).toContainEqual(expect.objectContaining({type:"create_sheet",number:"FP-608"}));
  expect(result.report).toEqual([expect.objectContaining({label:"Body losses",value:expect.objectContaining({
    bodies:expect.arrayContaining([
      expect.objectContaining({id:"t608-valve",state:"open",k:2,referenceIn:expect.closeTo(26.645/25.4,5)}),
      expect.objectContaining({id:"t608-size-f1",k:0.4,referenceIn:expect.closeTo(26.645/25.4,5)}),
      expect.objectContaining({id:"t608-size-f2",k:0.6,referenceIn:expect.closeTo(20.93/25.4,5)}),
    ]),receipt:expect.objectContaining({snapshotDigest:expect.stringMatching(/^sha512:/)}),
  })})]);
});
