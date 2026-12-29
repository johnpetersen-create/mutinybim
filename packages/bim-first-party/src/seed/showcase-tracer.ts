// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { tracerSliceCommand } from "@permitzip/bim-pack-thermal";

const sheetId = "sheet-m794-tracer";
const plans = ["plan-m794-start", "plan-m794-later"];

/** Synthetic concentration ratios for the reception space, at two elapsed times. */
export function showcaseTracerPlans(): Command[] {
  return [
    { type: "create_sheet", sheetId, number: "M-794", name: "TRACER MAPS (SYNTHETIC)", discipline: "mechanical", group: "Mechanical", sortOrder: 470.5 },
    ...plans.map((viewId, i): Command => ({
      type: "create_view", viewId, viewType: "floor_plan", name: i ? "Tracer after 20 minutes" : "Tracer at shutoff",
      props: { level: "Level 1", scale: 24, discipline: "architecture", showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "opening_tags", "space_labels"] },
      crop: { min: { x: 5200, y: -2240 }, max: { x: 10650, y: 8880 } },
    })),
  ];
}

export function showcaseTracerSheet(m: ModelState): Command[] {
  return plans.flatMap((viewId, i): Command[] => [
    tracerSliceCommand(m, viewId, {
      spaceId: "sp-103", solver: "Synthetic sample", runId: "demo-" + i, ranAt: "2026-01-01T00:00:00Z",
      unit: "C/Cref", reference: "Steady mixed room", source: "Sample release", minutesAfterStop: i * 20,
      x0Mm: 5607, y0Mm: 152, zMm: 1200, dxMm: 232, dyMm: 304, sourceRow: 8, sourceColumn: 10,
      rows: Array.from({ length: 28 }, (_, y) => Array.from({ length: 21 }, (_, x) =>
        (i ? 0.12 : 1.1) * Math.exp(-(((x - 10) / 6) ** 2 + ((y - 8) / 9) ** 2)))),
    }),
    { type: "place_viewport", viewportId: "vp-" + viewId, sheetId, viewId, center: { x: 245 + i * 300, y: 315 }, scale: 24 },
  ]);
}
