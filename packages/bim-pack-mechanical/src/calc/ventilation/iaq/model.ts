// SPDX-License-Identifier: Apache-2.0
import { asElementId, spacesOfZone, type BimElement } from "@permitzip/bim-kernel";
import { convert, to } from "@permitzip/bim-units";
import { pressurizationOf } from "../../../balance/pressurization";
import { registeredVentilationReader, VENTILATION_NOT_LOADED } from "../kernel-seam";
import { evaluateMultiZoneSystemFromModel, modelZonesOf } from "../multi-zone";
import { servedAirZonesOf } from "../system-zones";
import type { IaqDesign } from "./design";
import type { IaqIssue, IaqSystem } from "./evaluate";

type Elements = Readonly<Record<string, BimElement>>;

/** The system a design is about: its zones by hand, or read from the unit in the model. */
export function iaqSystemOf(elements: Elements | null, design: IaqDesign): { readonly system: IaqSystem; readonly issues: readonly IaqIssue[] } {
  if (design.zones) {
    return { system: { label: design.system ?? "System", zones: design.zones, outdoorAirCfm: design.outdoorAirCfm ?? null, codeOutdoorAirCfm: design.codeOutdoorAirCfm ?? null }, issues: [] };
  }
  const unitId = design.unitId ?? "";
  const issues: IaqIssue[] = [];
  const missing: string[] = [];
  const uncounted: string[] = [];
  const reader = registeredVentilationReader();
  const none = (label: string, outdoorAirCfm: number | null, reason: string): ReturnType<typeof iaqSystemOf> =>
    ({ system: { label, zones: [], outdoorAirCfm: design.outdoorAirCfm ?? outdoorAirCfm, codeOutdoorAirCfm: null, missing: [reason] }, issues });
  if (!elements) return none(design.system ?? unitId, null, "a model to read the unit from. Give zones by hand instead");
  if (!reader) return none(design.system ?? unitId, null, `the ventilation engine: ${VENTILATION_NOT_LOADED}`);
  // The equivalence test is against IMC 403.3 whatever standard governs the rest of the project.
  const rate = evaluateMultiZoneSystemFromModel(elements, asElementId(unitId), { standard: "imc" });
  issues.push(...rate.issues);
  if (rate.votCfm === null) return none(rate.systemLabel, rate.unitOutdoorAirCfm, `the 403.3 outdoor air of ${rate.systemLabel}, which can't be calculated from the model yet`);

  const drawn = modelZonesOf(rate.zones, servedAirZonesOf(elements, asElementId(unitId)));
  const served = new Set<string>(drawn.map((z) => z.zone.id));
  const exhaust = new Map<string, number>();
  for (const c of pressurizationOf(elements).contributors) {
    if (c.role !== "exhaust") continue;
    const only = c.zoneIds.find((id) => served.has(id));
    if (only === undefined) continue;
    if (c.zoneIds.length > 1) missing.push(`how much of ${c.label}'s exhaust comes from each of the zones it serves. Draw exhaust for each zone`);
    else if (c.value === null) missing.push(`the airflow of ${c.label}, which exhausts one of these zones`);
    else exhaust.set(only, (exhaust.get(only) ?? 0) + to(c.value, "cfm"));
  }

  const supply = rate.ezCases?.governing;
  const otherSupply = supply === "heating" ? "cooling" : "heating";
  const worseMixed: string[] = [];
  const zones = drawn.map(({ zone, supplyCfm, ez }) => {
    let people = 0;
    let areaFt2 = 0;
    for (const space of spacesOfZone(elements, zone.id)) {
      const read = reader.space(elements, space.id);
      // As the 403.3 rate counts them: a use with no rate per person, such as a restroom, needs no people count.
      const imc = read?.standards.imc;
      const noPeople = read?.occupants === null && imc !== undefined && imc.rp === null;
      if (!read || read.areaM2 === null || (read.occupants === null && !noPeople)) {
        missing.push(`the ${read?.areaM2 == null ? "area" : "people count"} of ${read?.label ?? space.id}`);
        continue;
      }
      if (noPeople) uncounted.push(read.label);
      const cases = imc?.ezCases;
      if (supply && cases && cases[otherSupply].ez < cases[supply].ez) worseMixed.push(`${read.label} (Ez ${cases[otherSupply].ez}, not ${cases[supply].ez})`);
      people += read.occupants ?? 0;
      areaFt2 += convert(read.areaM2, "m2", "ft2");
    }
    return { id: zone.id, name: zone.name, people, areaFt2, supplyCfm, exhaustCfm: exhaust.get(zone.id) ?? 0, ez };
  });
  if (uncounted.length > 0) issues.push({ severity: "info", message: `No people are counted in ${uncounted.join(", ")}: 403.3 has no rate per person for ${uncounted.length === 1 ? "its use" : "their uses"} and no count is stated. Give the space a people count if people stay there.`, cite: [] });
  if (worseMixed.length > 0) issues.push({ severity: "warning", message: `The balance uses the Ez of ${supply} supply, which sets the 403.3 outdoor air. With ${otherSupply} supply, air mixes less well in ${worseMixed.join(", ")}: test that case too, with the zones given by hand.`, cite: [] });
  if (design.outdoorAirCfm !== undefined && rate.unitOutdoorAirCfm !== null && Math.abs(design.outdoorAirCfm - rate.unitOutdoorAirCfm) > 0.5) {
    issues.push({ severity: "warning", message: `This calculation proposes ${Math.round(design.outdoorAirCfm).toLocaleString("en-US")} cfm of outdoor air, but ${rate.systemLabel} is scheduled for ${Math.round(rate.unitOutdoorAirCfm).toLocaleString("en-US")} cfm.`, cite: [] });
  }
  return { system: { label: rate.systemLabel, zones, outdoorAirCfm: design.outdoorAirCfm ?? rate.unitOutdoorAirCfm, codeOutdoorAirCfm: rate.votCfm, missing }, issues };
}
