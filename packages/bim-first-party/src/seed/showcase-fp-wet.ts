// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, commandSchema, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";
import { fpSupplyCommand } from "../fp-supply";
import { fpTeeCommand } from "../fp-tee";
import { readTree } from "../fp-schedule";
import { FP_BALANCED, FP_LOSSES } from "../fp-balanced";
import { FP_MINIMUM_CASES } from "../fp-case-forms";
import { FP_MINIMUM } from "../fp-minimum";

// Keep the omitted-loss baseline intact. FP-603 is reserved for the standalone script.
type WetSample = "fp606" | "fp602" | "fp604" | "fp607" | "fp609";
function sample(key: WetSample) {
  if (key === "fp606") return {
    x:361000, y:269000, system:{id:"ex-fp606",name:"Synthetic FP-606 tree",kind:"fire_protection_wet"},
    sheetId:"sheet-fp606", groupId:"group-fp606", number:"FP-606", head:"T606", main:"t606-main", arm:"t606-arm",
  } as const;
  const bodies = key === "fp607";
  const supplied = key === "fp609";
  const marked = key === "fp604" || supplied;
  const system = { id: "sys-" + key, name: supplied ? "Synthetic entry supply study" : bodies ? "Synthetic fitting study" : marked ? "Synthetic tee loss sample" : "Connected wet sample", kind: "fire_protection_wet" } as const;
  return { x: supplied ? 351000 : bodies ? 341000 : marked ? 331000 : 291000, y: 269000, system, sheetId: "sheet-" + key, groupId: "group-" + key,
    number: supplied ? "FP-609" : bodies ? "FP-607" : marked ? "FP-604" : "FP-602", head: key.toUpperCase(), main: key + "-main", arm: key + "-arm" };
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
  if (key === "fp607" || key === "fp606") {
    const prefix = key === "fp606" ? "t606" : key;
    commands.push(
      {type:"place_run_accessory",segmentId:main+"-s1",accessoryId:prefix+"-valve",
        atMm:1000,family:"pipe.valve.study_gate",params:{valve_state:"open"}},
      {type:"resize_stretch",idPrefix:prefix+"-size",segmentIds:[arm+"-s1"],fromMm:500,toMm:1500,
        size:{shape:"pipe",nominalMm:19.05,material:"black_steel",spec:"sch40"},
        transition:{family:"pipe.water.reducer",params:{joint:"threaded"}}},
    );
    for (const [fittingId,c] of [[prefix+"-valve",2],[prefix+"-size-f1",0.4],[prefix+"-size-f2",0.6]] as const)
      commands.push({type:"set_fitting_coefficient",fittingId,role:"body",c,by:"Synthetic V1",at:"2026-01-01T00:00:00Z"});
  }
  return commands;
}

// Solve the actual connected records at seed time. Only the minimum schedule is live.
export function showcaseWetSheet(model: ModelState, key: WetSample = "fp602"): Command[] {
  const { x, y, system, sheetId, groupId, number, head, main, arm } = sample(key);
  const result = readTree(model,system.id);
  const losses = result.audit.teeLosses ?? [];
  if ((key === "fp604" || key === "fp609") && losses.length !== 2) throw Error("FP-604 needs both authored tee paths");
  const bodies = result.audit.fittings ?? [];
  if (key === "fp607" && bodies.length !== 3) throw Error("FP-607 needs three authored body losses");
  const supply = key === "fp609" ? result.audit.supplyCurve : undefined;
  if (key === "fp609" && (!supply || supply.availablePsi === null || supply.marginPsi === null)) throw Error("FP-609 needs a complete in-range supply comparison");
  const title = supply ? "Wet entry supply" : bodies.length ? "Valve and reducer losses" : losses.length ? "Authored tee losses" : "Connected wet tree";
  const heads = result.audit.criticalPaths.map(h => h.headId).join(", ");
  return [
    {type:"create_group",groupId,name:number+" wet tree",defaultVisibility:"hide"},
    {type:"assign_elements_to_group",groupId,ids:[head+"-A",head+"-B",main+"-s1",arm+"-s1",arm+"-f1",...new Set(losses.map(l => l.markerId)),
      ...bodies.map(b => b.id),...(supply ? [supply.id] : []),...new Set(result.rows.map(r => r.runId).filter(id => id.startsWith(key+"-size-")))]},
    {type:"create_sheet",sheetId,number,name:title.toUpperCase(),discipline:"fire_protection",
      group:"Fire protection",titleBlock:"ansi_b_mutinybim"},
    {type:"create_view",viewId:"plan-"+key,name:title,viewType:"floor_plan",
      crop:{min:{x:x-500,y:y-500},max:{x:x+5500,y:y+2500}},
      props:{level:"Level 1",discipline:"fire_protection",scale:32,groupDisplay:{[groupId]:"show"}}},
    {type:"place_viewport",viewportId:"vp-"+key+"-plan",sheetId,viewId:"plan-"+key,center:{x:165,y:78},scale:32},
    {type:"create_view",viewId:"list-"+key,name:supply ? "Supply study sprinkler minimums" : bodies.length ? "Fitting study sprinkler minimums" : losses.length ? "Tee study sprinkler minimums" : "Connected sprinkler minimums",viewType:"schedule",
      props:{discipline:"fire_protection",formSchedule:{kind:FP_MINIMUM.kind,elementId:system.id,
        template:builtinFormTemplate(FP_MINIMUM.kind),textSizeMm:2.5}}},
    {type:"place_viewport",viewportId:"vp-"+key+"-list",sheetId,viewId:"list-"+key,center:{x:165,y:184},title:"none"},
    {type:"create_text_note",itemId:"note-"+key,ownerId:sheetId,at:{x:28,y:222},width:285,textSize:2.5,
      paragraphs:[
        {runs:[{text:"SYNTHETIC WET TREE AT SEED TIME  /  "+result.totalGpm.toFixed(3)+" gpm at "+result.entryPsi.toFixed(3)+" psi at entry",bold:true}]},
        {runs:[{text:"Governing outlet: "+heads+". Hazen-Williams C = 120. "+(losses.length ? "Authored tee losses included." : "Tee losses omitted.")+(supply ? " Synthetic entry supply comparison; no compliance assessment." : " No supply or compliance assessment.")}]},
        ...(supply && supply.availablePsi !== null && supply.marginPsi !== null ? [{runs:[{text:supply.source+" / "+supply.staticPsi+" psi static; "+supply.residualPsi+" psi at "+supply.residualGpm+" gpm; "+supply.availablePsi.toFixed(3)+" psi available; "+supply.marginPsi.toFixed(3)+" psi margin. No extrapolation."}]}] : []),
        ...bodies.map(b => ({ runs: [{ text: b.id+"  /  K = "+b.k+"  /  inlet "+(25.4*b.referenceIn).toFixed(3)+" mm  /  "+
          b.flowGpm.toFixed(3)+" gpm  /  "+(0.3048*b.velocityFps).toFixed(3)+" m/s  /  "+b.psi.toFixed(4)+" psi ("+(6.894757*b.psi).toFixed(3)+" kPa) loss" }] })),
        ...losses.map(l => ({ runs: [{ text: `${l.role.toUpperCase()}  /  ${l.runId}  /  ${l.source}  /  ${l.flowGpm.toFixed(3)} gpm  /  K = ${l.k} based on outgoing velocity  /  ${l.psi.toFixed(4)} psi loss` }] })),
        {runs:[{text:"The schedule shows individual minimums. After changes rerun plumbing.wetTree for system "+system.id+"."}]},
      ]},
  ];
}

export function showcaseWetMarker(model: ModelState): Command {
  return commandSchema.parse(fpTeeCommand(model, "fp604-arm-f1", 0.35, 1.25, "Synthetic T1"));
}

/** Keep FP-605 reserved for its independent runnable script; FP-609 is default seed. */
export function showcaseWetSupplyMarkers(model: ModelState, stage: "tee" | "supply"): Command {
  return commandSchema.parse(stage === "tee" ? fpTeeCommand(model, "fp609-arm-f1", 0.35, 1.25, "Synthetic T2") : fpSupplyCommand(model, "sys-fp609", { staticPsi: 45, residualPsi: 25, residualGpm: 60, source: "Synthetic S2" }));
}

export function showcaseReviewerMarkers(model: ModelState, stage: "tee" | "supply"): Command {
  return commandSchema.parse(stage === "tee"
    ? fpTeeCommand(model,"t606-arm-f1",0.35,1.25,"Synthetic T1")
    : fpSupplyCommand(model,"ex-fp606",{staticPsi:35,residualPsi:18,residualGpm:50,source:"Synthetic S1"}));
}

export function showcaseReviewerSheet(model: ModelState): Command[] {
  const { system, sheetId, groupId, number, head } = sample("fp606");
  const { audit, rows } = readTree(model,system.id);
  const { supplyCurve, fittings, teeLosses } = audit;
  if (supplyCurve?.marginPsi == null || fittings?.length !== 3 || teeLosses?.length !== 2)
    throw Error("FP-606 needs complete supply, fitting and tee evidence");
  const ids = new Set([head+"-A",head+"-B",supplyCurve.id,...rows.map(r=>r.runId),
    ...fittings.map(f=>f.id),...teeLosses.flatMap(t=>[t.id,t.markerId])]);
  const commands: Command[] = [
    {type:"create_group",groupId,name:"FP-606 wet tree",defaultVisibility:"hide"},
    {type:"assign_elements_to_group",groupId,ids:[...ids]},
    {type:"create_sheet",sheetId,number,name:"SYNTHETIC WET STUDY",discipline:"fire_protection",
      group:"Fire protection",titleBlock:"ansi_b_mutinybim"},
  ];
  for (const [form,y] of [[FP_BALANCED,56],[FP_MINIMUM,126],[FP_LOSSES,196]] as const) {
    const viewId = "fp606-"+form.kind;
    commands.push(
      {type:"create_view",viewId,name:"FP-606 "+form.label,viewType:"schedule",
        props:{discipline:"fire_protection",formSchedule:{kind:form.kind,elementId:system.id,
          template:builtinFormTemplate(form.kind),textSizeMm:2.5}}},
      {type:"place_viewport",viewportId:"vp-"+viewId,sheetId,viewId,center:{x:176,y},title:"none"},
    );
  }
  return commands;
}

/** FP-615: the FP-606 tree solved again with each sprinkler type one psi higher. */
export function showcaseWetCasesSheet(): Command[] {
  const { system } = sample("fp606");
  const sheetId = "sheet-fp615", viewId = "fp615-cases";
  return [
    {type:"create_sheet",sheetId,number:"FP-615",name:"WET PRESSURE CASES",discipline:"fire_protection",
      group:"Fire protection",titleBlock:"ansi_b_mutinybim"},
    {type:"create_view",viewId,name:"FP-615 "+FP_MINIMUM_CASES.label,viewType:"schedule",
      props:{discipline:"fire_protection",formSchedule:{kind:FP_MINIMUM_CASES.kind,elementId:system.id,
        template:builtinFormTemplate(FP_MINIMUM_CASES.kind),textSizeMm:2.5}}},
    {type:"place_viewport",viewportId:"vp-"+viewId,sheetId,viewId,center:{x:176,y:100},title:"none"},
  ];
}
