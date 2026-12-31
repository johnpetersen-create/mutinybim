// SPDX-License-Identifier: Apache-2.0
import { frameShiftMm, type Command, type ModelState } from "@permitzip/bim-kernel";

// P-164 (#414): a synthetic trunk filed on Level 1, away from the campus, that takes two drains filed on Level 2.
const FT = 304.8;
const X0 = 1_400_000;
const Y0 = 1_620_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
export const CROSS_LEVEL_SYSTEM = "sys-p164-drain";
const GROUP = "group-p164-cross-level";
const SHEET = "sheet-p164";
const VIEW = "view-p164-plan";
const SECTION = "view-p164-section";
export const CROSS_LEVEL_TRUNK = "p164-trunk-s1";
const pvc4 = { shape: "pipe", nominalMm: 101.6, material: "pvc" } as const;
const drain = { type: "route_run", domain: "pipe", size: pvc4, system: { id: CROSS_LEVEL_SYSTEM, kind: "sanitary", name: "Synthetic drains across levels (P-164)" }, slopeInPerFt: 0.125 } as const;

/** The trunk near the top of Level 1, and an open drain on Level 2 that hangs below its own floor. */
export function showcaseCrossLevelRuns(): readonly Command[] {
  // 18 ft at 1/8" per ft brings the Level 2 drain down to the trunk's own height where they meet.
  const looseMm = -(23 / 12) * FT;
  return [
    { ...drain, idPrefix: "p164-trunk", levelId: "L1", elevationMm: 10 * FT, points: [at(0, 30), at(0, 0)] },
    { ...drain, idPrefix: "p164-loose", levelId: "L2", elevationMm: looseMm, points: [at(-18, 20), at(-6, 20)] },
  ];
}

/** Both joins: a branch drawn from the trunk on Level 2 with no height given, and the open end joined by naming the trunk. */
export function showcaseCrossLevelJoins(): readonly Command[] {
  return [
    { ...drain, idPrefix: "p164-branch", levelId: "L2", from: { kind: "run_branch", segmentId: CROSS_LEVEL_TRUNK }, points: [at(0, 9), at(12, 21)] },
    { type: "connect_into", idPrefix: "p164-join", from: [{ elementId: "p164-loose-s1", port: "end" }], into: CROSS_LEVEL_TRUNK },
  ];
}

export function showcaseCrossLevelSheet(model: ModelState): readonly Command[] {
  const pieces = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === CROSS_LEVEL_SYSTEM);
  const trunk = model.elements[CROSS_LEVEL_TRUNK];
  const branch = model.elements["p164-branch-s1"];
  if (trunk?.kind !== "run_segment" || branch?.kind !== "run_segment" || trunk.levelId !== "L1" || branch.levelId !== "L2" || trunk.branches.length !== 2) throw new Error("P-164: the Level 1 trunk should take both Level 2 drains");
  const feet = (mm: number) => `${(mm / FT).toFixed(2)} ft`;
  const above1 = branch.start.z + frameShiftMm(model.elements, "L2", "L1");
  return [
    { type: "create_group", groupId: GROUP, name: "P-164 Drains joined across levels", description: "Separate synthetic drains; shown only on P-164.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: pieces.map((e) => e.id), groupId: GROUP },
    { type: "create_view", viewId: VIEW, name: "Level 2 drains into a Level 1 trunk", viewType: "floor_plan", crop: { min: at(-21, -3), max: at(16, 33) },
      props: { level: "Level 1", discipline: "plumbing", scale: 48, showLineCodes: false, viewTopMm: 20 * FT, groupDisplay: { [GROUP]: "show" } } },
    // South of the trunk's low end, looking north.
    { type: "create_view", viewId: SECTION, name: "Joined at one true height", viewType: "section", crop: { min: { x: 0, y: -FT }, max: { x: 38 * FT, y: 16 * FT } },
      props: { scale: 48, discipline: "plumbing", showLineCodes: false, groupDisplay: { [GROUP]: "show" }, section: { start: at(-21, -2), end: at(17, -2), depthMm: 36 * FT, direction: 1, referencingViewId: VIEW, showInDisciplines: [] } } },
    { type: "create_sheet", sheetId: SHEET, number: "P-164", name: "DRAINS JOINED ACROSS LEVELS", discipline: "plumbing", group: "Plumbing", sortOrder: 664 },
    { type: "place_viewport", viewportId: "vp-p164-plan", sheetId: SHEET, viewId: VIEW, center: { x: 230, y: 330 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p164-section", sheetId: SHEET, viewId: SECTION, center: { x: 570, y: 330 }, scale: 48 },
    { type: "create_text_note", itemId: "note-p164-cross-level", ownerId: SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "TWO LEVEL 2 DRAINS JOINED TO A LEVEL 1 TRUNK", bold: true }] },
        { runs: [{ text: `The trunk belongs to Level 1 and both drains belong to Level 2. The branch at right leaves the trunk ${feet(above1)} above Level 1, which is ${feet(-branch.start.z)} below Level 2: two numbers for one height.` }] },
        { runs: [{ text: "It was drawn from the trunk with no height given, so it took the trunk's. The drain at left was already there with an open end and was joined by naming the trunk. The trunk didn't move, and every pipe kept its level." }] },
        { runs: [{ text: "Run the cross-level-branch script to try it. These are synthetic pieces, not a complete drainage system." }] },
      ] },
  ];
}
