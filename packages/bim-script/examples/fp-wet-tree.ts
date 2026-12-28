// SPDX-License-Identifier: Apache-2.0
/** Build a connected synthetic wet tree and read its current working snapshot. */
import { building, defineScript, parts, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name:"Level 1", elevation:units.mm(0) });
    const system = {id:"ex-fp-tree",name:"Synthetic wet tree",kind:"fire_protection_wet"} as const;
    const pipe = {type:"route_run",levelId,domain:"pipe",system,elevationMm:2500,
      size:{shape:"pipe",nominalMm:25.4,material:"black_steel",spec:"sch40"}} as const;
    const x = 301000, y = 269000;
    ctx.edit({...pipe,idPrefix:"wet-main",points:[{x,y},{x:x+5000,y}]});
    ctx.edit({...pipe,idPrefix:"wet-arm",points:[{x:x+3000,y},{x:x+3000,y:y+2000}],
      from:{kind:"run_branch",segmentId:"wet-main-s1"}});
    ctx.edit({type:"set_system_design",systemId:system.id,design:{pipe:{hazenC:120,frictionMethod:"hazen_williams"}}});
    for (const arm of [false,true]) {
      const id = arm ? "wet-B" : "wet-A";
      const head = parts.part("Synthetic sprinkler",{category:"pipe_accessory",type:id});
      head.cylinder({diameter:units.mm(40),height:units.mm(50)});
      head.connectorAt({id:"inlet",label:"Inlet",domain:"pipe",systemKind:system.kind,shape:"round",diameter:units.in(1),
        at:[units.mm(0),units.mm(0),units.mm(50)],facing:arm ? [0,-1,0] : [-1,0,0],flowDirection:"in",role:"load"});
      const partType = parts.fpDeviceType(head.build(),"sprinkler",
        units.of("k_factor",5.6,"gpm/psi^0.5"),units.of("pressure",arm ? 10 : 7,"psi"));
      ctx.edit({type:"place_part",partId:id,typeId:id+"-type",mark:id,partType,levelId,
        position:arm ? {x:x+3000,y:y+2000} : {x:x+5000,y},offsetMm:2450,discipline:"fire_protection"});
      ctx.edit({type:"connect_runs",a:{elementId:arm ? "wet-arm-s1" : "wet-main-s1",port:"end"},b:{elementId:id,port:"inlet"}});
    }
    const result = plumbing.wetTree(ctx,system.id);
    ctx.report("Wet tree", {totalGpm:result.totalGpm,entryPsi:result.entryPsi,
      governing:result.audit.criticalPaths.map(h=>h.headId),receipt:result.receipt});
    ctx.note({publicNote:"Synthetic working snapshot. Tee losses omitted. No supply or compliance assessment."});
  },
});
