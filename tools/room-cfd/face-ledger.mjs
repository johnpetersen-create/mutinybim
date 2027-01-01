// SPDX-License-Identifier: Apache-2.0
// Internal projection of an accepted study. No external result ingestion.
import { solarConverged } from "./solar.mjs";
import { hvacBalance } from "./live-hvac.mjs";
import { centreM as patchCentre, patches } from "./room-faces.mjs";

const sum = numbers => numbers.reduce((a,b) => a+b,0);
const energyCheck = values => {
  if (!values.every(Number.isFinite)) throw Error("Incomplete room heat ledger.");
};

function refinement(previousJ,currentJ,durationS,limit) {
  const deltaJ = currentJ-previousJ;
  const fraction = Math.abs(deltaJ)/Math.max(0.05*durationS,Math.abs(currentJ));
  energyCheck([deltaJ,fraction]);
  return {deltaJ,fraction,limit,review:fraction>limit};
}

/** Derive the face and room accounts inside the trusted host, after all release checks.
 * A room-wide pass cannot resolve a local mesh warning. */
export function faceLedger(runs,originM,dimensionsM,limits,geometry) {
  if (originM.length !== 3 || dimensionsM.length !== 3 || !originM.every(Number.isFinite) ||
      !dimensionsM.every(d => Number.isFinite(d) && d > 0) ||
      ![limits.meshFraction,limits.timeFraction].every(v => Number.isFinite(v) && v >= 0)) {
    throw Error("Invalid room ledger geometry or refinement limits.");
  }
  const [coarse,fine,refined] = runs;
  if (runs.length !== 3 || runs.some(r => r.mode !== "two-way" || !r.steps.length ||
      r.steps.length !== refined.steps.length)) throw Error("Expected three complete room runs.");
  const seen = new Set();
  const intervals = refined.steps.map((step,i) => {
    const {stepId,durationS,air,envelope} = step;
    if (!stepId || seen.has(stepId) || !Number.isFinite(durationS) || durationS <= 0 ||
        air.start !== (i ? refined.steps[i-1].air.end : 0) || air.end-air.start !== durationS ||
        runs.some(({steps}) => steps[i].stepId !== stepId || steps[i].durationS !== durationS ||
          steps[i].air.start !== air.start || steps[i].air.end !== air.end)) throw Error("Room ledger intervals differ.");
    seen.add(stepId);
    const ids = new Set();
    const names = geometry ? Object.keys(geometry) : patches;
    const faces = names.map((patch,j) => {
      const f = envelope.faces[patch];
      const centreM = geometry ? geometry[patch].centreM.map((v,d)=>v+originM[d]) : patchCentre(j,originM,dimensionsM);
      if (!f.id || ids.has(f.id) || !(f.areaM2>0) || runs.some(r => {
        const other = r.steps[i].envelope.faces[patch];
        return other.id !== f.id || other.areaM2 !== f.areaM2 || other.opaqueAreaM2 !== f.opaqueAreaM2;
      })) throw Error("Room ledger surfaces differ.");
      ids.add(f.id);
      const coarseJ = coarse.steps[i].air.energyJ[patch], fineJ = fine.steps[i].air.energyJ[patch];
      const toAirJ = air.energyJ[patch], toSolidJ = f.toSolidW*durationS;
      const mesh = refinement(coarseJ,fineJ,durationS,limits.meshFraction);
      const time = refinement(fineJ,toAirJ,durationS,limits.timeFraction);
      const interfaceJ = toAirJ+toSolidJ;
      const opaqueArea = f.opaqueAreaM2 ?? f.areaM2;
      if (!(opaqueArea>0 && opaqueArea<=f.areaM2)) throw Error("Check net wall area.");
      const meanToAirWm2 = toAirJ/(opaqueArea*durationS);
      energyCheck([...centreM,f.areaM2,f.temperatureK,meanToAirWm2,interfaceJ,f.toAirW]);
      if (f.coefficient !== 0 || f.nativeToAirW !== 0 || Math.abs(f.toAirW-toAirJ/durationS)>1e-6 ||
          Math.abs(interfaceJ)>durationS*1e-5) throw Error("Unverified surface convection replacement.");
      return {patch,id:f.id,centreM,areaM2:f.areaM2,...(f.opaqueAreaM2 && {opaqueAreaM2:opaqueArea}),temperatureK:f.temperatureK,
        toAirJ,toSolidJ,meanToAirWm2,interfaceJ,mesh,time,review:mesh.review || time.review};
    });
    // Older accepted studies only stored the replay rate. A new study also
    // has the exact joules applied to the air, before envelope readback rounding.
    const gainsJ = step.appliedGainsJ ?? envelope.internalW*durationS;
    if (!Number.isFinite(envelope.internalW) || Math.abs(gainsJ/durationS-envelope.internalW)>1e-5) {
      throw Error("Room internal gain readback differs.");
    }
    const wallInJ = sum(faces.map(f => Math.max(0,f.toAirJ)));
    const wallOutJ = sum(faces.map(f => Math.max(0,-f.toAirJ)));
    const storedJ = air.storageJ;
    const terminalJ = air.ventilation?.netJ ?? 0;
    let hvac;
    if (envelope.hvac || step.appliedHVAC) {
      if (!air.ventilation || envelope.terminalW !== undefined) throw Error("Ambiguous HVAC delivery.");
      const openingJ = air.ventilation.openingJ;
      if (air.openings ? !(Math.abs(openingJ/durationS-envelope.openingW)<=1e-6) : envelope.openingW!==undefined || openingJ!==undefined) {
        throw Error("Opening heat readback differs.");
      }
      // The zone return adjustment is already present in the CFD port
      // heat. Keep its measured value in the HVAC ledger, never in gains.
      if (Boolean(air.turbulence && envelope.hvac?.airLoops)!==(envelope.returnW!==undefined)) {
        throw Error("Check the reviewed return heat measurement.");
      }
      hvac = hvacBalance(step.appliedHVAC,envelope.hvac,air.ventilation,durationS,envelope.returnW);
    } else if (!(Math.abs(terminalJ/durationS-(envelope.terminalW ?? 0))<=1e-6)) {
      throw Error("Terminal heat readback differs.");
    }
    // Window transmission is accounted for inside EnergyPlus. Only
    // the native pane-to-air convection was applied as an extra CFD input.
    if (!solarConverged(step.appliedSolar,envelope.solar)) throw Error("Window heat readback differs.");
    const windowJ = (step.appliedSolar?.windowW ?? 0)*durationS;
    const unexplainedJ = gainsJ+terminalJ+windowJ+wallInJ-wallOutJ-storedJ;
    energyCheck([gainsJ,wallInJ,wallOutJ,storedJ,unexplainedJ,air.residualJ]);
    if (Math.abs(unexplainedJ+air.residualJ)>1e-5) throw Error("Room storage accounting changed.");
    return {stepId,startS:air.start,endS:air.end,gainsJ,...(step.appliedSolar && {windowJ}),...(air.ventilation && {terminalJ}),...(air.openings && {openingJ:air.ventilation.openingJ}),...(hvac && {hvac}),wallInJ,wallOutJ,storedJ,unexplainedJ,faces};
  });
  const review = intervals.flatMap(row => row.faces.filter(f => f.review).map(f => ({
    stepId:row.stepId,patch:f.patch,id:f.id,mesh:f.mesh.review,time:f.time.review,
  })));
  return {intervals,review,warning:review.length
    ? "Review local heat sensitivity before using these faces. The room check is aggregate."
    : "Research window only. Local sensitivity checks do not validate placement."};
}
