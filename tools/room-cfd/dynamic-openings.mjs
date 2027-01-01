// SPDX-License-Identifier: Apache-2.0
// Operator boundary inputs only. Effective opening is a fraction of gross
// clear area. Outside/adjacent pressure at room-floor datum may include wind.
import { DENSITY_KG_M3 } from "./reference-air.mjs";
import { z } from "zod";
import { roomOpeningGeometry } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { patches,faceAxis } from "./room-faces.mjs";

const tick = z.strictObject({
  // Mechanical stroke on the modeled hardware, independent of aerodynamic free area.
  travel:z.number().min(0).max(1).optional(),
  fraction:z.number().min(0).max(1),
  temperatureK:z.number().min(260).max(340),
  pressurePa:z.number().min(-1000).max(1000),
  wind:z.strictObject({
    speedMps:z.number().min(0).max(60),coefficient:z.number().min(-4).max(4),
  }).optional(),
});
export const openingSpec = z.array(z.strictObject({
  elementId:z.string().min(1).max(256).refine(s => s.trim()===s),
  dischargeCoefficient:z.number().positive().max(1),
  schedule:z.array(tick).min(1).max(48),
})).min(1).max(12);

// Use the room compiler's analytical sub-surfaces. Never accept extents,
// patch names, adjacent-zone identities or dimensions supplied by a script.
export function bindOpenings(input,shell,mesh,intervals) {
  const rows = openingSpec.parse(input);
  const subs = shell.surfaces.flatMap(s => s.subSurfaces.map(sub => ({s,sub})));
  if (rows.length!==subs.length || new Set(rows.map(r=>r.elementId)).size!==rows.length ||
      new Set(subs.map(x=>x.sub.elementId)).size!==subs.length) throw Error("Schedule each room window and door exactly once.");
  return rows.map(row => {
    const pair = subs.find(x=>x.sub.elementId===row.elementId);
    if (!pair || row.schedule.length!==intervals) throw Error("Match every opening ID and interval to this room.");
    if (row.schedule.some(t=>t.travel!==undefined) &&
        row.schedule.some(t=>t.travel===undefined || (t.travel===0 && t.fraction>0))) {
      throw Error("Review mechanical travel at every interval. A closed leaf cannot have positive free area.");
    }
    const {s,sub} = pair;
    if (mesh.domain) {
      if (s.adjacency.kind!=="outside" && row.schedule.some(t=>t.wind)) throw Error("Supply wind only on outside openings.");
      const geometry = roomOpeningGeometry(shell,mesh,row.elementId);
      return {...row,openingType:sub.openingType,adjacency:s.adjacency,...geometry};
    }
    const axis = s.normal.findIndex(n=>Math.abs(n)>1-1e-10);
    if (axis<0 || axis>1 || sub.role!=="fill" || !["window","door"].includes(sub.openingType) ||
        !sub.withinHostBounds || sub.overlapsSiblingIds.length || sub.verticesM.length!==4 || sub.glazedWall ||
        !["outside","surface"].includes(s.adjacency.kind)) throw Error("Use distinct filled vertical windows or doors to a known reservoir.");
    if (s.adjacency.kind!=="outside" && row.schedule.some(t=>t.wind)) throw Error("Supply wind only on outside openings.");
    const positive = s.normal[axis]>0;
    const points = sub.verticesM.map(point=>point.map((v,i)=>v+shell.originM[i]-mesh.originM[i]));
    const plane = positive ? mesh.dimensionsM[axis] : 0;
    const fromM = [], toM = [];
    for (const d of [1-axis,2]) {
      fromM.push(Math.min(...points.map(p=>p[d])));
      toM.push(Math.max(...points.map(p=>p[d])));
    }
    if (points.some(p=>Math.abs(p[axis]-plane)>1e-7) ||
        !(Math.abs((toM[0]-fromM[0])*(toM[1]-fromM[1])-sub.grossAreaM2)<1e-7)) throw Error("Use rectangular openings on the room boundary.");
    return {...row,openingType:sub.openingType,adjacency:s.adjacency,patch:patches[2*axis+Number(positive)],fromM,toM};
  });
}

export function apertureBands(openings) {
  return openings.flatMap((r,i)=>{
    const [x,z] = r.fromM, [right,top] = r.toM;
    const mid = (z+top)/2;
    return ["low","high"].map((band,j)=>({
      id:"opening-"+i+"-"+band,elementId:r.elementId,band,patch:r.patch,
      ...(r.wallM && {wallM:r.wallM}),fromM:[x,j ? mid : z],toM:[right,j ? top : mid],
    }));
  });
}

function coreCuts(openings,terminals,axis,lo,hi) {
  const cuts = [lo,hi];
  for (const p of [...apertureBands(openings),...(terminals ?? [])]) {
    const normal = faceAxis(patches.indexOf(p.patch));
    if (normal===axis) continue;
    const d = axis<normal ? axis : axis-1;
    for (const x of [p.fromM[d],p.toM[d]]) {
      if (x>lo+1e-8 && x<hi-1e-8 && !cuts.some(c=>Math.abs(x-c)<1e-8)) cuts.push(x);
    }
  }
  return cuts.sort((a,b)=>a-b);
}

// The first interior port edge limits both symmetric wall bands. Otherwise
// an expanded wall band can cut through a plate or an opening midpoint.
export function wallClearance(openings,terminals,axis,length) {
  const cuts = coreCuts(openings,terminals,axis,0,length);
  return Math.min(cuts[1],length-cuts.at(-2));
}

// Redistribute the existing core cells between exact geometric breakpoints.
// Never snap to neighbouring cells, enlarge a cell beyond maxCellM, change
// wall grading or add unapproved cells. Include mechanical port edges too.
export function fittedCore(openings,terminals,axis,lo,hi,count,maxCellM) {
  const cuts = coreCuts(openings,terminals,axis,lo,hi);
  const spans = cuts.slice(1).map((c,i)=>c-cuts[i]);
  const sizes = spans.map(s=>Math.max(1,Math.ceil((s-1e-9)/maxCellM)));
  const used = sizes.reduce((a,b)=>a+b,0);
  if (used>count) throw Error("Choose cell spacing compatible with every opening edge, mid-height and terminal.");
  for (let i=used;i<count;i++) {
    const spacing = spans.map((s,j)=>s/sizes[j]);
    sizes[spacing.indexOf(Math.max(...spacing))]++;
  }
  return spans.map((length,i)=>({length,cells:sizes[i]}));
}

// Two equal-area midpoint strips per opening. Hydrostatic pressure uses
// the OpenFOAM Boussinesq beta and reference density. At each trial find
// the unique interior floor pressure balancing the orifice flows. Positive
// flow enters the room. Prescribed mechanical ports already balance.
export function apertureFlow(openings,index,airK) {
  if (!(airK>=260 && airK<=340)) throw Error("Check room air temperature.");
  const rho = DENSITY_KG_M3;
  const strips = apertureBands(openings).map((band,i)=>{
    const {schedule,dischargeCoefficient} = openings[Math.floor(i/2)];
    const state = schedule[index];
    if (!state) throw Error("Missing opening schedule interval.");
    const [x,z] = band.fromM, [right,top] = band.toM;
    const areaM2 = (right-x)*(top-z);
    const windPa = state.wind ? rho*state.wind.speedMps**2*state.wind.coefficient/2 : 0;
    const headPa = state.pressurePa+windPa+rho*9.81*(top+z)/2*(state.temperatureK-airK)/300;
    const factor = dischargeCoefficient*areaM2*state.fraction*Math.sqrt(2/rho);
    return {band,state,headPa,windPa,factor};
  });
  const signed = (s,p) => s.factor*Math.sign(s.headPa-p)*Math.sqrt(Math.abs(s.headPa-p));
  const heads = strips.filter(s=>s.factor>0).map(s=>s.headPa);
  let low = heads.length ? Math.min(...heads) : 0;
  let high = heads.length ? Math.max(...heads) : 0;
  for (let j=0;j<80 && low<high;j++) {
    const p = (low+high)/2;
    if (p===low || p===high) break;
    if (strips.reduce((sum,s)=>sum+signed(s,p),0)>0) low=p;
    else high=p;
  }
  const p = (low+high)/2;
  const ports = strips.map(s=>{
    const q = signed(s,p);
    return {...s.band,...s.state,windPa:s.windPa,deltaPa:s.headPa-p,intoRoomM3s:Math.abs(q)<1e-11 ? 0 : q};
  });
  if (!(Math.abs(ports.reduce((sum,s)=>sum+s.intoRoomM3s,0))<1e-8)) throw Error("Opening pressure did not balance.");
  return {roomPressurePa:heads.length ? p : null,airK,ports};
}

export function runApertures(ports,report) {
  let i = 0;
  return ports.map(p=>{
    if (!p.band) return p;
    const row = report.ports[i++];
    if (!row || row.id!==p.id || row.elementId!==p.elementId || row.band!==p.band ||
        row.patch!==p.patch || JSON.stringify(row.wallM)!==JSON.stringify(p.wallM) ||
        row.fromM.some((x,j)=>x!==p.fromM[j]) || row.toM.some((x,j)=>x!==p.toM[j])) {
      throw Error("Opening identity changed.");
    }
    const axis = faceAxis(patches.indexOf(p.patch));
    const flowM3s = Math.abs(row.intoRoomM3s);
    // Positive orifice flow enters, opposite the actual outward normal.
    // The dominant patch name only identifies a view on a diagonal wall.
    const velocityMps = p.normal ? p.normal.map(n=>-n*row.intoRoomM3s/p.areaM2) : [0,0,0];
    if (!p.normal) velocityMps[axis] = (patches.indexOf(p.patch)%2 ? -1 : 1)*row.intoRoomM3s/p.areaM2;
    if (!(flowM3s<=10 && Math.hypot(...velocityMps)<=20)) throw Error("Review opening flow and velocity.");
    return {...p,flowM3s,velocityMps,kind:row.intoRoomM3s>0?"supply":"exhaust",temperatureK:row.temperatureK};
  });
}

// Compare measured heat separately from the pressure iteration's flow criterion.
// The low and high strips can carry equal heat in opposite directions.
export function apertureHeatDifference(a,b,relative) {
  if (!a.openings && !b.openings) return 0;
  function stripHeat({openings,ventilation}) {
    const records = ventilation?.records?.filter(r=>r.kind==="opening");
    if (!openings || !records || records.length!==openings.ports.length ||
        records.some((r,i)=>r.id!==openings.ports[i].id || !Number.isFinite(r.heatJ))) {
      throw Error("Incomplete opening heat measurements.");
    }
    return records.map(r=>r.heatJ);
  }
  const first = stripHeat(a), second = stripHeat(b);
  return Math.max(0,...first.map((q,i)=>relative(q,second[i])));
}

export function apertureDifference(a,b) {
  if (a?.ports.length!==b?.ports.length) throw Error("Opening study changed.");
  if (!a) return 0;
  return Math.max(...a.ports.map((s,i)=>{
    const t = b.ports[i];
    if (s.id!==t.id || s.elementId!==t.elementId) throw Error("Opening study changed.");
    return Math.abs(s.intoRoomM3s-t.intoRoomM3s)/Math.max(1e-5,Math.abs(t.intoRoomM3s));
  }));
}
