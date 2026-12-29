/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRE_PROTECTION_ADDON } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-tee-study";
import { discoveryTopic, kitTopic, runScript, searchReference, sliceModel } from "../src";

test("a script authors a native pair, reports both paths and prints a separate study", async () => {
  const name = "fire_protection.prepare_tee";
  expect(kitTopic(name)).toBeNull();
  expect(withPackSet(PackSet.create([FIRE_PROTECTION_ADDON]), () => discoveryTopic(name))).toMatchObject({kind:"read",name});
  expect(searchReference("tee loss").slice(0,5).map(r=>r.name)).toContain("plumbing.markWetTee");
  const model: ModelState = {modelId:"script-tee",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS};
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES),...gatedRecordFeatures()])];
  const result = await runScript(example,{slice:sliceModel(model,example.manifest.reads,[],features),values:{},scriptHash:"sha512:fp-tee-study"});
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0,600));
  const edits = result.batches.flatMap(b => b.commands);
  expect(edits).toContainEqual(expect.objectContaining({type:"place_part",partId:"fp-tee-study-t603-arm-f1"}));
  expect(edits).toContainEqual(expect.objectContaining({type:"create_sheet",number:"FP-603"}));
  expect(result.report).toEqual([expect.objectContaining({label:"Tee losses",value:expect.objectContaining({
    geometry:expect.stringMatching(/^sha512:/),
    paths:expect.arrayContaining(["main","branch"].map(role=>expect.objectContaining({
      role,k:role==="main"?0.35:1.25,source:"Synthetic T1",psi:expect.any(Number),flowGpm:expect.any(Number),
    }))),receipt:expect.objectContaining({snapshotDigest:expect.stringMatching(/^sha512:/)}),
  })})]);
});
