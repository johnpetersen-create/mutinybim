// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { fieldLabel, fieldMesh } from "./field-plane.mjs";
import { renderFieldReport } from "./field-report.mjs";

const port = {id:"s",kind:"supply",patch:"yMax",fromM:[0.1,0.5],toM:[2.9,2],flowM3s:0.04,temperatureK:290};
const opening = {id:"low",kind:"exhaust",patch:"xMin",fromM:[0,0],toM:[1,1],flowM3s:0.02,openingId:"w",band:"low",fraction:0.4};
const frames = [5,10,20].map((endS,j) => ({
  endS,temperaturesK:Array.from({length:12},(_,i) => 293.15+i+2*j),
  velocitiesMps:Array.from({length:12},() => [j,3,4]),
  terminals:[port,opening],outdoorFlowKgS:j*0.001,
}));
const data = {modelId:"fixture",revision:1,spaceId:"hall",caseId:"day",
  widths:[[0.125,2.75,0.125],[1,1],[1,1]],originM:[-8,2,5],
  occupied:[{id:"desk",positionM:[-7.75,3,6.5]}],frames};
const mesh = fieldMesh(data);

test("read project probes on the graded grid in X-fastest order",() => {
  const [probe] = data.occupied;
  const local = mesh.local(probe.positionM);
  assert.deepEqual(local,[0.25,1,1.5]);
  assert.deepEqual(mesh.absolute(local),probe.positionM);
  const i = mesh.index(local);
  assert.equal(i,10); // Y on the internal face moves to the upper cell.
  assert.equal(mesh.at(5).celsius(i),30);
  assert.equal(mesh.at(5).speed(i),5);
  assert.deepEqual(mesh.section(0,2).point(0.1,1.2),[2.9375,0.1,1.2]);
  assert.deepEqual(mesh.section(1,1).point(0.1,1.2),[0.1,1.5,1.2]);
  assert.deepEqual(mesh.section(2,0).point(0.1,1.2),[0.1,1.2,0.5]);
});

test("interpolate in physical metres and seconds, retaining true solver times",() => {
  const p = mesh.section(2,0);
  const t = mesh.at(12.5); // one quarter from 10 to 20
  assert.equal(t.celsius(0),22.5);
  assert.equal(t.velocity(0,0),1.25);
  assert.equal(t.frame.outdoorFlowKgS,0.002);
  assert.equal(mesh.at(10).frame.outdoorFlowKgS,0.001);
  assert.equal(mesh.at(20).a,mesh.at(20).b);
  // Halfway between X cell centers 0.0625 and 1.5, and Y centers 0.5 and 1.5.
  assert.equal(p.bilinear(p.across(0.78125),p.up(1),t.celsius),24.5);
  assert.equal(p.bilinear(p.across(0),p.up(0),t.celsius),22.5);
  assert.throws(() => mesh.at(0));
  assert.throws(() => mesh.at(20.1));
});

test("move projected particles with the changing field, never wrap edges or reverse a face",() => {
  const p = mesh.section(2,0);
  // Over 0.2 s, midpoint Ux = 0.02 and Uy = 3. Ignore Uz = 4 in plan.
  const [x,y] = p.advance(mesh.at(5),mesh.at(5.1),0.1,0.1,0.2);
  assert.ok(Math.abs(x-0.104)<1e-10 && Math.abs(y-0.7)<1e-10);
  assert.equal(p.advance(mesh.at(5),mesh.at(5.1),0.1,1.8,0.2),undefined);
  assert.deepEqual(p.intersection(opening),[[0,0],[0,1]]);
  assert.equal(mesh.section(2,1).intersection(opening),undefined);
  assert.equal(mesh.section(1,1).intersection(port),undefined);
  assert.deepEqual(mesh.section(0,1).intersection(port),[[2,0.5],[2,2]]);
  assert.deepEqual(mesh.section(0,1).intersection({...port,patch:"zMax"}),[[0.5,2],[2,2]]);
});

test("refuse incomplete frames, invalid coordinates, oversized projections and private fields",() => {
  for (const first of [
    {endS:10},{temperaturesK:[]},{velocitiesMps:Array(12).fill([1,2])},
    {temperaturesK:Array(12).fill(400)},{velocitiesMps:Array(12).fill([0,NaN,0])},
    {terminals:[{...port,toM:[4,2]}]}, {terminals:[{...opening,fraction:2}]},
    {outdoorFlowKgS:-0.2},
  ]) assert.throws(() => renderFieldReport({...data,frames:[{...frames[0],...first},frames[1]]}));
  for (const change of [
    {frames:[frames[0]]},{frames:Array(257).fill(frames[0])},
    {widths:[Array(4999).fill(1),Array(10).fill(1),[1]],frames:Array(11).fill(frames[0])},
    {widths:[[0],[1],[1]]},{epJSON:{}},{caseId:"\u202ehidden"},{occupied:[{id:"out",positionM:[0,0,0]}]},
  ]) assert.throws(() => renderFieldReport({...data,...change}));
});

test("embed case text only as inert data with an offline content policy",() => {
  const hostile = "</script><img src=x onerror='alert(1)'>";
  const html = renderFieldReport({...data,modelId:hostile,occupied:[{...data.occupied[0],id:hostile}]});
  assert.ok(!html.includes(hostile));
  assert.match(html,/default-src 'none'/);
  assert.doesNotMatch(html,/unsafe-inline|unsafe-eval|<script src=|<img/);
  const series = html.match(/<script type="application\/json" id="fields">(.+?)<\/script>/)[1];
  assert.equal(JSON.parse(series).modelId,hostile);
  const code = html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const hash = createHash("sha384").update(code).digest("base64");
  assert.ok(html.includes("script-src 'sha384-"+hash+"'"));
});

test("irregular slices, probes and arrows use the same compact order",async ()=>{
  const {projectRoomField,roomFieldGrid} = await import("../../packages/bim-pack-thermal/src/room-field.ts");
  const activeCells = [0,1,10];
  const bands = ["low","high"].map((band,i)=>({...opening,id:band,band,wallM:[[0,1],[0,0]],
    fromM:[0,i/2],toM:[1,(i+1)/2],travel:0.5}));
  const compact = projectRoomField({...data,activeCells,frames:frames.map(f=>({...f,terminals:[port,...bands],
    temperaturesK:activeCells.map(i=>f.temperaturesK[i]),velocitiesMps:activeCells.map(i=>f.velocitiesMps[i])}))});
  // A box-only pressure patch cannot establish which wall bounds the active cells.
  assert.throws(()=>projectRoomField({...compact,frames:compact.frames.map(f=>({...f,terminals:[port,opening]}))}),/fitted opening/);
  const volume = fieldMesh(compact);
  const grid = roomFieldGrid(compact);
  assert.equal(grid.probes[0].cell,2);
  assert.equal(volume.index([0.25,1,1.5]),2);
  assert.equal(volume.index([0.25,1,0.5]),-1);
  const p = volume.section(2,0);
  assert.ok(Number.isNaN(p.bilinear(p.across(0.25),p.up(1.2),volume.at(5).celsius)));
  assert.equal(p.bilinear(p.across(0.25),p.up(0.5),volume.at(5).celsius),21);
  assert.throws(()=>projectRoomField({...compact,activeCells:[0,1,1]}),/order/);
  assert.throws(()=>projectRoomField({...compact,activeCells:[0,1,8]}),/probe/);
});

test("plan and side cuts stop at the diagonal through a selected point",()=>{
  const footprintM = [[0,0],[3,0],[3,1],[2,2],[0,2]];
  const mesh = fieldMesh({...data,footprintM,activeCells:Array.from({length:12},(_,i)=>i)});
  assert.deepEqual(mesh.section(2,0).outlines(),[footprintM]);
  const slice = mesh.section(1,1,1.25);
  assert.deepEqual(slice.outlines(),[[[0,0],[2.75,0],[2.75,2],[0,2]]]);
  assert.equal(slice.bilinear(slice.across(2.6),slice.up(0.5),i=>i),4);
  assert.ok(Number.isNaN(slice.bilinear(slice.across(2.8),slice.up(0.5),i=>i)));
});

test("fitted openings follow the wall in plan and only appear on sections that cut them",()=>{
  const wallM = [[3,1],[2,2]];
  const band = {patch:"xMax",wallM,fromM:[0,0.5],toM:[Math.SQRT2,1.5]};
  assert.deepEqual(mesh.section(2,0).intersection(band),wallM);
  assert.equal(mesh.section(2,1).intersection(band),undefined);
  assert.deepEqual(mesh.section(0,1,2.25).intersection(band),[[1.75,0.5],[1.75,1.5]]);
  assert.deepEqual(mesh.section(1,1,1.5).intersection(band),[[2.5,0.5],[2.5,1.5]]);
  assert.equal(mesh.section(0,0).intersection(band),undefined);
  const recessed = {...band,wallM:[[1,1],[1,2]],toM:[1,1.5]};
  assert.deepEqual(mesh.section(1,1).intersection(recessed),[[1,0.5],[1,1.5]]);
  assert.equal(mesh.section(0,1,1).intersection(recessed),undefined);
});

test("distinguish tiny air movement from zero and shorten fractional seconds without changing solver times",() => {
  assert.equal(fieldLabel(0),"0");
  assert.equal(fieldLabel(-0),"0");
  assert.equal(fieldLabel(0.00012345),"0.00012");
  assert.equal(fieldLabel(-0.0000012345),"-0.0000012");
  const first = 5/3;
  const html = renderFieldReport({...data,frames:[{...frames[0],endS:first},frames[1]]});
  assert.ok(html.includes("<small>1.6667 s</small>"));
  assert.ok(html.includes('"endS":'+first));
});
