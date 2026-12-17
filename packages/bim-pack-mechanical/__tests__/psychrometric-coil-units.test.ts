// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */

import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { renderPsychrometricCoilTable } from "../src/blocks/thermal-loads-table";

function designDay(): ModelState {
  const empty: ModelState = { modelId: "coil", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const result = withUpgradePolicy(() => true, () => executeCommand(empty, {
    type: "set_site_location",
    location: { latitudeDeg: 37.54, longitudeDeg: -77.436, elevationMm: 50000, timeZoneOffsetHours: -5, label: "Richmond" },
    designConditions: [
      { id: "summer", label: "Summer", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, month: 7, day: 21 },
      { id: "doas", label: "DOAS", season: "summer", basis: "peak_enthalpy", dryBulbC: 32.2, enthalpyKJPerKg: 92, month: 7, day: 21 },
    ],
  }));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function render(model: ModelState, unitSystem: "metric" | "imperial") {
  return renderPsychrometricCoilTable({ elements: model.elements, settings: { ...model.settings, unitSystem } });
}

it("uses the SI state datum, dry-air mass flow and SI loads while leaving imperial coil values intact", () => {
  const model = designDay();
  const ip = render(model, "imperial");
  const si = render(model, "metric");
  expect(renderPsychrometricCoilTable({ elements: model.elements })).toEqual(ip);
  expect(si.dependsOn).toEqual(ip.dependsOn);
  expect(si.unresolved).toEqual(ip.unresolved);
  expect(ip.text).toContain("DB (°F) | WB (°F) | DP (°F) | W (gr/lb) | h (Btu/lb)");
  expect(ip.text).toContain("75°F / 50% RH Design");
  expect(ip.text).toContain("MA→LA @ 2,000 CFM");
  expect(ip.text).toContain("tons (1.08→");
  expect(si.text).toContain("DB (°C) | WB (°C) | DP (°C) | W (g/kg) | h (kJ/kg)");
  expect(si.text).toContain("ASHRAE SI datum at 0 °C");
  // A direct conversion of the 0 °F datum would give ~110 kJ/kg instead of the authored 92.
  expect(si.text).toMatch(/^OA — Peak Enthalpy \(DOAS\) \| DOAS \| 32\.2 .* \| 92\.0$/m);
  expect(si.text).toContain("23.9°C / 50% RH Design");
  expect(si.text).toContain("MA→LA @ 944 L/s");
  expect(si.text).toContain("189 L/s OA");
  expect(si.text).toMatch(/Condensate [\d.]+ kg\/h/);
  expect(si.text).not.toMatch(/°F|gr\/lb|Btu|CFM|tons?|lb\/h/);
  const total = si.text.match(/^Coil Total Load \| ([\d.]+) \| kW \| ([\d.]+) kg\/s × ([\d.]+) kJ\/kg$/m);
  expect(total).not.toBeNull();
  const kw = Number(total?.[1]);
  expect(Math.abs(kw - Number(total?.[2]) * Number(total?.[3]))).toBeLessThan(0.025);
  const btuh = ip.text.match(/^Coil Total Load \| ([\d,]+) \| Btu\/h/m)?.[1];
  expect(kw).toBeCloseTo(Number(btuh?.replaceAll(",", "")) * 0.000293071, 1);
});

it.each([[10, "PASS"], [1, "FAIL"]] as const)("keeps the same capacity verdict for a %i-ton rating", (tons, verdict) => {
  const model = designDay();
  const levelId = asElementId("L1");
  const id = asElementId("unit");
  const unit: BimElement = {
    id, kind: "part", version: 1, authoredRev: {}, typeId: asElementId("rtu-type"), levelId,
    position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "RTU-1",
    values: { cooling_tons: tons, outdoor_cfm: 400, supply_cfm: 2000 },
  };
  const zone: BimElement = { id: asElementId("zone"), kind: "zone", version: 1, authoredRev: {}, name: "Zone", purpose: "thermal", spaceIds: [], servedBy: id };
  const rated = { ...model, elements: { ...model.elements, [id]: unit, [zone.id]: zone } };
  const ip = render(rated, "imperial").text;
  const si = render(rated, "metric").text;
  expect(ip).toContain(`${verdict}: RTU-1 (RTU-1) ${tons}.0 tons`);
  expect(si).toContain(`${verdict}: RTU-1 (RTU-1) ${tons === 10 ? "35.17" : "3.52"} kW`);
  expect(si).not.toMatch(/°F|gr\/lb|Btu|CFM|tons?|lb\/h/);
});
