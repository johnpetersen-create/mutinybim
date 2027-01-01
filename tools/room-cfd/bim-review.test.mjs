// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentCase, roomSummary } from "./room-review.mjs";
import { roomSnapshot, reviewedExchange } from "./reviewed-exchange.mjs";
import { bimFixture } from "./bim-fixture.mjs";

test("a native snapshot generates a reviewable case without an operator solver export", async t => {
  const dir = mkdtempSync(join(tmpdir(),"bim-review-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"room.json");
  const {plan,model} = bimFixture();
  writeFileSync(file,JSON.stringify(model));
  const current = () => currentCase(file,true);
  const receipt = roomSnapshot(plan,current);
  assert.equal(receipt.terminals.find(t=>t.kind==="supply").temperatureK,287.15);
  const summary = roomSummary(receipt);
  assert.equal(summary.hvacReview.sources.find(s=>s.id==="S").temperatureSource,"S.mechanical.supply_temperature");
  assert.deepEqual(Object.keys(summary.derivedInputs.Zone),summary.zone);
  assert.ok(summary.hvacReview.warnings.length);
  const job = reviewedExchange(plan,{current,review:approved=>{
    assert.equal(approved.fingerprint,receipt.fingerprint);
    return null;
  }},new AbortController().signal);
  assert.equal((await job.done).status,"declined");
  model.elements.S.values["mechanical.supply_temperature"] = 15;
  writeFileSync(file,JSON.stringify({model}));
  assert.notEqual(roomSnapshot(plan,current).fingerprint,receipt.fingerprint);
  assert.equal(job.read().status,"stale");
});

test("rejects substituted model, missing engineering data and alternate HVAC owners", () => {
  const {plan,model} = bimFixture();
  for (const replacement of [{modelId:"another"},{revision:model.revision+1},{modelId:undefined}]) {
    assert.throws(()=>roomSnapshot({...plan,...replacement},()=>({model})),/active model/);
  }
  for (const field of ["epJSON","source","modelTerminals","terminals","liveHVAC","hvacReview","approved"]) {
    assert.throws(()=>roomSnapshot(plan,()=>({model,[field]:{}})),/Unrecognized key/);
  }
  const downgrade = {...plan,spec:{...plan.spec,withModelHVAC:false}};
  assert.throws(()=>roomSnapshot(downgrade,()=>({model})),/mode/);
  delete model.elements.S.values["mechanical.supply_temperature"];
  assert.throws(()=>roomSnapshot(plan,()=>({model})),/temperature/i);
});

test("a genuine approval cannot outlive a changed native input", async () => {
  const {plan,model} = bimFixture();
  const job = reviewedExchange(plan,{current:()=>({model}),review:receipt=>{
    model.elements.S.values["mechanical.clear_depth"] = 240;
    return receipt.fingerprint;
  }},new AbortController().signal);
  assert.equal((await job.done).status,"stale");
});

test("the agent example reads an authorized BIM slice and the host rebuilds its plan", async () => {
  const {installFirstPartyAddOns} = await import("@permitzip/bim-first-party");
  const {runScript,sliceModel} = await import("@permitzip/bim-script");
  const {SERVER_FEATURES} = await import("@permitzip/bim-sync");
  const {default:example} = await import("../../packages/bim-script/examples/room-exchange.ts");
  installFirstPartyAddOns();
  const {model,spaceId} = bimFixture();
  const defaults = Object.fromEntries(Object.entries(example.manifest.parameters).map(([key,p])=>[key,p.default]));
  const out = await runScript(example,{
    slice:sliceModel(model,example.manifest.reads,[],SERVER_FEATURES),
    values:{...defaults,spaceId,withModelHVAC:true,playbackFrames:2},
    scriptHash:"sha256:room-exchange",
  });
  assert.equal(out.batches.length,0);
  const plan = out.report[0].value;
  assert.equal(plan.status,"review");
  assert.equal(plan.modelId,model.modelId);
  assert.equal(plan.spec.caseId,spaceId);
  assert.ok(plan.spec.maxCellM < defaults.maxCellM);
  const receipt = roomSnapshot(plan,()=>({model}));
  assert.equal(receipt.terminals.length,2);
  assert.equal(receipt.playback.framesPerInterval,2);
});
