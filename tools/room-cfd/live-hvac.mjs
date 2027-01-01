// SPDX-License-Identifier: Apache-2.0
import { liveJetSpec, jetSpec } from "./jet-profile.mjs";
import { outdoorBalance, outdoorReport, outdoorSettled } from "./outdoor-air.mjs";
import { z } from "zod";

const node = z.string().min(1).max(100).refine(v => v === v.trim() && !/\p{C}/u.test(v));
const nodes = {supplyNode:node,returnNode:node,outdoorNode:node.optional()};
const distinct = v => {
  const names = [v.supplyNode,v.returnNode,...(v.outdoorNode ? [v.outdoorNode] : [])];
  return new Set(names.map(s => s.toUpperCase())).size===names.length;
};
export const liveHVACSchema = z.strictObject(nodes).refine(distinct,"Select distinct system nodes.");
const kelvin = z.number().finite().min(260).max(340);
export const hvacReport = z.looseObject({
  ...nodes, outdoorAir:outdoorReport.optional(), massFlowKgS:z.number().finite().nonnegative(), temperatureK:kelvin, returnK:kelvin,
  sensibleW:z.number().finite().min(-1e6).max(1e6), systemSteps:z.int().min(1).max(60),
}).refine(distinct).refine(outdoorBalance).refine(v => v.massFlowKgS > 0 || v.sensibleW === 0);

// Check the native parent and every replay, including the predictor. Only the
// pair actually applied to CFD and measured in that trial can establish agreement.
export function checkHVAC(liveHVAC, measured, applied) {
  const selected = liveHVACSchema.parse(liveHVAC);
  function checked(input) {
    const report = hvacReport.parse(input);
    if (report.supplyNode !== selected.supplyNode || report.returnNode !== selected.returnNode ||
        report.outdoorNode !== selected.outdoorNode) {
      throw Error("EnergyPlus HVAC nodes differ from the reviewed case.");
    }
    return report;
  }
  const next = checked(measured);
  if (arguments.length === 2) return true;
  const last = checked(applied);
  return outdoorSettled(last.outdoorAir,next.outdoorAir) &&
    (last.massFlowKgS === 0) === (next.massFlowKgS === 0) &&
    Math.abs(last.massFlowKgS-next.massFlowKgS) <= 1e-5 &&
    Math.abs(last.temperatureK-next.temperatureK) <= 0.005 &&
    Math.abs(last.returnK-next.returnK) <= 0.005 &&
    Math.abs(last.sensibleW-next.sensibleW) <= 0.05;
}

export function checkLiveCase(liveHVAC, terminals, jets) {
  if (liveHVAC === undefined) {
    if (jets !== undefined) jetSpec.parse(jets);
    return;
  }
  if (jets !== undefined && !liveJetSpec.safeParse(jets).success) {
    throw Error("A live flow cannot reuse fixed-flow jet observations. Supply an ordered measurement table.");
  }
  liveHVACSchema.parse(liveHVAC);
  if (terminals?.length !== 2 || !terminals.some(p => p.kind==="supply") ||
      !terminals.some(p => p.kind==="return")) {
    throw Error("Select exactly one supply and one return for live HVAC.");
  }
}

// The CFD air uses dry, constant heat capacity and the outlet temperature
// measured on the mesh. EnergyPlus uses its zone return and air properties.
export function hvacBalance(applied, measured, ventilation, durationS) {
  const nodes = {supplyNode:measured.supplyNode,returnNode:measured.returnNode,outdoorNode:measured.outdoorNode};
  if (!checkHVAC(nodes,measured,applied)) throw Error("Unconfirmed live HVAC operating point.");
  const nativeJ = measured.sensibleW*durationS;
  const differenceJ = ventilation.netJ-nativeJ;
  const limitJ = Math.max(0.1*durationS,0.05*Math.abs(nativeJ));
  if (!(Math.abs(differenceJ)<=limitJ)) throw Error("CFD terminal heat differs from native HVAC delivery.");
  const air = measured.outdoorAir;
  return {nativeJ,differenceJ,limitJ,...(air && {outdoorAir:{
    intakeKg:durationS*air.massFlowKgS, reliefKg:durationS*air.reliefKgS,
    recirculatedKg:durationS*air.recirculatedKgS, conditioningJ:durationS*air.conditioningW,
    coilJ:durationS*air.coilW,
  }})};
}
