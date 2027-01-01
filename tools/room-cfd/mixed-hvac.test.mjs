// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { parallelFixture } from "./air-loop-fixture.mjs";
import { mixedFixture } from "./mixed-fixture.mjs";
import { reviewedExchange, roomSnapshot } from "./reviewed-exchange.mjs";
import { planFromModel } from "./room-study-plan.mjs";
import { roomSummary } from "./room-review.mjs";
import { projectPlayback } from "./project-playback.mjs";
import { hvacBalance } from "./live-hvac.mjs";
import { replay, solveWindow } from "./coupled-window.mjs";

installFirstPartyAddOns();

async function proposal({model,spaceId}) {
  return planFromModel(model,{modelId:model.modelId,revision:model.revision,spaceId});
}

const current = ({model,openings}) => ({model,openings});

test("the installed room study proposes both opening schedules and the actual serving equipment",async ()=>{
  for (const room of [mixedFixture(),mixedFixture(parallelFixture)]) {
    const before = structuredClone(room);
    const plan = await proposal(room);
    for (const key of ["withOpenings","withModelHVAC","withAirLoops","withOutdoorAir","adaptiveTimeStep"]) {
      assert.equal(plan.spec[key],true);
    }
    const receipt = roomSnapshot(plan,()=>current(room));
    assert.equal(receipt.protocol.version,9);
    assert.equal(receipt.epJSON["FenestrationSurface:Detailed"],undefined);
    assert.equal(receipt.epJSON["ZoneInfiltration:DesignFlowRate"],undefined);
    const summary = roomSummary(receipt);
    assert.deepEqual(summary.openings.map(o=>[o.elementId,o.patch,o.operation]),
      [["window","yMin","swing"],["door","yMax","slide"]]);
    assert.deepEqual(summary.openings.map(o=>o.schedule),room.openings.map(o=>o.schedule));
    const loops = summary.hvacReview.airLoops;
    assert.equal(loops.length,room.model.elements.VAV?1:2);
    assert.equal(loops.flatMap(loop=>loop.ports).length,4);
    const job = reviewedExchange(plan,{current:()=>current(room),review:()=>null});
    assert.equal((await job.done).status,"declined");
    assert.deepEqual(room,before);
  }
});

test("incomplete schedules, fixed panes with free area and substitute HVAC inputs cannot run",async ()=>{
  const plan = await proposal(mixedFixture());
  for (const change of [
    room=>room.openings.pop(),room=>room.openings[1].elementId="window",
    room=>room.openings[0].schedule.pop(),room=>room.openings[0].schedule.forEach(t=>delete t.travel),
    room=>room.openings[1].schedule[0].travel=0,
    room=>room.model.elements.window.values["architecture.window_operation"]="FIXED",
    room=>room.liveHVAC={},room=>room.epJSON={},
  ]) {
    const data = current(mixedFixture());
    change(data);
    assert.throws(()=>roomSnapshot(plan,()=>data));
  }
  for (const key of ["withOpenings","withAirLoops","withOutdoorAir"]) {
    const changed = {...plan,spec:{...plan.spec,[key]:false}};
    assert.throws(()=>roomSnapshot(changed,()=>current(mixedFixture())));
  }
});

test("changing either a scheduled opening or the HVAC controls revokes the same approval",async ()=>{
  const plan = await proposal(mixedFixture());
  for (const change of [
    r=>r.openings[0].schedule[0].pressurePa+=0.05,
    r=>r.openings[1].schedule[0].travel=0.4,
    r=>r.model.elements.VAV.values.min_cfm=45,
  ]) {
    const room = mixedFixture();
    const job = reviewedExchange(plan,{current:()=>current(room),review:receipt=>{
      change(room);
      return receipt.fingerprint;
    }});
    assert.deepEqual(await job.done,{status:"stale"});
  }
});

test("reviewed openings cannot also heat the same room through a native insert",
  {skip:!process.env.RUN_ENERGYPLUS},async ()=>{
    const fixture = mixedFixture();
    const room = roomSnapshot(await proposal(fixture),()=>current(fixture));
    const {epJSON:model,liveHVAC} = room;
    // A native parent must still meter mechanical ventilation with no applied load.
    const parent = await replay(model,0,[null],undefined,undefined,undefined,liveHVAC,[null]);
    assert.ok(parent.steps[0].hvac.airLoops[0].roomOutdoorKgS>0);
    assert.equal(parent.steps[0].openingW,0);
    await assert.rejects(replay(model,0,[null],undefined,undefined,[null],liveHVAC,[null]),/replay/);
    const host = Object.keys(model["BuildingSurface:Detailed"])[0];
    model["FenestrationSurface:Detailed"] = {duplicate:{building_surface_name:host}};
    await assert.rejects(replay(model,0,[null],undefined,undefined,undefined,liveHVAC,[null]),/replay/);
  });

test("a door and window open together, then close while the four VAV ports stay live",
  {skip:!process.env.RUN_ENERGYPLUS || process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
    const fixture = mixedFixture();
    const room = roomSnapshot(await proposal(fixture),()=>current(fixture));
    // A short core-grid diagnostic. The reviewed solver still requires
    // independent cavity, graded wall and air-time qualification runs.
    const spec = {...room.spec,layers:0,substeps:60,playbackFrames:2};
    const run = await solveWindow({...room,model:room.epJSON,spec,captureFrames:spec.playbackFrames});
    assert.equal(run.mode,"two-way",run.reason);
    assert.equal(run.qualified,false);
    assert.equal(run.steps.length,2);
    for (const [i,{air,envelope,appliedHVAC,durationS}] of run.steps.entries()) {
      const {openingJ,records,netJ} = air.ventilation;
      const bands = records.filter(r=>r.kind==="opening");
      assert.equal(records.length,8);
      assert.equal(bands.length,4);
      assert.ok(Math.abs(bands.reduce((s,b)=>s+b.massKg,0))<1e-6);
      assert.ok(Math.abs(bands.reduce((s,b)=>s+b.heatJ,0)-openingJ)<1e-6);
      assert.ok(Math.abs(envelope.openingW*durationS-openingJ)<1e-6);
      assert.equal(envelope.terminalW,undefined);
      if (!i) {
        assert.ok(Math.abs(openingJ)>1);
        assert.ok(bands.slice(0,2).every(b=>b.massKg<0));
        assert.ok(bands.slice(2).every(b=>b.massKg>0));
      } else {
        assert.ok(bands.every(b=>b.massKg===0 && b.heatJ===0));
      }
      assert.ok(appliedHVAC.airLoops[0].roomOutdoorKgS>0);
      const balance = hvacBalance(appliedHVAC,envelope.hvac,air.ventilation,durationS);
      assert.equal(balance.airLoops[0].handlerId,"AHU");
      assert.ok(Math.abs(netJ-openingJ-balance.airLoops[0].heatJ)<1e-6);
      assert.ok(Math.abs(balance.differenceJ)<=balance.limitJ);
    }
    const {frames} = projectPlayback({...room,spec},run.fields,run.steps);
    assert.deepEqual(frames.map(f=>f.endS),[30,60,90,120]);
    assert.ok(frames.every(f=>f.outdoorFlowKgS>0));
    assert.deepEqual(frames.map(f=>f.terminals.filter(p=>p.band==="low").map(p=>p.travel)),
      [[0.2,0.35],[0.2,0.35],[0,0],[0,0]]);
  });
