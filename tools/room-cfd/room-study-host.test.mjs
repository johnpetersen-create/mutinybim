// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { RoomStudy, roomStudyRequest } from "../../packages/bim-editor/demo/room-study.ts";
import { releasedRoomField } from "../../packages/bim-editor/demo/room-field-store.ts";
import { bimFixture } from "./bim-fixture.mjs";
import { viewerFile } from "./room-review.mjs";
import { roomProtocol } from "./reviewed-exchange.mjs";
import { maxCo } from "./air-steps.mjs";

const checks = {peakCo:0.404,airDifferenceK:0.121,meshFraction:0.133,timeFraction:0.021};

// Completing the worker also rereads the protected inputs asynchronously.
async function finished(invoke,jobId) {
  const end = performance.now()+5000;
  while (performance.now()<end) {
    const result = await invoke({action:"status",jobId});
    if (result.body.status!=="running") return result.body;
    await tick();
  }
  assert.fail("The room study did not settle.");
}

async function fixture(t,solve,minutes=2) {
  const root = await mkdtemp(join(tmpdir(),"room-host-"));
  const inputs = await mkdtemp(join(tmpdir(),"room-input-"));
  const key = randomUUID();
  const { model,spaceId,plan } = bimFixture();
  const intent = {modelId:model.modelId,revision:model.revision,spaceId};
  const access = {owner:"operator-session",copyId:model.modelId,current:async()=>model};
  const calls = [];
  const summary = {...intent,spec:{...plan.spec,intervals:minutes,playbackFrames:1},fingerprint:randomUUID(),protocol:roomProtocol,timeControl:{maxCo}};
  const field = viewerFile({status:"complete",result:{mode:"two-way",qualified:true,
    playback:{...intent,caseId:plan.spec.caseId,originM:plan.originM,widths:[[3],[3],[2.5]],
      frames:Array.from({length:minutes},(_,i)=>({endS:(i+1)*60,temperaturesK:[293],velocitiesMps:[[0,0,0]]}))}}},model);
  const service = new RoomStudy(async(task,signal)=>{
    calls.push(task);
    if (!task.approval) return {summary};
    return solve ? solve(task,signal) : {field,checks};
  },root,key,inputs);
  t.after(async()=>{
    service.close();
    await rm(root,{recursive:true,force:true});
    await rm(inputs,{recursive:true,force:true});
  });
  const prepare = {action:"prepare",plan:intent};
  const invoke = (data,token)=>service.dispatch(access,data,token);
  return {service,model,access,summary,field,calls,inputs,root,key,invoke,prepare};
}

test("only same-origin local browsers or secure hosted browsers can use the study route",()=>{
  const local = "http://localhost:3111";
  const secure = "https://model.example";
  const req = {method:"POST",headers:{"content-type":"application/json",host:"localhost:3111",origin:local},
    socket:{remoteAddress:"127.0.0.1"}};
  assert.ok(roomStudyRequest(req,local,true));
  assert.ok(!roomStudyRequest(req,local));
  assert.ok(!roomStudyRequest(req,secure));
  req.socket.remoteAddress = "192.0.2.1";
  assert.ok(!roomStudyRequest(req,local,true));
  req.headers.origin = secure;
  assert.ok(roomStudyRequest(req,secure));
  req.headers.authorization = "Bearer agent";
  assert.ok(!roomStudyRequest(req,secure));
  delete req.headers.authorization;
  req.headers["sec-fetch-site"] = "cross-site";
  assert.ok(!roomStudyRequest(req,secure));
});

test("prepare, approve and publish are independent and bound to owner, model and fingerprint",async t=>{
  const {service,summary,calls,key,root,access,invoke,field,prepare,model} = await fixture(t);
  assert.equal((await invoke({...prepare,approve:true})).code,400);
  assert.equal((await invoke({...prepare,plan:{...prepare.plan,terminals:[]}})).code,400);
  assert.equal((await invoke({...prepare,plan:{...prepare.plan,modelId:"another"}})).code,400);
  assert.equal(calls.length,0);
  const {jobId,fingerprint,status} = (await invoke(prepare)).body;
  assert.equal(status,"review");
  assert.equal(fingerprint,summary.fingerprint);
  assert.equal((await invoke(prepare)).body.jobId,jobId);
  assert.equal(calls.length,1);
  const approval = {action:"approve",jobId,fingerprint};
  for (const wrong of [{owner:"someone-else"},{copyId:"other"}]) {
    assert.equal((await service.dispatch({...access,...wrong},approval,key)).code,404);
  }
  assert.equal((await invoke(approval)).code,403);
  assert.equal((await invoke(approval,randomUUID())).code,403);
  assert.equal((await invoke({...approval,fingerprint:"other"},key)).code,409);
  assert.equal(calls.length,1);
  const results = await Promise.all([invoke(approval,key),invoke(approval,key)]);
  assert.deepEqual(results.map(r=>r.code).sort(),[200,409]);
  const result = await finished(invoke,jobId);
  assert.equal(calls.length,2);
  assert.equal(calls[1].approval,fingerprint);
  assert.ok(!JSON.stringify(calls).includes(key));
  assert.equal(result.status,"qualified");
  assert.match(result.message,/Peak Courant 0.404.*0.5/);
  assert.match(result.message,/0.121 K.*0.2 K/);
  assert.match(result.message,/mesh 13.3%.*15%.*time step 2.1%.*5%/);
  assert.match(result.message,/Numerical checks only/);
  assert.ok(!JSON.stringify(result).includes("velocitiesMps"));
  assert.equal(await releasedRoomField(model,model.modelId,root),null);
  const release = {...approval,action:"publish"};
  assert.equal((await invoke(release)).code,403);
  assert.equal((await invoke(release,key)).body.status,"published");
  assert.equal((await invoke({action:"status",jobId})).body.message,undefined);
  assert.equal(await releasedRoomField(model,model.modelId,root),field);
  assert.equal((await invoke(release,key)).code,409);
});

test("revocation, a same-revision input change or cancellation aborts a pending solve",async t=>{
  for (const mode of ["revoke","move","cancel"]) {
    let aborted = false;
    const data = await fixture(t,(_,signal)=>new Promise(resolve=>signal.addEventListener("abort",()=>{
      aborted = true;
      resolve({field:data.field,checks});
    })));
    const {invoke,prepare,model,access,key,root} = data;
    const {jobId,fingerprint} = (await invoke(prepare)).body;
    await invoke({action:"approve",jobId,fingerprint},key);
    if (mode==="revoke") access.current = async()=>null;
    if (mode==="move") model.elements.S.values.airflow++;
    const status = (await invoke({action:mode==="cancel"?"cancel":"status",jobId})).body.status;
    assert.equal(status,mode==="cancel"?"cancelled":"stale");
    await tick();
    assert.equal(aborted,true);
    assert.equal(await releasedRoomField(model,model.modelId,root),null);
  }
});

test("reviewed schedules cannot change on the way to approval or publication",async t=>{
  const {inputs,model,invoke,prepare,key,root} = await fixture(t);
  const file = join(inputs,Buffer.from(model.modelId).toString("base64url")+".json");
  const save = openings=>writeFile(file,JSON.stringify({...prepare.plan,openings}));
  await save([]);
  const first = (await invoke(prepare)).body;
  await save([{travel:1}]);
  assert.equal((await invoke({action:"approve",jobId:first.jobId,fingerprint:first.fingerprint},key)).code,409);
  const {jobId,fingerprint} = (await invoke(prepare)).body;
  await invoke({action:"approve",jobId,fingerprint},key);
  assert.equal((await finished(invoke,jobId)).status,"qualified");
  await save([{travel:0}]);
  assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
  assert.equal(await releasedRoomField(model,model.modelId,root),null);
  assert.equal((await invoke({action:"status",jobId})).body.message,undefined);
});

test("a qualified field from another case in the same room cannot be published",async t=>{
  let outcome;
  const {invoke,prepare,key,field,model,root} = await fixture(t,()=>outcome);
  const other = JSON.parse(field);
  other.playback.caseId = "different-case";
  outcome = {field:JSON.stringify(other),checks};
  const {jobId,fingerprint} = (await invoke(prepare)).body;
  assert.equal((await invoke({action:"approve",jobId,fingerprint},key)).code,200);
  assert.equal((await finished(invoke,jobId)).status,"failed");
  assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
  assert.equal(await releasedRoomField(model,model.modelId,root),null);
});

test("a failed, one-way or malformed result cannot be published",async t=>{
  for (const outcome of [{failed:true},{mode:"one-way"},{field:"{}"}]) {
    const {invoke,prepare,key} = await fixture(t,()=>outcome);
    const {jobId,fingerprint} = (await invoke(prepare)).body;
    await invoke({action:"approve",jobId,fingerprint},key);
    assert.equal((await finished(invoke,jobId)).status,"failed");
    assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
  }
});

test("reject an ambiguous worker reply even if it also contains a valid field",async t=>{
  const data = await fixture(t,()=>({mode:"one-way",field:data.field,checks}));
  const {invoke,prepare,key} = data;
  const {jobId,fingerprint} = (await invoke(prepare)).body;
  await invoke({action:"approve",jobId,fingerprint},key);
  assert.equal((await finished(invoke,jobId)).status,"failed");
  assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
});

test("a field needs complete, finite verification within every approved limit",async t=>{
  for (const evidence of [undefined, {}, {...checks,log:"private"}, {...checks,peakCo:NaN},
    {...checks,peakCo:0.501}, {...checks,meshFraction:-0.001}, {...checks,timeFraction:Infinity},
    {...checks,airDifferenceK:0.201}, {...checks,airDifferenceK:"0.121"},
    {...checks,meshFraction:0.151}, {...checks,timeFraction:0.051}]) {
    const data = await fixture(t,()=>({field:data.field,...(evidence && {checks:evidence})}));
    const {invoke,prepare,key,model,root} = data;
    const {jobId,fingerprint} = (await invoke(prepare)).body;
    await invoke({action:"approve",jobId,fingerprint},key);
    const result = await finished(invoke,jobId);
    assert.equal(result.status,"failed");
    assert.doesNotMatch(JSON.stringify(result),/private|temperaturesK|Peak Courant/);
    assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
    assert.equal(await releasedRoomField(model,model.modelId,root),null);
  }
});

test("report the stability limit without exposing private logs or a failed field",async t=>{
  const data = await fixture(t,()=>({failed:true,field:data.field,stepLimit:{minimum:1108,ceiling:1000},log:"private"}));
  const {invoke,prepare,key} = data;
  const {jobId,fingerprint} = (await invoke(prepare)).body;
  await invoke({action:"approve",jobId,fingerprint},key);
  const result = await finished(invoke,jobId);
  assert.equal(result.status,"failed");
  assert.match(result.message,/1108 air steps.*1000/);
  assert.doesNotMatch(JSON.stringify(result),/private|temperaturesK/);
  assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
});

test("only measured refinement failures within the approved clock reach the private review",async t=>{
  const mesh = {axis:"mesh",interval:1,metric:"terminalFraction",value:0.1572777};
  for (const [issue,expected] of [
    [mesh,/minute 1.*terminal mass or heat transfer.*15.73%.*meshes.*15.00%/],
    [{...mesh,axis:"time",interval:2,metric:"temperatureK",value:0.12},/minute 2.*0.1200 K.*time steps.*0.1000 K/],
    [{metric:"airDifferenceK",value:0.212},/between solvers.*0.2120 K.*0.2 K/],
    ...[{interval:3},{value:0.15},{value:Infinity},{metric:"private"},{log:"private"},{axis:"private"}]
      .map(change=>[{...mesh,...change},/mean air temperature comparison failed/]),
  ]) {
    const data = await fixture(t,()=>({failed:true,failureCode:"refinement",issue,field:data.field,log:"private"}));
    const {invoke,prepare,key} = data;
    const {jobId,fingerprint} = (await invoke(prepare)).body;
    await invoke({action:"approve",jobId,fingerprint},key);
    const result = await finished(invoke,jobId);
    assert.equal(result.status,"failed");
    assert.match(result.message,expected);
    assert.doesNotMatch(JSON.stringify(result),/private|temperaturesK/);
    assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
  }
});

test("only recognized failures give solver guidance and no failed study releases a field",async t=>{
  for (const [failureCode,expected] of [
    ["hvac-heat",/CFD terminals.*EnergyPlus/],
    ["interval-timeout",/interval.*time limit/i],
    ["trial-limit",/trial limit/i],
    ["study-timeout",/study.*time limit/i],
    ["air-loop-balance",/handler.*branches.*intake against relief/],
    ["refinement",/mesh.*time step/i],
    ["private",/No qualified/],
  ]) {
    const data = await fixture(t,()=>({failed:true,failureCode,field:data.field,reason:"private"}));
    const {invoke,prepare,key,model,root} = data;
    const {jobId,fingerprint} = (await invoke(prepare)).body;
    await invoke({action:"approve",jobId,fingerprint},key);
    const result = await finished(invoke,jobId);
    assert.equal(result.status,"failed");
    assert.match(result.message,expected);
    assert.doesNotMatch(JSON.stringify(result),/private|temperaturesK/);
    assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
    assert.equal(await releasedRoomField(model,model.modelId,root),null);
  }
});

const study = {start:480,intervals:6,withTurbulence:true,withHumidity:true,withSolar:true};
const metrics = {...checks,wallYPlus:{min:1.2,max:78},humidity:{minRelativeHumidityPct:40,maxRelativeHumidityPct:50,maxDewPointK:283.15},
  solar:{peakIncidentW:590,peakTransmittedW:135,transmittedJ:42000}};

test("require every approved physical measurement and keep the review private",async t=>{
  for (const evidence of [metrics,checks,{...metrics,solar:undefined},{...metrics,wallYPlus:{min:2,max:1}},
    {...metrics,humidity:{...metrics.humidity,maxRelativeHumidityPct:101}},
    {...metrics,solar:{...metrics.solar,transmittedJ:60000}}]) {
    const data = await fixture(t,()=>({field:data.field,checks:evidence}),study.intervals);
    const {invoke,summary,prepare,key} = data;
    Object.assign(summary.spec,study);
    const request = {...prepare,plan:{...prepare.plan,study}};
    const {jobId,fingerprint} = (await invoke(request)).body;
    assert.ok(jobId);
    assert.equal((await invoke(prepare)).code,409);
    assert.equal((await invoke({...request,plan:{...request.plan,study:{...study,solver:"fake"}}})).code,400);
    await invoke({action:"approve",jobId,fingerprint},key);
    const result = await finished(invoke,jobId);
    if (evidence===metrics) {
      assert.equal(result.status,"qualified");
      assert.match(result.message,/Wall y\+.*Zone RH.*10.0 °C.*transmitted 135.0 W/);
    } else assert.equal(result.status,"failed");
    assert.doesNotMatch(JSON.stringify(result),/temperaturesK/);
  }
});

test("a nonzero start needs a schedule anchored to the same minute",async t=>{
  const {invoke,summary,prepare,inputs} = await fixture(t);
  Object.assign(summary.spec,study);
  const request = {...prepare,plan:{...prepare.plan,study}};
  const path = join(inputs,Buffer.from(prepare.plan.modelId).toString("base64url")+".json");
  for (const start of [undefined,479,480]) {
    await writeFile(path,JSON.stringify({...prepare.plan,start,openings:[]}));
    const answer = await invoke(request);
    assert.equal(answer.body.status==="review",start===480);
  }
});

test("reject a truncated release for the requested clock even with valid summary metrics",async t=>{
  const data = await fixture(t,()=>({field:data.field,checks:metrics}));
  const {summary,prepare,key,invoke} = data;
  Object.assign(summary.spec,study);
  const {jobId,fingerprint} = (await invoke({...prepare,plan:{...prepare.plan,study}})).body;
  await invoke({action:"approve",jobId,fingerprint},key);
  assert.equal((await finished(invoke,jobId)).status,"failed");
  assert.equal((await invoke({action:"publish",jobId,fingerprint},key)).code,409);
});
