// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // Every part is read, so a part standing in the way out is found, never assumed absent.
  reads: { levels: true, kinds: ["part"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, {name:"Technical room sample",elevation:units.mm(0)});
    const pt = (x:number,y:number) => ({x:units.mm(x),y:units.mm(y)});
    const type = parts.part("Sample service cabinet", {type:"Plan-fit training",category:"mechanical_equipment"});
    type.box({length:units.mm(1000),width:units.mm(700),height:units.mm(850)});
    type.connector("front", {id:"in",label:"Inlet",shape:"rect",width:units.mm(300),height:units.mm(200),domain:"duct",systemKind:"return_air"});
    type.clearance({id:"service",name:"Sample service access",purpose:"service_access",face:"front",depth:units.mm(800)});
    const skid = parts.part("Sample pump skid", {type:"Plan-fit training",category:"mechanical_equipment"});
    skid.box({length:units.mm(1950),width:units.mm(400),height:units.mm(600)});
    const typeId = ctx.id("technical-unit");
    const skidTypeId = ctx.id("pump-skid");
    ctx.edit({type:"save_part_types",label:"Sample service cabinet and pump skid",
      types:[{typeId,definition:type.build()},{typeId:skidTypeId,definition:skid.build()}]});
    const unit = equipment.place(ctx, {level,type:typeId,mark:"TF-SAMPLE-01",at:pt(1500,1000),height:units.mm(0),rotationDeg:0});
    // The skid spans x 300–2250 between the cabinet and the door: only the wide alcove has room to go round it.
    equipment.place(ctx, {level,type:skidTypeId,mark:"P-SAMPLE-01",at:pt(1275,1650),height:units.mm(0),rotationDeg:0});
    const generous = building.space(ctx,{level,number:"TF-A",name:"Wide alcove",outline:[pt(0,-500),pt(3200,-500),pt(3200,3000),pt(0,3000)]});
    const tight = building.space(ctx,{level,number:"TF-B",name:"Tight alcove",outline:[pt(0,-500),pt(2450,-500),pt(2450,3000),pt(0,3000)]});
    // The back wall's face toward the alcoves is y = 3000. Its 1000 mm door is at x 1000–2000.
    const wall = building.wall(ctx,{level,from:pt(-200,3100),to:pt(3400,3100),thickness:units.mm(200),height:units.mm(3000)});
    const doorId = building.door(ctx,{wall,along:units.mm(1700),width:units.mm(1000),height:units.mm(2100),mark:"D-SAMPLE"});
    // Hinged at its west jamb (toward the wall's start), the leaf opens to the wall's right: into the alcoves.
    const leaf = {doorId,hinge:"start" as const,swingsTo:"right" as const};
    const sheet = documents.sheet(ctx,{number:"Q-992",name:"Sample technical room fit",titleBlock:"ansi_b_mutinybim"});
    const review = documents.technicalRoomFit(ctx,{equipmentId:unit.id,drawingBasisIds:[sheet],inletIds:["in"],clearanceIds:["service","headroom"],
      variants:[
        {name:"Wide option",regionId:generous,removal:{...leaf,path:[pt(1500,1000),pt(2800,1000),pt(2800,2500),pt(1500,2500),pt(1500,3000)]}},
        {name:"Tight option",regionId:tight,removal:{...leaf,path:[pt(1500,1000),pt(1500,3000)]}},
      ]});
    ctx.report("Technical room fit, plan evidence only",review);
    ctx.report("Way out per option",review.variants.map((v) => ({option:v.name,status:v.removal?.status,blockedBy:v.removal?.blockedBy})));
    ctx.note({publicNote:"Created one synthetic cabinet, a pump skid, a back wall with one door and two plan alternatives. This is not a fit approval."});
    ctx.label("Compare one fixed cabinet and its way out across two actual plan regions");
  },
});
