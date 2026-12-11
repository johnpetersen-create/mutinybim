/**
 * @jest-environment node
 *
 * The Showcase's 2-hour core wall type stores its rating under the key the
 * Architecture add-on reads (`arch.fire_resistance`), so the Wall Type
 * Schedule's RATING column prints it.
 */
import { scheduleV2Paper, type ViewElement } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

it("the Wall Type Schedule prints the core wall's 2-hour rating", () => {
  const model = createShowcaseDemoModel("wall-rating-key");
  const view = model.elements["view-sched-walls"] as ViewElement;
  const paper = scheduleV2Paper(model, view.props!.scheduleV2!);
  if (paper.kind !== "list") throw new Error("expected a list schedule");
  const { columnKeys, rows } = paper.table.evaluated;
  const rating = (columnKeys ?? []).indexOf("fire_rating");
  const core = rows.find((r) => String(r[0]).startsWith("Core Wall"));
  expect(rating).toBeGreaterThanOrEqual(0);
  expect(core?.[rating]).toBe("2-hour");
});
