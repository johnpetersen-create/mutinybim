/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRE_PROTECTION_ADDON } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-supply-study";
import { discoveryTopic, kitTopic, runScript, searchReference, sliceModel } from "../src";

test("the entry supply script exposes the native read and compares both pressures", async () => {
  const name = "fire_protection.prepare_supply";
  expect(kitTopic(name)).toBeNull();
  expect(withPackSet(PackSet.create([FIRE_PROTECTION_ADDON]), () => discoveryTopic(name))).toMatchObject({kind:"read",name});
  expect(searchReference("supply curve").slice(0,5).map(r=>r.name)).toContain("plumbing.markWetSupply");
  const model: ModelState = {modelId:"script-supply",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES),...gatedRecordFeatures()])];
  const result = await runScript(example,{slice:sliceModel(model,example.manifest.reads,[],features),values:{},scriptHash:"fp-supply-study-test"});
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0,600));
  const edits = result.batches.flatMap(b => b.commands);
  expect(edits).toContainEqual(expect.objectContaining({type:"place_part",partId:"fp-supply-ex-fp605"}));
  expect(edits).toContainEqual(expect.objectContaining({type:"create_sheet",number:"FP-605"}));
  expect(result.report).toMatchObject([{label:"Entry supply",value:{
    curve:{id:"fp-supply-ex-fp605",entryId:"s605-main-s1",source:"Synthetic S1",
      status:"evaluated",staticPsi:35,residualPsi:18,residualGpm:50,availablePsi:expect.any(Number),
      entryPsi:expect.any(Number),marginPsi:expect.any(Number),omittedTeeIds:[]},
    receipt:{snapshotDigest:expect.stringMatching(/^sha512:/)},
  }}]);
});
