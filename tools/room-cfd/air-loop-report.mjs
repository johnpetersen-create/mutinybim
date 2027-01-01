// SPDX-License-Identifier: Apache-2.0
import { referenceFlowM3s, sensibleHeatJ } from "./reference-air.mjs";
import { z } from "zod";

const id = z.string().min(1).max(128).refine(s=>s===s.trim() && !/\p{C}/u.test(s));
const node = id.refine(s=>s.length<=100);
const fraction = z.number().min(0).max(1);
const flow = z.number().nonnegative().max(1e4);
const heat = z.number().min(-1e6).max(1e6);
const K = z.number().min(260).max(340);
const port = z.strictObject({id,kind:z.enum(["supply","return"]),share:fraction.positive()});
const branch = z.strictObject({
  name:node,handlerId:id,adu:node,terminal:node,supplyNode:node,returnNode:node,
  outdoorNode:node,reliefNode:node,economizer:node,vavId:id.optional(),reheat:node.optional(),
  ports:z.array(port).min(2).max(24),
});
const sum = (rows,value) => rows.reduce((total,row)=>total+value(row),0);
const distinct = names => new Set(names).size===names.length;
function valid({airLoops:loops}) {
  const ports = loops.flatMap(b=>b.ports);
  return ports.length<=24 && distinct(ports.map(p=>p.id)) &&
    distinct(loops.map(b=>b.handlerId)) && distinct(loops.map(b=>b.name.toUpperCase())) &&
    distinct(loops.flatMap(b=>[b.supplyNode,b.returnNode,b.outdoorNode,b.reliefNode]).map(s=>s.toUpperCase())) &&
    loops.every(b=>Boolean(b.reheat)===Boolean(b.vavId) && ["supply","return"].every(kind=>
      Math.abs(sum(b.ports,p=>p.kind===kind ? p.share : 0)-1)<1e-10));
}
const totals = {massFlowKgS:flow,temperatureK:K,returnK:K,sensibleW:heat};
const reading = branch.extend({
  ...totals,loopKgS:flow,outdoorKgS:flow,reliefKgS:flow,roomOutdoorKgS:flow,
  outdoorK:z.number().min(180).max(350),economizerFraction:fraction,
  damper:fraction.optional(),reheatW:heat.nonnegative().optional(),
}).refine(r=>Boolean(r.vavId)===(r.damper!==undefined) && Boolean(r.vavId)===(r.reheatW!==undefined)
  && r.outdoorKgS<=r.loopKgS+1e-8 && Math.abs(r.reliefKgS-r.outdoorKgS)<=1e-8
  && r.roomOutdoorKgS<=r.massFlowKgS+1e-8 && r.roomOutdoorKgS<=r.outdoorKgS+1e-8
  && (r.massFlowKgS>0 || (r.sensibleW===0 && !r.reheatW)));
export const airSelection = z.strictObject({zone:node,airLoops:z.array(branch).min(1).max(4)}).refine(valid);
export const airReport = z.strictObject({zone:node,airLoops:z.array(reading).min(1).max(4),...totals,
  systemSteps:z.int().min(1).max(60)}).refine(valid).refine(r=>
    Math.abs(sum(r.airLoops,b=>b.massFlowKgS)-r.massFlowKgS)<=1e-8 &&
    Math.abs(sum(r.airLoops,b=>b.sensibleW)-r.sensibleW)<=1e-6 &&
    ["temperatureK","returnK"].every(k=>{
      const total = sum(r.airLoops,b=>b[k]*(r.massFlowKgS ? b.massFlowKgS : 1));
      return Math.abs(total/(r.massFlowKgS || r.airLoops.length)-r[k])<=1e-8;
    }));

export function checkAirPaths(selected,terminals) {
  const ports = selected.airLoops.flatMap(b=>b.ports);
  if (ports.length!==terminals?.length || !ports.every(p=>terminals.some(t=>t.id===p.id && t.kind===p.kind))) {
    throw Error("Match every air loop outlet and return to a unique terminal.");
  }
}

function pathsOf(report) {
  const paths = report.airLoops.map(r=>branch.parse(Object.fromEntries(
    Object.keys(branch.shape).filter(k=>k in r).map(k=>[k,r[k]]))));
  return {zone:report.zone,airLoops:paths};
}

export function checkReading(selected,report) {
  if (JSON.stringify(pathsOf(selected))!==JSON.stringify(pathsOf(report))) {
    throw Error("Air paths differ from the reviewed case.");
  }
}

// Relative differences for mesh comparisons. Absolute tolerances for a
// repeated trial. Opposite changes in two handlers must never cancel.
export function loopDifferences(a,b,trial=false) {
  const x = a?.airLoops ?? [], y = b?.airLoops ?? [];
  if (x.length!==y.length) throw Error("Air loops changed.");
  if (x.length) checkReading(a,b);
  let fraction = 0, temperatureK = 0;
  for (const [i,r] of x.entries()) {
    const s = y[i];
    for (const key of ["temperatureK","returnK","outdoorK"]) temperatureK = Math.max(temperatureK,Math.abs(r[key]-s[key]));
    for (const key of ["massFlowKgS","loopKgS","outdoorKgS","roomOutdoorKgS","sensibleW","reheatW","damper","economizerFraction"]) {
      const tolerance = key.endsWith("W") ? 0.05 : 1e-5;
      const left = r[key] ?? 0, right = s[key] ?? 0;
      if (trial && key.endsWith("KgS") && (left===0)!==(right===0)) return {fraction:2,temperatureK};
      fraction = Math.max(fraction,Math.abs(left-right)/(trial ? tolerance : Math.max(tolerance,Math.abs(right))));
    }
  }
  return {fraction,temperatureK};
}

export function branchConditions(reading,p) {
  if (!reading) return {flowM3s:p.flowM3s,temperatureK:p.temperatureK};
  if (!reading.airLoops) return {flowM3s:referenceFlowM3s(reading.massFlowKgS),temperatureK:reading.temperatureK};
  for (const b of reading.airLoops) {
    const port = b.ports.find(t=>t.id===p.id && t.kind===p.kind);
    if (port) return {flowM3s:referenceFlowM3s(b.massFlowKgS*port.share),temperatureK:b.temperatureK};
  }
  throw Error("Terminal is outside the reviewed air loop.");
}

// Use only the measured advective return component. Hotter exhaust
// removes extra heat from the room. A supply, wall or diffusion error
// cannot be charged to stratification. Signs and the sensible heat datum
// match terminalBudget (kg outward, J inward, reference 293.15 K).
function mechanicalRecords(hvac,ventilation) {
  const ports = hvac.airLoops.flatMap(b=>b.ports);
  const items = ventilation.records.filter(p=>p.kind!=="opening");
  const index = new Map(items.map(p=>[p.id,p]));
  if (ports.length!==items.length || index.size!==items.length ||
      ports.some(p=>index.get(p.id)?.kind!==p.kind)) throw Error("Incomplete mechanical port measurements.");
  return index;
}

function returnTransferJ(branch,index) {
  return sum(branch.ports,p=>{
    if (p.kind!=="return") return 0;
    const r = index.get(p.id);
    const transfer = r.advectiveJ+sensibleHeatJ(r.massKg,branch.returnK);
    if (!Number.isFinite(transfer) || !(r.massKg>=0) ||
        (r.massKg===0 ? r.advectiveJ!==0 || r.temperatureK!==null :
          !(r.temperatureK>=260 && r.temperatureK<=340 &&
            Math.abs(r.advectiveJ+sensibleHeatJ(r.massKg,r.temperatureK))<=1e-5))) {
      throw Error("Invalid return heat transport.");
    }
    return transfer;
  });
}

export function returnTransfers(hvac,ventilation,durationS) {
  if (!hvac?.airLoops?.length || !(durationS>0 && Number.isFinite(durationS))) {
    throw Error("Return transfer needs detailed air loops and a verified clock.");
  }
  const index = mechanicalRecords(hvac,ventilation);
  const loops = hvac.airLoops.map(b=>({handlerId:b.handlerId,heatJ:returnTransferJ(b,index)}));
  return {loops,durationS,watts:sum(loops,b=>b.heatJ)/durationS};
}

// Opposing changes at different returns may cancel in the zone load.
// Compare each handler both to the previous trial and to native feedback.
export function returnsSettled(last,next) {
  return !!last && last.durationS===next.durationS && last.loops.length===next.loops.length &&
    Math.abs(last.watts-next.watts)<=0.05 && last.loops.every((b,i)=>
      b.handlerId===next.loops[i].handlerId &&
      Math.abs(b.heatJ-next.loops[i].heatJ)<=0.05*next.durationS);
}

export function branchBalances(measured,applied,ventilation,durationS,withReturn=false) {
  const index = mechanicalRecords(applied,ventilation);
  return measured.airLoops.map((b,i)=>{
    const source = applied.airLoops[i];
    const heatJ = sum(b.ports,p=>{
      const record = index.get(p.id);
      const expected = source.massFlowKgS*p.share*(p.kind==="supply" ? -1 : 1);
      if (!(Math.abs(record.massKg/durationS-expected)<=Math.max(1e-9,Math.abs(expected)*1e-4))) {
        throw Error("Check each measured terminal mass against its air loop.");
      }
      if (withReturn) {
        const {massKg,temperatureK,advectiveJ,diffusiveJ} = record;
        if (!(Math.abs(advectiveJ+diffusiveJ-record.heatJ)<=1e-5) ||
            (expected===0 && (massKg!==0 || advectiveJ!==0 || diffusiveJ!==0 || temperatureK!==null)) ||
            (expected!==0 && p.kind==="supply" && !(massKg<0 &&
              Math.abs(temperatureK-source.temperatureK)<=1e-5 &&
              Math.abs(advectiveJ+sensibleHeatJ(massKg,temperatureK))<=1e-5))) {
          throw Error("Check the measured supply and return heat components.");
        }
      }
      return record.heatJ;
    });
    const nativeJ = b.sensibleW*durationS;
    const returnJ = withReturn ? returnTransferJ(source,index) : 0;
    const differenceJ = heatJ-nativeJ-returnJ;
    if ((withReturn && Math.abs(returnJ-returnTransferJ(b,index))>0.05*durationS) ||
        !(Math.abs(differenceJ)<=Math.max(0.1*durationS,0.05*Math.abs(nativeJ)))) {
      throw Error("Check each air loop's sensible heat separately.");
    }
    return {handlerId:b.handlerId,heatJ,nativeJ,
      ...(withReturn && {rawDifferenceJ:heatJ-nativeJ,returnJ,differenceJ})};
  });
}
