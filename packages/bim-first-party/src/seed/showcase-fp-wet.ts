// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, commandSchema, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";
import { fpTeeCommand } from "../fp-tee";
import { readTree } from "../fp-schedule";
import { FP_MINIMUM } from "../fp-minimum";

// Keep the omitted-loss baseline intact. FP-603 is reserved for the standalone script.
type WetSample = "fp602" | "fp604";
function sample(key: WetSample) {
  const marked = key === "fp604";
  const system = { id: "sys-" + key, name: marked ? "Synthetic tee loss sample" : "Connected wet sample", kind: "fire_protection_wet" } as const;
  return { x: marked ? 331000 : 291000, y: 269000, system, sheetId: "sheet-" + key, groupId: "group-" + key,
    number: marked ? "FP-604" : "FP-602", head: key.toUpperCase(), main: key + "-main", arm: key + "-arm" };
}

export function showcaseWetNetwork(key: WetSample = "fp602"): Command[] {
  const { x, y, system, head, main, arm } = sample(key);
  const pipe = { type:"route_run", levelId:"L1", domain:"pipe", system, elevationMm:2500,
    size:{shape:"pipe", nominalMm:25.4, material:"black_steel", spec:"sch40"} } as const;
  const commands: Command[] = [
    {...pipe,idPrefix:main,points:[{x,y},{x:x+5000,y}]},
    {...pipe,idPrefix:arm,points:[{x:x+3000,y},{x:x+3000,y:y+2000}],
      from:{kind:"run_branch",segmentId:main+"-s1"}},
    {type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}},
  ];
  for (const branch of [false,true]) {
    const id = branch ? head+"-B" : head+"-A";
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
      {type:"connect_runs",a:{elementId:branch ? arm+"-s1" : main+"-s1",port:"end"},b:{elementId:id,port:"inlet"}},
    );
  }
  return commands;
}

// Solve the actual connected records at seed time. Only the minimum schedule is live.
export function showcaseWetSheet(model: ModelState, key: WetSample = "fp602"): Command[] {
  const { x, y, system, sheetId, groupId, number, head, main, arm } = sample(key);
  const result = readTree(model,system.id);
  const losses = result.audit.teeLosses ?? [];
  if (key === "fp604" && losses.length !== 2) throw Error("FP-604 needs both authored tee paths");
  const title = losses.length ? "Authored tee losses" : "Connected wet tree";
  const heads = result.audit.criticalPaths.map(h => h.headId).join(", ");
  return [
    {type:"create_group",groupId,name:number+" wet tree",defaultVisibility:"hide"},
    {type:"assign_elements_to_group",groupId,ids:[head+"-A",head+"-B",main+"-s1",arm+"-s1",arm+"-f1",...new Set(losses.map(l => l.markerId))]},
    {type:"create_sheet",sheetId,number,name:title.toUpperCase(),discipline:"fire_protection",
      group:"Fire protection",titleBlock:"ansi_b_mutinybim"},
    {type:"create_view",viewId:"plan-"+key,name:title,viewType:"floor_plan",
      crop:{min:{x:x-500,y:y-500},max:{x:x+5500,y:y+2500}},
      props:{level:"Level 1",discipline:"fire_protection",scale:32,groupDisplay:{[groupId]:"show"}}},
    {type:"place_viewport",viewportId:"vp-"+key+"-plan",sheetId,viewId:"plan-"+key,center:{x:165,y:78},scale:32},
    {type:"create_view",viewId:"list-"+key,name:losses.length ? "Tee study sprinkler minimums" : "Connected sprinkler minimums",viewType:"schedule",
      props:{discipline:"fire_protection",formSchedule:{kind:FP_MINIMUM.kind,elementId:system.id,
        template:builtinFormTemplate(FP_MINIMUM.kind),textSizeMm:2.5}}},
    {type:"place_viewport",viewportId:"vp-"+key+"-list",sheetId,viewId:"list-"+key,center:{x:165,y:184},title:"none"},
    {type:"create_text_note",itemId:"note-"+key,ownerId:sheetId,at:{x:28,y:222},width:285,textSize:2.5,
      paragraphs:[
        {runs:[{text:"SYNTHETIC WET TREE AT SEED TIME  /  "+result.totalGpm.toFixed(3)+" gpm at "+result.entryPsi.toFixed(3)+" psi at entry",bold:true}]},
        {runs:[{text:"Governing outlet: "+heads+". Hazen-Williams C = 120. "+(losses.length ? "Authored tee losses included." : "Tee losses omitted.")+" No supply or compliance assessment."}]},
        ...losses.map(l => ({ runs: [{ text: `${l.role.toUpperCase()}  /  ${l.runId}  /  ${l.source}  /  ${l.flowGpm.toFixed(3)} gpm  /  K = ${l.k} based on outgoing velocity  /  ${l.psi.toFixed(4)} psi loss` }] })),
        {runs:[{text:"The schedule shows individual minimums. After changes rerun plumbing.wetTree for system "+system.id+"."}]},
      ]},
  ];
}

export function showcaseWetMarker(model: ModelState): Command {
  return commandSchema.parse(fpTeeCommand(model, "fp604-arm-f1", 0.35, 1.25, "Synthetic T1"));
}
