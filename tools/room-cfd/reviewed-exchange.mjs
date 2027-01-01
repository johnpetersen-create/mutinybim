// SPDX-License-Identifier: Apache-2.0
// Trusted host only. The script supplies the plan, never a callback, file or approval.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { roomModel, roomRequest } from "./room-request.mjs";
import { buildBimCase } from "./bim-case.mjs";
import { asElementId, computeAnalysisInputFingerprint } from "@permitzip/bim-kernel";
import { ROOM_EXCHANGE_CELL_LIMIT, roomExchangeGrid, roomPlaybackBudget } from "../../packages/bim-pack-thermal/src/airflow/room-exchange-grid.ts";
import { roomMesh } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { modelPorts } from "./model-terminals.mjs";
import { extractRoomShell } from "../../packages/bim-pack-mechanical/src/airflow/room-shell.ts";
import { outdoorSensitivity, reviewOutdoorAir } from "./outdoor-air.mjs";
import { bindOpenings, apertureDifference, apertureHeatDifference } from "./dynamic-openings.mjs";
import { loopDifferences } from "./air-loop-report.mjs";
import { checkLiveCase } from "./live-hvac.mjs";
import { occupiedRadiation, reviewRadiation } from "./occupied-radiation.mjs";
import { domainFaces } from "./domain-faces.mjs";
import { angledFootprint } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { domainCore } from "./domain-grid.mjs";
import { domainProbes, occupiedPoints } from "./occupied-sampling.mjs";
import { faceLedger } from "./face-ledger.mjs";
import { airSchedule, designBoundaryRate, timeReview } from "./air-steps.mjs";
import { cavityBenchmark } from "./cavity.mjs";
import { solveWindow } from "./coupled-window.mjs";
import { liveJetChecks } from "./live-jet.mjs";
import { reviewHumidity, humiditySensitivity } from "./humidity.mjs";
import { reviewTurbulence, turbulenceSensitivity } from "./room-rans.mjs";
import { studyMinutes } from "../../packages/bim-editor/src/contracts/room-study-intent.ts";
import { bindSolar, reviewSolar, solarSensitivity } from "./solar.mjs";
import { jetTolerance } from "./jet-profile.mjs";
import { roundJetBenchmark } from "./round-jet.mjs";
import { projectPlayback } from "./project-playback.mjs";
import { checkTerminals, fittedGrid } from "./thermal-foam.mjs";
import { terminalSensitivity } from "./terminal-ports.mjs";

export {roomRequest};
const protocol = {
  version:1, engines:["EnergyPlus 26.1","OpenFOAM Foundation 14"],
  scope:"Dry sealed opaque box, passive zone, laminar air, uniform sensible gains, initially still. Research only.",
  sampling:"Room-local points in metres. End-of-interval cell air temperature (K) and velocity (m/s).",
  budget:"Reference cavity then three room runs. Each run allows 12 trials and 300 seconds of exchange per interval, including retries. The whole study has 30 minutes.",
  meshFraction:0.15, timeFraction:0.05, refinementK:0.1, airDifferenceK:0.2,
};

export {protocol as roomProtocol};

// Rebuild against the authorized host snapshot on every review, read and release.
// The plan may identify the room, never supply solver inputs or a model.
function resolveCase(plan,data) {
  if (!plan.spec.withModelHVAC) {
    if (plan.spec.withAirLoops || data.liveHVAC?.airLoops || plan.modelId!==undefined || data.hvacReview!==undefined) throw Error("Check the room request mode.");
    return data;
  }
  const {model:raw,...inputs} = data;
  const model = roomModel.parse(raw);
  if (model.modelId!==plan.modelId || model.revision!==plan.revision) {
    throw Error("Refresh the plan for the active model and revision.");
  }
  const result = buildBimCase(model,plan.spec,inputs);
  const {spaceId,caseId,zone} = result.source;
  const zones = Object.keys(result.epJSON.Zone);
  if (plan.spec.withAirLoops ? !zones.includes(zone) : zones.length!==1 || zones[0]!==zone) throw Error("Check the thermal zone for this room.");
  return {...result,spaceId,caseId};
}

export function roomSnapshot(plan,current,extended=false) {
  const {model,spaceId,caseId,epJSON,playbackFrames,terminals:manual,modelTerminals,liveHVAC,jets,openings:input,occupied:selection,radiation:assumptions,epw = null,hvacReview} = resolveCase(plan,current());
  const {spec} = plan;
  const advanced = spec.withTurbulence || spec.withHumidity || spec.withSolar;
  if (advanced && (!spec.withModelHVAC || !spec.withAirLoops || !liveHVAC?.airLoops ||
      !spec.adaptiveTimeStep || spec.withRadiation || spec.withLiveJets || jets || assumptions)) {
    throw Error("Use the approved detailed HVAC pathway for the selected physics.");
  }
  if (spec.withModelHVAC && spec.start+spec.intervals>1440) throw Error("Stay within the reviewed day.");
  if (spaceId !== spec.spaceId || caseId !== spec.caseId || model.revision !== plan.revision ||
      !model.elements[spaceId] || !epJSON || Buffer.byteLength(JSON.stringify(epJSON)) > 2_000_000 ||
      (epw !== null && (typeof epw !== "string" || !epw.length || Buffer.byteLength(epw) > 8_000_000))) {
    throw Error("Check the authorized room, thermal case, revision and input sizes.");
  }
  const {mesh,refused,openingMotion} = roomMesh(model,{spaceId,maxCellM:spec.maxCellM,maxCells:ROOM_EXCHANGE_CELL_LIMIT});
  if (!mesh) throw Error(refused);
  const {shell} = extractRoomShell(model,spaceId);
  if ((spec.withOpenings ?? false)!==(input!==undefined)) throw Error("Opening mode differs from the plan.");
  if (!shell || shell.surfaces.some(s=>s.glazedWall || (!input && s.subSurfaces.length))) throw Error("Select opaque faces without openings.");
  if (input && ((liveHVAC && !spec.withOutdoorAir) || jets || assumptions)) throw Error("Use a passive room, prescribed terminals or a reviewed mixed-air system for openings.");
  const openings = spec.withOpenings ? bindOpenings(input,shell,mesh,spec.intervals) : undefined;
  if (spec.withSolar) bindSolar(openings,hvacReview,epJSON,liveHVAC,mesh);
  for (const row of openings ?? []) {
    const operation = openingMotion?.find(p=>p.elementId===row.elementId)?.operation;
    const travel = row.schedule.some(t=>t.travel!==undefined);
    if (liveHVAC?.airLoops && row.schedule.some(t=>t.fraction>0) && (!operation || (playbackFrames && !travel))) {
      throw Error("Check the modeled operation and scheduled playback travel for "+row.elementId+".");
    }
    if (!travel) continue;
    if (!playbackFrames || !operation) {
      throw Error("Review travel only for modeled moving openings with playback enabled.");
    }
    row.operation = operation;
  }
  const radiation = reviewRadiation(spec.withRadiation ?? false,assumptions);
  if ((spec.withModelTerminals ?? false)!==(modelTerminals!==undefined) ||
      (modelTerminals!==undefined && (manual!==undefined || !spec.withTerminals))) {
    throw Error("Use either reviewed model terminals or manual terminals. Match the requested mode.");
  }
  const derived = spec.withModelTerminals ? modelPorts(model,spaceId,modelTerminals) : undefined;
  const terminals = derived?.terminals ?? manual;
  if ((spec.withTerminals ?? false) !== (terminals !== undefined)) throw Error("Terminal mode differs from the plan.");
  if ((spec.withLiveJets ?? false) !== Boolean(liveHVAC && jets)) throw Error("Live jet mode differs from the plan.");
  checkLiveCase(liveHVAC,terminals,jets);
  const humidity = reviewHumidity(spec,liveHVAC,openings);
  const turbulence = spec.withTurbulence ? reviewTurbulence(terminals,openings) : undefined;
  const outdoorAir = reviewOutdoorAir(spec,liveHVAC,epJSON);
  const {originM,dimensionsM} = mesh;
  let {domain} = mesh;
  // The thermal compiler can split a shared wall after agent planning.
  // Use only the actual selected zone. domainFaces below must prove full
  // coverage, outward normals, the BIM extents and each vertical segment.
  if (!domain && liveHVAC?.airLoops && Object.values(epJSON["BuildingSurface:Detailed"] ?? {})
    .filter(row=>row.zone_name===liveHVAC.zone).length>6) {
    const [x,y] = dimensionsM;
    domain = {splitBox:true,footprintM:[[0,0],[x,0],[x,y],[0,y]],
      cutsM:dimensionsM.map(d=>[0,d]),obstructions:[]};
  }
  if (domain && (radiation || jets)) {
    throw Error("Study an irregular or obstructed room without radiant probes or jet data.");
  }
  if (domain && openings && !(spec.withAirLoops && spec.withModelHVAC && liveHVAC?.airLoops)) {
    throw Error("Use detailed model air loops for openings in a fitted room.");
  }
  const core = mesh.domain ? domainCore(mesh.domain,spec.maxCellM,terminals,spec.withModelHVAC,openings) : mesh.counts;
  const grid = roomExchangeGrid(dimensionsM,core,6);
  if ("refused" in grid) throw Error(grid.refused);
  const {counts,cells} = grid;
  if (cells !== plan.cells || counts.some((n,i) => n !== plan.counts[i] ||
      dimensionsM[i] !== plan.dimensionsM[i] || originM[i] !== plan.originM[i])) throw Error("Rebuild the room plan.");
  if (playbackFrames!==spec.playbackFrames) throw Error("Match the field export request to the trusted case.");
  const budget = playbackFrames && roomPlaybackBudget(cells,spec.intervals,spec.substeps,playbackFrames);
  if (budget && "refused" in budget) throw Error(budget.refused);
  const playback = budget && {...budget,framesPerInterval:playbackFrames,
    release:"Export the model ID, room, revision, case, geometry, probes, terminal conditions and full temperature and velocity fields. Shared offline copies cannot be revoked."};
  let occupied = occupiedPoints(selection,dimensionsM);
  let rate = 0;
  let domainReview;
  if (domain) {
    const mapping = domainFaces(epJSON,domain,dimensionsM,liveHVAC?.airLoops ? liveHVAC.zone : undefined,originM);
    const candidates = occupied;
    for (const layers of [4,6]) {
      const fitted = fittedGrid(domain,mesh,spec.maxCellM,layers,terminals,spec.withModelHVAC,mapping,false,openings,
        Boolean(turbulence));
      rate = Math.max(rate,designBoundaryRate(fitted.ports,fitted.widths,openings));
      const probes = domainProbes(candidates,fitted,originM,dimensionsM,selection?.seats!==undefined);
      const {airVolumeM3,activeCells,solidAreas} = fitted;
      if (domainReview && (Math.abs(airVolumeM3-domainReview.airVolumeM3)>1e-7 ||
          probes.some((p,i)=>occupied[i]?.id!==p.id) || probes.length!==occupied.length)) {
        throw Error("The refined air volume or occupied sample set changed.");
      }
      const ids = new Set(probes.map(p=>p.id));
      occupied = candidates.filter(p=>ids.has(p.id));
      domainReview = {zone:mapping.zone,airVolumeM3,fluidCells:activeCells.length,solidAreas,faces:mapping.faces,
        omittedGridPoints:candidates.length-occupied.length};
    }
  } else {
    rate = checkTerminals(terminals,mesh,jets,model,openings,spec.maxCellM,spec.withModelTerminals,spec.withTurbulence);
  }
  const active = liveHVAC ? {terminals,liveHVAC,protocol:{...protocol,version:liveHVAC.airLoops ? 8 : 3,
    scope:liveHVAC.airLoops ? hvacReview.scope : "One sensible ideal loads system. Live nodes replace both nominal flows and supply temperature. Research only.",
    ...(outdoorAir && {outdoorAir}),
    hvac:"Check 0.005 K, 0.00001 kg/s and 0.05 W convergence. Compare CFD and native heat within 5% or 0.1 W."
  }} : terminals === undefined ? {} : {terminals,protocol:{...protocol,version:2,
    scope:"Dry opaque room with balanced prescribed terminals, laminar air. Passive parent excludes terminal heat. Research only."}};
  const receipt = {modelId:model.modelId,revision:model.revision,spec,originM,dimensionsM,counts,cells,
    protocol,epJSON,epw,occupied,...active,...(playback && {playback}),...(radiation && {radiation}),
    ...(spec.adaptiveTimeStep && {timeControl:timeReview(spec,rate,epJSON.Timestep,Boolean((mesh.domain || turbulence) && spec.withModelHVAC))}),
    ...(hvacReview && {hvacReview}),
    ...(derived && {modelTerminalFaces:derived.faces,
      terminalReview:"Compare the mapped terminal plates with their centered clear rectangles, neck flows and supply temperatures. Check all active terminals."}),
    ...(openings && {openings,protocol:{...(active.protocol ?? protocol),version:liveHVAC?.airLoops ? 9 : 6,
      scope:"Dry pressure-driven openings in an equivalent opaque room. Zero heat through closed inserts. Prescribed reservoirs. With live HVAC, only opening heat is added separately. Research only.",
      pressure:"Review operability, effective free-area fractions and discharge coefficients. Check reservoir pressures at room floor. Add wind speed and coefficients only if wind is excluded from those pressures. Two equal-area strips per aperture. Travel animates the released viewer only. No solar gain, moving mesh, humidity or adjacent-zone feedback."}}),
    ...(jets && {jets,protocol:{...active.protocol,version:liveHVAC ? 5 : 4,jetTolerance,
      budget:"Also run the 5,400-cell round jet for 1,400 iterations. "+protocol.budget,
      scope:liveHVAC ? "Live ideal loads and realizable k-epsilon. Check the measured flow range and axial decay each active interval on all three runs. Research only." :
        "Prescribed dry-air jets, realizable k-epsilon. Check measured axial decay at the final endpoint on all three runs. Research only."}})};
  const watched = [asElementId(spaceId)];
  if (domain) {
    receipt.domain = domain;
    receipt.domainReview = domainReview;
    const angled = angledFootprint(domain);
    receipt.protocol = {...receipt.protocol,version:11,
      ...(!domain.splitBox && spec.withModelHVAC && terminals?.length && {wallGrading:"Fitted wall bands span up to 0.24 m. The last to first cell width ratios are 2.25 and 1.5. Compare four and six layers and repeat with half the air timestep."}),
      scope:(domain.splitBox ? "Check the compiled wall divisions on the original rectangular grid. " : angled ? "Angled walls use clipped prisms. Check diagonal cell sizes and mesh quality. " : "Orthogonal room. ")+
        (openings ? "Check jamb coordinates, band elevations and observed flow for each fitted opening. " : "")+
        "Fixed obstructions are insulated no-slip boundaries. Check the net air volume, "+
        "occupied probes, and 4/6-layer refinement at the outermost walls. "+
        (receipt.protocol===protocol ? "Passive laminar study. Research only." : receipt.protocol.scope)};
    const {zone} = domainReview;
    // The gross thermal enclosure stays intact. Both air storage calculations
    // use only the connected fluid volume. Never mutate the host export.
    receipt.epJSON = {...epJSON,Zone:{...epJSON.Zone,[zone]:{...epJSON.Zone[zone],volume:domainReview.airVolumeM3}}};
    for (const id of new Set(domain.obstructions.map(b=>b.elementId))) watched.push(asElementId(id));
  }
  if (advanced || (spec.withModelHVAC && (spec.intervals>2 || spec.start>0))) {
    const minutes = studyMinutes(spec.intervals,extended);
    const context = spec.withModelHVAC ? "Study minutes "+spec.start+"–"+(spec.start+spec.intervals)+
      " on one EnergyPlus day. CFD starts from still air at the first minute. " : "";
    if (spec.withSolar) receipt.solar = reviewSolar(receipt.epJSON,liveHVAC);
    if (humidity) receipt.humidity = humidity;
    if (turbulence) receipt.turbulence = turbulence;
    const scope = (domain ? "Check wall grading, clipped cells, fixed obstructions and net air volume. " : "")+
      (turbulence ? "Estimated inlet turbulence. " : "Laminar air. ")+
      (openings ? "Prescribed pressure bands and travel. No moving mesh or adjacent-zone feedback. " : "")+
      (!humidity ? "No opening moisture exchange. " : "")+
      (!spec.withSolar ? "No glazing gains. " : "")+"Research use only.";
    const budget = (turbulence ? "Run the round jet benchmark too. " : "")+
      "Reference cavity then three room runs. Each run allows 12 trials and 300 seconds per interval including retries. "+
      "The study has "+minutes+" minutes of runtime.";
    receipt.protocol = {...receipt.protocol,version:13,scope:context+scope,budget,minutes,
      ...(openings && {pressure:"Review each opening schedule, adjacent conditions and two pressure bands. Count wind only once."})};
  }
  if (liveHVAC?.airLoops) {
    receipt.protocol = {...receipt.protocol,
      scope:receipt.protocol.scope+" Check settled EnergyPlus air-loop flow against all serving branches."+
        (turbulence ? " Apply only the measured sensible difference between stratified and mixed return air to the zone. The coil and plenum still use native zone return conditions." : ""),
      ...(turbulence && !domain && {wallGrading:"Wall bands span up to 0.24 m, limited by terminal edges. Compare four and six layers and half the air timestep."})};
  }
  if (openings) {
    receipt.protocol = {...receipt.protocol,scope:receipt.protocol.scope+
      " Check inlet heat from advection and diffusion against reservoir enthalpy within 0.05 W per incoming band."};
  }
  for (const source of hvacReview?.sources ?? []) {
    if (source.vavId) watched.push(asElementId(source.vavId));
    if (source.handlerId) watched.push(asElementId(source.handlerId));
  }
  for (const face of derived?.faces ?? []) watched.push(asElementId(face.id),asElementId(face.typeId));
  for (const row of openings ?? []) {
    watched.push(asElementId(row.elementId));
    if (row.adjacency.kind==="surface") watched.push(asElementId(row.adjacency.adjacentSpaceId));
  }
  const fingerprint = computeAnalysisInputFingerprint(model,watched,receipt);
  return structuredClone({...receipt,fingerprint});
}

// Integrate the absolute differences before summing so opposing faces cannot cancel.
export function sensitivity(first,second) {
  const differences = first.steps.map((a,i) => {
    const b = second.steps[i];
    if (a.stepId !== b.stepId || a.durationS !== b.durationS) throw Error("Refinement clocks differ.");
    const faceDeltaJ = {};
    let total = 0, delta = 0;
    const names = Object.keys(b.envelope.faces);
    if (names.length<6 || names.length!==Object.keys(a.envelope.faces).length) throw Error("Refinement surfaces differ.");
    for (const p of names) {
      total += Math.abs(b.air.energyJ[p]);
      faceDeltaJ[p] = b.air.energyJ[p]-a.air.energyJ[p];
      delta += Math.abs(faceDeltaJ[p]);
    }
    const turbulenceFraction = turbulenceSensitivity(a.air.turbulence,b.air.turbulence);
    const solar = solarSensitivity(a.envelope,b.envelope);
    const humidityFraction = humiditySensitivity(a.envelope,b.envelope);
    const openingFraction = apertureDifference(a.air.openings,b.air.openings);
    const ventilation = b.air.ventilation;
    if (!!a.air.ventilation !== !!ventilation) throw Error("Terminal configuration changed.");
    const relative = (x,y)=>Math.abs(x-y)/Math.max(0.05*b.durationS,Math.abs(y));
    const stripFraction = apertureHeatDifference(a.air,b.air,relative);
    const terminalFraction = ventilation ? Math.max(stripFraction,
      terminalSensitivity(a.air.ventilation.records,ventilation.records,b.durationS),
      relative(a.air.ventilation.netJ,ventilation.netJ),
      relative(a.air.ventilation.openingJ ?? 0,ventilation.openingJ ?? 0)) : 0;
    if (!!a.envelope.hvac !== !!b.envelope.hvac) throw Error("HVAC configuration changed.");
    const outdoor = outdoorSensitivity(a.envelope.hvac?.outdoorAir,b.envelope.hvac?.outdoorAir);
    const loops = loopDifferences(a.envelope.hvac,b.envelope.hvac);
    const hvacFraction = b.envelope.hvac ? Math.max(outdoor.fraction,loops.fraction,
      Math.abs(a.envelope.hvac.massFlowKgS-b.envelope.hvac.massFlowKgS)/Math.max(1e-5,b.envelope.hvac.massFlowKgS),
      Math.abs(a.envelope.hvac.sensibleW-b.envelope.hvac.sensibleW)/Math.max(0.05,Math.abs(b.envelope.hvac.sensibleW))) : 0;
    if (!Number.isFinite(hvacFraction+terminalFraction)) throw Error("Incomplete terminal comparison.");
    return {stepId:b.stepId,
      ...(b.envelope.solar && {solarFraction:solar.fraction}),
      ...(b.air.turbulence && {turbulenceFraction}),...(b.envelope.humidity && {humidityFraction}),
      ...(b.air.openings && {openingFraction}),...(ventilation && {terminalFraction}),...(b.envelope.hvac && {hvacFraction}), faceDeltaJ, heatFraction:delta/Math.max(0.05*b.durationS,total),
      temperatureK:Math.max(solar.temperatureK,outdoor.temperatureK,loops.temperatureK,...(b.envelope.hvac ? [Math.abs(a.envelope.hvac.temperatureK-b.envelope.hvac.temperatureK),
        Math.abs(a.envelope.hvac.returnK-b.envelope.hvac.returnK)] : []),Math.abs(b.air.meanK-a.air.meanK),Math.abs(b.envelope.airK-a.envelope.airK),
        ...names.map(p => Math.abs(b.envelope.faces[p].temperatureK-a.envelope.faces[p].temperatureK)))};
  });
  if (!differences.length || differences.length !== second.steps.length ||
      differences.some(d => !Number.isFinite(d.heatFraction+d.temperatureK))) throw Error("Incomplete sensitivity study.");
  return differences;
}

// A later grid can discover a higher peak. Repeat only invalidated runs
// and compare exactly N, N and 2N steps in each EnergyPlus interval.
export async function roomRefinements(input,signal,solve) {
  const {substeps,adaptiveTimeStep} = input.spec;
  const schedule = adaptiveTimeStep ? airSchedule(input.spec,undefined,false,input.timeControl?.initialBaseSteps) : undefined;
  const runs = Array(3).fill(null);
  let parent;
  for (;;) {
    signal.throwIfAborted();
    const stage = runs.findIndex(r=>!r);
    if (stage<0) return {runs};
    const layers = stage===0 ? 4 : 6;
    const n = stage===2 ? substeps*2 : substeps;
    const captureFrames = stage===2 ? input.spec.playbackFrames : undefined;
    // Supply only a starting guess from the preceding grid of this job.
    // Never carry forward a field, a load or any convergence history.
    const seed = input.domain && input.spec.withModelHVAC && stage>0 ? runs[stage-1].steps : undefined;
    const run = await solve({...input,captureFrames,spec:{...input.spec,layers,substeps:n}},signal,schedule,stage,seed);
    if (run.mode!=="two-way") return {failed:{...run,qualified:false,layers,substeps:run.timeStep?.steps ?? n}};
    parent ??= JSON.stringify(run.parent);
    if (parent!==JSON.stringify(run.parent)) throw Error("Parent changed during refinement.");
    if (schedule) {
      if (!schedule.matches(run,stage)) throw Error("Air steps differ from the reviewed schedule.");
      runs.forEach((previous,i)=>{
        if (previous && !schedule.matches(previous,i)) runs[i] = null;
      });
    }
    runs[stage] = run;
  }
}

async function verifyWindow(input,signal) {
  const reference = await cavityBenchmark(signal);
  const jetReference = (input.jets || input.turbulence) && await roundJetBenchmark(signal);
  const {substeps} = input.spec;
  const {runs,failed} = await roomRefinements(input,signal,solveWindow);
  if (failed) return {...failed,reference};
  const refined = runs[2];
  const peakCo = Math.max(...runs.flatMap(r=>r.steps.map(s=>s.air.maxCo)));
  const diagnostics = {reference,peakCo,...roomDiagnostics(runs),
    ...(input.spec.adaptiveTimeStep && {timeSteps:runs.map(run=>run.steps.map(step=>step.timeStep))})};
  if (jetReference) diagnostics.jetReference = jetReference;
  if (input.jets) {
    diagnostics.jets = input.liveHVAC ? liveJetChecks(runs) : runs.map(r => r.steps.at(-1)?.air.jetValidation);
    if (diagnostics.jets.some(report => !report?.passed)) {
      return {mode:"one-way",qualified:false,parent:refined.parent,diagnostics,reason:"Diffuser axial decay did not match the observations."};
    }
  }
  if (!roomConverged(diagnostics)) {
    return {mode:"one-way",qualified:false,parent:refined.parent,diagnostics,failureCode:"refinement",
      reason:"Room sensitivity or mean air check failed."};
  }
  const ledger = faceLedger(runs,input.originM,input.dimensionsM,protocol,input.domainReview?.faces);
  const radiation = input.radiation && occupiedRadiation(refined,input);
  const {fields,...result} = refined;
  const playback = input.spec.playbackFrames && projectPlayback(input,fields,result.steps);
  return {...result,ledger,...(playback && {playback}),...(radiation && {radiation}),qualified:true,scope:input.protocol.scope,diagnostics,layers:6,
    ...(input.spec.adaptiveTimeStep ? {substepsByInterval:refined.steps.map(s=>s.timeStep.steps)} : {substeps:substeps*2})};
}

export function roomDiagnostics(runs) {
  const [coarse,fine,refined] = runs;
  const mesh = sensitivity(coarse,fine), time = sensitivity(fine,refined);
  const airDifferenceK = Math.max(...runs.flatMap(r => r.steps.map(s => Math.abs(s.air.meanK-s.envelope.airK))));
  return {mesh,time,airDifferenceK};
}

// Return the first failed comparison without exposing the case, patch IDs
// or solver logs. The host takes the limit from the approved protocol.
export function refinementIssue({mesh,time,airDifferenceK}) {
  const exceeds = (n,limit)=>!(Number.isFinite(n) && n>=0 && n<=limit);
  if (exceeds(airDifferenceK,protocol.airDifferenceK)) return {metric:"airDifferenceK",value:airDifferenceK};
  for (const [axis,rows,limit] of [["mesh",mesh,protocol.meshFraction],["time",time,protocol.timeFraction]]) {
    if (!rows.length || rows.length>48 || rows.length!==mesh.length) throw Error("Incomplete refinement.");
    for (const [index,row] of rows.entries()) {
      for (const metric of ["heatFraction","openingFraction","terminalFraction","hvacFraction",
        "turbulenceFraction","humidityFraction","solarFraction","temperatureK"]) {
        const value = row[metric];
        if (value===undefined && metric!=="temperatureK" && metric!=="heatFraction") continue;
        if (exceeds(value,metric==="temperatureK" ? protocol.refinementK : limit)) {
          return {axis,interval:index+1,metric,value};
        }
      }
    }
  }
}

export function roomConverged(diagnostics) {
  return !refinementIssue(diagnostics);
}

async function run(receipt,signal) {
  const {epJSON:model,epw,spec,dimensionsM,originM,occupied,terminals,liveHVAC,jets,radiation,openings} = receipt;
  return withWeather(epw,weather =>
    verifyWindow({turbulence:receipt.turbulence,timeControl:receipt.timeControl,domain:receipt.domain,domainReview:receipt.domainReview,modelId:receipt.modelId,revision:receipt.revision,model,weather,spec,dimensionsM,originM,occupied,terminals,liveHVAC,jets,radiation,openings,protocol:receipt.protocol},signal));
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
export function reviewedExchange(plan,{current,review,extended=false},signal = new AbortController().signal) {
  const requestCopy = roomRequest.parse(plan);
  return reviewedJob(() => roomSnapshot(requestCopy,current,extended),review,run,signal,
    studyMinutes(requestCopy.spec.intervals,extended && requestCopy.spec.withModelHVAC));
}

// Revalidate the whole trusted receipt on approval, release and each read.
export function reviewedJob(snapshot,review,run,signal,minutes=30) {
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
    let timeout;
    try {
      signal.throwIfAborted();
      const approval = await review(structuredClone(receipt),authorized);
      if (read().status !== "review") return;
      if (approval !== fingerprint) {
        state = {status:"declined"};
        return;
      }
      state = {status:"running",fingerprint};
      timeout = AbortSignal.timeout(minutes*60_000);
      const deadline = AbortSignal.any([authorized,timeout]);
      const result = await run(receipt,deadline);
      deadline.throwIfAborted();
      if (read().status === "running") state = {status:"complete",fingerprint,result};
    } catch {
      if (read().status !== "stale") state = {status:signal.aborted ? "cancelled" : "failed",
        ...(timeout?.aborted && !signal.aborted && {failureCode:"study-timeout"}),
        reason:"Check approval, reference cavity, engine versions, case and runtime budget. No coupled result."};
    }
  })();
  // Cache completion only. A later access must not replay a result after revocation.
  return {read,get done() { return settled.then(read); }};
}
