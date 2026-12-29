// SPDX-License-Identifier: Apache-2.0
/** Print incoming-bore fitting losses on a separate synthetic tree. Run once on a scratch copy. */
import { building, defineScript, parts, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name:"Level 1", elevation:units.mm(0) });
    const system = {id:"ex-fp608",name:"Synthetic FP-608 tree",kind:"fire_protection_wet"} as const;
    const pipe = {type:"route_run",levelId,domain:"pipe",system,elevationMm:2500,
      size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"}} as const;
    const x = 321000, y = 269000;
    ctx.edit({...pipe,idPrefix:"t608-main",points:[{x,y},{x:x+5000,y}]});
    ctx.edit({...pipe,idPrefix:"t608-arm",points:[{x:x+3000,y},{x:x+3000,y:y+2000}],
      from:{kind:"run_branch",segmentId:"t608-main-s1"}});
    ctx.edit({type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}});
    for (const arm of [false,true]) {
      const id = arm ? "T608-B" : "T608-A";
      const head = parts.part("FP-608 sprinkler",{category:"pipe_accessory",type:id});
      head.cylinder({diameter:units.mm(40),height:units.mm(50)});
      head.connectorAt({id:"inlet",label:"Inlet",domain:"pipe",systemKind:system.kind,shape:"round",diameter:units.in(1),
        at:[units.mm(0),units.mm(0),units.mm(50)],facing:arm ? [0,-1,0] : [-1,0,0],flowDirection:"in",role:"load"});
      const partType = parts.fpDeviceType(head.build(),"sprinkler",
        units.of("k_factor",5.6,"gpm/psi^0.5"),units.of("pressure",arm ? 10 : 7,"psi"));
      ctx.edit({type:"place_part",partId:id,typeId:id+"-type",mark:id,partType,levelId,
        position:arm ? {x:x+3000,y:y+2000} : {x:x+5000,y},offsetMm:2450,discipline:"fire_protection"});
      ctx.edit({type:"connect_runs",a:{elementId:arm ? "t608-arm-s1" : "t608-main-s1",port:"end"},b:{elementId:id,port:"inlet"}});
    }
    ctx.edit({type:"place_run_accessory",segmentId:"t608-main-s1",accessoryId:"t608-valve",
      atMm:1000,family:"pipe.valve.study_gate",params:{valve_state:"open"}});
    ctx.edit({type:"resize_stretch",idPrefix:"t608-size",segmentIds:["t608-arm-s1"],fromMm:500,toMm:1500,
      size:{shape:"pipe",nominalMm:19.05,material:"black_steel",spec:"sch40"},
      transition:{family:"pipe.water.reducer",params:{joint:"threaded"}}});
    for (const [fittingId,c] of [["t608-valve",2],["t608-size-f1",0.4],["t608-size-f2",0.6]] as const) {
      ctx.edit({type:"set_fitting_coefficient",fittingId,role:"body",c,by:"Synthetic V1",at:"2026-01-01T00:00:00Z"});
    }
    const result = plumbing.wetTree(ctx,system.id);
    const bodies = result.audit.fittings;
    if (bodies?.length !== 3 || result.audit.junctions[0]?.loss !== "tee loss omitted")
      throw Error("Expected three body losses and one unmarked tee");
    ctx.report("Body losses", {bodies,products:result.audit.products,receipt:result.receipt});
    const sheetId = "sheet-fp608";
    ctx.edit({type:"create_sheet",sheetId,number:"FP-608",name:"WET FITTING STUDY",
      discipline:"fire_protection",group:"Fire protection",titleBlock:"ansi_b_mutinybim"});
    const note = (id:string,y:number,size:number,lines:string[]) => ctx.edit({
      type:"create_text_note",itemId:"fp608-"+id,ownerId:sheetId,at:{x:25,y},width:300,textSize:size,
      paragraphs:lines.map(text => ({runs:[{text}]})),
    });
    note("title",22,5,["FP-608   /   VALVE AND REDUCER LOSSES"]);
    note("flow",40,3.5,[
      result.totalGpm.toFixed(3)+" gpm at "+result.entryPsi.toFixed(3)+" psi entry pressure",
      "Two synthetic sprinklers   /   C = 120   /   Governing outlet "+result.audit.criticalPaths[0]?.headId,
    ]);
    bodies.forEach((b,i) => {
      const run = result.rows[b.section]?.runId;
      const product = result.audit.products.find(p=>p.runId===run);
      if (!product) throw Error("Missing section product");
      note(b.id,68+i*34,3.2,[
        b.id+"   /   "+b.family+"   /   "+(b.state ?? "transition")+"   /   "+b.psi.toFixed(4)+" psi loss",
        "K = "+b.k+"   /   "+b.flowGpm.toFixed(3)+" gpm   /   "+(25.4*b.referenceIn).toFixed(3)+" mm bore   /   "+(0.3048*b.velocityFps).toFixed(3)+" m/s",
        "Incoming "+run+"   /   "+product.productId+"   /   "+b.coefficient.by+"   /   "+b.coefficient.at,
      ]);
    });
    note("basis",178,2.8,[
      "Each K uses incoming velocity. Tee loss omitted. Synthetic study only. No supply or compliance assessment.",
      "Static working result before sheet creation. Rerun plumbing.wetTree on "+system.id+" after edits.",
      "Result "+result.receipt.resultDigest.slice(0,32)+"...   /   Full tagged digests and fitting evidence in script report.",
    ]);
    ctx.note({publicNote:"Synthetic FP-608. Three fitting losses included. Tee loss omitted."});
  },
});
