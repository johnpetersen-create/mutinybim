/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRE_PROTECTION_ADDON } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-wet-tree";
import { discoveryTopic, kitTopic, runScript, searchReference, sliceModel } from "../src";

test("find the pin and wet read by ID and evaluate a connected working tree", async () => {
  for (const query of ["fire_protection.hydraulic_schedule","fire_protection.hydraulic_pin","wet tree"]) {
    expect(searchReference(query).slice(0,5).map(r=>r.name)).toContain("plumbing.wetTree");
  }
  for (const name of ["fire_protection.hydraulic_schedule", "fire_protection.hydraulic_pin"]) {
    expect(kitTopic(name)).toBeNull();
    expect(withPackSet(PackSet.create([FIRE_PROTECTION_ADDON]), () => discoveryTopic(name))).toMatchObject({ kind: "read", name });
  }
  const empty: ModelState = { modelId:"script-wet",revision:asRevision(0),elements:{},connections:[],settings:DEFAULT_SETTINGS };
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES),...gatedRecordFeatures()])];
  const result = await runScript(example,{slice:sliceModel(empty,example.manifest.reads,[],features),values:{},scriptHash:"sha512:fp-wet-tree"});
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0,600));
  expect(result.report).toEqual([expect.objectContaining({label:"Wet tree",value:expect.objectContaining({
    governing:["wet-B"],entryPsi:expect.any(Number),totalGpm:expect.any(Number),
    receipt:expect.objectContaining({snapshotDigest:expect.stringMatching(/^sha512:/)}),
  })})]);
});
