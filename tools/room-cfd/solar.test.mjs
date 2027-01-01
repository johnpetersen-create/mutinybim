// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { checkAir, replay } from "./coupled-window.mjs";
import { domainFaces } from "./domain-faces.mjs";
import { apertureFlow } from "./dynamic-openings.mjs";
import { fittedFixture } from "./mixed-fixture.mjs";
import { roomSnapshot } from "./reviewed-exchange.mjs";
import { bindSolar, checkSolar, solarConverged, solarSensitivity, solarSources, solarSummary } from "./solar.mjs";
import { thermalRoom } from "./thermal-foam.mjs";

installFirstPartyAddOns();

function fittedGlass() {
  const f = fittedFixture();
  for (const t of f.openings[0].schedule) Object.assign(t,{travel:0,fraction:0});
  Object.assign(f.spec,{withSolar:true,withTurbulence:true,start:480});
  return f;
}
const snapshot = f=>roomSnapshot(f.plan,()=>({model:f.model,openings:f.openings}));

test("retain only exterior glass closed throughout the approved interval sequence",()=>{
  const f = fittedGlass();
  const original = structuredClone(f);
  const room = snapshot(f);
  assert.deepEqual(f,original);
  assert.equal(room.solar.windowCount,1);
  assert.equal(room.solar.shadeCount,0);
  assert.equal(room.openings[1].solarWindowId,undefined);
  assert.equal(room.openings[0].solarWindowId,Object.keys(room.epJSON["FenestrationSurface:Detailed"])[0]);
  assert.ok(room.hvacReview.warnings.some(w=>w.includes("opaque walls") && w.includes("door")));
  const displaced = structuredClone(room.epJSON);
  const window = Object.values(displaced["FenestrationSurface:Detailed"])[0];
  for (const i of [1,2,3,4]) window["vertex_"+i+"_x_coordinate"] += 0.02;
  assert.throws(()=>bindSolar(room.openings,room.hvacReview,displaced,room.liveHVAC,room),/identities/);
  f.openings[0].schedule[1].travel = 0.1;
  const moved = snapshot(f);
  assert.equal(moved.solar.windowCount,0);
  assert.notEqual(room.fingerprint,moved.fingerprint);
  assert.equal(moved.epJSON["FenestrationSurface:Detailed"],undefined);
  f.spec.withSolar = false;
  f.openings[0].schedule[1].travel = 0;
  assert.equal(snapshot(f).epJSON["FenestrationSurface:Detailed"],undefined);
  delete f.openings[0].schedule[0].travel;
  delete f.openings[0].schedule[1].travel;
  f.spec.withSolar = true;
  f.model.elements.window.values["architecture.window_operation"] = "FIXED";
  assert.equal(snapshot(f).solar.windowCount,1);
});

test("localized signed glass power requires both sealed strips and distinct matching pane identities",()=>{
  const first = {id:"w1",host:"face1",areaM2:2,incidentW:70,transmittedW:20,temperatureK:295,sunlit:1,toAirW:-5};
  const solar = {incidentW:140,transmittedW:40,windowW:0,faces:{},windows:[first,{...first,id:"w2",toAirW:5}]};
  const openings = solar.windows.map(w=>({elementId:"BIM"+w.id,solarWindowId:w.id,solarAreaM2:2,fromM:[0,0],toM:[1,2]}));
  const ports = openings.flatMap((p,i)=>["low","high"].map((band,k)=>
    ({elementId:p.elementId,band,areaM2:1,flowM3s:0,name:"port"+(2*i+k)})));
  const source = solarSources(solar,openings,ports);
  assert.match(source,/patchCells; patches \(port0 port1\); } Q -5;/);
  assert.match(source,/patchCells; patches \(port2 port3\); } Q 5;/);
  const other = structuredClone(solar);
  other.windows[0].toAirW++;
  other.windows[1].toAirW--;
  assert.equal(solarConverged(other,solar),false);
  assert.equal(solarSensitivity({solar:other},{solar}).fraction,0.2);
  assert.throws(()=>solarSummary([{appliedSolar:other,envelope:{solar},durationS:60}]));
  other.windows[0].id = "w2";
  assert.throws(()=>solarSources(other,openings,ports));
  assert.throws(()=>solarSources(solar,openings,ports.slice(1)));
  ports[0].flowM3s = 1;
  assert.throws(()=>solarSources(solar,openings,ports));
  assert.throws(()=>solarSources(undefined,openings,ports));
});

const native = !!process.env.RUN_ENERGYPLUS;
const read = (r,start,loads=[null])=>replay(r.epJSON,start,loads,undefined,undefined,undefined,r.liveHVAC,
  loads.map(v=>v && 0),r.domainReview.faces,undefined,true);

test("EnergyPlus meters daylight, shading, net opaque transfer and nighttime glass independently",
  {skip:!native},async ()=>{
    const r = snapshot(fittedGlass());
    const faces = r.domainReview.faces;
    const [host] = Object.entries(faces).find(([,f])=>f.id===Object.values(
      r.epJSON["FenestrationSurface:Detailed"])[0].building_surface_name);
    const q = Object.fromEntries(Object.keys(faces).map(k=>[k,k===host ? 30 : 0]));
    const run = await read(r,480,[null,q]);
    const [day,trial] = run.steps;
    const [pane] = day.solar.windows;
    assert.equal(pane.host,host);
    assert.ok(pane.incidentW>pane.transmittedW && pane.transmittedW>0 && pane.toAirW>0);
    assert.ok(day.solar.faces.face0.absorbedW>0);
    assert.ok(Math.abs(trial.faces[host].opaqueAreaM2+pane.areaM2-faces[host].areaM2)<1e-7);
    assert.equal(trial.faces[host].toSolidW,-30);
    assert.equal(trial.faces[host].toAirW,30);
    const night = (await read(r,0)).steps[0];
    assert.equal(night.solar.transmittedW,0);
    assert.equal(night.solar.incidentW,0);
    assert.notEqual(night.solar.windowW,0);
    const summary = solarSummary([night,day].map(envelope=>({envelope,appliedSolar:envelope.solar,durationS:60})));
    assert.equal(summary.transmittedJ,pane.transmittedW*60);
    const bad = structuredClone(run);
    bad.steps[0].solar.windows[0].host = "face0";
    assert.throws(()=>checkSolar(r.epJSON,r.liveHVAC,true,bad));
    assert.throws(()=>checkSolar(r.epJSON,r.liveHVAC,false,run));
    // A parallel exterior shade in world metres shadows the upper strip.
    r.epJSON["Shading:Building:Detailed"] = {Shade:{number_of_vertices:4,vertices:
      [[17,-4.2,5.95],[10,2.8,5.95],[10,2.8,10],[17,-4.2,10]].map(point=>
        Object.fromEntries(["x","y","z"].map((k,i)=>["vertex_"+k+"_coordinate",point[i]])))}};
    const shaded = (await read(r,480)).steps[0].solar.windows[0];
    assert.ok(shaded.sunlit<pane.sunlit && shaded.transmittedW<pane.transmittedW);
  });

test("apply measured glass power beside a sealed diagonal pane during a turbulent VAV trial",
  {skip:!native || process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
    const r = snapshot(fittedGlass());
    const {epJSON,domain,dimensionsM,originM,liveHVAC,openings,terminals,turbulence} = r;
    const {steps:[s]} = await read(r,480);
    const mapping = domainFaces(epJSON,domain,dimensionsM,liveHVAC.zone,originM);
    const signal = AbortSignal.timeout(120000);
    const room = await thermalRoom({domain,mapping,fitTerminals:true,dimensionsM,originM,initialK:s.initialK,
      maxCellM:r.spec.maxCellM,terminals,openings,layers:4,turbulence},signal);
    try {
      const air = await room.trial({temperatureK:Object.fromEntries(Object.entries(s.faces).map(([k,f])=>[k,f.temperatureK])),
        internalW:s.internalW,durationS:12,steps:200,hvac:s.hvac,openingFlow:apertureFlow(openings,0,s.airK),solar:s.solar});
      assert.equal(air.turbulence.model,"realizableKE");
      const closed = air.ventilation.records.filter(p=>p.id.startsWith("opening-0-"));
      assert.equal(closed.length,2);
      assert.ok(closed.every(p=>p.heatJ===0 && p.massKg===0));
      checkAir(air,s.internalW+s.solar.windowW,12,0);
      // A missing window source would violate the storage residual limit.
      assert.ok(Math.abs(air.residualJ)<0.2*Math.abs(s.solar.windowW*12));
    } finally {
      await room.dispose();
    }
  });
