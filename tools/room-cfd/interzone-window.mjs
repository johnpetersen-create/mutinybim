// SPDX-License-Identifier: Apache-2.0
// Internal numerical worker. Only the trusted group host may construct inputs.
import { SPECIFIC_HEAT_J_KG_K } from "./reference-air.mjs";
import { roomBoxesSeparated } from "../../packages/bim-pack-thermal/src/airflow/room-exchange-grid.ts";
import { isDeepStrictEqual } from "node:util";
import { checkAir, checkPrefix, replay } from "./coupled-window.mjs";
import { patches, thermalRoom } from "./thermal-foam.mjs";
import { examineExchange } from "./surface-exchange.mjs";

const byPatch = fn => Object.fromEntries(patches.map((p,i) => [p,fn(p,i)]));
const surfaceId = (zone,patch) => zone+"/"+patch;
const before = (index,size) => (index+size-1)%size;

function clock(room) {
  const {spec,epJSON,epw} = room;
  return [spec.start,spec.intervals,spec.substeps,room.weather,epw,epJSON.Timestep,epJSON.SimulationControl,
    epJSON["Site:Location"],epJSON["SizingPeriod:DesignDay"],epJSON.RunPeriod];
}

export function checkInterzone(rooms) {
  if (!Array.isArray(rooms) || rooms.length<2 || rooms.length>4) throw Error("Supply two to four rooms.");
  const first = rooms[0];
  const ids = rooms.map(room => room.spec.spaceId);
  if (new Set(ids).size!==ids.length) throw Error("Use distinct rooms.");
  for (const [i,room] of rooms.entries()) {
    if (room.modelId!==first.modelId || room.revision!==first.revision ||
        !isDeepStrictEqual(clock(first),clock(room))) throw Error("Match model, revision, weather and interval clocks.");
    if (rooms.slice(0,i).some(other=>!roomBoxesSeparated(room,other))) throw Error("Separate the rooms without shared partitions.");
    if (room.domain) throw Error("Study irregular or obstructed spaces individually.");
    if (room.openings || room.spec.withOpenings) throw Error("Request pressure-driven openings in a single-room study.");
    if (room.radiation || room.spec.withRadiation) throw Error("Request radiant exposure in a single-room study.");
    if (room.spec.adaptiveTimeStep) throw Error("Request adaptive air steps in a single-room study.");
    if (room.spec.playbackFrames) throw Error("Request field playback on a single room.");
    if (!room.spec.withTerminals || room.jets || room.liveHVAC || room.terminals?.length!==2 ||
        !room.terminals.some(p=>p.kind==="return") || !room.terminals.some(p=>p.kind==="supply") ||
        room.terminals.some(p=>p.flowM3s!==first.terminals[0].flowM3s)) {
      throw Error("Use one supply and one return in each room with the same prescribed flow throughout.");
    }
  }
}

// Heat is positive INTO the receiving room. The return is upstream of the
// supply. Correct the inlet by its measured excess, including patch diffusion.
export function transferLinks(rooms,air,durationS) {
  return rooms.map(({spec,terminals},i) => {
    const j = (i+1)%rooms.length;
    const outlet = air[i].ventilation.records.find(p => p.kind==="return");
    const inlet = air[j].ventilation.records.find(p => p.kind==="supply");
    const massResidualKg = inlet.massKg+outlet.massKg;
    const residualJ = inlet.heatJ+outlet.heatJ;
    const correctionK = residualJ/(-inlet.massKg*SPECIFIC_HEAT_J_KG_K);
    const nextK = inlet.temperatureK-correctionK;
    if (!(inlet.massKg<0 && outlet.massKg>0 && Math.abs(massResidualKg)<=durationS*1e-8 &&
        outlet.id===terminals.find(t=>t.kind==="return").id &&
        inlet.id===rooms[j].terminals.find(t=>t.kind==="supply").id &&
        Number.isFinite(residualJ) && nextK>=260 && nextK<=340)) {
      throw Error("Interzone terminal identity, mass flow or temperature mismatch.");
    }
    return {from:spec.spaceId,to:rooms[j].spec.spaceId,returnId:outlet.id,supplyId:inlet.id,
      massKg:outlet.massKg,massResidualKg,returnK:outlet.temperatureK,supplyK:inlet.temperatureK,
      sentJ:-outlet.heatJ,receivedJ:inlet.heatJ,residualJ,correctionK,nextK};
  });
}

async function interval(rooms,k,signal) {
  const predictors = [];
  for (const room of rooms) {
    const {parent,spec,epJSON,weather,loads,terminalsW,accepted} = room;
    predictors.push(k ? checkPrefix(parent,await replay(epJSON,spec.start,[...loads,null],
      weather,signal,[...terminalsW,null]),accepted) : parent.steps[0]);
  }
  const {environment,index,durationS} = predictors[0];
  const stepId = environment+"/"+index;
  const surfaces = predictors.flatMap((step,i) => {
    if (step.environment!==environment || step.index!==index || step.durationS!==durationS) {
      throw Error("Interzone clocks differ.");
    }
    return patches.map(p => {
      const {areaM2,temperatureK} = step.faces[p];
      if (Math.abs(areaM2-rooms[i].foam.areas[p])>1e-6*areaM2) throw Error("CFD area mismatch.");
      return {id:surfaceId(i,p),areaM2,temperatureK};
    });
  });
  const air = [], envelopes = [], rates = [];
  let transferK = rooms.map((_,i) => {
    const upstream = rooms[before(i,rooms.length)];
    return upstream.steps.at(-1)?.air.ventilation.records.find(p=>p.kind==="return").temperatureK ??
      upstream.parent.steps[0].initialK;
  });
  let links, previousW, terminalW;
  const linkHistory = [];
  const outcome = await examineExchange({
    stepId,surfaces,iterations:12,relaxation:0.8,toleranceK:0.005,toleranceW:0.05,
    maxResidualW:1e-5,timeoutMs:300000,
  },{
    async trialAir({surfaces:boundary},deadline) {
      for (const [i,room] of rooms.entries()) {
        deadline.throwIfAborted();
        signal.throwIfAborted();
        const temperatureK = byPatch((_,j) => boundary[i*patches.length+j].temperatureK);
        const internalW = predictors[i].internalW;
        room.pending = room.foam.trial({temperatureK,internalW,durationS,
          steps:room.spec.substeps,transferK:transferK[i]});
        try { air[i] = await room.pending; }
        catch { throw Error("OpenFOAM failed a room transfer trial. Check port readings and restart."); }
        checkAir(air[i],internalW,durationS,k);
      }
      links = transferLinks(rooms,air,durationS);
      linkHistory.push(links.map(({residualJ,correctionK})=>({residualJ,correctionK})));
      transferK = rooms.map((_,i) => links[before(i,rooms.length)].nextK);
      previousW = terminalW;
      terminalW = air.map(a => a.ventilation.netJ/durationS);
      return {stepId,advanced:false,surfaces:air.flatMap((a,i) => patches.map(p => {
        const areaM2 = rooms[i].foam.areas[p];
        return {id:surfaceId(i,p),faces:[{areaM2,toAirWm2:a.energyJ[p]/(durationS*areaM2)}]};
      }))};
    },
    async trialEnvelope({replaceConvection},deadline) {
      const active = AbortSignal.any([signal,deadline]);
      for (const [i,room] of rooms.entries()) {
        active.throwIfAborted();
        rates[i] = byPatch((_,j) => -replaceConvection[i*patches.length+j].toSolidW);
        const run = await replay(room.epJSON,room.spec.start,[...room.loads,rates[i]],room.weather,
          active,[...room.terminalsW,terminalW[i]]);
        const step = checkPrefix(room.parent,run,room.accepted);
        if (!(Math.abs(step.terminalW-terminalW[i])<=1e-6 &&
            Math.abs(step.internalW-predictors[i].internalW)<=1e-5)) {
          throw Error("Unconfirmed zone transfer or variable sensible load.");
        }
        envelopes[i] = step;
      }
      return {stepId,advanced:false,surfaces:envelopes.flatMap((step,i) => patches.map(p => {
        const f = step.faces[p];
        return {id:surfaceId(i,p),temperatureK:f.temperatureK,appliedToSolidW:f.toSolidW,
          replaced:f.coefficient===0 && f.nativeToAirW===0 && Math.abs(f.toAirW-rates[i][p])<=1e-6};
      }))};
    },
    converged:() => links.every((link,i) => Math.abs(link.residualJ)<=1e-5*durationS &&
      Math.abs(link.correctionK)<=0.005 && Math.abs(previousW[i]-terminalW[i])<=0.05),
  });
  signal.throwIfAborted();
  if (outcome.mode!=="interface-test") return outcome;
  // No await or partial publication between accepts. A failed worker is
  // discarded with its entire group, including any earlier accepted steps.
  for (const [i,room] of rooms.entries()) {
    room.foam.accept(air[i]);
    room.loads.push(rates[i]);
    room.terminalsW.push(terminalW[i]);
    room.accepted.push(envelopes[i]);
    room.steps.push({stepId,durationS,air:air[i],envelope:envelopes[i],
      appliedGainsJ:predictors[i].internalW*durationS,history:outcome.history});
  }
  return {stepId,durationS,links,linkHistory,history:outcome.history};
}

export async function solveInterzone(inputs,signal = AbortSignal.timeout(1800000)) {
  checkInterzone(inputs);
  const rooms = [];
  const cancel = new AbortController();
  const active = AbortSignal.any([signal,cancel.signal]);
  for (const input of inputs) {
    signal.throwIfAborted();
    const {spec,epJSON,dimensionsM,weather} = input;
    const native = Array(spec.intervals).fill(null);
    const parent = await replay(epJSON,spec.start,native,weather,signal,native);
    if (dimensionsM.some((v,i)=>Math.abs(parent.dimensionsM[i]-v)>1e-6)) {
      throw Error("An interzone thermal export differs from the approved room.");
    }
    rooms.push({...input,parent,loads:[],terminalsW:[],accepted:[],steps:[]});
  }
  const parent = rooms.map(r => r.parent);
  const failed = reason => ({mode:"one-way",qualified:false,parent,reason});
  try {
    for (const room of rooms) {
      const {spec,terminals,originM,dimensionsM,occupied} = room;
      room.foam = await thermalRoom({dimensionsM,originM,occupied,terminals,
        initialK:room.parent.steps[0].initialK,maxCellM:spec.maxCellM,layers:spec.layers},active);
    }
    const intervals = [];
    for (let k=0;k<rooms[0].spec.intervals;k++) {
      const step = await interval(rooms,k,active);
      if (step.mode==="one-way") return failed(step.reason);
      intervals.push(step);
    }
    return {mode:"two-way",qualified:false,parent,intervals,
      rooms:rooms.map(r => ({mode:"two-way",spaceId:r.spec.spaceId,counts:r.foam.counts,steps:r.steps}))};
  } catch {
    signal.throwIfAborted();
    return failed("Check interzone clocks, meshes and accepted histories.");
  } finally {
    cancel.abort();
    await Promise.allSettled(rooms.map(r => r.pending));
    await Promise.all(rooms.map(r => r.foam?.dispose()));
  }
}
