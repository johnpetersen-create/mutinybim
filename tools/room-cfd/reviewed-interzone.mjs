// SPDX-License-Identifier: Apache-2.0
// Trusted host only. A single approval binds the complete directed route.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { asElementId, computeAnalysisInputFingerprint } from "@permitzip/bim-kernel";
import { cavityBenchmark } from "./cavity.mjs";
import { faceLedger } from "./face-ledger.mjs";
import { checkInterzone, solveInterzone } from "./interzone-window.mjs";
import { reviewedJob, roomConverged, roomDiagnostics, roomProtocol, roomRequest, roomSnapshot,
  withWeather } from "./reviewed-exchange.mjs";

const request = z.strictObject({status:z.literal("review"),plans:z.array(roomRequest).min(2).max(4)});
const protocol = {...roomProtocol,version:1,
  scope:"Dry recirculation loop between isolated rooms. No shared partition, pressure network or duct storage. Research only.",
  budget:"One cavity and three whole-loop runs. 12 trials and 300 seconds per group interval, 30 minutes total.",
  transfer:"Confirm every return feeds the next supply. Live transfer replaces nominal supply temperatures. "+
    "Require each link to close within 0.00001 W and 0.00000001 kg/s.",
};

function snapshot(plans,current) {
  const bindings = current();
  if (!Array.isArray(bindings) || bindings.length!==plans.length) throw Error("Resolve every room in plan order.");
  const rooms = plans.map((plan,i) => roomSnapshot(plan,() => bindings[i]));
  checkInterzone(rooms);
  const ids = rooms.map(room => asElementId(room.spec.spaceId));
  // Resolve all geometry against the same authorized revision, even if a
  // publisher supplied different model copies with the same revision number.
  const {model} = bindings[0];
  for (let i=1;i<rooms.length;i++) {
    if (bindings[i].model!==model &&
        roomSnapshot(plans[i],()=>({...bindings[i],model})).fingerprint!==rooms[i].fingerprint) {
      throw Error("Room snapshots disagree.");
    }
  }
  const route = rooms.map((room,i) => {
    const next = rooms[(i+1)%rooms.length];
    return {from:room.spec.spaceId,returnId:room.terminals.find(p=>p.kind==="return").id,
      to:next.spec.spaceId,supplyId:next.terminals.find(p=>p.kind==="supply").id,
      flowM3s:room.terminals[0].flowM3s};
  });
  const fingerprint = computeAnalysisInputFingerprint(model,ids,
    {protocol,route,rooms:rooms.map(room=>room.fingerprint)});
  return {rooms,route,protocol,fingerprint};
}

function linkDifference(a,b) {
  return Math.max(...a.intervals.flatMap((s,i) => s.links.map((link,j) => {
    const other = b.intervals[i].links[j];
    if (s.stepId!==b.intervals[i].stepId || link.from!==other.from || link.to!==other.to ||
        link.returnId!==other.returnId || link.supplyId!==other.supplyId ||
        Math.abs(link.massKg-other.massKg)>s.durationS*1e-8) throw Error("Interzone route or mass changed.");
    return Math.max(Math.abs(link.supplyK-other.supplyK),Math.abs(link.returnK-other.returnK));
  })));
}

async function verify(receipt,weather,signal) {
  const {rooms,route} = receipt;
  const reference = await cavityBenchmark(signal);
  const runs = [];
  const {substeps} = rooms[0].spec;
  for (const [layers,n] of [[4,substeps],[6,substeps],[6,substeps*2]]) {
    const run = await solveInterzone(rooms.map(room=>({...room,weather,
      spec:{...room.spec,layers,substeps:n}})),signal);
    if (run.mode!=="two-way") return {...run,reference,layers,substeps:n};
    if (runs.length && !isDeepStrictEqual(run.parent,runs[0].parent)) throw Error("Interzone parents changed.");
    runs.push(run);
  }
  const [coarse,fine,refined] = runs;
  const perRoom = rooms.map((_,i)=>runs.map(run=>run.rooms[i]));
  const diagnostics = {reference,rooms:perRoom.map(roomDiagnostics),
    linkMeshK:linkDifference(coarse,fine),linkTimeK:linkDifference(fine,refined)};
  if (!diagnostics.rooms.every(roomConverged) ||
      !(Math.max(diagnostics.linkMeshK,diagnostics.linkTimeK)<=protocol.refinementK)) {
    return {mode:"one-way",qualified:false,parent:refined.parent,diagnostics,
      reason:"Room or interzone transfer sensitivity failed."};
  }
  const ledgers = perRoom.map((runs,i)=>faceLedger(runs,rooms[i].originM,rooms[i].dimensionsM,protocol));
  const balance = refined.intervals.map(({links,stepId},i) => {
    const transferredJ = ledgers.reduce((sum,ledger)=>sum+ledger.intervals[i].terminalJ,0);
    const linkResidualJ = links.reduce((sum,p)=>sum+p.residualJ,0);
    if (!(Math.abs(transferredJ-linkResidualJ)<=1e-5)) throw Error("Interzone heat ledger mismatch.");
    return {stepId,transferredJ,linkResidualJ};
  });
  return {...refined,route,ledgers,balance,diagnostics,qualified:true,scope:protocol.scope,layers:6,substeps:substeps*2};
}

export function reviewedInterzone(plan,{current,review},signal = new AbortController().signal) {
  const {plans} = request.parse(plan);
  return reviewedJob(()=>snapshot(plans,current),review,
    (receipt,deadline)=>withWeather(receipt.rooms[0].epw,weather=>verify(receipt,weather,deadline)),signal);
}
