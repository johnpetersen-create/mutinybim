// SPDX-License-Identifier: Apache-2.0
// Trusted case data. Names in the solver are generated here, never taken from BIM IDs.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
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
export function compilePorts(terminals,dimensionsM,widths) {
  if (terminals === undefined) return [];
  const list = terminalSpec.parse(terminals);
  if (new Set(list.map(t => t.id)).size !== list.length ||
      Math.abs(list.reduce((s,p) => s+sign(p)*p.flowM3s,0)) > 1e-10 ||
      !list.some(supply) || list.every(supply)) throw Error("Check terminal identities and balance supply against return and exhaust.");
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
  const {massFlowKgS,temperatureK} = hvacReport.parse(hvac);
  const flowM3s = massFlowKgS/1.2;
  if (ports.length !== 2 || !ports.some(supply) || !ports.some(p => p.kind === "return")) {
    throw Error("Live HVAC needs one supply and one return.");
  }
  return ports.map(p => {
    const velocityMps = p.velocityMps.map(v => v*flowM3s/p.flowM3s);
    if (flowM3s > 10 || !(Math.hypot(...velocityMps) <= 20)) throw Error("Check live air speed and flow.");
    return {...p,flowM3s,velocityMps,...(supply(p) && {temperatureK})};
  });
}

export function portVelocity(p) {
  if (p.flowM3s === 0) return "type fixedValue; value uniform (0 0 0);";
  if (p.jet) return "type fixedValue; value uniform ("+p.velocityMps.join(" ")+");";
  const type = supply(p) ? "Inlet" : "Outlet";
  return "type flowRate"+type+"Velocity; massFlowRate "+(1.2*p.flowM3s)+
    "; rho"+type+" 1.2; value uniform ("+p.velocityMps.join(" ")+");";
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
    let massKg = 0, advectiveJ = 0, diffusiveJ = 0;
    for (let i=0;i<steps;i++) {
      if (p.flowM3s === 0) {
        if (Math.abs(mass[i])>1e-10 || Math.abs(thermal[i])>1e-8 || Math.abs(q[i])>1e-8) {
          throw Error("Unexpected flow or heat with HVAC off.");
        }
        continue;
      }
      const kgS = mass[i], temperatureK = thermal[i]/kgS;
      if (Math.abs(kgS-sign(p)*p.flowM3s*1.2)>Math.max(1e-9,p.flowM3s*1e-4) ||
          !(temperatureK>=260 && temperatureK<=340) || (supply(p) && Math.abs(temperatureK-p.temperatureK)>1e-5)) {
        throw Error("Unverified terminal mass flow or temperature.");
      }
      massKg += kgS*dt;
      diffusiveJ -= q[i]*dt;
      advectiveJ -= 1005*(thermal[i]-293.15*kgS)*dt;
    }
    records.push({id:p.id,kind:p.kind,patch:p.patch,areaM2:p.areaM2,massKg,advectiveJ,diffusiveJ,
      heatJ:advectiveJ+diffusiveJ,temperatureK:p.flowM3s === 0 ? null : 293.15-advectiveJ/(1005*massKg)});
  }
  const netJ = records.reduce((s,p) => s+p.heatJ,0);
  const imbalanceKg = records.reduce((s,p) => s+p.massKg,0);
  if (!Number.isFinite(netJ+imbalanceKg) || Math.abs(imbalanceKg)>1e-6*dt*steps) throw Error("Unbalanced terminal measurements.");
  return {records,netJ,imbalanceKg};
}
