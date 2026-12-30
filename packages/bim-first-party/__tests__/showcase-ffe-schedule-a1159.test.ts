// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { ffeSchedule } from "@permitzip/bim-pack-architecture";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { FFE_ROOMS, FFE_SCHEDULE_VIEW, FFE_SHEET as SHEET } from "../src/seed/showcase-ffe-schedule";

describe("Showcase A-1159 FF&E schedule", () => {
  const model = createShowcaseDemoModel();

  it("reads the office floor: counts by inferred room, and the table's missing item code counted", () => {
    const read = ffeSchedule(model, { roomIds: Object.values(FFE_ROOMS) });
    if ("refused" in read) throw new Error(read.refused);
    expect(read.rows.map((r) => [r.tag, r.quantity, r.rooms.map((x) => `${x.number} x${x.quantity}`)])).toEqual([
      ["CH-1", 7, ["219A x3", "219B x4"]],
      ["DK-1", 3, ["219A x3"]],
      ["TB-1", 1, ["219B x1"]],
    ]);
    expect(read.missing).toEqual({ tag: 0, vendor: 0, itemCode: 1, finish: 0, fabric: 2, vendorSize: 0 });
  });

  it("prints only the sample floor's furniture in the live schedule", () => {
    const view = model.elements[FFE_SCHEDULE_VIEW];
    if (view?.kind !== "view") throw new Error("no schedule view");
    const def = (view.props as { scheduleV2: Parameters<typeof openScheduleWithFallback>[1] }).scheduleV2;
    const grid = openScheduleWithFallback(model, def, { viewId: view.id, revision: model.revision }).rows();
    expect(grid.rowElementIds?.flat().length).toBe(11);
    expect(grid.rowElementIds?.flat().every((id) => String(id).startsWith("a1159-"))).toBe(true);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    const scene = buildSheetSceneFor(switched, SHEET, { projectName: "MutinyBIM Showcase" });
    expect(scene.titleBlockFits?.some((fit) => fit.field === "sheet_title")).not.toBe(true);
    const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
    expect(svg).toContain("ITEMS WITH A BLANK: ITEM CODE 1, FABRIC 2.");
    expect(svg).toContain("TC-200");
    expect(svg).toContain("LEAD TIME");
    expect(svg).toContain("DK-1 IS STALE: IT USES EXAMPLE QUOTE Q-204 REV. A, AND REV. B IS CURRENT.");
    expect(svg.match(/\(VENDOR\)/g)).toHaveLength(3);
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });
});
