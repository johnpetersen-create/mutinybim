// SPDX-License-Identifier: Apache-2.0
import { thermalRoom } from "./thermal-foam.mjs";

// Differentially heated square, Ra=1000 and Pr=0.71. de Vahl Davis (1983),
// doi:10.1002/fld.1650030305, mean Nusselt number 1.118.
export async function cavityBenchmark(signal) {
  const side = 0.02, depth = 0.002;
  const k = 1.8e-5*1005/0.71;
  const delta = 1000*(1.5e-5)**2*300/(0.71*9.81*side**3);
  const temperatureK = {xMin:300+delta/2,xMax:300-delta/2,yMin:null,yMax:null,zMin:null,zMax:null};
  const results = [];
  for (const [n,steps] of [[10,300],[20,300],[20,600]]) {
    const room = await thermalRoom({dimensionsM:[side,depth,side],initialK:300,maxCellM:side/n,symmetry:true},signal);
    try {
      const first = await room.trial({ temperatureK, internalW:0, durationS:12, steps });
      room.accept(first);
      const last = await room.trial({ temperatureK, internalW:0, durationS:2, steps:steps/6 });
      const nu = last.energyJ.xMin/(2*k*delta*depth);
      const cold = -last.energyJ.xMax/(2*k*delta*depth);
      const maxCo = Math.max(first.maxCo,last.maxCo);
      if (maxCo > 0.5 || Math.abs(nu-cold) > 0.001 || Math.abs(nu/1.118-1) > 0.02 ||
          Math.abs(last.residualJ) > 1e-7) throw Error("Heated cavity failed the reference or conservation check.");
      results.push({counts:room.counts,dt:12/steps,nu,cold,maxCo});
    } finally {
      await room.dispose();
    }
  }
  if (Math.abs(results[0].nu-results[1].nu) > 0.015 ||
      Math.abs(results[1].nu-results[2].nu) > 0.002) throw Error("Cavity results depend on the mesh or timestep.");
  return results;
}
