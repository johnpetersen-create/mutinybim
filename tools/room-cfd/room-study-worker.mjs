// SPDX-License-Identifier: Apache-2.0
// Run only as the trusted host's isolated child. One immutable snapshot per
// invocation. The host, which alone has access to the live head, revokes the
// process on cancellation, model change or lost access.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { roomRequest } from "./room-request.mjs";
import { reviewedExchange, refinementIssue, roomSnapshot } from "./reviewed-exchange.mjs";
import { roomSummary, viewerFile } from "./room-review.mjs";
import { humiditySummary } from "./humidity.mjs";
import { solarSummary } from "./solar.mjs";
import { planFromModel } from "./room-study-plan.mjs";

// Use the same maximum as roomConverged across all approved intervals.
// Keep the raw solver diagnostics private.
function peakFraction(rows,spec) {
  if (rows.length!==spec.intervals) throw Error("Incomplete refinement.");
  return Math.max(...rows.map(row=>{
    const values = [row.heatFraction,row.terminalFraction,row.hvacFraction];
    if (spec.withOpenings) values.push(row.openingFraction);
    if (spec.withHumidity) values.push(row.humidityFraction);
    if (spec.withSolar) values.push(row.solarFraction);
    if (spec.withTurbulence) values.push(row.turbulenceFraction);
    if (!values.every(v=>Number.isFinite(v) && v>=0)) throw Error("Invalid refinement.");
    return Math.max(...values);
  }));
}

async function work({model,intent,approval,openings}) {
  installFirstPartyAddOns();
  const plan = roomRequest.parse(await planFromModel(model,intent));
  if (plan.modelId!==model.modelId || plan.revision!==model.revision || !plan.spec.withModelHVAC ||
      plan.spec.spaceId!==intent.spaceId || !plan.spec.playbackFrames) throw Error("Check plan.");
  if (plan.spec.withOpenings && openings===undefined) return {needsOpenings:true};
  const extended = process.env.MUTINYBIM_ROOM_LONG_RUN==="1";
  const current = () => ({model,...(openings!==undefined && {openings})});
  if (approval===undefined) return {summary:roomSummary(roomSnapshot(plan,current,extended))};
  const job = reviewedExchange(plan,{current,extended,review:()=>approval});
  const record = await job.done;
  if (record.status==="declined" || record.status==="stale") return {stale:true};
  if (record.status!=="complete" || record.result?.qualified!==true) {
    // Solver messages and even unsuccessful partial results can contain
    // private case data. Send only the reviewed count or a known category.
    const limit = record.result?.timeStep?.stepLimit;
    const failureCode = record.failureCode ?? record.result?.failureCode;
    if (limit) return {failed:true,stepLimit:{minimum:limit.minimum,ceiling:limit.ceiling}};
    if (failureCode==="refinement" && record.result?.diagnostics) {
      return {failed:true,failureCode,issue:refinementIssue(record.result.diagnostics)};
    }
    if (["study-timeout","interval-timeout","trial-limit","refinement","hvac-heat","air-loop-balance"].includes(failureCode)) {
      return {failed:true,failureCode};
    }
    return {failed:true};
  }
  if (record.fingerprint!==approval || roomSnapshot(plan,current,extended).fingerprint!==approval) return {stale:true};
  const {peakCo,airDifferenceK,mesh,time} = record.result.diagnostics;
  const checks = {peakCo,airDifferenceK,meshFraction:peakFraction(mesh,plan.spec),timeFraction:peakFraction(time,plan.spec)};
  const {steps} = record.result;
  if (steps.length!==plan.spec.intervals) throw Error("Incomplete study.");
  if (plan.spec.withHumidity) checks.humidity = humiditySummary(steps);
  if (plan.spec.withSolar) checks.solar = solarSummary(steps);
  if (plan.spec.withTurbulence) {
    const walls = steps.map(s=>s.air.turbulence.wallYPlus);
    checks.wallYPlus = {min:Math.min(...walls.map(w=>w.min)),max:Math.max(...walls.map(w=>w.max))};
  }
  return {field:viewerFile(record,model),checks};
}

if (!process.send) throw Error("The room worker requires the trusted editor host.");
// Do not leave native children running if the host is stopped during a solve.
// The Linux host starts this worker as the leader of a private process group.
process.on("disconnect",()=>process.kill(-process.pid,"SIGKILL"));
process.once("message", message=>{
  const reply = result=>process.send(result,()=>process.exit(0));
  work(message).then(reply,()=>reply({failed:true}));
});
