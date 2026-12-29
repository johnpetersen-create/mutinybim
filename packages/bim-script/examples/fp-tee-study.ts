// SPDX-License-Identifier: Apache-2.0
/** Illustrate both outgoing losses on a separate synthetic tree. Run once on a scratch copy. */
import { building, defineScript, parts, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name:"Level 1", elevation:units.mm(0) });
    const system = {id:"ex-fp603",name:"Synthetic FP-603 tree",kind:"fire_protection_wet"} as const;
    const pipe = {type:"route_run",levelId,domain:"pipe",system,elevationMm:2500,
      size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"}} as const;
    const x = 311000, y = 269000;
    ctx.edit({...pipe,idPrefix:"t603-main",points:[{x,y},{x:x+5000,y}]});
    ctx.edit({...pipe,idPrefix:"t603-arm",points:[{x:x+3000,y},{x:x+3000,y:y+2000}],
      from:{kind:"run_branch",segmentId:"t603-main-s1"}});
    ctx.edit({type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}});
    for (const arm of [false,true]) {
      const id = arm ? "T603-B" : "T603-A";
      const head = parts.part("FP-603 sprinkler",{category:"pipe_accessory",type:id});
      head.cylinder({diameter:units.mm(40),height:units.mm(50)});
      head.connectorAt({id:"inlet",label:"Inlet",domain:"pipe",systemKind:system.kind,shape:"round",diameter:units.in(1),
        at:[units.mm(0),units.mm(0),units.mm(50)],facing:arm ? [0,-1,0] : [-1,0,0],flowDirection:"in",role:"load"});
      const partType = parts.fpDeviceType(head.build(),"sprinkler",
        units.of("k_factor",5.6,"gpm/psi^0.5"),units.of("pressure",arm ? 10 : 7,"psi"));
      ctx.edit({type:"place_part",partId:id,typeId:id+"-type",mark:id,partType,levelId,
        position:arm ? {x:x+3000,y:y+2000} : {x:x+5000,y},offsetMm:2450,discipline:"fire_protection"});
      ctx.edit({type:"connect_runs",a:{elementId:arm ? "t603-arm-s1" : "t603-main-s1",port:"end"},b:{elementId:id,port:"inlet"}});
    }
    const geometry = plumbing.markWetTee(ctx, {
      systemId:system.id, teeId:"t603-arm-f1", mainK:0.35, branchK:1.25, source:"Synthetic T1",
    });
    const result = plumbing.wetTree(ctx,system.id);
    const paths = result.audit.teeLosses;
    if (paths?.length !== 2) throw Error("Expected both tee paths");
    ctx.report("Tee losses", {geometry, paths, receipt:result.receipt});
    const sheetId = "sheet-fp603";
    ctx.edit({type:"create_sheet",sheetId,number:"FP-603",name:"WET TEE LOSS STUDY",
      discipline:"fire_protection",group:"Fire protection",titleBlock:"ansi_b_mutinybim"});
    const note = (id:string,y:number,size:number,lines:string[]) => ctx.edit({
      type:"create_text_note",itemId:"fp603-"+id,ownerId:sheetId,at:{x:25,y},width:300,textSize:size,
      paragraphs:lines.map(text => ({runs:[{text}]})),
    });
    note("title",22,5,["FP-603   /   OUTGOING TEE LOSSES"]);
    note("flow",42,3.5,[
      result.totalGpm.toFixed(3)+" gpm at "+result.entryPsi.toFixed(3)+" psi entry pressure",
      "Two synthetic sprinklers   /   C = 120   /   Governing outlet "+result.audit.criticalPaths[0]?.headId,
    ]);
    paths.forEach((p,i) => note(p.role,78+i*40,3.2,[
      p.role.toUpperCase()+"   /   "+p.runId+"   /   section "+p.section+"   /   "+p.psi.toFixed(4)+" psi loss",
      "K = "+p.k+"   /   "+p.flowGpm.toFixed(3)+" gpm   /   "+p.referenceIn.toFixed(4)+" in bore   /   "+p.velocityFps.toFixed(3)+" ft/s",
      p.source+"   /   "+p.markerId+"   /   "+p.id,
    ]));
    note("basis",166,2.8,[
      "Each K uses its outgoing velocity. Synthetic example only. No supply or compliance assessment.",
      "Static working result before sheet creation. Rerun plumbing.wetTree on "+system.id+" after edits.",
      "Geometry "+geometry.slice(0,32)+"...   /   Result "+result.receipt.resultDigest.slice(0,32)+"...",
      "Full tagged digests and loss witnesses are in the script report.",
    ]);
    ctx.note({publicNote:"Synthetic FP-603. Tee losses included. FP-602 is unchanged."});
  },
});
