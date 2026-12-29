/** @jest-environment node */
import { drawingCaps, buildSheetSceneFor, evaluateFormSchedule, metricsPackage, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { STARTER_METRIC_SET } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed";
import { BCF_TOPICS_SHOWCASE_QUESTION } from "../src/seed/showcase-bcf-topics";
import { METRICS_PACKAGE_SHOWCASE_SHEET, METRICS_PACKAGE_SHOWCASE_VIEW } from "../src/seed/showcase-metrics-package";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-metrics-package");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, METRICS_PACKAGE_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

function table(m: ModelState) {
  const view = m.elements[METRICS_PACKAGE_SHOWCASE_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing metrics package form.");
  return evaluateFormSchedule(m, view.props.formSchedule);
}

describe("G-997 metrics package", () => {
  it("puts G-997 in the sheet list once, with the starter metrics table on it", () => {
    expect(model.elements[METRICS_PACKAGE_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-997", title: "METRICS PACKAGE" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-997")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === METRICS_PACKAGE_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([METRICS_PACKAGE_SHOWCASE_VIEW]);
    const svg = print(model);
    expect(svg).toContain("SOURCE OR REASON");
    expect(svg).toContain(drawingCaps("Slab plan area"));
    expect(svg).toContain("NOT AVAILABLE");
  });

  it("shows each value the package computes, the site EUI not available with its reason, and the package's values digest", () => {
    const { grid, problem, title, footer } = table(model);
    expect(problem).toBeNull();
    const pkg = metricsPackage(model, STARTER_METRIC_SET);
    expect(grid.rows.map((r) => r[0])).toEqual(pkg.values.map((v) => v.label));
    const computed = pkg.values.filter((v) => v.state === "computed").length;
    expect(title).toContain(`${computed} of ${pkg.values.length} computed`);
    const eui = pkg.values.find((v) => v.id === "site_eui")!;
    expect(eui).toMatchObject({ state: "not_available" });
    expect(grid.rows.find((r) => r[0] === eui.label)?.[2]).toBe("NOT AVAILABLE");
    expect(footer).toContain(pkg.valuesDigest.slice(0, 7 + 32));
  });

  it("is drawn from the model: answering a question changes the print, and undo prints it back exactly", () => {
    const before = print(model);
    const actor = { id: "campus-eor", name: "Campus EOR", kind: "human" as const };
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "g997-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-27T10:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const openRow = (m: ModelState) => table(m).grid.rows.find((row) => row[0] === "Open questions")?.[2];
    const openBefore = Number(openRow(model));
    const { model: answered, changeset } = commit(model, { type: "answer_question", questionId: BCF_TOPICS_SHOWCASE_QUESTION, answer: "Use 42 in. per A-101." } as Command);
    expect(Number(openRow(answered))).toBe(openBefore - 1);
    expect(print(answered)).not.toBe(before);
    const { model: undone } = commit(answered, { type: "undo", revision: changeset.revision } as Command, [changeset]);
    expect(print(undone)).toBe(before);
  });
});
