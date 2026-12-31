// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { fallHazardPlanSheetCommands, fallHazards, type FallHazardReport } from "@permitzip/bim-pack-architecture";

/**
 * A-1081: a fall-hazard design review of the main building's Level 2 floor,
 * south terrace and east roof. The guard height (42 in) and the drop (30 in)
 * are the sheet's supplied numbers. The east roof's parapets stand lower
 * than the guard height above the roof, and the rooftop unit and its
 * disconnect sit near those edges; the terrace's glass guard and the floor's
 * walls guard theirs. The plan marks each unguarded run (FH-n) and each
 * opening (FO-n), and lists the 4D stage-by-stage exposure.
 *
 * A-1082: the per-level fall-hazard plan for the upper Roof level (`roof-west-shed`
 * over `deck-roof-west`), built by the same `fallHazardPlanSheetCommands` helper
 * behind `documents.fallHazardSheet`.
 *
 * A design review of what is modelled, not a code check or a safety certification.
 */
const FT = 304.8;
const IN = 25.4;
const VIEW = "view-a1081-fall-hazards";
const SHEET = "sheet-a1081-fall-hazards";
const ROOF_VIEW = "view-a1082-roof-fall-hazards";
const ROOF_SHEET = "sheet-a1082-roof-fall-hazards";
export const SHOWCASE_FALL_HAZARD_IDS = ["slab-l2-main", "slab-l2-terrace", "deck-roof-east", "roof-east-flat"] as const;
export const SHOWCASE_ROOF_FALL_HAZARD_IDS = ["deck-roof-west", "roof-west-shed"] as const;
export const SHOWCASE_FALL_HAZARD_SPEC = { guardHeightMm: 42 * IN, minDropMm: 30 * IN, nearMm: 10 * FT, minOpeningMm: 12 * IN } as const;
export const SHOWCASE_FALL_HAZARD_STAGES = { frame: "stage-main-frame", guards: "stage-main-guards" } as const;
/** The terrace's glass guard, put up in the later stage. */
export const SHOWCASE_FALL_HAZARD_LATE_GUARD = "rail-l2-balcony";
const STAGE_NAMES = { frame: "Main building: frame, floors and east roof", guards: "Main building: terrace guard" } as const;

/**
 * Two undated construction stages for the main building, ordered after the
 * campus stages: the floors and the east roof, then the terrace guard.
 */
export function showcaseFallHazardStages(): readonly Command[] {
  return [
    { type: "add_construction_stage", stageId: SHOWCASE_FALL_HAZARD_STAGES.frame, name: STAGE_NAMES.frame, order: 100 },
    { type: "add_construction_stage", stageId: SHOWCASE_FALL_HAZARD_STAGES.guards, name: STAGE_NAMES.guards, order: 101 },
    { type: "set_construction_stage", elementIds: [...SHOWCASE_FALL_HAZARD_IDS], stageId: SHOWCASE_FALL_HAZARD_STAGES.frame },
    { type: "set_construction_stage", elementIds: [SHOWCASE_FALL_HAZARD_LATE_GUARD], stageId: SHOWCASE_FALL_HAZARD_STAGES.guards },
  ];
}

/** The read the Level 2 sheet prints: the same call as `checks.fallHazards` with the same numbers. */
export function showcaseFallHazardReport(model: ModelState): FallHazardReport {
  return fallHazards(model, { ...SHOWCASE_FALL_HAZARD_SPEC, ids: SHOWCASE_FALL_HAZARD_IDS, byStage: true });
}

/** Sheets A-1081 (Level 2 & east roof, with 4D stage exposure) and A-1082 (upper Roof level plan), worked out from the model. */
export function showcaseFallHazardSheet(model: ModelState): readonly Command[] {
  const l2 = fallHazardPlanSheetCommands(model, {
    sheetId: SHEET,
    viewId: VIEW,
    viewportId: "vp-a1081-fall-hazards",
    noteId: "note-a1081-fall-hazards",
    markPrefix: "a1081",
    number: "A-1081",
    name: "FALL HAZARD REVIEW",
    viewName: "Level 2 fall-hazard review",
    levelId: "L2",
    levelName: "Level 2",
    discipline: "architecture",
    group: "Architectural",
    sortOrder: 1081,
    titleBlock: "ansi_b_mutinybim",
    crop: { min: { x: -500, y: -3000 }, max: { x: 20500, y: 10500 } },
    scale: 128,
    heading: "FALL-HAZARD DESIGN REVIEW: LEVEL 2 AND EAST ROOF",
    spec: { ...SHOWCASE_FALL_HAZARD_SPEC, ids: SHOWCASE_FALL_HAZARD_IDS },
    byStage: true,
  });

  const roof = fallHazardPlanSheetCommands(model, {
    sheetId: ROOF_SHEET,
    viewId: ROOF_VIEW,
    viewportId: "vp-a1082-roof-fall-hazards",
    noteId: "note-a1082-roof-fall-hazards",
    markPrefix: "a1082",
    number: "A-1082",
    name: "ROOF FALL HAZARD PLAN",
    levelId: "ROOF",
    levelName: "Roof",
    discipline: "architecture",
    group: "Architectural",
    sortOrder: 1082,
    titleBlock: "ansi_b_mutinybim",
    crop: { min: { x: -3500, y: -3500 }, max: { x: 14000, y: 12500 } },
    scale: 128,
    heading: "FALL-HAZARD DESIGN REVIEW: UPPER ROOF LEVEL",
    spec: { ...SHOWCASE_FALL_HAZARD_SPEC, ids: SHOWCASE_ROOF_FALL_HAZARD_IDS },
    byStage: false,
  });

  return [...l2.commands, ...roof.commands];
}
