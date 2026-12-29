/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Sheet A-1105: the ceiling plan shows the wall over the first two openings and nothing over the third, which reaches the wall's top. The floor plan of the same wall shows none. Beside it, the wall under and over two corner windows runs into the corner. */
import { buildViewScene, hostSolidBlocks, paperToModel, sheetProof, sheetViewportOverhangs, type ModelState } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { CEILING_PLAN_HEADERS_GROUP } from "../src/seed/showcase-ceiling-plan-headers";

const model: ModelState = createShowcaseDemoModel("showcase-a1105");

/** Thin lines along the wall's two faces: [face, from, to] in mm from its start. */
function overOpenings(viewId: string): number[][] {
  const { scene, frame } = buildViewScene(model, viewId);
  return scene.primitives.flatMap((p) => {
    if (p.kind !== "line" || p.pen !== "thin") return [];
    const xs = [paperToModel(frame, p.a), paperToModel(frame, p.b)].map((q) => [Math.round(q.x - 250_000), Math.round(q.y - 268_000)] as const).sort((a, b) => a[0] - b[0]);
    const [a, b] = xs;
    return a && b && a[1] === b[1] && Math.abs(a[1]) === 100 ? [[a[1], a[0], b[0]]] : [];
  }).sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0));
}

it("shows the wall over the first two openings in the ceiling plan only, and nothing over the third", () => {
  expect(overOpenings("view-a1105-ceiling-plan")).toEqual([[-100, 900, 2100], [-100, 3150, 4350], [100, 900, 2100], [100, 3150, 4350]]);
  expect(overOpenings("view-a1105-floor-plan")).toEqual([]);
});

it("runs an opening's line along its wall, in a north-south and a 45 degree wall too", () => {
  const { scene, frame } = buildViewScene(model, "view-a1105-turned-walls");
  const lines = scene.primitives.flatMap((p) => {
    if (p.kind !== "line" || p.pen !== "thin") return [];
    const ends = [paperToModel(frame, p.a), paperToModel(frame, p.b)].map((q) => [Math.round(q.x - 250_000), Math.round(q.y - 268_000)] as const).sort((a, b) => a[1] - b[1]);
    return [ends];
  });
  expect(lines).toHaveLength(2);
  // 1200 mm centred 1200 mm along each wall: due north at x = 9000, and at 45 degrees from x = 9800.
  expect(lines).toContainEqual([[9000, 600], [9000, 1800]]);
  expect(lines).toContainEqual([[10224, 424], [11073, 1273]]);
});

it("meets the wall under and over the corner windows along the mitre", () => {
  for (const id of ["showcase-corner-wall-south", "showcase-corner-wall-west"]) {
    const wall = model.elements[id];
    if (wall?.kind !== "wall") throw new Error(`Missing wall ${id}`);
    const blocks = hostSolidBlocks(model.elements, wall, wall.height) ?? [];
    const byWindow = blocks.filter((b) => b.z0 > 0 || b.z1 < wall.height);
    expect(byWindow.map((b) => [b.z0, b.z1])).toEqual([[0, 900], [2100, 2700]]);
    // From the window's edge, on the walls' centre lines, along the mitre to the inside corner.
    for (const b of byWindow) for (const [x, y] of [[0, 0], [150, 150]] as const) {
      expect(b.outline.some((p) => Math.hypot(p.x - 262_000 - x, p.y - 266_500 - y) < 0.01)).toBe(true);
    }
  }
});

it("prints with no labels colliding", () => {
  expect(sheetViewportOverhangs(model, "sheet-a1105-ceiling-plan-headers")).toEqual([]);
  expect(sheetProof(model, "sheet-a1105-ceiling-plan-headers", { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});

it("keeps the example's wall and openings out of the building's wall and takeoff schedules", () => {
  for (const viewId of ["view-sched-walls", "view-sched-campus-takeoff", "view-quantity-handoff"]) {
    const view = model.elements[viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`Missing schedule ${viewId}`);
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId, revision: model.revision }).rows();
    const ids = rows.rowElementIds?.flat() ?? rows.elementIds;
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => model.elements[id]?.groupId === CEILING_PLAN_HEADERS_GROUP)).toEqual([]);
  }
});
