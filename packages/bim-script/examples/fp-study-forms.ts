// SPDX-License-Identifier: Apache-2.0
/** Place three live forms on one synthetic review sheet. Run once on a scratch copy. */
import { building, defineScript, documents, parts, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name:"Level 1", elevation:units.mm(0) });
    const system = {id:"ex-fp606",name:"Synthetic FP-606 tree",kind:"fire_protection_wet"} as const;
    const pipe = {type:"route_run",levelId,domain:"pipe",system,elevationMm:2500,
      size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"}} as const;
    const x = 361000, y = 269000;
    ctx.edit({...pipe,idPrefix:"t606-main",points:[{x,y},{x:x+5000,y}]});
    ctx.edit({...pipe,idPrefix:"t606-arm",points:[{x:x+3000,y},{x:x+3000,y:y+2000}],
      from:{kind:"run_branch",segmentId:"t606-main-s1"}});
    ctx.edit({type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}});
    for (const arm of [false,true]) {
      const id = arm ? "T606-B" : "T606-A";
      const head = parts.part("FP-606 sprinkler",{category:"pipe_accessory",type:id});
      head.cylinder({diameter:units.mm(40),height:units.mm(50)});
      head.connectorAt({id:"inlet",label:"Inlet",domain:"pipe",systemKind:system.kind,shape:"round",diameter:units.in(1),
        at:[units.mm(0),units.mm(0),units.mm(50)],facing:arm ? [0,-1,0] : [-1,0,0],flowDirection:"in",role:"load"});
      const partType = parts.fpDeviceType(head.build(),"sprinkler",
        units.of("k_factor",5.6,"gpm/psi^0.5"),units.of("pressure",arm ? 10 : 7,"psi"));
      ctx.edit({type:"place_part",partId:id,typeId:id+"-type",mark:id,partType,levelId,
        position:arm ? {x:x+3000,y:y+2000} : {x:x+5000,y},offsetMm:2450,discipline:"fire_protection"});
      ctx.edit({type:"connect_runs",a:{elementId:arm ? "t606-arm-s1" : "t606-main-s1",port:"end"},b:{elementId:id,port:"inlet"}});
    }
    ctx.edit({type:"place_run_accessory",segmentId:"t606-main-s1",accessoryId:"t606-valve",
      atMm:1000,family:"pipe.valve.study_gate",params:{valve_state:"open"}});
    ctx.edit({type:"resize_stretch",idPrefix:"t606-size",segmentIds:["t606-arm-s1"],fromMm:500,toMm:1500,
      size:{shape:"pipe",nominalMm:19.05,material:"black_steel",spec:"sch40"},
      transition:{family:"pipe.water.reducer",params:{joint:"threaded"}}});
    for (const [fittingId,c] of [["t606-valve",2],["t606-size-f1",0.4],["t606-size-f2",0.6]] as const) {
      ctx.edit({type:"set_fitting_coefficient",fittingId,role:"body",c,by:"Synthetic V1",at:"2026-01-01T00:00:00Z"});
    }
    const geometry = plumbing.markWetTee(ctx, {
      systemId:system.id, teeId:"t606-arm-f1", mainK:0.35, branchK:1.25, source:"Synthetic T1",
    });
    const markerId = plumbing.markWetSupply(ctx, {
      systemId:system.id, staticPsi:35, residualPsi:18, residualGpm:50, source:"Synthetic S1",
    });
    const sheet = documents.sheet(ctx,{id:"sheet-fp606",number:"FP-606",name:"SYNTHETIC WET STUDY",
      titleBlock:"ansi_b_mutinybim",discipline:"fire_protection",group:"Fire protection"});
    for (const [kind,y] of [["fp_balanced_study",56],["fp_minimum_demand",126],["fp_loss_detail",196]] as const) {
      const view = documents.formSchedule(ctx,{kind,element:system.id});
      documents.place(ctx,sheet,view,{x:units.mm(176),y:units.mm(y)},1,"none");
    }
    const report = plumbing.wetTree(ctx,system.id);
    ctx.report("Working study",{geometry,markerId,receipt:report.receipt});
    ctx.note({publicNote:"Synthetic FP-606. Re-read ex-fp606 after save for the receipt of the persisted model."});
  },
});
