// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { tracerSliceCommand, velocitySliceCommand } from "@permitzip/bim-pack-thermal";

const sheetId = "sheet-m794-tracer";
const plans = ["plan-m794-start", "plan-m794-later", "plan-m794-speed"];

/** Two synthetic concentration maps and a separate speed sample for the reception space. */
export function showcaseTracerPlans(): Command[] {
  return [
    { type: "create_sheet", sheetId, number: "M-794", name: "TRACER AND AIR SPEED (SYNTHETIC)", discipline: "mechanical", group: "Mechanical", sortOrder: 470.5 },
    ...plans.map((viewId, i): Command => ({
      type: "create_view", viewId, viewType: "floor_plan", name: i === 2 ? "Room air speed sample" : i ? "Tracer after 20 minutes" : "Tracer at shutoff",
      props: { level: "Level 1", scale: 24, discipline: "architecture", showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "opening_tags", "space_labels"] },
      crop: { min: { x: 5200, y: -2240 }, max: { x: 10650, y: 8880 } },
    })),
  ];
}

export function showcaseTracerSheet(m: ModelState): Command[] {
  const samples = (factor: number) => Array.from({ length: 28 }, (_, y) => Array.from({ length: 21 }, (_, x) =>
    factor * Math.exp(-(((x - 10) / 6) ** 2 + ((y - 8) / 9) ** 2))));
  const start = samples(1.1);
  const later = samples(0.12);
  const basis = {
    spaceId: "sp-103", solver: "Synthetic sample", ranAt: "2026-01-01T00:00:00Z",
    x0Mm: 5607, y0Mm: 152, zMm: 1200, dxMm: 232, dyMm: 304,
  };
  return plans.flatMap((viewId, i): Command[] => [
    i === 2 ? velocitySliceCommand(m, viewId, {
      ...basis, runId: "demo-speed", unit: "m/s", scale: "room",
      rows: Array.from({ length: 28 }, (_, y) => Array.from({ length: 21 }, (_, x) =>
        0.6 * Math.exp(-(((x - 14) / 7) ** 2 + ((y - 20) / 11) ** 2)))),
    }) : tracerSliceCommand(m, viewId, {
      ...basis, runId: "demo-" + i,
      unit: "C/Cref", reference: "Steady mixed room", source: "Sample release", minutesAfterStop: i * 20,
      sourceRow: 8, sourceColumn: 10,
      rows: i ? later : start,
      ...(i === 0 ? { playback: { stopSeconds: 300, outlets: [{ label: "Demo vent", removedFractions: [0, 0.2, 0.6, 0.88] }], frames: [
        { seconds: 0, rows: samples(0) }, { seconds: 300, rows: start },
        { seconds: 900, rows: samples(0.4) }, { seconds: 1500, rows: later },
      ] } } : {}),
    }),
    { type: "place_viewport", viewportId: "vp-" + viewId, sheetId, viewId, center: { x: 150 + i * 252, y: 315 }, scale: 24 },
  ]);
}
