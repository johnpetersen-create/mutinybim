// SPDX-License-Identifier: Apache-2.0
// Trusted case data. Names in the solver are generated here, never taken from BIM IDs.
import { DENSITY_KG_M3, ENTHALPY_DATUM_K, SPECIFIC_HEAT_J_KG_K } from "./reference-air.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { branchConditions, checkAirPaths } from "./air-loop-report.mjs";
import { hvacReport } from "./live-hvac.mjs";
import { faceAxis, patches } from "./room-faces.mjs";

const point = z.tuple([z.number().nonnegative(),z.number().nonnegative()]);
const opening = {
  id:z.string().trim().min(1).max(128), patch:z.enum(patches), fromM:point, toM:point,
  flowM3s:z.number().positive().max(10),
};
export const terminalSpec = z.array(z.discriminatedUnion("kind",[
  z.strictObject({...opening,kind:z.literal("supply"),temperatureK:z.number().min(260).max(340)}),
  z.strictObject({...opening,kind:z.enum(["return","exhaust"])}),
])).min(2).max(24);

const supply = p => p.kind === "supply";
const sign = p => supply(p) ? -1 : 1;

// Refuse to move a terminal to fit the mesh. Resolve its actual face area on each grid.
export function compilePorts(terminals,dimensionsM,widths,bands=[]) {
  const list = terminals===undefined ? [] : terminalSpec.parse(terminals);
  if (list.length && (Math.abs(list.reduce((s,p) => s+sign(p)*p.flowM3s,0)) > 1e-10 ||
      !list.some(supply) || list.every(supply))) throw Error("Check terminal identities and balance supply against return and exhaust.");
  const mechanical = portGeometry(list,dimensionsM,widths);
  if (!bands.length) return mechanical;
  const all = [...mechanical,...bands];
  if (all.length>24 || new Set(all.map(p=>p.id)).size!==all.length) throw Error("Use at most 24 distinct ports including opening bands.");
  return [...mechanical,...bands.map((t,i)=>{
    if (!t.wallM) throw Error("Rebuild the fitted opening from the room geometry.");
    const [[x,y],[u,v]] = t.wallM;
    const length = Math.hypot(u-x,v-y);
    const height = t.toM[1]-t.fromM[1];
    const normal = [(v-y)/length,(x-u)/length,0];
    const axis = Math.abs(normal[0])+1e-9>=Math.abs(normal[1]) ? 0 : 1;
    if (!(length>0 && height>0 && t.fromM[0]===0 && Math.abs(t.toM[0]-length)<1e-7 &&
          t.patch===patches[2*axis+Number(normal[axis]>0)])) throw Error("Check the opening orientation, width and height.");
    return {...t,name:"port"+(mechanical.length+i),areaM2:length*height,
      normal,flowM3s:0,kind:"exhaust",velocityMps:[0,0,0]};
  })];
}

export function portGeometry(list,dimensionsM,widths) {
  if (list.length>24 || new Set(list.map(p=>p.id)).size!==list.length) throw Error("Use at most 24 distinct ports including opening bands.");
  const lines = widths.map(axis => {
    const edges = [0];
    for (const w of axis) edges.push(edges.at(-1)+w);
    return edges;
  });
  const occupied = {};
  return list.map((t,i) => {
    const index = patches.indexOf(t.patch), axis = faceAxis(index);
    const plane = dimensionsM[axis]*(index%2);
    const lo = [], hi = [];
    let areaM2 = 1;
    for (let j=0,d=0;d<3;d++) {
      if (d === axis) {
        lo.push(plane-1e-8);
        hi.push(plane+1e-8);
        continue;
      }
      const a = lines[d].find(v => Math.abs(v-t.fromM[j])<1e-8);
      const b = lines[d].find(v => Math.abs(v-t.toM[j])<1e-8);
      if (!(b>a)) throw Error("Align terminal rectangles to mesh lines on each grid.");
      lo.push(a);
      hi.push(b);
      areaM2 *= b-a;
      j++;
    }
    if (list.slice(0,i).some(o => t.patch===o.patch && t.fromM.every((v,j) =>
      v<o.toM[j]-1e-8 && t.toM[j]>o.fromM[j]+1e-8))) throw Error("Overlapping terminal faces.");
    const gross = dimensionsM.reduce((s,d,j) => j===axis ? s : s*d,1);
    occupied[t.patch] = (occupied[t.patch] ?? 0)+areaM2;
    if (occupied[t.patch]>=gross-1e-10 || t.flowM3s/areaM2>20) throw Error("Leave wall area and check terminal velocity.");
    const velocityMps = [0,0,0];
    velocityMps[axis] = (index%2 ? 1 : -1)*sign(t)*t.flowM3s/areaM2;
    return {...t,name:"port"+i,lo,hi,areaM2,velocityMps};
  });
}

export function portDictionary(ports) {
  return "patches {\n"+ports.map(p => p.name+" { patchInfo { type patch; } constructFrom zone; "+
    "zone { type box; box ("+p.lo.join(" ")+") ("+p.hi.join(" ")+"); } }").join("\n")+"\n}";
}

export function portMonitors(ports) {
  if (!ports.length) return "";
  return 'diffusion { type heatFlux; libs ("libfieldFunctionObjects.so"); result portQ; writeControl none; }\n'+
    ports.flatMap(p => ["mass","thermal","q"].map(key =>
    p.name+key+' { type surfaceFieldValue; libs ("libfieldFunctionObjects.so"); log false; '+
    'writeControl timeStep; writeFields false; patch '+p.name+'; operation sum; '+
    (key==="mass" ? 'fields (phi);' : key==="q" ? 'fields (portQ);' : 'weightField phi; fields (T);')+' }')).join("\n");
}

export function operatingPorts(ports, hvac) {
  if (hvac === undefined) return ports;
  const report = hvacReport.parse(hvac);
  if (report.airLoops) checkAirPaths(report,ports);
  else if (ports.length !== 2 || !ports.some(supply) || !ports.some(p => p.kind === "return")) {
    throw Error("Live HVAC needs one supply and one return.");
  }
  return ports.map(p => {
    const {flowM3s,temperatureK} = branchConditions(report,p);
    const velocityMps = p.velocityMps.map(v => v*flowM3s/p.flowM3s);
    if (flowM3s > 10 || !(Math.hypot(...velocityMps) <= 20)) throw Error("Check live air speed and flow.");
    return {...p,flowM3s,velocityMps,...(supply(p) && {temperatureK})};
  });
}

// On an opening the upstream reservoir supplies a *total* sensible flux.
// A prescribed face temperature would conduct through the entire pressure
// band even as its free area and mass flow approach zero. Use the Foundation
// externalTemperature mixed condition with h = mass rate times cp per area.
// Then h A (T_reservoir - T_face) + mass rate cp T_face carries the inlet
// enthalpy. Meter both terms because local density and diffusivity can vary.
export function portTemperature(p) {
  if (!supply(p) || p.flowM3s===0) return "type zeroGradient;";
  if (!(Number.isFinite(p.temperatureK) && p.temperatureK>=260 && p.temperatureK<=340)) {
    throw Error("Check inlet temperature.");
  }
  const value = "value uniform "+p.temperatureK+";";
  if (!p.band) return "type fixedValue; "+value;
  const h = DENSITY_KG_M3*p.flowM3s*SPECIFIC_HEAT_J_KG_K/p.areaM2;
  if (!(Number.isFinite(h) && h>0)) throw Error("Check the inlet band area and mass flow.");
  return "type externalTemperature; Ta constant "+p.temperatureK+"; h uniform "+h+"; "+value;
}

export function portVelocity(p) {
  if (p.flowM3s === 0) return "type fixedValue; value uniform (0 0 0);";
  if (p.jet) return "type fixedValue; value uniform ("+p.velocityMps.join(" ")+");";
  const type = supply(p) ? "Inlet" : "Outlet";
  return "type flowRate"+type+"Velocity; massFlowRate "+(DENSITY_KG_M3*p.flowM3s)+
    "; rho"+type+" "+DENSITY_KG_M3+"; value uniform ("+p.velocityMps.join(" ")+");";
}

export function seriesValues(text,start,dt,steps) {
  const out = [];
  let initial = false;
  for (const line of text.trim().split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const [time,value,...extra] = line.trim().split(/\s+/).map(Number);
    if (!Number.isFinite(time+value) || extra.length) throw Error("Invalid port sample.");
    if (time===start && !out.length && !initial) {
      initial = true;
      continue;
    }
    if (Math.abs(time-start-(out.length+1)*dt)>1e-7) throw Error("Terminal clock mismatch.");
    out.push(value);
  }
  if (out.length!==steps) throw Error("Incomplete port series.");
  return out;
}

// Match signed, integrated mass and heat on the same port across grids.
// terminalBudget uses a common 293.15 K enthalpy datum even on flow reversal.
// Compare individual ports before adding them so opposite errors cannot cancel.
export function terminalSensitivity(previous,current,durationS) {
  if (!current?.length || previous?.length!==current.length || current.length>24 ||
      new Set(current.map(p=>p.id)).size!==current.length || !(durationS>0 && Number.isFinite(durationS))) {
    throw Error("Check the complete terminal measurements for refinement.");
  }
  let fraction = 0;
  for (const [i,p] of current.entries()) {
    const q = previous[i];
    if (!p.id || p.id!==q.id || p.kind!==q.kind || p.patch!==q.patch ||
        !(p.areaM2>0 && Math.abs(p.areaM2-q.areaM2)<=1e-7*p.areaM2) ||
        !Number.isFinite(p.massKg+q.massKg+p.heatJ+q.heatJ)) throw Error("Terminal measurements changed identity or are incomplete.");
    fraction = Math.max(fraction,
      Math.abs(p.massKg-q.massKg)/Math.max(1e-5*durationS,Math.abs(p.massKg)),
      Math.abs(p.heatJ-q.heatJ)/Math.max(0.05*durationS,Math.abs(p.heatJ)));
  }
  return fraction;
}

// Integrate measured mass flux and sum(phi*T) at the same substep endpoints as wall heat.
// Use a common 293.15 K datum for all streams and positive heat into the air.
export async function terminalBudget(cwd,ports,start,dt,steps) {
  const read = async (p,key) => {
    const data = await readFile(join(cwd,"postProcessing",p.name+key,String(start),"surfaceFieldValue.dat"),"utf8");
    const area = Number(/^# Area\s*:\s*(\S+)/m.exec(data)?.[1]);
    if (!(Math.abs(area-p.areaM2)<=1e-6*p.areaM2)) throw Error("Terminal patch area changed.");
    return seriesValues(data,start,dt,steps);
  };
  const records = [];
  for (const p of ports) {
    const mass = await read(p,"mass"), thermal = await read(p,"thermal"), q = await read(p,"q");
    let massKg = 0, advectiveJ = 0, diffusiveJ = 0, inletErrorJ = 0;
    for (let i=0;i<steps;i++) {
      if (p.flowM3s === 0) {
        if (Math.abs(mass[i])>1e-10 || Math.abs(thermal[i])>1e-8 || Math.abs(q[i])>1e-8) {
          throw Error("Unexpected flow or heat with HVAC off.");
        }
        continue;
      }
      const kgS = mass[i], temperatureK = thermal[i]/kgS;
      if (Math.abs(kgS-sign(p)*p.flowM3s*DENSITY_KG_M3)>Math.max(1e-9,p.flowM3s*1e-4) ||
          !(temperatureK>=260 && temperatureK<=340) || (supply(p) && !p.band && Math.abs(temperatureK-p.temperatureK)>1e-5)) {
        throw Error("Unverified terminal mass flow or temperature.");
      }
      // Incoming bands prescribe total heat using the upstream temperature.
      // Sum absolute errors to prevent cancellation across substeps.
      if (supply(p) && p.band) inletErrorJ += Math.abs(SPECIFIC_HEAT_J_KG_K*(thermal[i]-p.temperatureK*kgS)+q[i])*dt;
      massKg += kgS*dt;
      diffusiveJ -= q[i]*dt;
      advectiveJ -= SPECIFIC_HEAT_J_KG_K*(thermal[i]-ENTHALPY_DATUM_K*kgS)*dt;
    }
    if (!(inletErrorJ<=0.05*dt*steps)) throw Error("Unverified inlet band sensible heat.");
    records.push({id:p.id,kind:p.band ? "opening" : p.kind,patch:p.patch,areaM2:p.areaM2,massKg,advectiveJ,diffusiveJ,
      heatJ:advectiveJ+diffusiveJ,temperatureK:p.flowM3s === 0 ? null : ENTHALPY_DATUM_K-advectiveJ/(SPECIFIC_HEAT_J_KG_K*massKg)});
  }
  const netJ = records.reduce((s,p) => s+p.heatJ,0);
  const imbalanceKg = records.reduce((s,p) => s+p.massKg,0);
  if (!Number.isFinite(netJ+imbalanceKg) || Math.abs(imbalanceKg)>1e-6*dt*steps) throw Error("Unbalanced terminal measurements.");
  const bands = records.filter(p=>p.kind==="opening");
  const openingJ = bands.reduce((s,p)=>s+p.heatJ,0);
  if (Math.abs(bands.reduce((s,p)=>s+p.massKg,0))>1e-6*dt*steps) throw Error("Unbalanced opening measurements.");
  return {records,netJ,imbalanceKg,...(bands.length && {openingJ})};
}
