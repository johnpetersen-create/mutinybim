// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { currentCase, localStudy, terminalReview } from "./room-review.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"room-review-test-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"current.json");
  const plan = join(dir,"request.json");
  const data = {
    model:{modelId:"alpha",revision:4,settings:{},elements:{room:{id:"room",kind:"space"}},connections:[]},
    source:{modelId:"alpha",revision:4,spaceId:"room",caseId:"summer",zone:"Study"},
    epJSON:{Zone:{Study:{}}},
  };
  const save = () => writeFileSync(file,JSON.stringify(data));
  save();
  return {file,plan,data,save};
}

test("read the host's current binding again and refuse a changed model or zone",t => {
  const {file,data,save} = fixture(t);
  assert.equal(currentCase(file).caseId,"summer");
  for (const changes of [{modelId:"beta"},{spaceId:"other"},{revision:5},{zone:"East"}]) {
    const original = data.source;
    data.source = {...original,...changes};
    save();
    assert.throws(() => currentCase(file));
    data.source = original;
  }
  data.epJSON.Zone.other = {};
  save();
  assert.throws(() => currentCase(file));
});

test("the local operator receives the exact approved live node names",t => {
  const {file,data,save} = fixture(t);
  data.liveHVAC = {supplyNode:"Supply",returnNode:"Return"};
  save();
  assert.deepEqual(currentCase(file).liveHVAC,data.liveHVAC);
  data.liveHVAC.returnNode = "SUPPLY";
  save();
  assert.throws(() => currentCase(file));
});

test("accept occupied probes only as data on the trusted binding", t => {
  const {file,data,save} = fixture(t);
  data.occupied = {columns:1,rows:2,heightsM:[0.1,1.1]};
  save();
  assert.deepEqual(currentCase(file).occupied,data.occupied);
  data.occupied.path = "outside";
  save();
  assert.throws(() => currentCase(file));
});

test("the protected case supplies clothing temperature but cannot inject a method",t => {
  const {file,data,save} = fixture(t);
  data.radiation = {clothingSurfaceK:306};
  save();
  assert.deepEqual(currentCase(file).radiation,data.radiation);
  data.radiation.method = "override";
  save();
  assert.throws(() => currentCase(file));
});

test("reject missing, damaged, linked or oversized exports and script approval fields",async t => {
  const {file,plan} = fixture(t);
  await assert.rejects(localStudy(plan,file));
  writeFileSync(plan,JSON.stringify({approved:true,weather:"case.epw"}));
  await assert.rejects(localStudy(plan,file));
  writeFileSync(plan," ".repeat(16_385));
  await assert.rejects(localStudy(plan,file));
  writeFileSync(file,"{");
  assert.throws(() => currentCase(file));
  const link = file+".link";
  symlinkSync(plan,link);
  assert.throws(() => currentCase(link));
});

test("a pipeline cannot approve a local study",{skip:!!process.stdin.isTTY},async () => {
  await assert.rejects(terminalReview({},new AbortController().signal),/terminal/);
});

test("only the protected opening schedule can supply pressure and effective area",t=>{
  const {file,data,save} = fixture(t);
  data.openings = [{elementId:"east",dischargeCoefficient:0.6,
    schedule:[{fraction:0.25,temperatureK:293.15,pressurePa:0.5}]}];
  save();
  assert.deepEqual(currentCase(file).openings,data.openings);
  data.openings[0].schedule[0].approved=true;
  save();
  assert.throws(()=>currentCase(file));
});

test("the protected model-terminal binding accepts only approved size and temperature fields",t=>{
  const {file,data,save}=fixture(t);
  data.modelTerminals=[{id:"s",clearSizeM:[0.2,0.3],temperatureK:292},{id:"r",clearSizeM:[0.25,0.25]}];
  save();
  assert.deepEqual(currentCase(file).modelTerminals,data.modelTerminals);
  data.modelTerminals[0].patch="zMax";
  save();
  assert.throws(()=>currentCase(file));
});
