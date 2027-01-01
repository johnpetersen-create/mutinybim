// SPDX-License-Identifier: Apache-2.0
import { airLoopFixture } from "./air-loop-fixture.mjs";

// A translated upper-floor room. Hardware and free area are separate inputs.
export function mixedFixture(makeRoom=airLoopFixture) {
  const fixture = makeRoom();
  const {model,spec} = fixture;
  // Align the four necks and two jambs on the same synthetic core grid.
  for (const id of ["S","S2","R","R2"]) {
    model.elements[id].position.x += 5;
    model.elements[id].position.y += 5;
  }
  Object.assign(spec,{maxCellM:0.5,withOpenings:true,intervals:2,playbackFrames:2,adaptiveTimeStep:true});
  Object.assign(fixture.plan,{counts:[18,18,17],cells:5508});
  const openings = ["window","door"].map((id,i)=>{
    const operation = i ? {"architecture.door_operation":"SLIDING_TO_LEFT"} :
      {"architecture.window_operation":"CASEMENT_RIGHT"};
    model.elements[id] = {
      version:1,authoredRev:{},id,kind:"opening",openingType:id,classId:"arch."+id,
      hostId:"side"+(2*i),mark:"Opening "+i,offset:1500,width:1000,height:2000,
      position:{x:11500,y:-3000+3000*i},values:{"opening.sill_mm":i?0:500,...operation},
    };
    return {elementId:id,dischargeCoefficient:0.6,schedule:[
      {pressurePa:i?-0.3:0.3,temperatureK:294,fraction:0.006,travel:i?0.35:0.2},
      {pressurePa:0,temperatureK:294,fraction:0,travel:0},
    ]};
  });
  return {...fixture,openings};
}

// A 4 × 3.5 m pentagon. The diagonal clips a 2 × 2 m corner.
// The cabinet and four necks share the same half-metre core grid.
export function fittedFixture() {
  const fixture = mixedFixture();
  const e = fixture.model.elements;
  const outline = e.study.bounds.outline;
  outline.splice(1,3,{x:14000,y:-3000},{x:14000,y:-1500},{x:12000,y:500},{x:10000,y:500});
  const side = e.side0;
  for (let i=0;i<outline.length;i++) {
    const id = "side"+i, start = outline[i], end = outline[(i+1)%outline.length];
    e[id] = {...side,id,start,end,placement:{...side.placement,start,end}};
  }
  // A one-metre projection onto each axis spans √2 metres of the wall.
  Object.assign(e.window,{hostId:"side2",offset:1000*Math.SQRT2,width:1000*Math.SQRT2,
    position:{x:13000,y:-500}});
  Object.assign(e.door,{hostId:"side0",position:{x:11500,y:-3000}});
  const position = {x:11500,y:-1500};
  e.cabinet = {kind:"component",id:"cabinet",version:1,authoredRev:{},partition:side.partition,position,
    placement:{kind:"point",levelId:"l2",offsetMm:0,position,rotationDeg:0},size:{x:1000,y:1000},
    typeName:"Cabinet",rotationDeg:0,category:"furniture",height:1000};
  Object.assign(fixture.plan,{dimensionsM:[4,3.5,2.5],counts:[20,19,17],cells:6460});
  return fixture;
}
