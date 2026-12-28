/**
 * @jest-environment node
 *
 * A deleted reference makes a 2D dimension orphaned in the detail check.
 * The document lint rule identifies the same dimension and its view.
 */
import { checkDetailView, type ModelState } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { commit } from "../../bim-kernel/__tests__/c7c-fixtures";
import { config, engineFor } from "./fixtures";

const P = (x: number, y = 0) => ({ x, y });

function detail(): ModelState {
  let m = createDemoModel();
  m = commit(m, { type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 8 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
  m = commit(m, { type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
  m = commit(m, { type: "add_drawing_item", itemId: "B", ownerId: "det", shape: "line", points: [P(1500), P(4000)] });
  return commit(m, {
    type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(1000), P(1500)],
    dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "end" }, { elementId: "B", anchor: "start" }], offsetMm: 10 },
  });
}

const findings = (m: ModelState) => engineFor(m).check({ config: config({ ruleset: "documents" }) });

describe("2D orphaned dimension and the existing checks", () => {
  it("reports a deleted anchor in both the detail and document checks", () => {
    const m = commit(detail(), { type: "delete_drawing_item", itemId: "B" });
    expect(checkDetailView(m, "det").orphanedDimensions).toEqual(["D"]);
    const issues = findings(m);
    const lost = issues.filter((f) => f.rule === "annotation-lost-anchor");
    expect(lost).toMatchObject([{
      severity: "warning", elementIds: ["D", "det"],
      message: expect.stringContaining("B, which it follows, was deleted"),
    }]);
    expect(issues.filter((f) => f.elementIds.includes("D"))).toEqual(lost);
  });

  it("a healthy dimension reports nothing in either place", () => {
    const m = detail();
    expect(checkDetailView(m, "det").orphanedDimensions).toEqual([]);
    expect(findings(m).filter((f) => f.rule === "annotation-lost-anchor")).toEqual([]);
  });
});
