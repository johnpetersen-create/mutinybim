/**
 * @jest-environment node
 *
 * M-314: the school rooms of M-306 at 1,600 cfm of outdoor air instead of the
 * 2,472 cfm IMC 403.3 asks for, tested by contaminant balance with a cleaner
 * that has test data and with an ionizer that has none.
 */
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { SCHOOL_AIR_QUALITY as S, schoolAirQualityStudy } from "../src/seed/showcase-indoor-air-quality";
import { SCHOOL_VENTILATION } from "../src/seed/showcase-school-ventilation";

const run = (model: ModelState, commands: readonly Command[]): ModelState =>
  withUpgradePolicy(() => true, () => commands.reduce((state, command) => {
    const res = executeCommand(state, command);
    if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
    return { ...res.model, revision: (state.revision + 1) as Revision };
  }, model));

describe("Showcase M-314 indoor air quality by contaminant balance", () => {
  const model = createShowcaseDemoModel("showcase-indoor-air-quality");
  const sheet = sceneToSvg(buildSheetSceneFor(model, S.sheetId, { projectName: "Showcase" })).replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/[\u00a0\s]+/g, " ");
  const { tested, untested } = schoolAirQualityStudy(model, run);

  it("reads the rooms, airflows and 403.3 rate from the model", () => {
    expect(sheet).toContain("School · Gym 35 5,000 5,000 0 1");
    expect(sheet).toContain("School · Art room 20 1,000 1,500 900 1");
    expect(tested.equivalence.codeOutdoorAirCfm).toBeCloseTo(2472.3, 0);
  });

  it("passes with the tested bed, and formaldehyde sets the least outdoor air", () => {
    expect(tested.equivalence).toMatchObject({ outcome: "passes", contaminant: "Formaldehyde" });
    expect(tested.iaqProcedure?.outcome).toBe("passes");
    expect(sheet).toContain(`Sorbent bed: Passes the test with these inputs. ${tested.equivalence.leastText}`);
    expect(tested.equivalence.leastText).toMatch(/^Least outdoor air that passes: 1,\d{3} cfm, set by Formaldehyde in School · (Gym|Classroom)\.$/);
  });

  it("gives the ionizer nothing for its claim, and prints that CO2 rises", () => {
    expect(untested.equivalence.outcome).toBe("fails");
    expect(sheet).toContain("it claims 90% but gives no test, so it gets no credit. Does not pass: 10 contaminants rise.");
    expect(sheet).toMatch(/Carbon dioxide rises from \d+ to \d+ ppm at the proposed outdoor air/);
    expect(sheet).toContain("The code official has to accept an engineered ventilation design");
    expect(sheet).toContain("Not verified against the standard itself.");
    expect(sheet).not.toMatch(/\bcompl(y|ies|iant|iance)\b/i);
  });

  it("fits the sheet and leaks no unit in a metric model", () => {
    expect(sheetProof(model, S.sheetId, { projectName: "Showcase" }).counts).toMatchObject({ viewport_overhang: 0, title_block_overflow: 0, collision: 0, note_overhang: 0 });
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    expect(sheetProof(metric.model, S.sheetId, { projectName: "Showcase" }).findings.filter((f) => f.kind === "unit_leak" && f.source === "generated")).toEqual([]);
  });

  it("saves none of the study in the campus", () => {
    for (const id of [...Object.values(SCHOOL_VENTILATION.spaces), SCHOOL_VENTILATION.unitId]) expect(model.elements[id]).toBeUndefined();
  });
});
