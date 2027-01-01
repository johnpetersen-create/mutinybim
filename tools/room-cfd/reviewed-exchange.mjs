// SPDX-License-Identifier: Apache-2.0
// Trusted host only. The script supplies the plan, never a callback, file or approval.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { asElementId, computeAnalysisInputFingerprint } from "@permitzip/bim-kernel";
import { ROOM_EXCHANGE_CELL_LIMIT, roomExchangeGrid } from "../../packages/bim-pack-thermal/src/airflow/room-exchange-grid.ts";
import { roomMesh } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { extractRoomShell } from "../../packages/bim-pack-mechanical/src/airflow/room-shell.ts";
import { outdoorSensitivity, reviewOutdoorAir } from "./outdoor-air.mjs";
import { checkLiveCase } from "./live-hvac.mjs";
import { occupiedRadiation, reviewRadiation } from "./occupied-radiation.mjs";
import { occupiedPoints } from "./occupied-sampling.mjs";
import { faceLedger } from "./face-ledger.mjs";
import { cavityBenchmark } from "./cavity.mjs";
import { solveWindow } from "./coupled-window.mjs";
import { liveJetChecks } from "./live-jet.mjs";
import { jetTolerance } from "./jet-profile.mjs";
import { roundJetBenchmark } from "./round-jet.mjs";
import { checkTerminals, patches } from "./thermal-foam.mjs";

const id = z.string().min(1).max(256).refine(s => s === s.trim());
const triple = z.array(z.number().finite()).length(3);
export const roomRequest = z.strictObject({
  status:z.literal("review"), revision:z.int().nonnegative(), originM:triple, dimensionsM:triple,
  counts:triple, cells:z.int().positive().max(ROOM_EXCHANGE_CELL_LIMIT), review:z.array(z.string().max(512)).max(12),
  spec:z.strictObject({withTerminals:z.boolean().optional(),withRadiation:z.boolean().optional(),withLiveJets:z.boolean().optional(),
    withOutdoorAir:z.boolean().optional(),spaceId:id,caseId:id,maxCellM:z.number().positive().finite(),start:z.int().min(0).max(1439),
    intervals:z.int().min(1).max(48),substeps:z.int().min(1).max(1000)}),
});
const protocol = {
  version:1, engines:["EnergyPlus 26.1","OpenFOAM Foundation 14"],
  scope:"Dry sealed opaque box, passive zone, laminar air, uniform sensible gains, initially still. Research only.",
  sampling:"Room-local points in metres. End-of-interval cell air temperature (K) and velocity (m/s).",
  budget:"Reference cavity then three room runs. 12 trials per interval, 300 seconds per interval, 30 minutes total.",
  meshFraction:0.15, timeFraction:0.05, refinementK:0.1, airDifferenceK:0.2,
};

export {protocol as roomProtocol};

export function roomSnapshot(plan,current) {
  const {model,spaceId,caseId,epJSON,terminals,liveHVAC,jets,occupied:selection,radiation:assumptions,epw = null} = current();
  const {spec} = plan;
  if (spaceId !== spec.spaceId || caseId !== spec.caseId || model.revision !== plan.revision ||
      !model.elements[spaceId] || !epJSON || Buffer.byteLength(JSON.stringify(epJSON)) > 2_000_000 ||
      (epw !== null && (typeof epw !== "string" || !epw.length || Buffer.byteLength(epw) > 8_000_000))) {
    throw Error("Check the authorized room, thermal case, revision and input sizes.");
  }
  const {mesh,refused} = roomMesh(model,{spaceId,maxCellM:spec.maxCellM,maxCells:ROOM_EXCHANGE_CELL_LIMIT});
  if (!mesh) throw Error(refused);
  const {shell} = extractRoomShell(model,spaceId);
  if (!shell || shell.surfaces.some(s => s.glazedWall || s.subSurfaces.length)) throw Error("Select opaque faces without openings.");
  const {originM,dimensionsM} = mesh;
  const grid = roomExchangeGrid(dimensionsM,mesh.counts,6);
  if ("refused" in grid) throw Error(grid.refused);
  const {counts,cells} = grid;
  if (cells !== plan.cells || counts.some((n,i) => n !== plan.counts[i] ||
      dimensionsM[i] !== plan.dimensionsM[i] || originM[i] !== plan.originM[i])) throw Error("Rebuild the room plan.");
  const occupied = occupiedPoints(selection,dimensionsM);
  const radiation = reviewRadiation(spec.withRadiation ?? false,assumptions);
  if ((spec.withTerminals ?? false) !== (terminals !== undefined)) throw Error("Terminal mode differs from the plan.");
  if ((spec.withLiveJets ?? false) !== Boolean(liveHVAC && jets)) throw Error("Live jet mode differs from the plan.");
  checkLiveCase(liveHVAC,terminals,jets);
  const outdoorAir = reviewOutdoorAir(spec,liveHVAC,epJSON);
  checkTerminals(terminals,mesh,jets,model);
  const active = liveHVAC ? {terminals,liveHVAC,protocol:{...protocol,version:3,
    scope:"One sensible ideal loads system. Live nodes replace both nominal flows and supply temperature. Research only.",
    ...(outdoorAir && {outdoorAir}),
    hvac:"Check 0.005 K, 0.00001 kg/s and 0.05 W convergence. Compare CFD and native heat within 5% or 0.1 W."
  }} : terminals === undefined ? {} : {terminals,protocol:{...protocol,version:2,
    scope:"Dry opaque room with balanced prescribed terminals, laminar air. Passive parent excludes terminal heat. Research only."}};
  const receipt = {modelId:model.modelId,revision:model.revision,spec,originM,dimensionsM,counts,cells,
    protocol,epJSON,epw,occupied,...active,...(radiation && {radiation}),
    ...(jets && {jets,protocol:{...active.protocol,version:liveHVAC ? 5 : 4,jetTolerance,
      budget:"Also run the 5,400-cell round jet for 1,400 iterations. "+protocol.budget,
      scope:liveHVAC ? "Live ideal loads and realizable k-epsilon. Check the measured flow range and axial decay each active interval on all three runs. Research only." :
        "Prescribed dry-air jets, realizable k-epsilon. Check measured axial decay at the final endpoint on all three runs. Research only."}})};
  const fingerprint = computeAnalysisInputFingerprint(model,[asElementId(spaceId)],receipt);
  return structuredClone({...receipt,fingerprint});
}

// Integrate the absolute differences before summing so opposing faces cannot cancel.
export function sensitivity(first,second) {
  const differences = first.steps.map((a,i) => {
    const b = second.steps[i];
    if (a.stepId !== b.stepId || a.durationS !== b.durationS) throw Error("Refinement clocks differ.");
    const faceDeltaJ = {};
    let total = 0, delta = 0;
    for (const p of patches) {
      total += Math.abs(b.air.energyJ[p]);
      faceDeltaJ[p] = b.air.energyJ[p]-a.air.energyJ[p];
      delta += Math.abs(faceDeltaJ[p]);
    }
    const ventilation = b.air.ventilation;
    if (!!a.air.ventilation !== !!ventilation) throw Error("Terminal configuration changed.");
    const terminalFraction = ventilation ? Math.abs(ventilation.netJ-a.air.ventilation.netJ)/
      Math.max(0.05*b.durationS,Math.abs(ventilation.netJ)) : 0;
    if (!!a.envelope.hvac !== !!b.envelope.hvac) throw Error("HVAC configuration changed.");
    const outdoor = outdoorSensitivity(a.envelope.hvac?.outdoorAir,b.envelope.hvac?.outdoorAir);
    const hvacFraction = b.envelope.hvac ? Math.max(outdoor.fraction,
      Math.abs(a.envelope.hvac.massFlowKgS-b.envelope.hvac.massFlowKgS)/Math.max(1e-5,b.envelope.hvac.massFlowKgS),
      Math.abs(a.envelope.hvac.sensibleW-b.envelope.hvac.sensibleW)/Math.max(0.05,Math.abs(b.envelope.hvac.sensibleW))) : 0;
    if (!Number.isFinite(hvacFraction+terminalFraction)) throw Error("Incomplete terminal comparison.");
    return {stepId:b.stepId,...(ventilation && {terminalFraction}),...(b.envelope.hvac && {hvacFraction}), faceDeltaJ, heatFraction:delta/Math.max(0.05*b.durationS,total),
      temperatureK:Math.max(outdoor.temperatureK,...(b.envelope.hvac ? [Math.abs(a.envelope.hvac.temperatureK-b.envelope.hvac.temperatureK),
        Math.abs(a.envelope.hvac.returnK-b.envelope.hvac.returnK)] : []),Math.abs(b.air.meanK-a.air.meanK),Math.abs(b.envelope.airK-a.envelope.airK),
        ...patches.map(p => Math.abs(b.envelope.faces[p].temperatureK-a.envelope.faces[p].temperatureK)))};
  });
  if (!differences.length || differences.length !== second.steps.length ||
      differences.some(d => !Number.isFinite(d.heatFraction+d.temperatureK))) throw Error("Incomplete sensitivity study.");
  return differences;
}

async function verifyWindow(input,signal) {
  const reference = await cavityBenchmark(signal);
  const jetReference = input.jets && await roundJetBenchmark(signal);
  const {substeps} = input.spec;
  const runs = [];
  for (const [layers,n] of [[4,substeps],[6,substeps],[6,substeps*2]]) {
    const run = await solveWindow({...input,spec:{...input.spec,layers,substeps:n}},signal);
    if (run.mode !== "two-way") return {...run,reference,qualified:false,layers,substeps:n};
    if (runs.length && JSON.stringify(runs[0].parent) !== JSON.stringify(run.parent)) throw Error("Parent changed during refinement.");
    runs.push(run);
  }
  const refined = runs[2];
  const diagnostics = {reference,...roomDiagnostics(runs)};
  if (input.jets) {
    diagnostics.jetReference = jetReference;
    diagnostics.jets = input.liveHVAC ? liveJetChecks(runs) : runs.map(r => r.steps.at(-1)?.air.jetValidation);
    if (diagnostics.jets.some(report => !report?.passed)) {
      return {mode:"one-way",qualified:false,parent:refined.parent,diagnostics,reason:"Diffuser axial decay did not match the observations."};
    }
  }
  if (!roomConverged(diagnostics)) {
    return {mode:"one-way",qualified:false,parent:refined.parent,diagnostics,reason:"Room sensitivity or mean air check failed."};
  }
  const ledger = faceLedger(runs,input.originM,input.dimensionsM,protocol);
  const radiation = input.radiation && occupiedRadiation(refined,input);
  return {...refined,ledger,...(radiation && {radiation}),qualified:true,scope:input.protocol.scope,diagnostics,layers:6,substeps:substeps*2};
}

export function roomDiagnostics(runs) {
  const [coarse,fine,refined] = runs;
  const mesh = sensitivity(coarse,fine), time = sensitivity(fine,refined);
  const airDifferenceK = Math.max(...runs.flatMap(r => r.steps.map(s => Math.abs(s.air.meanK-s.envelope.airK))));
  return {mesh,time,airDifferenceK};
}

export function roomConverged({mesh,time,airDifferenceK}) {
  const within = (s,limit) => Math.max(s.heatFraction,s.terminalFraction ?? 0,s.hvacFraction ?? 0)<=limit &&
    s.temperatureK<=protocol.refinementK;
  return airDifferenceK<=protocol.airDifferenceK && mesh.every(s=>within(s,protocol.meshFraction)) &&
    time.every(s=>within(s,protocol.timeFraction));
}

async function run(receipt,signal) {
  const {epJSON:model,epw,spec,dimensionsM,originM,occupied,terminals,liveHVAC,jets,radiation} = receipt;
  return withWeather(epw,weather =>
    verifyWindow({model,weather,spec,dimensionsM,originM,occupied,terminals,liveHVAC,jets,radiation,protocol:receipt.protocol},signal));
}

export async function withWeather(epw,work) {
  const dir = await mkdtemp(join(tmpdir(),"mutiny-weather-"));
  try {
    const weather = epw === null ? undefined : join(dir,"case.epw");
    if (weather) await writeFile(weather,epw,{mode:0o600});
    return await work(weather);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}

/** One job per isolated host. current() must reauthorize on every call.
 * Review the actual snapshot on a trusted channel. Ignore script-authored review text. */
export function reviewedExchange(plan,{current,review},signal = new AbortController().signal) {
  const requestCopy = roomRequest.parse(plan);
  return reviewedJob(() => roomSnapshot(requestCopy,current),review,run,signal);
}

// Revalidate the whole trusted receipt on approval, release and each read.
export function reviewedJob(snapshot,review,run,signal) {
  const receipt = snapshot();
  const {fingerprint} = receipt;
  let state = {status:"review",fingerprint};
  const cancel = new AbortController();
  const read = () => {
    if (state.status !== "stale") {
      let fresh = false;
      try { fresh = snapshot().fingerprint === fingerprint; }
      catch { /* Revoked or invalid. */ }
      if (!fresh) {
        state = {status:"stale"};
        cancel.abort();
      } else if (signal.aborted) state = {status:"cancelled"};
    }
    return structuredClone(state);
  };
  const authorized = AbortSignal.any([signal,cancel.signal]);
  const settled = (async () => {
    try {
      signal.throwIfAborted();
      const approval = await review(structuredClone(receipt),authorized);
      if (read().status !== "review") return;
      if (approval !== fingerprint) {
        state = {status:"declined"};
        return;
      }
      state = {status:"running",fingerprint};
      const deadline = AbortSignal.any([authorized,AbortSignal.timeout(1800000)]);
      const result = await run(receipt,deadline);
      deadline.throwIfAborted();
      if (read().status === "running") state = {status:"complete",fingerprint,result};
    } catch {
      if (read().status !== "stale") state = {status:signal.aborted ? "cancelled" : "failed",
        reason:"Check approval, reference cavity, engine versions, case and runtime budget. No coupled result."};
    }
  })();
  // Cache completion only. A later access must not replay a result after revocation.
  return {read,get done() { return settled.then(read); }};
}
