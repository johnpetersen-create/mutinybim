// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { runScript, sliceModel } from "@permitzip/bim-script";
import example from "../../packages/bim-script/examples/room-study.ts";
import { roomStudyIntent } from "../../packages/bim-editor/src/editor/ventilation/room-study-plan.ts";
import { bimFixture } from "./bim-fixture.mjs";
import { planFromModel } from "./room-study-plan.mjs";
import { roomSnapshot } from "./reviewed-exchange.mjs";

installFirstPartyAddOns();

test("the installed agent example, deep link and trusted preflight agree without an edit",async ()=>{
  const { model,spaceId } = bimFixture();
  model.modelId="other / copy α %#";
  const result = await runScript(example,{
    slice:sliceModel(model,example.manifest.reads,[],SERVER_FEATURES),
    values:{spaceId},scriptHash:"sha256:room-study",
  });
  assert.equal(result.batches.length,0);
  const {editorFragment,plan}=result.report[0].value;
  const intent=roomStudyIntent(editorFragment);
  assert.deepEqual(intent,{modelId:model.modelId,revision:model.revision,spaceId});
  assert.equal(plan.status,"review");
  assert.deepEqual(await planFromModel(model,intent),plan);
  const receipt=roomSnapshot(plan,()=>({model}));
  assert.equal(receipt.terminals.length,2);
  assert.equal(receipt.playback.frames,8);
  assert.equal(receipt.timeControl.requested,600);
  assert.equal(receipt.timeControl.maxCo,0.5);
  assert.equal(receipt.timeControl.refinedLimit,2000);
  assert.ok(receipt.hvacReview.sources.length);
});

test("a deep link cannot authorize, inject inputs or move an approval to another copy",async ()=>{
  const { model,spaceId }=bimFixture();
  const request={modelId:model.modelId,revision:model.revision,spaceId};
  for (const extra of [{approval:"yes"},{spec:{}},{epJSON:{}},{script:"apply"},{substeps:10}]) {
    const injected={...request,...extra};
    assert.equal(roomStudyIntent("#room-study="+encodeURIComponent(JSON.stringify(injected))),null);
    await assert.rejects(planFromModel(model,injected));
  }
  for (const hash of ["#room-study=%zz","#room-study={}","#nothing","#room-study="+"x".repeat(13000)]) {
    assert.equal(roomStudyIntent(hash),null);
  }
  for (const changed of [{revision:0},{modelId:"other"},{spaceId:"S"}]) {
    await assert.rejects(planFromModel(model,{...request,...changed}),/saved model/);
  }
  delete model.elements.S.values["mechanical.supply_temperature"];
  await assert.rejects(planFromModel(model,request),/HVAC/);
});
