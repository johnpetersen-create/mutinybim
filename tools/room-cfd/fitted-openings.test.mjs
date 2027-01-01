// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { roomFieldBinding } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { projectRoomField } from "../../packages/bim-pack-thermal/src/room-field.ts";
import { replay, solveWindow } from "./coupled-window.mjs";
import { domainFaces } from "./domain-faces.mjs";
import { fieldMesh } from "./field-plane.mjs";
import { hvacBalance } from "./live-hvac.mjs";
import { fittedFixture } from "./mixed-fixture.mjs";
import { projectPlayback } from "./project-playback.mjs";
import { reviewedExchange, roomSnapshot } from "./reviewed-exchange.mjs";
import { planFromModel } from "./room-study-plan.mjs";

installFirstPartyAddOns();

async function study() {
  const {model,spaceId,openings} = fittedFixture();
  const plan = await planFromModel(model,{modelId:model.modelId,revision:model.revision,spaceId});
  return {plan,current:()=>({model,openings})};
}

const jambs = {window:[[3.5,2],[2.5,3]],door:[[1,0],[2,0]]};
const close = (actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-7,actual+" differs from "+expected);

async function sharedBuilding() {
  const {model,spaceId,openings} = fittedFixture();
  const e = model.elements;
  // Same floor, same shape, same AHU. The other zone sorts first and
  // retains its native glazing. Only the selected room has an obstruction.
  const outline = e.study.bounds.outline.map(p=>({...p,x:p.x+5000}));
  e.extra = {...e.study,id:"extra",name:"Second",number:"0",bounds:{...e.study.bounds,outline}};
  e.lid2 = {...e.lid,id:"lid2",outline};
  outline.forEach((start,i)=>{
    const id = "wall"+i, end = outline[(i+1)%outline.length];
    e[id] = {...e.side0,id,start,end,placement:{...e.side0.placement,start,end}};
  });
  e.zone2 = {...e.zone,id:"zone2",name:"Z2",spaceIds:["extra"]};
  e.glazing = {...e.window,id:"glazing",mark:"Other window",hostId:"wall2",
    position:{...e.window.position,x:e.window.position.x+5000}};
  const plan = await planFromModel(model,{modelId:model.modelId,revision:model.revision,spaceId});
  return roomSnapshot(plan,()=>({model,openings}));
}

test("a shared AHU keeps native glazing and volume outside the fitted CFD zone",async ()=>{
  const {epJSON,domainReview,domain,dimensionsM,originM,liveHVAC} = await sharedBuilding();
  const {zone,faces} = domainReview;
  const [other,selected] = Object.keys(epJSON.Zone);
  assert.equal(zone,selected);
  assert.equal(zone,liveHVAC.zone);
  close(epJSON.Zone[zone].volume,29);
  close(epJSON.Zone[other].volume,30);
  const surfaces = epJSON["BuildingSurface:Detailed"];
  assert.equal(Object.keys(faces).length,7);
  assert.equal(Object.keys(surfaces).length,14);
  assert.ok(Object.values(faces).every(f=>surfaces[f.id].zone_name===zone));
  const inserts = Object.values(epJSON["FenestrationSurface:Detailed"]);
  assert.deepEqual(inserts.map(f=>surfaces[f.building_surface_name].zone_name),[other]);
  assert.throws(()=>domainFaces(epJSON,domain,dimensionsM),/zone/);
  assert.throws(()=>domainFaces(epJSON,domain,dimensionsM,"missing",originM),/zone/);
  assert.throws(()=>domainFaces(epJSON,domain,dimensionsM,other,originM),/coordinates/);
  epJSON.Zone[zone.toUpperCase()] = {};
  assert.throws(()=>domainFaces(epJSON,domain,dimensionsM,zone,originM),/zone/);
});

test("the fitted EnergyPlus replay meters only reviewed faces and rejects a neighbouring face",
  {skip:!process.env.RUN_ENERGYPLUS},async ()=>{
    const {epJSON,domainReview:{faces,zone},liveHVAC} = await sharedBuilding();
    const wall = Object.fromEntries(Object.keys(faces).map(key=>[key,key==="face2"?20:0]));
    const meter = selected=>replay(epJSON,0,[wall],undefined,undefined,undefined,liveHVAC,[-3],selected);
    const run = await meter(faces);
    assert.equal(run.zone,zone);
    const [step] = run.steps;
    assert.equal(step.hvac.zone,zone);
    assert.equal(step.openingW,-3);
    assert.equal(step.faces.face2.toAirW,20);
    assert.equal(step.faces.face2.toSolidW,-20);
    assert.deepEqual(Object.values(step.faces).map(f=>f.id),Object.values(faces).map(f=>f.id));
    const [other] = Object.entries(epJSON["BuildingSurface:Detailed"])
      .find(([,f])=>f.zone_name!==zone && f.surface_type==="Floor");
    await assert.rejects(meter({...faces,face0:{...faces.face0,id:other}}),/replay/);
    Object.values(epJSON["FenestrationSurface:Detailed"])[0].building_surface_name = faces.face4.id;
    await assert.rejects(meter(faces),/replay/);
  });

test("fit both opening bands and all VAV ports to the same translated pentagon",async ()=>{
  const {plan,current} = await study();
  const before = structuredClone(current());
  const room = roomSnapshot(plan,current);
  for (const key of ["withOpenings","withAirLoops","withModelHVAC","withOutdoorAir","adaptiveTimeStep"]) {
    assert.equal(plan.spec[key],true);
  }
  assert.deepEqual(room.originM,[10,-3,3.5]);
  assert.deepEqual(room.dimensionsM,[4,3.5,2.5]);
  const {airVolumeM3,solidAreas,faces} = room.domainReview;
  // 12 m² floor, 2.5 m high, less a one cubic metre floor cabinet.
  close(airVolumeM3,29);
  close(Object.values(room.epJSON.Zone)[0].volume,29);
  close(solidAreas.obstacle,5);
  assert.equal(room.epJSON["FenestrationSurface:Detailed"],undefined);
  const [window,door] = room.openings;
  assert.deepEqual(window.wallM,jambs.window);
  assert.deepEqual(door.wallM,jambs.door);
  assert.deepEqual(window.fromM,[0,0.5]);
  assert.deepEqual(window.toM,[Math.SQRT2,2.5]);
  assert.deepEqual([window.operation,door.operation],["swing","slide"]);
  // Preserve gross heat exchange areas. Deduct ports only on the fluid mesh.
  close(faces.face4.areaM2,5*Math.SQRT2);
  close(solidAreas.face4,3*Math.SQRT2);
  close(faces.face2.areaM2-solidAreas.face2,2);
  const [handler] = room.hvacReview.airLoops;
  assert.equal(handler.vavId,"VAV");
  assert.equal(handler.ports.length,4);
  const job = reviewedExchange(plan,{current,review:()=>null});
  assert.equal((await job.done).status,"declined");
  assert.deepEqual(current(),before);
});

test("require complete equipment and schedules without caller-supplied jambs",async ()=>{
  const {plan,current} = await study();
  for (const change of [
    r=>r.openings[0].wallM=jambs.door,
    r=>r.openings.pop(),
    r=>r.model.elements.window.values["architecture.window_operation"]="FIXED",
    r=>delete r.model.elements.trunk,
  ]) {
    const copy = structuredClone(current());
    change(copy);
    assert.throws(()=>roomSnapshot(plan,()=>copy));
  }
});

test("opening schedules, cabinet dimensions and VAV controls share a single approval",async ()=>{
  const {plan,current} = await study();
  for (const change of [
    r=>r.openings[0].schedule[0].travel=0.5,
    r=>r.model.elements.cabinet.height=500,
    r=>r.model.elements.VAV.values.min_cfm=45,
  ]) {
    const copy = structuredClone(current());
    const job = reviewedExchange(plan,{current:()=>copy,review:receipt=>{
      change(copy);
      return receipt.fingerprint;
    }});
    assert.deepEqual(await job.done,{status:"stale"});
  }
});

test("two-way exchange and playback follow a diagonal window, sliding door and live VAV",
  {skip:!process.env.RUN_ENERGYPLUS || process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
    const {plan,current} = await study();
    const room = roomSnapshot(plan,current);
    // Exercise the adapters on the core mesh. Release still requires all refinements.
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
      close(bands.reduce((sum,b)=>sum+b.massKg,0),0);
      close(bands.reduce((sum,b)=>sum+b.heatJ,0),openingJ);
      close(envelope.openingW*durationS,openingJ);
      assert.equal(envelope.terminalW,undefined);
      if (i===0) {
        assert.ok(Math.abs(openingJ)>1);
        assert.ok(bands.slice(0,2).every(b=>b.massKg<0));
        assert.ok(bands.slice(2).every(b=>b.massKg>0));
      } else {
        assert.ok(bands.every(b=>b.massKg===0 && b.heatJ===0));
      }
      assert.ok(appliedHVAC.airLoops[0].roomOutdoorKgS>0);
      const balance = hvacBalance(appliedHVAC,envelope.hvac,air.ventilation,durationS);
      close(netJ-openingJ,balance.airLoops[0].heatJ);
      assert.ok(Math.abs(balance.differenceJ)<=balance.limitJ);
    }
    const playback = projectPlayback({...room,spec},run.fields,run.steps);
    const field = projectRoomField(playback);
    assert.ok(roomFieldBinding(current().model,field));
    assert.deepEqual(field.footprintM,room.domain.footprintM);
    const mesh = fieldMesh(field);
    assert.equal(mesh.index([1.5,1.5,0.5]),-1);
    assert.equal(mesh.index([3.4,2.2,1.2]),-1);
    assert.ok(mesh.index([3.2,2.2,1.2])>=0);
    assert.deepEqual(field.frames.map(f=>f.endS),[30,60,90,120]);
    for (const f of field.frames) {
      assert.ok(f.outdoorFlowKgS>0);
      const bands = f.terminals.filter(t=>t.openingId);
      assert.equal(bands.length,4);
      for (const b of bands) {
        assert.deepEqual(b.wallM,jambs[b.openingId]);
        assert.equal(b.travel,f.endS>60 ? 0 : b.openingId==="window" ? 0.2 : 0.35);
      }
    }
    // The same length and normal at a different location is still a different opening.
    const shifted = structuredClone(field);
    for (const frame of shifted.frames) for (const p of frame.terminals) {
      if (p.openingId==="window") p.wallM=[[3.25,2.25],[2.25,3.25]];
    }
    assert.throws(()=>roomFieldBinding(current().model,shifted),/opening|jamb/);
  });
