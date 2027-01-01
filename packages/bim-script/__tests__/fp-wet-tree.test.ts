/** @jest-environment node */
import { builtinFormTemplate, evaluateFormSchedule, asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, sliceModel as areaOf, type ModelState } from "@permitzip/bim-kernel";
import { PACK_READ_POINT, WHOLE_MODEL_READ_SCOPE, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS, fpSupplyCommand, FIRE_PROTECTION_ADDON } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/fp-wet-tree";
import { sliceAsModel, discoveryTopic, kitTopic, runScript, searchReference, sliceModel } from "../src";
import { applyCommand, fixture, pin } from "../../bim-first-party/__tests__/fp-fixture";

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

test("partial snapshots refuse form, pin and schedule even when a caller declares complete scope", () => {
  const base = fixture(0);
  const model = applyCommand(base,fpSupplyCommand(base,"s",{staticPsi:80,residualPsi:40,residualGpm:100,source:"Synthetic A"}));
  const rows = PackSet.create(FIRST_PARTY_ADDONS).rowsByPack(PACK_READ_POINT).flatMap(p => p.rows);
  const study = rows.find(r => r.id === "fire_protection.hydraulic_schedule");
  const bind = rows.find(r => r.id === "fire_protection.hydraulic_pin");
  if (!study || !bind) throw Error("Missing native hydraulic reads");
  const kind = "fp_balanced_study";
  const form = {kind,elementId:"s",template:builtinFormTemplate(kind)};
  const input = pin(model);
  expect(study.run(model,input,WHOLE_MODEL_READ_SCOPE)).toHaveProperty("receipt");
  expect(bind.run(model,{systemId:"s"},WHOLE_MODEL_READ_SCOPE)).toEqual(input);
  expect(evaluateFormSchedule(model,form).problem).toBeNull();
  const missing = {...model};
  Reflect.deleteProperty(missing,"connections");
  const whole = sliceModel(model,{all:true},[],[...Object.values(PROTOCOL_FEATURES),...gatedRecordFeatures()]);
  const partial = sliceAsModel({...whole,complete:undefined});
  expect(partial.storedFlows).toBeUndefined();
  expect(partial.partialRead).toBe(true);
  for (const m of [missing,partial,{...model,storedFlows:new Set<string>()},
    {...model,areaOnly:true},{...model,partialRead:true as const},{...model,complete:false}]) {
    expect(bind.run(m,{systemId:"s"},WHOLE_MODEL_READ_SCOPE)).toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
    expect(study.run(m,input,WHOLE_MODEL_READ_SCOPE)).toHaveProperty("refused",expect.stringMatching(/^INCOMPLETE_SCOPE/));
    expect(evaluateFormSchedule(m,form).problem).toContain("INCOMPLETE_SCOPE");
  }
  expect(evaluateFormSchedule(model,form).problem).toBeNull();
});

test("a script slice of one area doesn't call itself the whole model", () => {
  const model = applyCommand(fixture(0),{type:"create_level",levelId:"upper",name:"Upper",elevationMm:4000});
  const features = [...Object.values(PROTOCOL_FEATURES),...gatedRecordFeatures()];
  const area = areaOf(model,{areas:[{level:"Deck"}]});
  // The host names no area here: the copy it hands over says so itself.
  const slice = sliceModel(area,{all:true},[],features);
  expect(slice.areaOnly).toBe(true);
  expect(sliceAsModel(slice).partialRead).toBe(true);
  const whole = sliceModel(model,{all:true},[],features);
  expect(whole).toMatchObject({complete:true});
  expect(whole.areaOnly).toBeUndefined();
  expect(sliceAsModel(whole).partialRead).toBeUndefined();
});
