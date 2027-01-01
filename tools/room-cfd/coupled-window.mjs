// SPDX-License-Identifier: Apache-2.0
// Internal worker. Only the trusted job host may supply a thermal export or EPW.
import { referenceFlowM3s } from "./reference-air.mjs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { airSchedule, AirStepError, maxCo } from "./air-steps.mjs";
import { reviewOutdoorAir } from "./outdoor-air.mjs";
import { apertureFlow, apertureDifference } from "./dynamic-openings.mjs";
import { checkHVAC, checkLiveCase, hvacBalance, hvacReport, returnTransfers, returnsSettled } from "./live-hvac.mjs";
import { JetRangeError, jetAtFlow } from "./jet-profile.mjs";
import { checkHumidity, checkMoistureResponse, humidityReport, openingLatentW, reviewHumidity } from "./humidity.mjs";
import { checkSolar, solarConverged, solarReport } from "./solar.mjs";
import { examineExchange } from "./surface-exchange.mjs";
import { domainFaces } from "./domain-faces.mjs";
import { patches, thermalRoom } from "./thermal-foam.mjs";

const indexed = names => fn => Object.fromEntries(names.map((p,i) => [p,fn(p,i)]));
const number = z.number().finite();
const kelvin = number.min(260).max(340);
const face = z.looseObject({
  id:z.string().min(1), areaM2:number.positive(), temperatureK:kelvin,
  nativeToAirW:number, coefficient:number, toSolidW:number, toAirW:number,
});
const report = z.looseObject({
  zone:z.string().min(1), dimensionsM:z.array(number.positive()).length(3),
  steps:z.array(z.looseObject({
    humidity:humidityReport.optional(), solar:solarReport.optional(),
    index:z.int().nonnegative(), durationS:z.int().min(1).max(3600), environment:z.int(),
    openingW:number.optional(), returnW:number.optional(), hvac:hvacReport.optional(), initialK:kelvin, airK:kelvin, internalW:number, faces:z.record(z.string(),face),
  })).min(1).max(48),
});

class AirLoopBalanceError extends Error {}
const adapter = fileURLToPath(new URL("./energyplus_exchange.py",import.meta.url));
export function replay(model,start,loads,weather,signal,terminalLoads,liveHVAC,openingLoads,faces,humidityLoads,withSolar=false,returnLoads) {
  return new Promise((resolve,reject) => {
    const child = execFile("python3",["-B",adapter,...(weather ? [weather] : [])],
      {signal,timeout:60000,maxBuffer:(loads.length>2 ? 8 : 1)*1024*1024}, (error,stdout) => {
        if (error?.code===65 && liveHVAC?.airLoops) {
          return reject(new AirLoopBalanceError("Check EnergyPlus supply, return, intake and relief flow on each air loop."));
        }
        if (error) return reject(Error("EnergyPlus replay failed. Check the environment, export and callback handles."));
        try {
          const run = report.parse(JSON.parse(stdout));
          checkSolar(model,liveHVAC,withSolar,run);
          if (liveHVAC?.airLoops && run.zone!==liveHVAC.zone) throw Error("EnergyPlus changed the coupled zone.");
          if (run.steps.length !== loads.length || run.steps.some((s,i) => s.index !== start+i ||
              s.environment !== run.steps[0].environment || s.durationS !== run.steps[0].durationS)) {
            throw Error("EnergyPlus clock mismatch.");
          }
          const expected = faces ? Object.keys(faces) : patches;
          for (const [i,step] of run.steps.entries()) {
            checkHumidity(step,humidityLoads?.[i]);
            if (returnLoads ? !(Math.abs(step.returnW-(returnLoads[i] ?? 0))<=1e-6) : step.returnW!==undefined) {
              throw Error("Return transfer was not independently acknowledged.");
            }
            if (Object.keys(step.faces).length!==expected.length || expected.some(k=>!step.faces[k] ||
                (faces && (step.faces[k].id!==faces[k].id || Math.abs(step.faces[k].areaM2-faces[k].areaM2)>1e-7)))) {
              throw Error("EnergyPlus returned a different surface set.");
            }
            if (liveHVAC) checkHVAC(liveHVAC,step.hvac);
            if ((!!openingLoads !== (step.openingW!==undefined)) || (!liveHVAC && step.hvac) || (liveHVAC && step.terminalW !== undefined)) {
              throw Error("HVAC configuration changed.");
            }
          }
          resolve(run);
        } catch {
          reject(Error("Invalid EnergyPlus measurement or clock."));
        }
      });
    child.stdin.on("error",() => reject(Error("Could not deliver the approved export.")));
    child.stdin.end(JSON.stringify({model,start,loads,terminalLoads,liveHVAC,openingLoads,faces,humidityLoads,withSolar,returnLoads}));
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
      Object.keys(base.faces).length!==Object.keys(step.faces).length ||
      Object.keys(base.faces).some(p => step.faces[p].id !== base.faces[p].id || step.faces[p].areaM2 !== base.faces[p].areaM2)) {
    throw Error("EnergyPlus surface or interval changed.");
  }
  return step;
}

export function checkAir(air,gains,durationS,acceptedCount) {
  const scaleJ = Math.abs(gains)*durationS+Math.abs(air.ventilation?.netJ ?? 0)+Object.values(air.energyJ).reduce((s,q) => s+Math.abs(q),0);
  if (air.start !== acceptedCount*durationS || air.end-air.start !== durationS) {
    throw Error("OpenFOAM and EnergyPlus intervals differ.");
  }
  if (!Number.isFinite(air.maxCo) || air.maxCo<0 || air.maxCo>maxCo) throw Error("Courant number "+air.maxCo+" exceeds 0.5. Refine the timestep.");
  if (Math.abs(air.residualJ) > Math.max(0.05*durationS,0.01*scaleJ)) {
    throw Error("Sensible storage imbalance of "+air.residualJ+" J. Review mesh and timestep.");
  }
}

// Each trial starts from the same committed air fields and identical EnergyPlus
// history. A failed window never returns its partial fields as a coupled result.
export async function solveWindow({captureFrames,domain,model,weather,dimensionsM,spec,originM,occupied,terminals,liveHVAC,jets,openings,turbulence},signal = AbortSignal.timeout(1800000),schedule,stage = 0,seed) {
  signal.throwIfAborted();
  z.array(number.positive()).length(3).parse(dimensionsM);
  z.looseObject({start:z.int().min(0).max(1439),intervals:z.int().min(1).max(48),
    adaptiveTimeStep:z.boolean().optional(),maxCellM:number.positive(),substeps:z.int().min(1).max(2000)}).parse(spec);
  const { start, intervals, substeps, maxCellM } = spec;
  if (spec.adaptiveTimeStep && !schedule) schedule = airSchedule(spec,captureFrames,true);
  checkLiveCase(liveHVAC,terminals,jets);
  reviewOutdoorAir(spec,liveHVAC,model);
  reviewHumidity(spec,liveHVAC,openings);
  if (Boolean(spec.withTurbulence)!==Boolean(turbulence) || (turbulence && (!liveHVAC || jets))) {
    throw Error("Match the approved room turbulence model to live terminals.");
  }
  if (Boolean(openings)!==(spec.withOpenings ?? false) || (openings && ((liveHVAC && !spec.withOutdoorAir) || jets))) throw Error("Check the opening study mode.");
  // Keep native HVAC, signed opening heat and any measured difference
  // between the CFD return and the well-mixed zone return separate.
  if (domain && openings && !(spec.withAirLoops && spec.withModelHVAC && liveHVAC?.airLoops)) {
    throw Error("Use detailed model air loops for openings in a fitted room.");
  }
  const mapping = domain && domainFaces(model,domain,dimensionsM,liveHVAC?.airLoops ? liveHVAC.zone : undefined,originM);
  const names = mapping ? Object.keys(mapping.faces) : patches;
  const byPatch = indexed(names);
  const mixed = Boolean(openings && liveHVAC);
  const imposed = openings || (terminals && !liveHVAC) ? [] : undefined;
  const humidityLoads = spec.withHumidity ? [] : undefined;
  const returnLoads = spec.withTurbulence && liveHVAC?.airLoops ? [] : undefined;
  // The interface can turn a failed trial into a generic fallback. Keep
  // this one known refusal for the host even during a predictor replay.
  let balanceFailure;
  const repeat = (walls,heat,deadline,latent,returns) => replay(model,start,walls,weather,deadline,
    mixed ? undefined : heat,liveHVAC,mixed ? heat : undefined,mapping?.faces,latent,spec.withSolar,returns).catch(error=>{
      if (error instanceof AirLoopBalanceError) {
        balanceFailure = {mode:"one-way",qualified:false,failureCode:"air-loop-balance",reason:error.message};
      }
      throw error;
    });
  const native = Array(intervals).fill(null);
  let parent;
  try { parent = await repeat(native,imposed && native,signal,humidityLoads && native,returnLoads && native); }
  catch (error) {
    signal.throwIfAborted();
    if (balanceFailure) return balanceFailure;
    throw error;
  }
  if (dimensionsM.some((v,i) => Math.abs(parent.dimensionsM[i]-v) > 1e-6)) {
    throw Error("The thermal export dimensions differ from the room.");
  }
  const controller = new AbortController();
  let room, inFlight;
  const fallback = reason => ({mode:"one-way",parent,reason});
  const accepted = [], loads = [], steps = [], fields = [];
  try {
    room = await thermalRoom({domain,mapping,turbulence,fitTerminals:domain ? spec.withModelHVAC : spec.withModelTerminals,captureFrames,dimensionsM,originM,occupied,initialK:parent.steps[0].initialK,maxCellM,terminals,jets,openings,layers:spec.layers ?? 4},AbortSignal.any([signal,controller.signal]));
    for (const base of parent.steps) {
      const durationS = base.durationS;
      const stepId = base.environment+"/"+base.index;
      // Reverting to native wall films between minutes can cause a large
      // fictitious jump in the VAV demand. Predict the new operating point
      // with the last accepted wall rates and return transfer. Start with
      // zero aperture gains since an opening may have just closed. Each
      // trial below still measures the new surfaces, return and openings.
      const carry = returnLoads && loads.length>0 && !seed;
      const predictor = loads.length ? checkPrefix(parent,
        await repeat([...loads,carry ? loads.at(-1) : null],imposed && [...imposed,carry ? 0 : null],signal,
          humidityLoads && [...humidityLoads,carry ? 0 : null],
          returnLoads && [...returnLoads,carry ? returnLoads.at(-1) : null]),accepted) : base;
      const gains = predictor.internalW;
      const guess = seed?.[accepted.length];
      if (guess && (guess.stepId!==stepId || guess.durationS!==durationS)) throw Error("Refinement clocks differ.");
      const initial = guess?.envelope ?? predictor;
      let air, envelope, rates, terminalW, previousW, appliedHVAC, appliedSolar, latentW, transfers, previousTransfers;
      const interfaces = names.map(p => {
        const { id, areaM2, temperatureK } = initial.faces[p];
        if (id!==predictor.faces[p].id || areaM2!==predictor.faces[p].areaM2) throw Error("Refinement face changed.");
        if (Math.abs(areaM2-room.areas[p]) > areaM2*1e-6) throw Error("CFD area mismatch.");
        return {id,areaM2,temperatureK};
      });
      const timeStep = schedule?.interval(accepted.length,stage,durationS);
      const adapters = {
        async trialAir({surfaces},deadline) {
          const temperatureK = byPatch((_,i) => surfaces[i].temperatureK);
          deadline.throwIfAborted();
          try {
            appliedHVAC = (envelope ?? initial).hvac;
            appliedSolar = (envelope ?? initial).solar;
            const openingFlow = openings && apertureFlow(openings,accepted.length,(envelope ?? initial).airK);
            inFlight = room.trial({solar:appliedSolar,temperatureK,internalW:gains,durationS,steps:timeStep?.steps() ?? substeps,hvac:appliedHVAC,openingFlow,timeStep});
            air = await inFlight;
          } catch (error) {
            if (error instanceof JetRangeError || error instanceof AirStepError) throw error;
            throw Error("OpenFOAM trial failed. Check the engine, restart and heat samples.");
          }
          deadline.throwIfAborted();
          checkAir(air,gains+(appliedSolar?.windowW ?? 0),durationS,accepted.length);
          if (humidityLoads) latentW = openingLatentW(air,envelope ?? initial,durationS);
          if (returnLoads) {
            previousTransfers = transfers;
            transfers = returnTransfers(appliedHVAC,air.ventilation,durationS);
          }
          previousW = terminalW;
          terminalW = (mixed ? air.ventilation.openingJ : air.ventilation?.netJ ?? 0)/durationS;
          return {stepId,advanced:false,surfaces:names.map((p,i) => ({
            id:surfaces[i].id,faces:[{areaM2:room.areas[p],toAirWm2:air.energyJ[p]/(durationS*room.areas[p])}],
          }))};
        },
        converged:() => ((!terminals && !openings) || Math.abs(previousW-terminalW)<=0.05) &&
          (!openings || apertureDifference(air.openings,apertureFlow(openings,accepted.length,envelope.airK))<=0.001) &&
          solarConverged(appliedSolar,envelope.solar) &&
          (!humidityLoads || Math.abs(latentW-openingLatentW(air,envelope,durationS))<=0.05) &&
          (!returnLoads || (returnsSettled(previousTransfers,transfers) &&
            returnsSettled(transfers,returnTransfers(envelope.hvac,air.ventilation,durationS)))) &&
          (!liveHVAC || checkHVAC(liveHVAC,envelope.hvac,appliedHVAC)),
        async trialEnvelope({replaceConvection},deadline) {
          rates = byPatch((_,i) => -replaceConvection[i].toSolidW);
          const run = await repeat([...loads,rates],imposed && [...imposed,terminalW],AbortSignal.any([deadline,signal]),
            humidityLoads && [...humidityLoads,latentW],returnLoads && [...returnLoads,transfers.watts]);
          envelope = checkPrefix(parent,run,accepted);
          if (humidityLoads) checkMoistureResponse(predictor,envelope,
            model.Zone[liveHVAC.zone].volume ?? dimensionsM.reduce((v,n)=>v*n,1));
          // Even a converged replay can lie just beyond the measured bracket.
          if (liveHVAC && jets && envelope.hvac.massFlowKgS>0) jetAtFlow(jets,referenceFlowM3s(envelope.hvac.massFlowKgS));
          if (imposed && !(Math.abs((mixed ? envelope.openingW : envelope.terminalW)-terminalW)<=1e-6)) throw Error("Terminal heat was not applied.");
          if (Math.abs(envelope.internalW-gains) > 1e-5) throw Error("Internal gains depend on the candidate. Use a fixed sensible split.");
          return {stepId,advanced:false,surfaces:names.map(p => {
            const f = envelope.faces[p];
            return {id:f.id,temperatureK:f.temperatureK,appliedToSolidW:f.toSolidW,
              replaced:f.coefficient === 0 && f.nativeToAirW === 0 && Math.abs(f.toAirW-rates[p]) <= 1e-6};
          })};
        },
      };
      const exchange = limits => {
        signal.throwIfAborted();
        // Reset the fixed point with the checkpoint. Rates from different
        // air step counts cannot be used as evidence of convergence.
        air = envelope = rates = terminalW = previousW = appliedHVAC = appliedSolar = latentW = transfers = previousTransfers = undefined;
        return examineExchange({
          stepId,surfaces:interfaces,relaxation:0.8,...limits,
          adaptiveRelaxation:Boolean((domain || liveHVAC?.airLoops) && spec.withModelHVAC),
          toleranceK:0.005,toleranceW:0.05,maxResidualW:1e-5,
        },adapters);
      };
      const outcome = timeStep ? await timeStep.run(exchange) : await exchange({iterations:12,timeoutMs:300000});
      signal.throwIfAborted();
      if (balanceFailure) return balanceFailure;
      const timing = timeStep ? {timeStep:timeStep.report()} : {};
      if (outcome.mode !== "interface-test") return {mode:"one-way",parent,stepId,...timing,
        ...(outcome.failureCode && {failureCode:outcome.failureCode}),reason:outcome.reason,history:outcome.history};
      // Commit exactly the trial that satisfied both solvers. Never recompute it.
      if (liveHVAC) {
        try { hvacBalance(appliedHVAC,envelope.hvac,air.ventilation,durationS,envelope.returnW); }
        catch { return {...fallback("Check the sensible heat difference between CFD and live HVAC."),failureCode:"hvac-heat"}; }
      }
      if (captureFrames) fields.push(...await room.capture(air));
      room.accept(air);
      accepted.push(envelope);
      loads.push(rates);
      imposed?.push(terminalW);
      humidityLoads?.push(latentW);
      if (returnLoads) returnLoads.push(transfers.watts);
      // The predictor gain was actually applied to this air solve. The envelope
      // replay checks that rate independently, with a tolerance expressed in watts.
      steps.push({stepId,durationS,...timing,appliedGainsJ:gains*durationS,history:outcome.history,air,envelope,...(appliedSolar && {appliedSolar}),...(liveHVAC && {appliedHVAC})});
    }
    return {mode:"two-way",qualified:false,parent,counts:room.counts,steps,
      ...(captureFrames && {fields:{widths:room.widths,...(domain && {activeCells:room.activeCells}),frames:fields}})};
  } catch {
    signal.throwIfAborted();
    return balanceFailure ?? fallback("Cannot resume the coupled window. Check the room mesh, accepted prefix and solver environment.");
  } finally {
    controller.abort();
    await inFlight?.catch(() => undefined);
    await room?.dispose();
  }
}
