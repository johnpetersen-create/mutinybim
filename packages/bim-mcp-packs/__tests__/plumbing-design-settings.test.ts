/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { savedPlumbingSettings } from "@permitzip/bim-pack-plumbing";
import { plumbingDesignCommand } from "../src/trades/plumbing-design";

const saved = {
  type: "plumbing_settings" as const, name: "Project" as const, sizingMode: "auto" as const, buildingType: "office" as const, demandCurve: "ashrae_d" as const,
  pipeInsulation: [{ systemKinds: ["domestic_hot_water" as const], belowNominalIn: 48, thicknessIn: 1 }], pipeInsulationSource: "Firm spec",
  flowTest: { staticPsi: 70, residualPsi: 55, testGpm: 900 }, codeRules: { codeBasis: "UPC 2021", cleanouts: { maxSpacingFt: 75 } },
};

function run(model: ModelState, command: Command | string): ModelState {
  if (typeof command === "string") throw new Error(command);
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

describe("bim_plumbing_design, action project", () => {
  const model = run({ modelId: "m", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "save_catalog_entry", entry: saved });
  const after = (args: object) => savedPlumbingSettings(run(model, plumbingDesignCommand({ action: "project", ...args }, model)).elements);

  it("keeps the settings it wasn't given", () => {
    expect(after({ building_type: "hospital" })).toEqual({ ...saved, buildingType: "hospital" });
    expect(after({ sizing_mode: null, insulation_source: "New spec" })).toEqual({ ...saved, pipeInsulationSource: "New spec" });
  });

  it("removes only the settings given as null", () => {
    const { demandCurve: _curve, pipeInsulation: _rows, ...rest } = saved;
    expect(after({ demand_curve: null, insulation_schedule: null })).toEqual(rest);
  });
});
