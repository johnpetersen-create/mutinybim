/** @jest-environment node */
import { elementValues } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildGridModel, createScheduleUnits } from "@permitzip/bim-schedules-ui";
import { decodeRowSet, encodeRowSet, kernelScheduleEvaluator, ScheduleSubscriptions } from "../src";

describe("Showcase scheduleV2 grid parity & sendRows failure guard", () => {
  it("opens every Showcase scheduleV2 view through kernelScheduleEvaluator -> wire encode/decode -> buildGridModel", () => {
    const model = createShowcaseDemoModel("showcase-grid-parity");
    const evaluator = kernelScheduleEvaluator();
    const units = createScheduleUnits();

    const scheduleViews = elementValues(model.elements).filter(
      (el) => el.kind === "view" && !el.deleted && el.props?.scheduleV2 && el.props.scheduleV2.presentation.kind === "list",
    );
    expect(scheduleViews.length).toBeGreaterThanOrEqual(4);
    expect(scheduleViews.some((v) => v.id === "view-sched-equipment-by-type")).toBe(true);

    for (const view of scheduleViews) {
      const opened = evaluator.open(model, { viewId: view.id });
      expect(opened.ok).toBe(true);
      if (!opened.ok) continue;
      const decoded = decodeRowSet(encodeRowSet(opened.instance.rows()));
      const grid = buildGridModel({
        rowSet: decoded,
        units,
        expanded: new Set(),
        overlays: new Map(),
        presence: [],
        explanations: new Map(),
        widths: new Map(),
      });
      expect(grid.columns.length).toBeGreaterThan(0);
    }
  });

  it("delivers schedule_closed instead of hanging when instance.rows() throws after open", async () => {
    const delivered: unknown[] = [];
    const manager = new ScheduleSubscriptions(
      {
        open: () => ({
          ok: true,
          instance: {
            viewId: "v-boom",
            rows: () => {
              throw new Error("simulated rows crash");
            },
            apply: () => ({ kind: "unchanged" }),
          },
        }),
      },
      (_subscriber, _rev, msg) => delivered.push(msg),
      {
        loadHead: async () => createShowcaseDemoModel("showcase-guard"),
      },
    );

    await manager.open("sub-1", "s-1", { viewId: "v-boom" }, { offset: 0, limit: 50 });
    expect(delivered).toContainEqual(
      expect.objectContaining({
        type: "schedule_closed",
        subscriptionId: "s-1",
        reason: "closed",
      }),
    );
  });
});
