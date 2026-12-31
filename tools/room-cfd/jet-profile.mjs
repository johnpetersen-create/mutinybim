// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { rotatePlanVector } from "@permitzip/bim-kernel";
import { diffuserJets, splitDischarge } from "../../packages/bim-pack-mechanical/src/airflow/diffuser-jets.ts";
import { patches, faceAxis } from "./room-faces.mjs";
import { jetRans } from "./jet-rans.mjs";

const id = z.string().trim().min(1).max(256);
const source = z.string().trim().min(1).max(1024);
const profile = z.strictObject({
  elementId:id, connectorId:id, typeId:id, manufacturer:id, product:id, source,
  minM3s:z.number().nonnegative(), maxM3s:z.number().positive(),
  jets:z.array(z.strictObject({
    fraction:z.number().positive(), effectiveAreaM2:z.number().positive(),
    localDirection:z.tuple([z.number(),z.number(),z.number()]),
  })).min(1).max(23),
});
export const jetSpec = z.array(z.strictObject({
  profile, rotationDeg:z.number().min(-360).max(360), observationSource:source,
  outlets:z.array(z.strictObject({
    portId:id, turbulenceIntensity:z.number().min(0.001).max(0.5),
    lengthScaleM:z.number().min(1e-5).max(2),
    observations:z.array(z.strictObject({
      distanceM:z.number().positive(), axialMps:z.number().positive(),
    })).min(2).max(16),
  })).min(1).max(23),
})).min(1).max(23);

function checkModel(model, spec, rotationDeg, flow) {
  const {profile} = diffuserJets(model,spec);
  const part = model.elements[spec.elementId];
  if (!profile || Math.abs(profile.flowM3s-flow)>1e-9 || part.rotationDeg !== rotationDeg || part.mount !== undefined) {
    throw Error("Match each diffuser flow and rotation to the current unmounted part.");
  }
}

// Trilinear interpolation inside the span of cell centres. Never extrapolate a wall value.
function weights(point, centres) {
  const [x,y,z] = centres.map((axis,d) => {
    const hi = axis.findIndex(v => v>=point[d]);
    if (hi<0 || point[d]<axis[0]) throw Error("Keep the measured jet stations inside the grid of cell centres.");
    const lo = Math.max(hi-1,0);
    const f = hi ? (point[d]-axis[lo])/(axis[hi]-axis[lo]) : 0;
    return [[lo,1-f],[hi,f]];
  });
  return z.flatMap(([k,c]) => y.flatMap(([j,b]) => x.map(([i,a]) =>
    [i+centres[0].length*(j+k*centres[1].length),a*b*c])));
}

export function compileJets(jets,ports,widths,initialK,model) {
  if (jets === undefined) return {ports};
  const connections = new Set();
  const supplies = new Map(ports.filter(p => p.kind==="supply").map(p => [p.id,p]));
  const centres = widths.map(axis => {
    let sum = 0;
    return axis.map(w => (sum+=w)-w/2);
  });
  const mapped = new Map();
  for (const {profile,rotationDeg,observationSource,outlets} of jetSpec.parse(jets)) {
    const link = JSON.stringify([profile.elementId,profile.connectorId]);
    if (connections.has(link) || profile.jets.length !== outlets.length) throw Error("Match one port per jet and one profile per connector.");
    connections.add(link);
    const flow = outlets.reduce((s,o) => s+(supplies.get(o.portId)?.flowM3s ?? 0),0);
    if (model) checkModel(model,profile,rotationDeg,flow);
    const split = splitDischarge(profile,flow).profile;
    for (const [i,outlet] of outlets.entries()) {
      const {portId,turbulenceIntensity,lengthScaleM,observations} = outlet;
      const port = supplies.get(portId);
      if (!port || mapped.has(portId)) throw Error("Match every supply to one jet.");
      const {flowM3s,localVelocityMps:[x,y,z]} = split.jets[i];
      const v = rotatePlanVector({x,y},rotationDeg);
      const vector = [v.x,v.y,z];
      const axis = faceAxis(patches.indexOf(port.patch));
      if (Math.abs(flowM3s-port.flowM3s)>1e-9 ||
          Math.abs(vector[axis]-port.velocityMps[axis])>1e-8*Math.abs(port.velocityMps[axis]) ||
          Math.hypot(...vector)>20) throw Error("Match the inward projected jet speed and split flow to the supply face area.");
      const direction = vector.map(n => n/Math.hypot(...vector));
      const origin = port.lo.map((v,d) => (v+port.hi[d])/2);
      const stations = observations.map(({distanceM,axialMps},j) => {
        if (j && !(distanceM>observations[j-1].distanceM && axialMps<observations[j-1].axialMps)) {
          throw Error("Supply ordered downstream observations of axial speed decay.");
        }
        const position = origin.map((v,d) => v+direction[d]*distanceM);
        return {distanceM,axialMps,weights:weights(position,centres)};
      });
      // In the Boussinesq worker supply T is fixed. Preserve the approved mass flow
      // (specified at reference density) without discarding the transverse momentum.
      const velocityMps = vector.map(n => n/(1-(port.temperatureK-initialK)/300));
      mapped.set(portId,{...port,velocityMps,turbulenceIntensity,lengthScaleM,
        jet:{direction,stations,observationSource,elementId:profile.elementId,connectorId:profile.connectorId}});
    }
  }
  if (mapped.size!==supplies.size) throw Error("Match every supply to one jet.");
  const rans = jetRans({supplies:[...mapped.values()],walls:patches,
    returns:ports.filter(p => p.kind!=="supply").map(p => p.name)});
  return {ports:ports.map(p => mapped.get(p.id) ?? p),rans};
}

export const jetTolerance = 0.2;
export function jetComparison(ports, velocities) {
  const results = ports.filter(p => p.jet).map(({id,jet,velocityMps}) => {
    const {direction,stations,...source} = jet;
    const samples = stations.map(({distanceM,axialMps,weights}) => {
      const predictedMps = weights.reduce((sum,[index,w]) =>
        sum+w*velocities[index].reduce((s,v,i) => s+v*direction[i],0),0);
      const relativeError = Math.abs(predictedMps-axialMps)/axialMps;
      if (!Number.isFinite(relativeError)) throw Error("Missing axial jet velocity.");
      return {distanceM,axialMps,predictedMps,relativeError};
    });
    const passed = samples.every((s,i) => s.relativeError<=jetTolerance && (!i || s.predictedMps<samples[i-1].predictedMps));
    return {id,...source,velocityMps,samples,passed};
  });
  if (!results.length) throw Error("No diffuser observations.");
  return {model:"realizableKE",tolerance:jetTolerance,results,passed:results.every(r => r.passed)};
}
