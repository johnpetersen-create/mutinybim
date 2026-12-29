/**
 * @jest-environment node
 *
 * A script takes a rooftop unit from its published capacity to its airside
 * schematic: the states drawn on the sheet are the ones the selection solved,
 * read back from the design load kept on the unit.
 */
import { join } from "node:path";
import { buildSheetSceneFor, elementsOfKind, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample } from "../src/examples";

const REPO_ROOT = join(__dirname, "..", "..", "..");
const SOURCE = KIT_EXAMPLE_SOURCES["rtu-real-performance"] ?? "";

const printed = (model: ModelState, number: string): string => {
  const sheet = elementsOfKind(model.elements, "sheet").find((s) => s.number === number);
  if (!sheet) throw new Error(`no sheet ${number}`);
  expect(sheetProof(model, sheet.id, { projectName: "Example" }).findings).toEqual([]);
  return sceneToSvg(buildSheetSceneFor(model, sheet.id, { projectName: "Example" })).replace(/<[^>]+>/g, " ").replace(/[\u00a0\s]+/g, " ");
};

beforeAll(() => installFirstPartyAddOns());

describe("rtu-real-performance: the unit's airside schematic", () => {
  it("keeps the load on the unit and prints the selection's states", async () => {
    const { model, report } = await runExample(SOURCE, { repoRoot: REPO_ROOT, modelId: "unit-airside-schematic" });
    const unit = elementsOfKind(model.elements, "part").find((p) => p.mark === "RTU-C1");
    expect(unit?.values).toMatchObject({ design_room_db_f: 75, design_room_rh_pct: 50, design_outdoor_air_cfm: 250, design_fan_position: "blow_through", dehumidification_setpoint_rh_pct: 55 });
    expect(report?.find((r) => r.label === "Dehumidification")?.value).toMatchObject({ setpointPct: 55 });
    const states = report?.find((r) => r.label === "Air states")?.value as readonly { readonly point: string; readonly db: string; readonly wb: string }[];
    expect(states.length).toBeGreaterThanOrEqual(6);
    const text = printed(model, "M-611");
    for (const words of ["OA 250 CFM", "ECON", "DX", "HGR", "EH", "SD", "SCREENING CHECK"]) expect(text).toContain(words);
    for (const s of states) expect(text).toMatch(new RegExp(`${s.point} [\\d,]+ ${s.db.split(" ")[0]} ${s.wb.split(" ")[0]} `, "i"));
  }, 300_000);

  it.each([
    { save: true, override: true, expected: 57, stored: 57 },
    { save: false, override: false, expected: 60, stored: 55 },
  ])("checks the reheat setting with save=$save and override=$override", async ({ save, override, expected, stored }) => {
    const source = SOURCE.replace("unit: unit.id,", 'unit: "RTU-C1",')
      .replace("saveToUnit: true", "saveToUnit: " + save)
      .replace("relativeHumidityPct: design_rh", override ? "relativeHumidityPct: design_rh, humiditySetpointPct: 57" : "relativeHumidityPct: design_rh");
    expect(source).not.toBe(SOURCE);
    const { model, report } = await runExample(source, { repoRoot: REPO_ROOT, modelId: "unit-setpoint-" + expected });
    const unit = elementsOfKind(model.elements, "part").find((p) => p.mark === "RTU-C1");
    expect(unit?.values.dehumidification_setpoint_rh_pct).toBe(stored);
    expect(report?.find((r) => r.label === "Dehumidification")?.value).toMatchObject({ setpointPct: expected });
  }, 300_000);

  it("refuses a mark shared by two units in the working model", async () => {
    const source = SOURCE.replace("unit: unit.id,", 'unit: "RTU-C1",')
      .replace("const selection =", `equipment.place(ctx, { level, type: "example.rtu-two-stage-reheat", at: at(45, 9), mark: "RTU-C1" });
    const selection =`);
    await expect(runExample(source, { repoRoot: REPO_ROOT, modelId: "unit-duplicate-mark" })).rejects.toThrow(/2 parts are marked .*RTU-C1.*Give the unit's id/);
  }, 300_000);

  it.each([false, true])("refuses a type id as a save target even with a matching mark (collision=%s)", async (collision) => {
    const onType = SOURCE.replace("unit: unit.id,", 'unit: "example.rtu-two-stage-reheat",');
    expect(onType).not.toBe(SOURCE);
    const source = collision ? onType.replace('mark: "RTU-C1"', 'mark: "example.rtu-two-stage-reheat"') : onType;
    if (collision) expect(source).not.toBe(onType);
    await expect(runExample(source, { repoRoot: REPO_ROOT, modelId: "unit-airside-schematic-type" })).rejects.toThrow(/saveToUnit needs a placed unit/);
  }, 300_000);
});
