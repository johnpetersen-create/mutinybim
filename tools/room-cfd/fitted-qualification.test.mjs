// SPDX-License-Identifier: Apache-2.0
// Expensive native qualification on a disposable model, never a production approval.
import assert from "node:assert/strict";
import { test } from "node:test";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { fittedFixture } from "./mixed-fixture.mjs";
import { reviewedExchange, roomConverged } from "./reviewed-exchange.mjs";
import { viewerFile } from "./room-review.mjs";
import { planFromModel } from "./room-study-plan.mjs";

test("qualify the angled HVAC study on both wall grids and at half the time step",
  {skip:process.env.RUN_FITTED_QUALIFICATION!=="1"},async t=>{
    installFirstPartyAddOns();
    const {model,spaceId,openings} = fittedFixture();
    const {modelId,revision} = model;
    const plan = await planFromModel(model,{modelId,revision,spaceId});
    const current = ()=>({model,openings});
    const job = reviewedExchange(plan,{current,review:receipt=>{
      assert.equal(receipt.domainReview.fluidCells,5102);
      assert.equal(receipt.timeControl.initialBaseSteps,1000);
      return receipt.fingerprint;
    }});
    const record = await job.done;
    const result = record.result;
    assert.equal(record.status,"complete",record.reason);
    t.diagnostic(JSON.stringify({diagnostics:result.diagnostics,limits:result.timeStep}));
    assert.equal(result.qualified,true,result.reason);
    assert.equal(result.mode,"two-way");
    assert.ok(roomConverged(result.diagnostics));
    const [coarse,fine,refined] = result.diagnostics.timeSteps;
    for (const [i,s] of result.steps.entries()) {
      assert.equal(fine[i].steps,coarse[i].steps);
      assert.equal(refined[i].steps,2*fine[i].steps);
      assert.ok(refined[i].steps<=2000 && s.air.maxCo<=0.5);
      assert.equal(s.air.ventilation.records.length,8);
      assert.ok(s.appliedHVAC.airLoops[0].roomOutdoorKgS>0);
    }
    assert.notEqual(result.steps[0].air.ventilation.openingJ,0);
    assert.equal(result.steps[1].air.ventilation.openingJ,0);
    const {playback} = JSON.parse(viewerFile(record,model));
    assert.deepEqual(playback.frames.map(f=>f.endS),[15,30,45,60,75,90,105,120]);
  });
