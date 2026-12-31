// SPDX-License-Identifier: Apache-2.0
// Internal projection of accepted room steps. Never ingest external solver output here.
import { z } from "zod";
import { faceAxis, patches } from "./room-faces.mjs";

export const radiationSpec = z.strictObject({clothingSurfaceK:z.number().min(260).max(340)});

// Bind the method as well as its input to the host's review and fingerprint.
export function reviewRadiation(enabled,input) {
  if (enabled !== (input !== undefined)) throw Error("Match the radiation request to the trusted room case.");
  if (!enabled) return undefined;
  return {
    ...radiationSpec.parse(input),
    method:"Spherical longwave view factors and Fanger dry heat transfer, version 1.",
    enclosure:"Six black isothermal faces at EnergyPlus inside temperatures, including any grilles. No obstructions, reflections or shortwave.",
    occupant:"Stationary point at each probe. One clothing surface temperature for the window. Local air and speed from the containing CFD cell.",
    weighting:"Fourth-power mean in K. Operative weights in W/(m² K) use hc = max(2.38 |Tcl-Ta|^0.25, 12.1 sqrt(speedMps)) and hr = 3.96e-8 (Tcl+Tr)(Tcl²+Tr²).",
    limitation:"Research estimates only. Check air speed, surface assumptions and local resolution before comparison. No comfort or compliance finding.",
  };
}

// The perpendicular projection lies inside each rectangle. Sum the solid
// angles of its four quadrants and divide by the full sphere (4 pi).
function viewFactors(localM,dimensionsM) {
  const offsets = dimensionsM.map((span,d) => [localM[d],span-localM[d]]);
  if (offsets.length !== 3 || !offsets.flat().every(v => Number.isFinite(v) && v > 0)) {
    throw Error("Select a radiant probe strictly inside the box.");
  }
  const factors = patches.map((_,i) => {
    const axis = faceAxis(i), distance = offsets[axis][i%2];
    let angle = 0;
    for (const a of offsets[(axis+1)%3]) for (const b of offsets[(axis+2)%3]) {
      angle += Math.atan2(a*b,distance*Math.hypot(a,b,distance));
    }
    return angle/(4*Math.PI);
  });
  if (!factors.every(f => f>0 && f<=0.5) || Math.abs(factors.reduce((a,b) => a+b,0)-1)>1e-10) {
    throw Error("Incomplete radiant enclosure.");
  }
  return Object.fromEntries(patches.map((patch,i) => [patch,factors[i]]));
}

const kelvin = v => Number.isFinite(v) && v>=260 && v<=340;

export function occupiedRadiation(run,{occupied,originM,dimensionsM,radiation}) {
  const {clothingSurfaceK} = radiation;
  if (run.mode !== "two-way" || !run.steps.length || !occupied.length || !kelvin(clothingSurfaceK)) {
    throw Error("Expected an accepted room study with occupied probes and clothing temperature.");
  }
  const locations = occupied.map(({id,localM}) => ({
    id,positionM:localM.map((v,d) => originM[d]+v),viewFactors:viewFactors(localM,dimensionsM),
  }));
  const intervals = run.steps.map(({stepId,air,envelope}) => {
    const faces = envelope.faces;
    if (air.occupied?.length !== locations.length || !patches.every(p => kelvin(faces[p]?.temperatureK))) {
      throw Error("Incomplete occupied samples or room surface temperatures.");
    }
    const samples = locations.map(({id,positionM,viewFactors},i) => {
      const sample = air.occupied[i];
      const {airK,speedMps} = sample;
      if (sample.id !== id || positionM.some((v,d) => sample.positionM[d] !== v) ||
          !kelvin(airK) || !Number.isFinite(speedMps) || speedMps<0) {
        throw Error("Air sample differs from the reviewed radiant probe.");
      }
      const meanRadiantK = patches.reduce((sum,p) => sum+viewFactors[p]*faces[p].temperatureK**4,0)**0.25;
      // Fanger's dry exchange coefficients, with the radiation term factored
      // to remain finite even when clothing and surroundings are isothermal.
      const hcWm2K = Math.max(2.38*Math.abs(clothingSurfaceK-airK)**0.25,12.1*Math.sqrt(speedMps));
      const hrWm2K = 3.96e-8*(clothingSurfaceK+meanRadiantK)*(clothingSurfaceK**2+meanRadiantK**2);
      const operativeC = airK+(meanRadiantK-airK)*hrWm2K/(hcWm2K+hrWm2K)-273.15;
      return {id,positionM,airK,speedMps,meanRadiantK,hcWm2K,hrWm2K,operativeC};
    });
    return {stepId,endS:air.end,samples};
  });
  return {...radiation,locations,intervals};
}
