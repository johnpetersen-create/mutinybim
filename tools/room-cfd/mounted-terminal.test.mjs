// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { roomTerminals, roomHVAC } from "../../packages/bim-pack-mechanical/src/airflow/room-terminals.ts";
import { bimFixture } from "./bim-fixture.mjs";
import { modelPorts } from "./model-terminals.mjs";

function imported() {
  const { model, spaceId } = bimFixture();
  const e = model.elements;
  const type = structuredClone(e[e.S.typeId]);
  e.S.typeId = type.id = "imported:plate";
  e[type.id] = type;
  const def = type.definition;
  def.source = {kind:"revit",familyName:"Study",typeName:"Plate",revitCategory:"Air Terminals",boundingBoxGeometry:false};
  def.geometry[0].size = [600,400,50];
  def.connectors[0].id = "branch";
  e.S.values["mechanical.clear_width"] = 500;
  e.S.values["mechanical.clear_depth"] = 300;
  Object.assign(e.S,{mount:"on_side",rotationDeg:0,offsetMm:1250,position:{x:10000,y:-1500}});
  return {model,spaceId,def,part:e.S};
}

test("mount first, then rotate a rectangular imported plate onto any of four walls", () => {
  for (const [rotationDeg,x,y,patch] of [[0,10000,-1500,"xMin"],[90,11500,-3000,"yMin"],
    [180,13000,-1500,"xMax"],[270,11500,0,"yMax"]]) {
    const {model,spaceId,part} = imported();
    Object.assign(part,{rotationDeg,position:{x,y}});
    const hvac = roomHVAC(model,spaceId);
    assert.deepEqual(hvac.issues,[]);
    const {terminals,faces} = modelPorts(model,spaceId,hvac.modelTerminals);
    const face = faces.find(f=>f.id==="S");
    assert.equal(face.connectorId,"branch");
    assert.equal(face.patch,patch);
    const supply = terminals.find(f=>f.id==="S");
    assert.equal(supply.patch,patch);
    // Clear depth follows the horizontal wall tangent, clear width is vertical.
    assert.ok(Math.abs(supply.fromM[0]-1.35)<1e-8 && Math.abs(supply.toM[0]-1.65)<1e-8);
    assert.ok(Math.abs(supply.fromM[1]-1)<1e-8 && Math.abs(supply.toM[1]-1.5)<1e-8);
  }
});

test("opposite plates may share plan coordinates, but never an ambiguous owner",()=>{
  const {model,spaceId,part} = imported();
  Object.assign(part,{mount:"turned_over",rotationDeg:90,offsetMm:0,position:{...model.elements.R.position}});
  const {mapping} = roomTerminals(model,spaceId);
  assert.deepEqual(mapping.issues,[]);
  assert.deepEqual(mapping.faces.map(f=>f.patch),["zMax","zMin"]);
  const duplicate = {...model, elements:{...model.elements,other:{...model.elements.study,id:"other"}}};
  assert.match(roomTerminals(duplicate,spaceId).mapping.issues.join(" "),/more than one/);
});

test("exclude uncertain imported geometry, wrong mounting and a plate spanning an opening",()=>{
  for (const mutate of [
    ({def})=>def.source.boundingBoxGeometry = true,
    ({def})=>def.connectors[0].direction = [0,0,-1],
    ({def})=>def.geometry.push(structuredClone(def.geometry[0])),
    ({part})=>part.rotationDeg = 180,
    ({part})=>part.rotationDeg = 35,
    ({part})=>part.offsetMm = 200,
    ({part})=>part.position.x += 2,
    ({model})=>model.elements.window={id:"window",kind:"opening",version:1,authoredRev:{},hostId:"side3",
      openingType:"window",mark:"W",width:1000,height:1000,offset:1500,position:{x:10000,y:-1500},
      values:{"opening.sill_mm":850}},
  ]) {
    const data = imported();
    mutate(data);
    const {mapping} = roomTerminals(data.model,data.spaceId);
    assert.ok(mapping.issues.length,String(mutate));
    assert.ok(!mapping.faces.some(f=>f.id==="S"),String(mutate));
  }
});
