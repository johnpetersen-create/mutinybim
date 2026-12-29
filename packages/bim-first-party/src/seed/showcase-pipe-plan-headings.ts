// SPDX-License-Identifier: Apache-2.0
import { type Command, type ModelState } from "@permitzip/bim-kernel";

// Isolated fixture corner, away from campus geometry and other demonstration groups.
const X0 = 1_400_000;
const Y0 = 1_400_000;
const at = (r: number, deg: number) => ({ x: X0 + r * Math.cos(deg * Math.PI / 180), y: Y0 + r * Math.sin(deg * Math.PI / 180) });
const degrees = [10, 15, 21.3] as const;
export const PIPE_PLAN_HEADINGS_SYSTEM = "sys-p140-skew-water";
const system = { id: PIPE_PLAN_HEADINGS_SYSTEM, kind: "domestic_cold_water" as const, name: "Synthetic skew water (P-140)" };
export const PIPE_PLAN_HEADINGS_GROUP = "group-p140-skew-water";
const group = PIPE_PLAN_HEADINGS_GROUP;
const sheet = "sheet-p140";
const view = "view-p140-spokes";

export function showcasePipePlanHeadingsRuns(): readonly Command[] {
  return degrees.map((deg, i) => ({
    type: "route_run", idPrefix: `p140-spoke-${i + 1}`, levelId: "L1", domain: "pipe",
    size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
    system: { ...system, ...(i === 0 ? { planHeadings: "any" as const } : {}) }, elevationMm: 2500,
    points: [at(10000, deg), at(16000, deg)],
  }));
}

/** The plan records measured native segment headings; it is not just a sketch of intended angles. */
export function showcasePipePlanHeadingsSheet(model: ModelState): readonly Command[] {
  const saved = model.elements[PIPE_PLAN_HEADINGS_SYSTEM];
  if (saved?.kind !== "mep_system" || saved.design?.pipe?.planHeadings !== "any") throw new Error("P-140: missing stored pipe plan policy");
  const spokes = degrees.map((deg, i) => {
    const id = `p140-spoke-${i + 1}-s1`;
    const el = model.elements[id];
    if (el?.kind !== "run_segment" || el.systemId !== saved.id) throw new Error(`P-140: missing native spoke ${id}`);
    const heading = Math.atan2(el.end.y - el.start.y, el.end.x - el.start.x) * 180 / Math.PI;
    if (Math.abs(heading - deg) > .01) throw new Error(`P-140: spoke ${id} was snapped incorrectly`);
    return { id, heading: Number(heading.toFixed(1)), labelAt: at(16600, deg) };
  });
  return [
    { type: "create_group", groupId: group, name: "P-140 Synthetic pipe spokes", description: "Separate synthetic runs; shown only on P-140.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: spokes.map((s) => s.id), groupId: group },
    { type: "create_view", viewId: view, name: "Three straight pipe headings", viewType: "floor_plan",
      crop: { min: { x: X0 + 8500, y: Y0 + 500 }, max: { x: X0 + 18000, y: Y0 + 8000 } },
      props: { level: "Level 1", discipline: "plumbing", scale: 48, showLineCodes: false, groupDisplay: { [group]: "show" } } },
    ...spokes.map((s): Command => ({ type: "add_drawing_item", itemId: `${s.id}-heading`, ownerId: view, shape: "text", points: [s.labelAt], text: `${s.heading} DEG`, textSize: 2.5 })),
    { type: "create_sheet", sheetId: sheet, number: "P-140", name: "SKEWED PIPE HEADINGS", discipline: "plumbing", group: "Plumbing", sortOrder: 640 },
    { type: "place_viewport", viewportId: "vp-p140-spokes", sheetId: sheet, viewId: view, center: { x: 380, y: 290 }, scale: 48 },
    { type: "create_text_note", itemId: "note-p140-spokes", ownerId: sheet, at: { x: 45, y: 55 }, width: 480,
      paragraphs: [
        { runs: [{ text: "STRAIGHT PIPE IN A SKEWED PLAN", bold: true }] },
        { runs: [{ text: `Saved centerline headings: ${spokes.map((s) => s.heading).join(", ")} degrees. One pipe system has Any heading set. No working angle change is needed. These are disconnected synthetic spokes, not a complete system.` }] },
        { runs: [{ text: "Fittings still allow only their usual turns. Restore Standard in Plumbing Systems to flag existing off-angle pieces; the edit does not move pipe. Run the pipe-plan-headings script to repeat the geometry. No sizing, clearance or installation claim." }] },
      ] },
  ];
}
