/** @jest-environment node */
import { executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import { renderBuildingEnvelopeTable, renderLoadAssumptionsTable } from "@permitzip/bim-pack-mechanical";
import { SPACE_THERMAL_PARAM, extractThermalEnvelopeAndAssumptions } from "@permitzip/bim-pack-thermal";
import { createShowcaseDemoModel } from "../src/seed";

const whole = { kind: "model" } as const;
const model = createShowcaseDemoModel("thermal-precision", { unitSystem: "metric" });

it("prints the source SI assembly values alongside the converted 90.1 limit", () => {
  const report = extractThermalEnvelopeAndAssumptions(model);
  const precise = extractThermalEnvelopeAndAssumptions(model, { sourcePrecision: true });
  expect(precise.compiled.digest).toBe(report.compiled.digest);
  expect(precise.assemblies.map((r) => r.compliance)).toEqual(report.assemblies.map((r) => r.compliance));
  const wall = report.assemblies.find((row) => row.assemblyName.includes("Smooth White Stucco"));
  expect(wall).toMatchObject({ uValueSi: 0.22, rValueSi: 4.55, compliance: "PASS", ashrae901Limit: "U<=0.064" });
  const table = renderBuildingEnvelopeTable(model, whole).text;
  expect(table).toMatch(/Smooth White Stucco.*\| 0\.220 \| RSI-4\.55 \|.*PASS \(U<=0\.363\)/);
  expect(table).toMatch(/Warm Natural Cedar.*\| 0\.230 \| RSI-4\.35 \|/);
});

it("rounds authored lighting and equipment densities once, at the printed SI precision", () => {
  const edited = withUpgradePolicy(() => true, () => executeCommand(model, {
    type: "set_element_values",
    elementIds: ["sp-101"],
    values: { [SPACE_THERMAL_PARAM.lightingWPerM2]: 4.04, [SPACE_THERMAL_PARAM.plugLoadWPerM2]: 4.46 },
  }));
  if (!edited.ok) throw new Error(edited.error.message);
  const row = renderLoadAssumptionsTable(edited.model, whole).text.split("\n").find((line) => line.startsWith("101 "));
  // Converting the two-place imperial schedule (0.38 and 0.41 W/ft²) would yield 4.1 and 4.4.
  expect(row).toContain("| 4.0 [Mdl] | 4.5 [Mdl] |");
  expect(renderLoadAssumptionsTable({ elements: edited.model.elements }, whole).text).toContain("| 0.38 [Mdl] | 0.41 [Mdl] |");
});

it.each([[0.363, "PASS", false], [0.374, "PASS", true], [0.375, "EXCEEDS", false]] as const)(
  "flags only a software tolerance pass at U = %s without changing the result", (value, status, flagged) => {
    const edited = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "set_element_values",
      elementIds: ["type-wall-stucco"],
      values: { "architecture.thermal_transmittance": value },
    }));
    if (!edited.ok) throw new Error(edited.error.message);
    const rows = extractThermalEnvelopeAndAssumptions(edited.model).assemblies;
    const wall = rows.find((r) => r.assemblyName.includes("Smooth White Stucco"));
    expect(wall?.compliance).toBe(status);
    expect(!!wall?.usedComparisonTolerance).toBe(flagged);
    for (const unitSystem of ["metric", "imperial"] as const) {
      const sheet = renderBuildingEnvelopeTable({ ...edited.model, settings: { ...edited.model.settings, unitSystem } }, whole);
      expect(sheet.text.split("\n").find((line) => line.includes("Smooth White Stucco"))).toContain(flagged ? "PASS* (" : status + " (");
      expect(sheet.text.includes("* Above the stated limit.")).toBe(flagged);
    }
  },
);
