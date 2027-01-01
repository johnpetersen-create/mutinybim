// SPDX-License-Identifier: Apache-2.0
// Internal worker. Only the trusted job host may supply a thermal export or EPW.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { reviewOutdoorAir } from "./outdoor-air.mjs";
import { checkHVAC, checkLiveCase, hvacBalance, hvacReport } from "./live-hvac.mjs";
import { JetRangeError, jetAtFlow } from "./jet-profile.mjs";
import { examineExchange } from "./surface-exchange.mjs";
import { patches, thermalRoom } from "./thermal-foam.mjs";

const byPatch = fn => Object.fromEntries(patches.map((p,i) => [p,fn(p,i)]));
const number = z.number().finite();
const kelvin = number.min(260).max(340);
const face = z.looseObject({
  id:z.string().min(1), areaM2:number.positive(), temperatureK:kelvin,
  nativeToAirW:number, coefficient:number, toSolidW:number, toAirW:number,
});
const report = z.looseObject({
  zone:z.string().min(1), dimensionsM:z.array(number.positive()).length(3),
  steps:z.array(z.looseObject({
    index:z.int().nonnegative(), durationS:z.int().min(1).max(3600), environment:z.int(),
    hvac:hvacReport.optional(), initialK:kelvin, airK:kelvin, internalW:number, faces:z.looseObject(byPatch(() => face)),
  })).min(1).max(48),
});

const adapter = fileURLToPath(new URL("./energyplus_exchange.py",import.meta.url));
export function replay(model,start,loads,weather,signal,terminalLoads,liveHVAC) {
  return new Promise((resolve,reject) => {
    const child = execFile("python3",["-B",adapter,...(weather ? [weather] : [])],
      {signal,timeout:60000,maxBuffer:1024*1024}, (error,stdout) => {
        if (error) return reject(Error("EnergyPlus replay failed. Check the environment, export and callback handles."));
        try {
          const run = report.parse(JSON.parse(stdout));
          if (run.steps.length !== loads.length || run.steps.some((s,i) => s.index !== start+i ||
              s.environment !== run.steps[0].environment || s.durationS !== run.steps[0].durationS)) {
            throw Error("EnergyPlus clock mismatch.");
          }
          for (const step of run.steps) {
            if (liveHVAC) checkHVAC(liveHVAC,step.hvac);
            if ((!liveHVAC && step.hvac) || (liveHVAC && step.terminalW !== undefined)) {
              throw Error("HVAC configuration changed.");
            }
          }
          resolve(run);
        } catch {
          reject(Error("Invalid EnergyPlus measurement or clock."));
        }
      });
    child.stdin.on("error",() => reject(Error("Could not deliver the approved export.")));
    child.stdin.end(JSON.stringify({model,start,loads,terminalLoads,liveHVAC}));
  });
}

export function checkPrefix(parent,trial,accepted) {
  if (trial.zone !== parent.zone || trial.dimensionsM.some((v,i) => v !== parent.dimensionsM[i]) ||
      accepted.some((step,i) => JSON.stringify(step) !== JSON.stringify(trial.steps[i]))) {
    throw Error("The accepted EnergyPlus history changed.");
  }
  const step = trial.steps.at(-1);
  const base = parent.steps[accepted.length];
  if (step.index !== base.index || step.durationS !== base.durationS || step.environment !== base.environment ||
      patches.some(p => step.faces[p].id !== base.faces[p].id || step.faces[p].areaM2 !== base.faces[p].areaM2)) {
    throw Error("EnergyPlus surface or interval changed.");
  }
  return step;
}

export function checkAir(air,gains,durationS,acceptedCount) {
  const scaleJ = Math.abs(gains)*durationS+Math.abs(air.ventilation?.netJ ?? 0)+Object.values(air.energyJ).reduce((s,q) => s+Math.abs(q),0);
  if (air.start !== acceptedCount*durationS || air.end-air.start !== durationS) {
    throw Error("OpenFOAM and EnergyPlus intervals differ.");
  }
  if (air.maxCo > 0.5) throw Error("Courant number "+air.maxCo+" exceeds 0.5. Refine the timestep.");
  if (Math.abs(air.residualJ) > Math.max(0.05*durationS,0.01*scaleJ)) {
    throw Error("Sensible storage imbalance of "+air.residualJ+" J. Review mesh and timestep.");
  }
}

// Each trial starts from the same committed air fields and identical EnergyPlus
// history. A failed window never returns its partial fields as a coupled result.
export async function solveWindow({model,weather,dimensionsM,spec,originM,occupied,terminals,liveHVAC,jets},signal = AbortSignal.timeout(1800000)) {
  signal.throwIfAborted();
  z.array(number.positive()).length(3).parse(dimensionsM);
  z.looseObject({start:z.int().min(0).max(1439),intervals:z.int().min(1).max(48),
    maxCellM:number.positive(),substeps:z.int().min(1).max(2000)}).parse(spec);
  const { start, intervals, substeps, maxCellM } = spec;
  checkLiveCase(liveHVAC,terminals,jets);
  reviewOutdoorAir(spec,liveHVAC,model);
  const terminalLoads = terminals === undefined || liveHVAC ? undefined : [];
  const native = Array(intervals).fill(null);
  const parent = await replay(model,start,native,weather,signal,terminalLoads && native,liveHVAC);
  if (dimensionsM.some((v,i) => Math.abs(parent.dimensionsM[i]-v) > 1e-6)) {
    throw Error("The thermal export dimensions differ from the room.");
  }
  const controller = new AbortController();
  let room, inFlight;
  const fallback = reason => ({mode:"one-way",parent,reason});
  const accepted = [], loads = [], steps = [];
  try {
    room = await thermalRoom({dimensionsM,originM,occupied,initialK:parent.steps[0].initialK,maxCellM,terminals,jets,layers:spec.layers ?? 4},AbortSignal.any([signal,controller.signal]));
    for (const base of parent.steps) {
      const durationS = base.durationS;
      const stepId = base.environment+"/"+base.index;
      const predictor = loads.length ? checkPrefix(parent,
        await replay(model,start,[...loads,null],weather,signal,terminalLoads && [...terminalLoads,null],liveHVAC),accepted) : base;
      const gains = predictor.internalW;
      let air, envelope, rates, terminalW, previousW, appliedHVAC;
      const interfaces = patches.map(p => {
        const { id, areaM2, temperatureK } = predictor.faces[p];
        if (Math.abs(areaM2-room.areas[p]) > areaM2*1e-6) throw Error("CFD area mismatch.");
        return {id,areaM2,temperatureK};
      });
      const outcome = await examineExchange({
        stepId,surfaces:interfaces,iterations:12,relaxation:0.8,
        toleranceK:0.005,toleranceW:0.05,maxResidualW:1e-5,timeoutMs:300000,
      },{
        async trialAir({surfaces},deadline) {
          const temperatureK = byPatch((_,i) => surfaces[i].temperatureK);
          deadline.throwIfAborted();
          try {
            appliedHVAC = (envelope ?? predictor).hvac;
            inFlight = room.trial({temperatureK,internalW:gains,durationS,steps:substeps,hvac:appliedHVAC});
            air = await inFlight;
          } catch (error) {
            if (error instanceof JetRangeError) throw error;
            throw Error("OpenFOAM trial failed. Check the engine, restart and heat samples.");
          }
          deadline.throwIfAborted();
          checkAir(air,gains,durationS,accepted.length);
          previousW = terminalW;
          terminalW = (air.ventilation?.netJ ?? 0)/durationS;
          return {stepId,advanced:false,surfaces:patches.map((p,i) => ({
            id:surfaces[i].id,faces:[{areaM2:room.areas[p],toAirWm2:air.energyJ[p]/(durationS*room.areas[p])}],
          }))};
        },
        converged:() => (!terminals || Math.abs(previousW-terminalW)<=0.05) &&
          (!liveHVAC || checkHVAC(liveHVAC,envelope.hvac,appliedHVAC)),
        async trialEnvelope({replaceConvection},deadline) {
          rates = byPatch((_,i) => -replaceConvection[i].toSolidW);
          const run = await replay(model,start,[...loads,rates],weather,AbortSignal.any([deadline,signal]),
            terminalLoads && [...terminalLoads,terminalW],liveHVAC);
          envelope = checkPrefix(parent,run,accepted);
          // Even a converged replay can lie just beyond the measured bracket.
          if (liveHVAC && jets && envelope.hvac.massFlowKgS>0) jetAtFlow(jets,envelope.hvac.massFlowKgS/1.2);
          if (terminalLoads && !(Math.abs(envelope.terminalW-terminalW)<=1e-6)) throw Error("Terminal heat was not applied.");
          if (Math.abs(envelope.internalW-gains) > 1e-5) throw Error("Internal gains depend on the candidate. Use a fixed sensible split.");
          return {stepId,advanced:false,surfaces:patches.map(p => {
            const f = envelope.faces[p];
            return {id:f.id,temperatureK:f.temperatureK,appliedToSolidW:f.toSolidW,
              replaced:f.coefficient === 0 && f.nativeToAirW === 0 && Math.abs(f.toAirW-rates[p]) <= 1e-6};
          })};
        },
      });
      signal.throwIfAborted();
      if (outcome.mode !== "interface-test") return {mode:"one-way",parent,stepId,reason:outcome.reason,history:outcome.history};
      // Commit exactly the trial that satisfied both solvers. Never recompute it.
      if (liveHVAC) {
        try { hvacBalance(appliedHVAC,envelope.hvac,air.ventilation,durationS); }
        catch { return fallback("Check the sensible heat difference between CFD and live HVAC."); }
      }
      room.accept(air);
      accepted.push(envelope);
      loads.push(rates);
      terminalLoads?.push(terminalW);
      // The predictor gain was actually applied to this air solve. The envelope
      // replay checks that rate independently, with a tolerance expressed in watts.
      steps.push({stepId,durationS,appliedGainsJ:gains*durationS,history:outcome.history,air,envelope,...(liveHVAC && {appliedHVAC})});
    }
    return {mode:"two-way",qualified:false,parent,counts:room.counts,steps};
  } catch {
    signal.throwIfAborted();
    return fallback("Cannot resume the coupled window. Check the room mesh, accepted prefix and solver environment.");
  } finally {
    controller.abort();
    await inFlight?.catch(() => undefined);
    await room?.dispose();
  }
}
