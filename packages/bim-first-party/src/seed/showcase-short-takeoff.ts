// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const IN = 25.4;
// Far outside the campus, clear of the G-439 proof crop.
const X0 = 270_000;
const Y = 250_000;

export const SHORT_TAKEOFF_SYSTEM = "sys-p001-short-takeoff";
export const SHORT_TAKEOFF_MAIN = "p001-takeoff-main";
export const SHORT_TAKEOFF_BRANCH = "p001-takeoff-branch";
export const SHORT_TAKEOFF_JOIN = "p001-takeoff-join";
export const SHORT_TAKEOFF_VIEW = "view-p001-short-takeoff";
export const SHORT_TAKEOFF_VIEWPORT = "vp-p001-short-takeoff";

/**
 * P-001: a 1" branch that stopped 30 mm short of its 2" main, joined with `stretch_to_side`
 * (what `routes.continueToSide` sends). The gap is under the shortest straight piece, so the
 * end is pulled back and one shortest piece runs into the main with its takeoff, in one edit.
 * Synthetic, on its own system, far outside the campus and hidden in every other view.
 */
export function showcaseShortTakeoffRuns(): readonly Command[] {
  const system = { id: SHORT_TAKEOFF_SYSTEM, kind: "domestic_cold_water" as const, name: "Short takeoff demo" };
  return [
    {
      type: "route_run",
      idPrefix: SHORT_TAKEOFF_MAIN,
      levelId: "L1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 2 * IN, material: "copper" },
      elevationMm: 2700,
      system,
      points: [pt(X0, Y), pt(X0 + 3000, Y)],
    },
    {
      type: "route_run",
      idPrefix: SHORT_TAKEOFF_BRANCH,
      levelId: "L1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 1 * IN, material: "copper" },
      elevationMm: 2700,
      system,
      points: [pt(X0 + 1000, Y - 1600), pt(X0 + 1000, Y - 30)],
    },
    { type: "stretch_to_side", from: { elementId: `${SHORT_TAKEOFF_BRANCH}-s1`, port: "end" }, onto: `${SHORT_TAKEOFF_MAIN}-s1`, idPrefix: SHORT_TAKEOFF_JOIN },
  ];
}

/** The view and viewport, with every element the join made kept to that one view. Run after `showcaseShortTakeoffRuns`. */
export function showcaseShortTakeoffSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p001-short-takeoff";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && /^p001-takeoff-/.test(el.id))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-001 Short Takeoff", description: "The short branch joined to its main, shown only on P-001.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: SHORT_TAKEOFF_VIEW,
      name: "Short pipe takeoff",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 300, Y - 1700), max: pt(X0 + 3300, Y + 500) },
      props: { level: "Level 1", discipline: "plumbing", scale: 25, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    { type: "place_viewport", viewportId: SHORT_TAKEOFF_VIEWPORT, sheetId: "sheet-p001", viewId: SHORT_TAKEOFF_VIEW, center: { x: 595, y: 527 }, scale: 25 },
  ];
}
