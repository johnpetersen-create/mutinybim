// SPDX-License-Identifier: Apache-2.0
// Host estimates for a uniform normal inlet. Measured diffuser profiles
// have a different review path and are never replaced with these estimates.
import { apertureBands } from "./dynamic-openings.mjs";
import { jetRans, verifyRans } from "./jet-rans.mjs";
import { terminalSpec } from "./terminal-ports.mjs";

const model = "realizableKE";
const plateIntensity = 0.05, bandIntensity = 0.1;
const lengthFraction = 0.07;
const assumptions = "Screening with realizable k-epsilon and wall functions. "+
  "Uniform inflow, 5% intensity at terminals and 10% at opening bands. "+
  "Mixing length is 7% of rectangular hydraulic diameter. "+
  "Check wall y+, diffuser data and room velocities against measurements.";

export function reviewTurbulence(terminals,openings) {
  const list = terminalSpec.parse(terminals);
  const ports = [...list,...apertureBands(openings ?? [])];
  if (ports.length>24 || new Set(ports.map(p=>p.id)).size!==ports.length ||
      !list.some(p=>p.kind==="supply") || !list.some(p=>p.kind==="return")) {
    throw Error("Match supply, return and opening bands to the room before reviewing turbulence.");
  }
  return {model,assumptions,ports:ports.map(({id,fromM,toM,band})=>{
    const w = toM[0]-fromM[0], h = toM[1]-fromM[1];
    const hydraulicDiameterM = 2*w*h/(w+h);
    const lengthScaleM = lengthFraction*hydraulicDiameterM;
    if (!(w>0 && h>0 && lengthScaleM>=1e-5 && lengthScaleM<=2)) throw Error("Check turbulence inlet dimensions.");
    return {id,hydraulicDiameterM,lengthScaleM,turbulenceIntensity:band ? bandIntensity : plateIntensity};
  })};
}

// U uses mass flow at 1.2 kg/m³. Recompute the inlet speed using the
// Boussinesq patch density, never a previous trial's k or nominal flow.
export function operatingRans(review,ports,walls,initialK) {
  if (review.model!==model || review.ports.length!==ports.length) throw Error("Check the room turbulence review.");
  const supplies = [], returns = [];
  for (const [i,p] of ports.entries()) {
    const inlet = review.ports[i];
    if (inlet.id!==p.id) throw Error("Turbulence port changed.");
    if (p.kind!=="supply") returns.push(p.name);
    else {
      const densityRatio = 1-(p.temperatureK-initialK)/300;
      const velocityMps = p.velocityMps.map(v=>v/densityRatio);
      supplies.push({...p,...inlet,velocityMps});
    }
  }
  return jetRans({supplies,returns,walls,areaAverage:true});
}

export const wallMonitor = `
    wallResolution { type yPlus; libs ("libfieldFunctionObjects.so");
      executeControl writeTime; writeControl writeTime; log true; }`;

// Check both transport equations on every physical step. A finite
// endpoint alone cannot establish solver convergence during a restart.
export function roomRansEvidence(log,steps,walls) {
  verifyRans(log);
  const rows = /^Time = |^\S+:\s+Solving for (k|epsilon), Initial residual = (\S+), Final residual = (\S+), No Iterations (\d+)$/gm;
  let count = 0;
  const fields = new Set();
  for (const [,field,before,after,iterations] of log.matchAll(rows)) {
    if (!field) {
      if (count && fields.size!==2) throw Error("Missing turbulence solve.");
      count++;
      fields.clear();
    } else {
      if (!count || fields.has(field) || !(Number(before)>=0 && Number.isFinite(Number(before))) ||
          !(Number(after)>=0 && Number(after)<=1e-10) || Number(iterations)>=1000) {
        throw Error("Turbulence equation failed to converge.");
      }
      fields.add(field);
    }
  }
  if (count!==steps || fields.size!==2) throw Error("Incomplete turbulence history.");
  const pending = new Set(walls);
  const last = log.slice(log.lastIndexOf("\nTime = "));
  let min = Infinity, max = 0;
  for (const [,patch,lo,hi,mean] of last.matchAll(/patch (\S+) y\+ : min = (\S+), max = (\S+), average = (\S+)/g)) {
    const a = Number(lo), b = Number(hi), m = Number(mean);
    if (!pending.delete(patch) || !(a>=0 && a<=m && m<=b && Number.isFinite(b))) {
      throw Error("Invalid wall y+ evidence.");
    }
    min = Math.min(min,a);
    max = Math.max(max,b);
  }
  if (!Number.isFinite(min) || pending.size) throw Error("Missing wall y+ evidence.");
  return {min,max};
}

export function turbulenceSummary(volumes,velocities,k,epsilon,wallYPlus) {
  const total = volumes.reduce((a,b)=>a+b,0);
  const mean = values=>values.reduce((sum,v,i)=>sum+v*volumes[i],0)/total;
  const meanSpeedMps = mean(velocities.map(v=>Math.hypot(...v)));
  const meanKineticM2s2 = mean(k);
  if (!(meanSpeedMps>=0 && meanKineticM2s2>0 && Number.isFinite(meanSpeedMps+meanKineticM2s2))) {
    throw Error("Invalid turbulent air average.");
  }
  return {model,meanSpeedMps,meanKineticM2s2,maxKineticM2s2:Math.max(...k),maxDissipationM2s3:Math.max(...epsilon),wallYPlus};
}

export function turbulenceSensitivity(first,second) {
  if (first===undefined && second===undefined) return 0;
  for (const report of [first,second]) {
    if (report?.model!==model || !(report.meanSpeedMps>=0 && report.meanKineticM2s2>0 &&
        Number.isFinite(report.meanSpeedMps+report.meanKineticM2s2))) throw Error("Incomplete turbulence comparison.");
  }
  return Math.max(Math.abs(first.meanSpeedMps-second.meanSpeedMps)/Math.max(0.01,second.meanSpeedMps),
    Math.abs(first.meanKineticM2s2-second.meanKineticM2s2)/Math.max(1e-4,second.meanKineticM2s2));
}
