// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import {test} from "node:test";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { runScript,sliceModel } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import study from "../../packages/bim-script/examples/room-study.ts";
import {roomStudyIntent} from "../../packages/bim-editor/src/editor/ventilation/room-study-plan.ts";
import { fittedFixture } from "./mixed-fixture.mjs";
import { roomSnapshot,reviewedExchange,roomConverged,refinementIssue } from "./reviewed-exchange.mjs";
import { planFromModel } from "./room-study-plan.mjs";
import { solveWindow } from "./coupled-window.mjs";
import { humiditySummary } from "./humidity.mjs";
import { solarSummary } from "./solar.mjs";

installFirstPartyAddOns();

function morning(intervals=3,openDoor=true) {
  const {model,spaceId,openings} = fittedFixture();
  const window = {start:330,intervals,withTurbulence:true,withHumidity:true,withSolar:true};
  const intent = {modelId:model.modelId,revision:model.revision,spaceId,study:window};
  for (const opening of openings) {
    const [open,closed] = opening.schedule;
    opening.schedule = Array.from({length:intervals},(_,i)=>openDoor && opening.elementId==="door" && i===0 ? open : closed);
  }
  return {intent,model,openings,current:()=>({model,openings})};
}

test("agent and trusted worker agree on a long window without dropping minutes or editing BIM",async ()=>{
  const {intent,model,openings,current} = morning(48);
  const before = JSON.stringify(model);
  const result = await runScript(study,{slice:sliceModel(model,study.manifest.reads,[],SERVER_FEATURES),
    values:{spaceId:intent.spaceId,...intent.study},scriptHash:"sha256:room-study"});
  assert.equal(result.batches.length,0);
  const {editorFragment,plan} = result.report[0].value;
  assert.deepEqual(roomStudyIntent(editorFragment),intent);
  assert.deepEqual(await planFromModel(model,intent),plan);
  assert.ok(plan.spec.playbackFrames<4 && plan.spec.playbackFrames>=1);
  const a = roomSnapshot(plan,current);
  const b = roomSnapshot(plan,current,true);
  assert.equal(a.protocol.minutes,30);
  assert.equal(b.protocol.minutes,725);
  assert.equal(a.playback.frames,48*plan.spec.playbackFrames);
  assert.ok(a.playback.samples<=500000);
  assert.equal(a.solar.windowCount,1);
  assert.match(a.humidity,/well-mixed/i);
  assert.equal(a.turbulence.model,"realizableKE");
  assert.notEqual(a.fingerprint,b.fingerprint);
  const decline = reviewedExchange(plan,{current,extended:true,review:()=>a.fingerprint});
  assert.equal((await decline.done).status,"declined");
  for (const changed of [{start:1350},{withSolar:false},{withHumidity:false},{withTurbulence:false}]) {
    const next = await planFromModel(model,{...intent,study:{...intent.study,...changed}});
    assert.notEqual(roomSnapshot(next,current).fingerprint,a.fingerprint);
  }
  assert.equal(JSON.stringify(model),before);
  openings[0].schedule.pop();
  assert.throws(()=>roomSnapshot(plan,current));
});

test("bound the physical request before preflight and prevent profile or solver injection",async ()=>{
  const {intent,model} = morning();
  for (const patch of [{intervals:49},{start:1438},{intervals:1.5},{withSolar:"yes"},{extended:true},{substeps:1},{approval:"ok"}]) {
    const data = {...intent,study:{...intent.study,...patch}};
    assert.equal(roomStudyIntent("#room-study="+encodeURIComponent(JSON.stringify(data))),null);
    await assert.rejects(planFromModel(model,data));
  }
});

test("turbulence, moisture and glazing errors independently prevent numerical qualification",()=>{
  for (const name of ["turbulenceFraction","humidityFraction","solarFraction"]) {
    const ok = {temperatureK:0.02,heatFraction:0.01};
    const evidence = {mesh:[ok],time:[ok],airDifferenceK:0.1};
    assert.ok(roomConverged(evidence));
    assert.equal(roomConverged({...evidence,mesh:[{...ok,[name]:0.151}]}),false);
    const late = {...evidence,time:[{...ok,[name]:0.051}]};
    assert.equal(roomConverged(late),false);
    assert.deepEqual(refinementIssue(late),{metric:name,axis:"time",interval:1,value:0.051});
  }
});

test("real three-minute morning transient with live HVAC, RANS, water balance and a sunlit pane",
  {skip:process.env.RUN_ENERGYPLUS!=="1" || process.env.WM_PROJECT_VERSION!=="14"},async t=>{
    const {model,intent,current} = morning();
    const plan = await planFromModel(model,intent);
    const receipt = roomSnapshot(plan,current);
    // An independent core-grid integration check. Never label this a qualified field.
    const spec = {...receipt.spec,layers:0,substeps:60,playbackFrames:2};
    const run = await solveWindow({...receipt,model:receipt.epJSON,spec,captureFrames:2});
    assert.equal(run.mode,"two-way",run.reason);
    assert.equal(run.qualified,false);
    assert.deepEqual(run.steps.map(s=>s.envelope.index),[330,331,332]);
    assert.deepEqual(run.fields.frames.map(f=>f.endS),[30,60,90,120,150,180]);
    const rh = humiditySummary(run.steps), solar = solarSummary(run.steps);
    assert.ok(solar.peakTransmittedW>0 && solar.transmittedJ>0);
    assert.ok(rh.minRelativeHumidityPct>0 && rh.maxRelativeHumidityPct<100);
    assert.notEqual(run.steps[0].envelope.humidity.openingLatentW,0);
    assert.equal(run.steps[2].envelope.humidity.openingLatentW,0);
    for (const s of run.steps) {
      assert.equal(s.air.turbulence.model,"realizableKE");
      assert.ok(s.air.maxCo<=0.5 && s.air.turbulence.meanKineticM2s2>0);
    }
    t.diagnostic(JSON.stringify({rh,solar}));
  });

async function daylightReview(t,openDoor,intervals=1) {
  const {model,intent,current} = morning(intervals,openDoor);
  const plan = await planFromModel(model,intent);
  const job = reviewedExchange(plan,{current,extended:intervals>2,review:receipt=>{
    assert.equal(receipt.solar.windowCount,1);
    assert.equal(receipt.turbulence.model,"realizableKE");
    assert.match(receipt.humidity,/well-mixed/);
    return receipt.fingerprint;
  }});
  const record = await job.done;
  assert.equal(record.status,"complete",record.reason);
  const result = record.result;
  t.diagnostic(JSON.stringify({diagnostics:result.diagnostics,limit:result.timeStep}));
  return {record,result,model};
}

for (const openDoor of [false,true]) {
  test("independent references and both refinements qualify the "+(openDoor ? "open" : "closed")+"-door daylight case",
    {skip:process.env.RUN_ADVANCED_QUALIFICATION!=="1"},async t=>{
      const {model,record,result} = await daylightReview(t,openDoor);
      assert.equal(result.qualified,true,result.reason);
      assert.equal(result.mode,"two-way");
      assert.ok(roomConverged(result.diagnostics));
      assert.ok(result.diagnostics.jetReference);
      const {viewerFile} = await import("./room-review.mjs");
      const {playback} = JSON.parse(viewerFile(record,model));
      assert.deepEqual(playback.frames.map(f=>f.endS),[15,30,45,60]);
      const humidity = humiditySummary(result.steps), solar = solarSummary(result.steps);
      assert.ok(humidity.maxRelativeHumidityPct>0 && humidity.maxRelativeHumidityPct<100);
      assert.ok(solar.transmittedJ>0);
      const {air,envelope} = result.steps[0];
      assert.equal(air.ventilation.openingJ!==0,openDoor);
      assert.ok(Number.isFinite(envelope.returnW));
      t.diagnostic(JSON.stringify({humidity,solar,openingJ:air.ventilation.openingJ,returnW:envelope.returnW}));
    });
}

test("EnergyPlus reports each of 48 consecutive minutes on the same approved day",
  {skip:process.env.RUN_ENERGYPLUS!=="1"},async ()=>{
    const {intent,model,current} = morning(48);
    const {start} = intent.study;
    const receipt = roomSnapshot(await planFromModel(model,intent),current,true);
    const {replay} = await import("./coupled-window.mjs");
    const native = Array(48).fill(null);
    const run = await replay(receipt.epJSON,start,native,undefined,AbortSignal.timeout(60000),
      undefined,receipt.liveHVAC,native,receipt.domainReview.faces,native,true,native);
    assert.deepEqual(run.steps.map(s=>s.index),native.map((_,i)=>start+i));
    for (const step of run.steps) {
      assert.equal(step.durationS,60);
      assert.equal(step.returnW,0);
      assert.equal(step.solar.windows.length,1);
      assert.equal(step.humidity.openingLatentW,0);
    }
  });

// Reproduce the VAV transition, then carry the accepted heat, vapor and
// turbulence states into the following minutes. Only the three independent
// refinement runs above can authorize playback from a reviewed study.
for (const [start,intervals] of [[330,12],[0,12],[330,48]]) {
  const enabled = intervals===48 ? process.env.RUN_EXTENDED_ROOM : process.env.RUN_LONG_ROOM;
  test("couple "+intervals+" VAV intervals across a door closure starting at minute "+start,
    {skip:enabled!=="1"},async t=>{
      const {intent,model,current} = morning(intervals);
      intent.study.start = start;
      const receipt = roomSnapshot(await planFromModel(model,intent),current,true);
      const captureFrames = Math.min(2,receipt.spec.playbackFrames);
      const spec = {...receipt.spec,layers:0,substeps:60,playbackFrames:captureFrames};
      const run = await solveWindow({...receipt,model:receipt.epJSON,spec,captureFrames});
      assert.equal(run.mode,"two-way",run.reason);
      assert.equal(run.qualified,false);
      assert.deepEqual(run.fields.frames.map(f=>f.endS),
        Array.from({length:intervals*captureFrames},(_,i)=>60*(i+1)/captureFrames));
      assert.equal(run.steps.length,intervals);
      const {hvacBalance} = await import("./live-hvac.mjs");
      const balances = run.steps.map(({envelope,air,appliedHVAC,timeStep,durationS},i)=>{
        assert.equal(envelope.index,start+i);
        assert.equal(durationS,60);
        assert.equal(air.ventilation.openingJ!==0,i===0);
        assert.ok(air.maxCo<=0.5 && timeStep.attempts<=12);
        assert.ok(Number.isFinite(envelope.returnW));
        return hvacBalance(appliedHVAC,envelope.hvac,air.ventilation,durationS,envelope.returnW);
      });
      const peak = fn=>Math.max(...run.steps.map(fn));
      t.diagnostic(JSON.stringify({start,humidity:humiditySummary(run.steps),solar:solarSummary(run.steps),
        peakCo:peak(s=>s.air.maxCo),maxTrials:peak(s=>s.timeStep.attempts),
        peakReturnW:peak(s=>Math.abs(s.envelope.returnW)),
        maxResidualW:Math.max(...balances.map(b=>Math.abs(b.differenceJ)/60))}));
    });
}

test("qualify the daylight transient through opening, closing and the following minute",
  {skip:process.env.RUN_LONG_QUALIFICATION!=="1"},async t=>{
    const {record,result,model} = await daylightReview(t,true,3);
    assert.equal(result.qualified,true,result.reason);
    assert.equal(result.mode,"two-way");
    assert.ok(roomConverged(result.diagnostics));
    assert.deepEqual(result.steps.map(s=>s.envelope.index),[330,331,332]);
    assert.deepEqual(result.steps.map(s=>s.air.ventilation.openingJ!==0),[true,false,false]);
    assert.ok(result.steps.every(s=>Number.isFinite(s.envelope.returnW)));
    const {viewerFile} = await import("./room-review.mjs");
    const {playback} = JSON.parse(viewerFile(record,model));
    assert.deepEqual(playback.frames.map(f=>f.endS),Array.from({length:12},(_,i)=>15*(i+1)));
    t.diagnostic(JSON.stringify({humidity:humiditySummary(result.steps),solar:solarSummary(result.steps)}));
  });
