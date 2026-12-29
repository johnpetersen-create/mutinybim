// SPDX-License-Identifier: Apache-2.0
/** One synthetic supply comparison. Run once on a scratch copy. */
import { building, defineScript, parts, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name:"Level 1", elevation:units.mm(0) });
    const system = {id:"ex-fp605",name:"Synthetic FP-605 tree",kind:"fire_protection_wet"} as const;
    const x = 311000, y = 289000, id = "S605-A", segment = "s605-main-s1";
    ctx.edit({type:"route_run",levelId,domain:"pipe",system,elevationMm:2500,
      size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"},
      idPrefix:"s605-main",points:[{x,y},{x:x+5000,y}]});
    ctx.edit({type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}});
    const head = parts.part("FP-605 sprinkler",{category:"pipe_accessory",type:id});
    head.cylinder({diameter:units.mm(40),height:units.mm(50)});
    head.connectorAt({id:"inlet",label:"Inlet",domain:"pipe",systemKind:system.kind,shape:"round",diameter:units.in(1),
      at:[units.mm(0),units.mm(0),units.mm(50)],facing:[-1,0,0],flowDirection:"in",role:"load"});
    const partType = parts.fpDeviceType(head.build(),"sprinkler",
      units.of("k_factor",5.6,"gpm/psi^0.5"),units.of("pressure",10,"psi"));
    ctx.edit({type:"place_part",partId:id,typeId:id+"-type",mark:id,partType,levelId,
      position:{x:x+5000,y},offsetMm:2450,discipline:"fire_protection"});
    ctx.edit({type:"connect_runs",a:{elementId:segment,port:"end"},b:{elementId:id,port:"inlet"}});
    const markerId = plumbing.markWetSupply(ctx, {
      systemId:system.id, staticPsi:35, residualPsi:18, residualGpm:50, source:"Synthetic S1",
    });
    const result = plumbing.wetTree(ctx,system.id);
    const curve = result.audit.supplyCurve;
    const pipe = result.audit.products.find(p => p.runId === segment);
    if (!pipe) throw Error("Missing listed pipe for the entry run");
    if (!curve || curve.id !== markerId || curve.availablePsi === null || curve.marginPsi === null)
      throw Error("Expected an in-range entry comparison with complete loss coverage");
    ctx.report("Entry supply", {curve, receipt:result.receipt});
    const sheetId = "sheet-fp605";
    ctx.edit({type:"create_sheet",sheetId,number:"FP-605",name:"WET ENTRY SUPPLY",
      discipline:"fire_protection",group:"Fire protection",titleBlock:"ansi_b_mutinybim"});
    const note = (key:string,y:number,size:number,lines:string[]) => ctx.edit({
      type:"create_text_note",itemId:"fp605-"+key,ownerId:sheetId,at:{x:25,y},width:300,textSize:size,
      paragraphs:lines.map(text => ({runs:[{text}]})),
    });
    note("title",22,5,["FP-605   /   WET ENTRY SUPPLY"]);
    note("comparison",46,3.8,[
      curve.totalGpm.toFixed(3)+" gpm at "+curve.entryId+"   /   "+curve.entryPsi.toFixed(3)+" psi required",
      curve.availablePsi.toFixed(3)+" psi available   /   "+curve.marginPsi.toFixed(3)+" psi margin",
    ]);
    note("supply",86,3.2,[
      curve.source+"   /   "+curve.id+"   /   "+curve.typeId,
      curve.staticPsi+" psi static   /   "+curve.residualPsi+" psi at "+curve.residualGpm+" gpm",
      "Pressure drop scales with (flow / residual flow) raised to "+curve.exponent+". No extrapolation.",
    ]);
    note("demand",126,3.2,[
      id+"   /   K = 5.6 gpm per square root psi   /   10 psi minimum",
      "5000 mm level run   /   "+pipe.listedBoreMm.toFixed(3)+" mm bore, Schedule 40 black steel   /   Hazen-Williams C = 120",
    ]);
    note("basis",166,2.8,[
      "Synthetic inputs at the entry datum. No compliance assessment.",
      "Static working result before sheet creation. Rerun plumbing.wetTree on "+system.id+" after edits.",
      "Result "+result.receipt.resultDigest.slice(0,32)+"...   /   Full tagged digests in the script report.",
    ]);
    ctx.note({publicNote:"Synthetic FP-605. Supply comparison only."});
  },
});
