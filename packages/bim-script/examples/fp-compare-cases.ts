// SPDX-License-Identifier: Apache-2.0
/** Ask what a higher minimum pressure does to a synthetic wet tree, without changing it. Run once on a scratch copy. */
import { building, defineScript, documents, parts, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name:"Level 1", elevation:units.mm(0) });
    const system = {id:"ex-fp615",name:"Synthetic FP-615 tree",kind:"fire_protection_wet"} as const;
    const pipe = {type:"route_run",levelId,domain:"pipe",system,elevationMm:2500,
      size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"}} as const;
    const x = 321000, y = 289000;
    ctx.edit({...pipe,idPrefix:"t612-main",points:[{x,y},{x:x+5000,y}]});
    ctx.edit({...pipe,idPrefix:"t612-arm",points:[{x:x+3000,y},{x:x+3000,y:y+2000}],
      from:{kind:"run_branch",segmentId:"t612-main-s1"}});
    ctx.edit({type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}});
    for (const arm of [false,true]) {
      const id = arm ? "T612-B" : "T612-A";
      const head = parts.part("FP-615 sprinkler",{category:"pipe_accessory",type:id});
      head.cylinder({diameter:units.mm(40),height:units.mm(50)});
      head.connectorAt({id:"inlet",label:"Inlet",domain:"pipe",systemKind:system.kind,shape:"round",diameter:units.in(1),
        at:[units.mm(0),units.mm(0),units.mm(50)],facing:arm ? [0,-1,0] : [-1,0,0],flowDirection:"in",role:"load"});
      const partType = parts.fpDeviceType(head.build(),"sprinkler",
        units.of("k_factor",5.6,"gpm/psi^0.5"),units.of("pressure",arm ? 10 : 7,"psi"));
      ctx.edit({type:"place_part",partId:id,typeId:id+"-type",mark:id,partType,levelId,
        position:arm ? {x:x+3000,y:y+2000} : {x:x+5000,y},offsetMm:2450,discipline:"fire_protection"});
      ctx.edit({type:"connect_runs",a:{elementId:arm ? "t612-arm-s1" : "t612-main-s1",port:"end"},b:{elementId:id,port:"inlet"}});
    }
    plumbing.markWetTee(ctx,{systemId:system.id,teeId:"t612-arm-f1",mainK:0.35,branchK:1.25,source:"Synthetic T1"});
    plumbing.markWetSupply(ctx,{systemId:system.id,staticPsi:35,residualPsi:18,residualGpm:50,source:"Synthetic S1"});

    const { rows } = plumbing.compareWetCases(ctx,{systemId:system.id,cases:[
      {label:"B at 15 psi",minimums:[{typeId:"T612-B-type",minimumPsi:15}]},
      {label:"Both at 15 psi",minimums:[{typeId:"T612-A-type",minimumPsi:15},{typeId:"T612-B-type",minimumPsi:15}]},
    ]});
    ctx.report("Cases",rows.map(row => "refused" in row ? row : {
      label:row.label,entryPsi:row.report.entryPsi,marginPsi:row.report.audit.supplyCurve?.marginPsi ?? null,
      change:row.delta,perPsi:row.sensitivity,withheld:row.withheld,snapshot:row.report.receipt.snapshotDigest,
    }));
    const sheet = documents.sheet(ctx,{id:"sheet-fp615",number:"FP-615",name:"WET PRESSURE CASES",
      titleBlock:"ansi_b_mutinybim",discipline:"fire_protection",group:"Fire protection"});
    const view = documents.formSchedule(ctx,{kind:"fire_protection.minimum_cases",element:system.id});
    documents.place(ctx,sheet,view,{x:units.mm(176),y:units.mm(100)},1,"none");
    ctx.note({publicNote:"Synthetic cases only. The model keeps its own minimum pressures."});
  },
});
