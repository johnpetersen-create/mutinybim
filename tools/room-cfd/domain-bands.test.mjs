// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { apertureFlow, runApertures } from "./dynamic-openings.mjs";
import { boundaryRate, designBoundaryRate } from "./air-steps.mjs";
import { domainFaces } from "./domain-faces.mjs";
import { domainGrid } from "./domain-grid.mjs";

const dimensionsM = [3,3,2.5];
const footprintM = [[0,0],[3,0],[3,2],[1,2],[1,3],[0,3]];
const domain = {footprintM,cutsM:[[0,0.5,1,3],[0,1,1.5,2,3],[0,1,2.5]],
  obstructions:[{elementId:"cabinet",fromM:[0.5,1,0],toM:[1,1.5,1]}]};
const supply = {id:"S",kind:"supply",flowM3s:0.001,temperatureK:293,patch:"zMax",fromM:[0.5,0.5],toM:[1,1]};
const terminals = [supply,{id:"R",kind:"return",flowM3s:0.001,patch:"zMax",fromM:[2,1],toM:[2.5,1.5]}];

function shell(ring = footprintM) {
  const height = dimensionsM[2];
  const face = (surface_type,points)=>({surface_type,zone_name:"Study",construction_name:"slab",
    outside_boundary_condition:"Outdoors",sun_exposure:"NoSun",wind_exposure:"NoWind",
    vertices:points.map(([x,y,z])=>({vertex_x_coordinate:x,vertex_y_coordinate:y,vertex_z_coordinate:z}))});
  const surfaces = {bottom:face("Floor",[...ring].reverse().map(p=>[...p,0])),
    roof:face("Roof",ring.map(p=>[...p,height]))};
  ring.forEach((p,i)=>{
    const q = ring[(i+1)%ring.length];
    surfaces["Wall "+i] = face("Wall",[[...p,0],[...q,0],[...q,height],[...p,height]]);
  });
  return surfaces;
}

const bevel = {...domain,footprintM:[[0,0],[3,0],[3,2],[2,3],[0,3]],
  cutsM:[[0,0.5,1,2,3],[0,1,1.5,2,3],[0,1,2.5]]};
const angled = domainFaces({"BuildingSurface:Detailed":shell(bevel.footprintM)},bevel,dimensionsM);
const window = {elementId:"W",patch:"xMax",wallM:[[2.75,2.25],[2.25,2.75]],
  fromM:[0,0.5],toM:[Math.SQRT1_2,2],dischargeCoefficient:0.6,
  schedule:[290,310].map(temperatureK=>({temperatureK,pressurePa:0,fraction:0.5}))};
const close = (a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+" vs "+b);

test("fit both window bands to the bevel with true normal and adjacent prism depth",()=>{
  for (const layers of [0,4,6]) {
    const g = domainGrid(bevel,dimensionsM,0.5,layers,terminals,true,angled,false,[window]);
    close(g.airVolumeM3,21);
    close(g.solidAreas.face4,2.5*Math.SQRT2-1.5*Math.SQRT1_2);
    const bands = g.ports.filter(p=>p.band);
    assert.equal(bands.length,2);
    for (const p of bands) {
      close(p.areaM2,0.75*Math.SQRT1_2);
      close(p.normalDepthM,0.25*Math.SQRT1_2/2);
    }
    for (const i of [0,1]) {
      const flow = apertureFlow([window],i,300);
      const [low,high] = runApertures(bands,flow);
      assert.equal(low.kind,i ? "exhaust" : "supply");
      assert.notEqual(low.kind,high.kind);
      close(low.velocityMps[0],-flow.ports[0].intoRoomM3s* Math.SQRT1_2/low.areaM2);
      close(low.velocityMps[0],low.velocityMps[1]);
      close(boundaryRate([low],g.widths),low.flowM3s/low.areaM2/low.normalDepthM);
      flow.ports[0].wallM = window.wallM.toReversed();
      assert.throws(()=>runApertures(bands,flow),/identity/);
    }
  }
});

test("a recessed band belongs only to its actual wall and cannot be partially blocked",()=>{
  const mapping = domainFaces({"BuildingSurface:Detailed":shell()},domain,dimensionsM);
  const door = {elementId:"D",patch:"yMax",wallM:[[2.5,2],[1.5,2]],fromM:[0,0],toM:[1,2]};
  const grid = (d,openings,ports=terminals)=>domainGrid(d,dimensionsM,0.5,0,ports,true,mapping,false,openings);
  const g = grid(domain,[door]);
  close(g.solidAreas.face4,3);
  close(g.solidAreas.face6,2.5);
  const blocked = {...domain,cutsM:[[0,1,2,2.5,3],[0,1.5,2,3],[0,1,2.5]],
    obstructions:[{elementId:"cabinet",fromM:[2,1.5,0],toM:[2.5,2,1]}]};
  assert.throws(()=>grid(blocked,[door]),/partially covered/);
  assert.throws(()=>grid(domain,[door,{...door,elementId:"D2"}]),/Overlapping/);
  const south = {...door,wallM:[[1,0],[2,0]],patch:"yMin"};
  const wallSupply = {...supply,patch:"yMin",fromM:[1,1],toM:[1.5,1.5]};
  assert.throws(()=>grid(domain,[south],[wallSupply,terminals[1]]),/Overlapping/);
});

test("screen both wall grids, including a late pressure-driven opening",()=>{
  const rows = [{...window,schedule:[{...window.schedule[0],fraction:0},window.schedule[1]]}];
  let first;
  for (const layers of [4,6]) {
    const grid = domainGrid(bevel,dimensionsM,0.5,layers,terminals,true,angled,false,rows);
    const {widths,ports} = grid;
    const wall = widths[2].slice(0,layers);
    close(wall.reduce((s,w)=>s+w,0),0.24);
    close(wall.at(-1)/wall[0],layers===4 ? 2.25 : 1.5);
    close(ports[0].normalDepthM,widths[2].at(-1));
    if (first) assert.ok(wall[0]<first);
    first = wall[0];
    const open = runApertures(ports,apertureFlow(rows,1,300));
    const rate = designBoundaryRate(ports,widths,rows);
    close(rate,boundaryRate(open,widths));
    assert.ok(rate>boundaryRate(ports,widths));
    assert.equal(ports.at(-1).flowM3s,0);
    assert.throws(()=>designBoundaryRate(ports.slice(0,-1),widths,rows),/bands/);
  }
});
