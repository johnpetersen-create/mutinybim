// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { velocityPlaybackCommand } from "@permitzip/bim-pack-thermal";

const plans = ["plan-m715-low", "plan-m715-high"];
const sheetId = "sheet-m715";
export function velocityPlans(): Command[] {
  return [
    { type: "create_sheet", sheetId, number: "M-715", name: "VELOCITY PLAYBACK (SYNTHETIC)", discipline: "mechanical", group: "Mechanical", sortOrder: 715 },
    ...plans.map((viewId, i): Command => ({
      type: "create_view", viewId, viewType: "floor_plan", name: i ? "Reception upper samples" : "Reception lower samples",
      props: { level: "Level 1", scale: 24, discipline: "architecture", showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "opening_tags", "space_labels"] },
      crop: { min: { x: 5200, y: -2240 }, max: { x: 10650, y: 8880 } },
    })),
  ];
}

/** Two print selections of a small manufactured vector field. No solver results. */
export function velocitySheet(m: ModelState): Command[] {
  const frames = [0, 0.5, 1, 1.5, 2, 3, 4].map(seconds => ({
    seconds,
    vectors: Array.from({ length: 144 }, (_, i): [number, number, number] | null => {
      if (i % 72 === 26) return null;
      const a = seconds * Math.PI / 2 + Math.floor(i / 6) / 4;
      return [0.2 * Math.cos(a), 0.2 * Math.sin(a), i < 72 ? 0.06 : -0.06];
    }),
  }));
  return plans.flatMap((viewId, i): Command[] => [
    velocityPlaybackCommand(m, viewId, {
      spaceId: "sp-103", solver: "Synthetic sample", runId: "demo", ranAt: "2026-01-01T00:00:00Z",
      grid: { x0Mm: 5900, y0Mm: 355, dxMm: 800, dyMm: 710, nx: 6, ny: 12, zMm: [900, 1800] },
      frames, unit: "m/s", printLayer: i, printFrame: 0,
    }),
    { type: "place_viewport", viewportId: "vp-" + viewId, sheetId, viewId, center: { x: 245 + i * 300, y: 315 }, scale: 24 },
  ]);
}
