// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";
import { readTree } from "../fp-schedule";
import { FP_MINIMUM } from "../fp-minimum";

const x = 291000, y = 269000, sheetId = "sheet-fp602", groupId = "group-fp602";
const system = { id:"sys-fp602", name:"Connected wet sample", kind:"fire_protection_wet" } as const;
const pipe = { type:"route_run", levelId:"L1", domain:"pipe", system, elevationMm:2500,
  size:{shape:"pipe", nominalMm:25.4, material:"black_steel", spec:"sch40"} } as const;

export function showcaseWetNetwork(): Command[] {
  const commands: Command[] = [
    {...pipe,idPrefix:"fp602-main",points:[{x,y},{x:x+5000,y}]},
    {...pipe,idPrefix:"fp602-arm",points:[{x:x+3000,y},{x:x+3000,y:y+2000}],
      from:{kind:"run_branch",segmentId:"fp602-main-s1"}},
    {type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}},
  ];
  for (const branch of [false,true]) {
    const id = branch ? "FP602-B" : "FP602-A";
    const type: PartTypeDefinition = {
      familyName:"Sample wet sprinkler",typeName:id,category:"pipe_accessory",typeParams:[],typeValues:{},
      instanceParams:[],tagFields:["mark"],source:{kind:"builtin",libraryVersion:"1"},
      geometry:[{kind:"cylinder",center:[0,0,-25],axis:"z",radius:20,height:50}],
      symbol:[{kind:"circle",center:[0,0],radius:60}],
      connectors:[{id:"inlet",label:"Inlet",domain:"pipe",systemKind:system.kind,position:[0,0,0],
        direction:branch ? [0,-1,0] : [-1,0,0],shape:"round",diameter:25.4,flowDirection:"in",role:"load"}],
    };
    commands.push(
      {type:"place_part",partId:id,mark:id,typeId:id+"-type",levelId:"L1",discipline:"fire_protection",
        partType:fpDeviceType(type,"sprinkler",measure("k_factor",5.6,"gpm/psi^0.5"),measure("pressure",branch ? 10 : 7,"psi")),
        position:branch ? {x:x+3000,y:y+2000} : {x:x+5000,y},offsetMm:2500},
      {type:"connect_runs",a:{elementId:branch ? "fp602-arm-s1" : "fp602-main-s1",port:"end"},b:{elementId:id,port:"inlet"}},
    );
  }
  return commands;
}

// Solve the actual connected records at seed time. Only the minimum schedule is live.
export function showcaseWetSheet(model: ModelState): Command[] {
  const result = readTree(model,system.id);
  const heads = result.audit.criticalPaths.map(h => h.headId).join(", ");
  return [
    {type:"create_group",groupId,name:"FP-602 wet tree",defaultVisibility:"hide"},
    {type:"assign_elements_to_group",groupId,ids:["FP602-A","FP602-B","fp602-main-s1","fp602-arm-s1","fp602-arm-f1"]},
    {type:"create_sheet",sheetId,number:"FP-602",name:"CONNECTED WET TREE",discipline:"fire_protection",
      group:"Fire protection",titleBlock:"ansi_b_mutinybim"},
    {type:"create_view",viewId:"plan-fp602",name:"Connected wet tree",viewType:"floor_plan",
      crop:{min:{x:x-500,y:y-500},max:{x:x+5500,y:y+2500}},
      props:{level:"Level 1",discipline:"fire_protection",scale:32,groupDisplay:{[groupId]:"show"}}},
    {type:"place_viewport",viewportId:"vp-fp602-plan",sheetId,viewId:"plan-fp602",center:{x:165,y:78},scale:32},
    {type:"create_view",viewId:"list-fp602",name:"Connected sprinkler minimums",viewType:"schedule",
      props:{discipline:"fire_protection",formSchedule:{kind:FP_MINIMUM.kind,elementId:system.id,
        template:builtinFormTemplate(FP_MINIMUM.kind),textSizeMm:2.5}}},
    {type:"place_viewport",viewportId:"vp-fp602-list",sheetId,viewId:"list-fp602",center:{x:165,y:184},title:"none"},
    {type:"create_text_note",itemId:"note-fp602",ownerId:sheetId,at:{x:28,y:222},width:285,textSize:2.5,
      paragraphs:[
        {runs:[{text:"SYNTHETIC WET TREE AT SEED TIME  /  "+result.totalGpm.toFixed(3)+" gpm at "+result.entryPsi.toFixed(3)+" psi at entry",bold:true}]},
        {runs:[{text:"Governing outlet: "+heads+". Hazen-Williams C = 120. Tee losses omitted. No supply or compliance assessment."}]},
        {runs:[{text:"The schedule shows individual minimums. After changes rerun plumbing.wetTree for system sys-fp602."}]},
      ]},
  ];
}
