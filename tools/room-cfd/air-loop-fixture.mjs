// SPDX-License-Identifier: Apache-2.0
import { mechanicalStarterTypes } from "../../packages/bim-pack-mechanical/src/library/mechanical.ts";
import { bimFixture } from "./bim-fixture.mjs";

// Two supplies with a 1:2 neck split. Two equal returns. Real pack fields
// and service membership, without a solver input or hand-authored node names.
export function airLoopFixture() {
  const fixture = bimFixture();
  const {model,spec,spaceId} = fixture;
  const {elements} = model;
  Object.assign(spec,{withAirLoops:true,withOutdoorAir:true});
  function add(row) {
    elements[row.id] = {version:1,authoredRev:{},...row};
  }
  for (const id of ["S","R"]) {
    const part = elements[id];
    part.position.y = -2255;
    part.values.airflow = id==="S" ? 40 : 60;
    part.values["mechanical.clear_width"] = part.values["mechanical.clear_depth"] = 500;
    add({...structuredClone(part),id:id+"2",position:{...part.position,y:-755},
      values:{...part.values,airflow:id==="S" ? 80 : 60}});
  }
  const library = mechanicalStarterTypes("test");
  for (const [id,ref,values] of [
    ["AHU","rtu-5-ton@3",{"mechanical.supply_temperature":13}],
    ["VAV","vav-8@2",{max_cfm:120,min_cfm:30,space_id:spaceId}],
  ]) {
    const typeId = "builtin:"+ref;
    const definition = structuredClone(library.find(l=>l.id===typeId).definition);
    if (id==="AHU") {
      definition.familyName = "Air handling unit";
      definition.typeName = "Single duct variable volume";
      definition.typeValues.supply_cfm = 120;
      definition.typeValues.outdoor_cfm = 12;
    }
    add({kind:"part_type",id:typeId,definition});
    add({kind:"part",id,typeId,levelId:"l2",mark:id,
      position:{x:id==="AHU"?15000:11500,y:-1505},offsetMm:2300,rotationDeg:0,values});
  }
  add({id:"zone",kind:"zone",name:"Z",purpose:"thermal",spaceIds:[spaceId],servedBy:"AHU"});
  for (const [id,unit,port,parts,connector] of [
    ["trunk","AHU","supply",["VAV"],"inlet"],
    ["supply","VAV","outlet",["S","S2"],"neck"],
    ["return","AHU","return",["R","R2"],"neck"],
  ]) {
    add({id,kind:"service_link",trade:"mechanical",adapter:"mechanical",role:"branch",
      source:{elementId:unit,port,positions:[]},members:parts.map(elementId=>({elementId,connector})),
      description:id==="return"?"Return air":"Supply air"});
  }
  return fixture;
}

export function parallelFixture() {
  const fixture = airLoopFixture();
  const e = fixture.model.elements;
  delete e.VAV;
  delete e.trunk;
  e.AHU2 = {...structuredClone(e.AHU),id:"AHU2",mark:"AHU2",position:{x:14000,y:-296}};
  e.zone2 = {...structuredClone(e.zone),id:"zone2",name:"B",servedBy:"AHU2"};
  e.S.values.airflow = e.S2.values.airflow = 60;
  for (const id of ["supply","return"]) {
    const link = e[id];
    link.source = {...link.source,elementId:"AHU",port:id};
    const peer = {...structuredClone(link),id:id+"2"};
    peer.source.elementId = "AHU2";
    peer.members.shift();
    e[peer.id] = peer;
    link.members.pop();
  }
  return fixture;
}
