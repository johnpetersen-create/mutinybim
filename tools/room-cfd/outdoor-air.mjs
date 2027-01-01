// SPDX-License-Identifier: Apache-2.0
// Outdoor air is a constituent of the supply. The same balanced stream
// passes the diffuser and return. Relief is inferred at the air handler.
import { z } from "zod";

const name = z.string().min(1).max(100).refine(s => s.trim()===s && !/\p{C}/u.test(s));
const flow = z.number().finite().nonnegative();
const signed = z.number().finite().min(-1e6).max(1e6);
export const outdoorReport = z.strictObject({
  massFlowKgS:flow, reliefKgS:flow, recirculatedKgS:flow, fraction:z.number().min(0).max(1),
  temperatureK:z.number().min(180).max(350), conditioningW:signed, coilW:signed,
});

export function outdoorBalance({outdoorAir:air,outdoorNode,massFlowKgS,sensibleW}) {
  if (!air) return outdoorNode === undefined;
  return outdoorNode !== undefined && air.massFlowKgS<=massFlowKgS &&
    Math.abs(air.reliefKgS-air.massFlowKgS)<=1e-8 &&
    Math.abs(air.massFlowKgS+air.recirculatedKgS-massFlowKgS)<=1e-8 &&
    Math.abs(air.fraction-(massFlowKgS ? air.massFlowKgS/massFlowKgS : 0))<=1e-8 &&
    (air.massFlowKgS>0 || air.conditioningW===0) &&
    Math.abs(air.coilW-sensibleW-air.conditioningW)<=Math.max(0.1,0.005*Math.max(Math.abs(air.coilW),Math.abs(air.conditioningW)));
}

export function outdoorSettled(last,next) {
  if (!last || !next) return last===next;
  return (last.massFlowKgS===0)===(next.massFlowKgS===0) &&
    Math.abs(last.massFlowKgS-next.massFlowKgS)<=1e-5 &&
    Math.abs(last.temperatureK-next.temperatureK)<=0.005 &&
    Math.abs(last.conditioningW-next.conditioningW)<=0.05 &&
    Math.abs(last.coilW-next.coilW)<=0.05;
}

export function outdoorSensitivity(a,b) {
  if (!a && !b) return {fraction:0,temperatureK:0};
  if (!a || !b) throw Error("Outdoor air configuration changed.");
  return {
    fraction:Math.max(
      Math.abs(a.massFlowKgS-b.massFlowKgS)/Math.max(1e-5,b.massFlowKgS),
      Math.abs(a.conditioningW-b.conditioningW)/Math.max(0.05,Math.abs(b.conditioningW)),
      Math.abs(a.coilW-b.coilW)/Math.max(0.05,Math.abs(b.coilW))),
    temperatureK:Math.abs(a.temperatureK-b.temperatureK),
  };
}

// Only a single scheduled intake on the selected ideal system. The worker
// validates the entire isolated export before starting EnergyPlus.
const unique = schema => z.record(name,schema).refine(g => Object.keys(g).length===1)
  .transform(g => Object.entries(g)[0]);
const ideal = z.looseObject({
  zone_supply_air_node_name:name, outdoor_air_inlet_node_name:name, design_specification_outdoor_air_object_name:name,
  demand_controlled_ventilation_type:z.literal("None").optional(),
  outdoor_air_economizer_type:z.literal("NoEconomizer").optional(),
  heat_recovery_type:z.literal("None").optional(),
});
const design = z.strictObject({
  outdoor_air_method:z.enum(["Flow/Zone","Sum","Flow/Area","AirChanges/Hour","Flow/Person"]),
  outdoor_air_flow_per_zone:flow.optional(), outdoor_air_flow_per_person:flow.optional(),
  outdoor_air_flow_per_zone_floor_area:flow.optional(), outdoor_air_flow_air_changes_per_hour:flow.optional(),
  outdoor_air_schedule_name:name.optional(),
}).refine(r => {
  // EnergyPlus supplies a default per-person term if omitted. Require
  // explicit rates so there is no hidden design intake at approval time.
  const rates = {"Flow/Zone":r.outdoor_air_flow_per_zone,"Flow/Area":r.outdoor_air_flow_per_zone_floor_area,
    "AirChanges/Hour":r.outdoor_air_flow_air_changes_per_hour,"Flow/Person":r.outdoor_air_flow_per_person};
  if (r.outdoor_air_method==="Sum") {
    return rates["Flow/Person"]!==undefined && Object.values(rates).some(v => v>0);
  }
  return rates[r.outdoor_air_method]>0;
},"Check the explicit outdoor air design rates.");
const input = z.looseObject({
  "ZoneHVAC:IdealLoadsAirSystem":unique(ideal),
  "OutdoorAir:Node":unique(z.strictObject({height_above_ground:z.number().finite().optional()})),
  "DesignSpecification:OutdoorAir":unique(design),
  "Schedule:Compact":z.record(z.string(),z.unknown()).optional(),
  "Schedule:Constant":z.record(z.string(),z.unknown()).optional(),
});

export function reviewOutdoorAir(spec,liveHVAC,model) {
  if (spec.withAirLoops || liveHVAC?.airLoops) {
    if (!spec.withAirLoops || !spec.withModelHVAC || !spec.withOutdoorAir || !liveHVAC?.airLoops) {
      throw Error("Match the detailed air loop mode and outdoor air to the BIM plan.");
    }
    return {method:"Meter each intake and relief. Allocate the mixed outdoor air by the live branch fraction."};
  }
  const selected = liveHVAC?.outdoorNode;
  if ((spec.withOutdoorAir ?? false) !== (selected!==undefined)) throw Error("Outdoor air mode differs from the plan.");
  if (selected===undefined) {
    if (model?.["OutdoorAir:Node"] || model?.["DesignSpecification:OutdoorAir"]) {
      throw Error("Request outdoor air before submitting an intake.");
    }
    return;
  }
  if (spec.withTerminals!==true) throw Error("Outdoor air needs the selected supply and return.");
  const source = input.parse(model);
  const [system,hvac] = source["ZoneHVAC:IdealLoadsAirSystem"];
  const [intake,location] = source["OutdoorAir:Node"];
  const [designName,rates] = source["DesignSpecification:OutdoorAir"];
  const schedule = rates.outdoor_air_schedule_name;
  const schedules = ["Schedule:Constant","Schedule:Compact"]
    .filter(kind => schedule && Object.hasOwn(source[kind] ?? {},schedule));
  if (hvac.zone_supply_air_node_name!==liveHVAC.supplyNode || intake!==selected ||
      hvac.outdoor_air_inlet_node_name!==selected || hvac.design_specification_outdoor_air_object_name!==designName ||
      (schedule && schedules.length!==1)) {
    throw Error("Check the intake, supply and scheduled outdoor air design.");
  }
  return {system,intake,location,designName,rates,
    ...(schedule && {schedule:source[schedules[0]][schedule]}),
    method:"EnergyPlus ideal loads with outdoor air, version 1. Outdoor and recirculated air share one conditioned supply. Infer equal relief from the return. Verify a separate relief path upstream. No independent room intake or exhaust."};
}
