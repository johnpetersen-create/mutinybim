/**
 * @jest-environment node
 *
 * M-320 (#2505): a unit's air on a psychrometric chart, live from the design
 * load on the unit and the tables on its type, beside a typed day that says so.
 */
import { buildSheetSceneFor, chartStatusText, commandSchema, DEFAULT_SETTINGS, evaluateChart, executeCommand, findImpactedSheets, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { selectionBasisParam } from "@permitzip/bim-pack-thermal";
import { installFirstPartyAddOns } from "../src";
import { PSYCHROMETRIC_CHARTS, PSYCHROMETRIC_SHEET, showcasePsychrometric } from "../src/seed/showcase-psychrometric";
import { UNIT_SCHEMATIC_UNIT, showcaseUnitSchematicView } from "../src/seed/showcase-unit-schematic";
import { UNIT_SELECTION_TYPE, unitSelectionPartType } from "../src/seed/showcase-unit-selection";

installFirstPartyAddOns();

function run(model: ModelState, command: unknown): ModelState {
  const done = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!done.ok) throw new Error(done.error.message);
  return done.model;
}

function sheet(): ModelState {
  const [placed] = showcaseUnitSchematicView();
  const commands: readonly unknown[] = [
    { type: "create_level", levelId: "ROOF", name: "Roof", elevationMm: 6000 },
    { type: "save_part_types", label: "Unit", types: [{ typeId: UNIT_SELECTION_TYPE, definition: unitSelectionPartType() }] },
    placed satisfies Command | undefined,
    ...showcasePsychrometric(),
  ];
  return commands.reduce<ModelState>(run, { modelId: "m320", revision: 0, elements: {}, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState);
}

function chartOf(model: ModelState, id: string) {
  const view = model.elements[id];
  if (view?.kind !== "view" || !view.props?.chart) throw new Error(`${id} is not a chart`);
  const result = evaluateChart(model, view.props.chart);
  if ("refused" in result) throw new Error(result.refused);
  return result.drawing;
}

describe("Showcase M-320 psychrometric charts", () => {
  const model = sheet();
  const states = (m: ModelState) => chartOf(m, PSYCHROMETRIC_CHARTS.unit).series.filter((s) => s.mark === "scatter").flatMap((s) => s.points);

  it("draws the unit's states live, and says the typed day is typed", () => {
    expect(states(model).length).toBeGreaterThanOrEqual(5);
    expect(states(model)).not.toContain(null);
    expect(chartOf(model, PSYCHROMETRIC_CHARTS.unit).statuses.flatMap((s) => chartStatusText(s) ?? [])).toEqual([]);
    expect(chartOf(model, PSYCHROMETRIC_CHARTS.day).statuses.map(chartStatusText)).toEqual(["TYPED VALUES"]);
  });

  it("moves when the unit's design load does, and marks the sheet changed", () => {
    const warmer = run(model, { type: "set_parameters", id: UNIT_SCHEMATIC_UNIT, scope: "instance", values: { [selectionBasisParam("room_db_f")]: 72 } });
    const at = (m: ModelState) => states(m).map((p) => p && Math.round(p.x * 100));
    expect(at(warmer)).not.toEqual(at(model));
    expect(findImpactedSheets(model, warmer).map((s) => s.sheetId)).toContain(PSYCHROMETRIC_SHEET);
  });

  it("prints every state's name and both limits", () => {
    const text = buildSheetSceneFor(model, PSYCHROMETRIC_SHEET, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    for (const p of states(model)) if (p?.label) expect(text).toContain(p.label);
    expect(text.filter((t) => t === "60% RH LIMIT")).toHaveLength(2);
    expect(text.join(" ")).not.toMatch(/labels don't fit|CAN'T BE DRAWN/);
  });
});
