/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, designMetrics, elementsOfKind, evaluateFormSchedule, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { DESIGN_METRICS_SHOWCASE_SHEET, DESIGN_METRICS_SHOWCASE_VIEW } from "../src/seed/showcase-design-metrics";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-design-metrics");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, DESIGN_METRICS_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const SF = 0.3048 * 0.3048;
const sfText = (m2: number) => Math.round(m2 / SF).toLocaleString("en-US");

function table(m: ModelState) {
  const view = m.elements[DESIGN_METRICS_SHOWCASE_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing design metrics form.");
  const form = view.props.formSchedule;
  return evaluateFormSchedule(m, form);
}

describe("G-012 design metrics", () => {
  it("puts G-012 in the sheet list once, with the live metrics table on it", () => {
    expect(model.elements[DESIGN_METRICS_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-012", title: "DESIGN METRICS" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-012")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === DESIGN_METRICS_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([DESIGN_METRICS_SHOWCASE_VIEW]);
    const svg = print(model);
    expect(svg).toContain(drawingCaps("Gross area"));
    expect(svg).toContain("AREA (SF)");
    expect(svg).not.toMatch(/\$\d|USD/);
  });

  it("prints the same figures the kit reads: total, each use and each level", () => {
    const d = designMetrics(model);
    const { grid, problem } = table(model);
    expect(problem).toBeNull();
    expect(d.grossArea.floors).toBeGreaterThan(0);
    const row = (group: string, item: string) => grid.rows.find((r) => r[0] === group && r[1] === item);
    expect(row("Gross area", "Total")?.slice(2, 5)).toEqual([sfText(d.grossArea.total.value), expect.any(String), String(d.grossArea.floors)]);
    for (const u of d.grossArea.byUse) expect(row("By use", u.use)?.[2]).toBe(sfText(u.area.value));
    expect(grid.rows.filter((r) => r[0] === "By level")).toHaveLength(d.grossArea.byLevel.length);
    // The campus keeps existing floors (G-908's east wing among them): in the total, and named under it.
    expect(d.grossArea.existing.count).toBeGreaterThan(0);
    expect(row("Gross area", "Existing, in the total")?.slice(2, 5)).toEqual([sfText(d.grossArea.existing.area.value), expect.any(String), String(d.grossArea.existing.count)]);
    if (d.grossArea.untagged.count) expect(row("By use", `No use (${d.occupancyKey})`)?.[4]).toBe(String(d.grossArea.untagged.count));
  });

  it("is drawn from the model: tagging a floor's use changes the print, and undo prints it back exactly", () => {
    const before = print(model);
    const d = designMetrics(model);
    const slab = elementsOfKind(model.elements, "slab").map((s) => s.id).sort()[0]!;
    const actor = { id: "campus-architect", name: "Campus architect", kind: "human" as const };
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "g012-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-27T10:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const { model: tagged, changeset } = commit(model, { type: "set_element_values", elementIds: [slab], values: { "struct.occupancy": "zz_metrics_check" } } as Command);
    expect(print(tagged)).not.toBe(before);
    const after = designMetrics(tagged);
    expect(after.grossArea.byUse.some((u) => u.use === "zz_metrics_check")).toBe(true);
    expect(table(tagged).grid.rows.some((r) => r[1] === "zz_metrics_check")).toBe(true);
    // The total moves only if the floor had no area before; a tagged floor stays in the gross area.
    expect(after.grossArea.total.value).toBeGreaterThanOrEqual(d.grossArea.total.value);
    const { model: undone } = commit(tagged, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(undone)).toBe(before);
    expect(designMetrics(undone).grossArea).toEqual(d.grossArea);
  });
});
