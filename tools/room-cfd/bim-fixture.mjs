// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, DEFAULT_SITE, SITE_ID } from "@permitzip/bim-kernel";
import { mechanicalStarterTypes } from "../../packages/bim-pack-mechanical/src/library/mechanical.ts";

// A serialized project with authored conditions. No solver export or port table.
export function bimFixture() {
  const spec = {spaceId:"study",caseId:"design",maxCellM:0.25,intervals:1,start:0,substeps:250,
    withTerminals:true,withModelTerminals:true,withModelHVAC:true};
  const plan = {status:"review",modelId:"synthetic",spec,revision:1,originM:[10,-3,3.5],dimensionsM:[3,3,2.5],
    counts:[24,24,22],cells:12672,review:[]};
  const levelId = "l2";
  const outline = [[0,0],[3000,0],[3000,3000],[0,3000]].map(([x,y]) => ({x:10000+x,y:y-3000}));
  const elements = [
    {...DEFAULT_SITE,id:SITE_ID,location:{latitudeDeg:40,longitudeDeg:-80,timeZoneOffsetHours:-5},
      designConditions:[{id:"summer",label:"Summer",season:"summer",dryBulbC:32,wetBulbC:20,dailyRangeC:5}]},
    {kind:"level",id:levelId,name:"Level",elevationMm:3500},
    {kind:"space",id:spec.spaceId,name:"Study",number:"A",levelId,origin:{kind:"drawn"},
      bounds:{kind:"outline",outline},ceilingHeightMm:2500,slabToSlabMm:2500},
    {kind:"ceiling",id:"lid",levelId,outline,form:"flat",heightMm:2500},
    ...outline.map((start,i) => {
      const end = outline[(i+1)%4];
      return {kind:"wall",id:"side"+i,partition:{level:"Level",zone:"Z",discipline:"architecture"},
        placement:{kind:"line",levelId,start,end,startOffsetMm:0,endOffsetMm:0,lateral:"center",vertical:"bottom"},
        start,end,height:2500,thickness:200,wallType:"Exterior"};
    }),
  ];
  const library = mechanicalStarterTypes("test");
  for (const [id,name,x] of [["S","supply-diffuser-24",745],["R","return-grille-24",2245]]) {
    const typeId = "builtin:"+name+"@1";
    elements.push({kind:"part_type",id:typeId,definition:library.find(p=>p.id===typeId).definition});
    elements.push({kind:"part",id,typeId,levelId,position:{x:10000+x,y:-1505},rotationDeg:90,offsetMm:2500,
      values:{airflow:20,"mechanical.clear_width":250,"mechanical.clear_depth":250,
        ...(id==="S" && {"mechanical.supply_temperature":14})}});
  }
  const model = {modelId:"synthetic",revision:1,settings:DEFAULT_SETTINGS,connections:[],
    elements:Object.fromEntries(elements.map(e => [e.id,{version:1,authoredRev:{},...e}]))};
  return {model,spaceId:spec.spaceId,caseId:spec.caseId,spec,plan};
}
