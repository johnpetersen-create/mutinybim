// SPDX-License-Identifier: Apache-2.0
import type { BimElement, Command, ModelState } from "@permitzip/bim-kernel";
import { DOOR_HANDOVER_SHEET_ID, openingRatingShortfalls, RATING_SWAP_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { SHOWCASE_CEILING_LEVEL } from "./branch-merge-into-showcase";

/**
 * Sheet A-1140 (#2324): a door type swap read against every rating. An
 * isolated interior partition (the Showcase's 5" acoustic gypsum type, STC 45)
 * hosts a 45-minute STC 45 hollow-metal door. The block on the sheet compares
 * that door with a fire-only 45-minute type: the fire rating is kept, the STC
 * is lost. Nothing on the sheet is written at seed time: the block is built
 * from the door, its type, the proposed type and the host wall each time it
 * is drawn, so editing any of them reprints it. A plan and an elevation
 * show the door in its wall.
 *
 * Door RS2 beside it already has the fire-only type. The model check
 * architecture.opening_rating_below_wall flags it: the wall is STC 45, the
 * door has no sound class. A note prints what the check reads.
 *
 * A second live block is the door handover review of RS2: the door
 * schedule's RATING cell, the door's ratings, the wall's and its type's, and
 * the building code the Showcase records (IBC 2021), with what to look at.
 */

export const RATING_SWAP_SHEET = "sheet-a1140-rating-swap";
export const RATING_SWAP_BLOCK = "calc-a1140-rating-swap";
export const RATING_SWAP_GROUP = "group-a1140-rating-swap";
export const EXCLUDE_RATING_SWAP = { path: "group_id", op: "not_equals", value: RATING_SWAP_GROUP } as const;
export const RATING_SWAP_PLAN = "view-a1140-rating-swap";
export const RATING_SWAP_ELEVATION = "view-a1140-rating-swap-elevation";
export const RATING_SWAP_WALL = "rating-swap-wall";
export const RATING_SWAP_DOOR = "rating-swap-door";
/** The door's type now, and the fire-only type the block proposes. */
export const RATING_SWAP_DOOR_TYPE = "type-door-hm-45-stc45";
export const RATING_SWAP_PROPOSED_TYPE = "type-door-hm-45";
/** A second door in the same wall, already of the fire-only type: the model check flags it. */
export const RATING_CHECK_DOOR = "rating-check-door";
export const RATING_CHECK_NOTE = "note-a1140-rating-check";
/** The door handover review of RS2: its schedule cell, its wall's ratings and the recorded building code side by side. */
export const DOOR_HANDOVER_BLOCK = "calc-a1140-door-handover";

const H1 = 3658; // 12 ft, as Level 1's walls.

export function showcaseRatingSwap(): readonly Command[] {
  return [
    // The example states an acoustic rating for this assembly alone.
    { type: "create_element_type", typeId: "type-rating-swap-partition", name: 'Interior Partition — STC 45 Acoustic Gypsum', forKinds: ["wall"], values: { "material.layer_set": "architecture.int_partition_gypsum", "material.id": "architecture.gypsum_partition", "architecture.wall_function": "INTERIOR", "architecture.acoustic_rating": "STC 45" } },
    { type: "create_element_type", typeId: RATING_SWAP_DOOR_TYPE, name: "HM Door 3070, 45 min, STC 45", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 45" } },
    { type: "create_element_type", typeId: RATING_SWAP_PROPOSED_TYPE, name: "HM Door 3070, 45 min", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } },
    // Isolated, hidden and demolished before New Construction, like the A-103 type-swap fixtures beside it.
    { type: "create_group", groupId: RATING_SWAP_GROUP, name: "A-1140 Rating swap", defaultVisibility: "hide" },
    {
      type: "create_element", elementId: RATING_SWAP_WALL, levelId: "L1", kind: "wall", typeId: "type-rating-swap-partition",
      placement: { kind: "line", start: { x: -22000, y: 22500 }, end: { x: -18000, y: 22500 } }, size: { heightMm: H1 },
    },
    {
      type: "create_hosted", elementId: RATING_SWAP_DOOR, kind: "opening", openingType: "door", hostId: RATING_SWAP_WALL, s: 2000, side: 1,
      size: { widthMm: 914, heightMm: 2134 }, typeId: RATING_SWAP_DOOR_TYPE, mark: "RS1",
    },
    {
      type: "create_hosted", elementId: RATING_CHECK_DOOR, kind: "opening", openingType: "door", hostId: RATING_SWAP_WALL, s: 3300, side: 1,
      size: { widthMm: 914, heightMm: 2134 }, typeId: RATING_SWAP_PROPOSED_TYPE, mark: "RS2",
    },
    { type: "set_element_phases", ids: [RATING_SWAP_WALL, RATING_SWAP_DOOR, RATING_CHECK_DOOR], phaseCreated: "phase-existing", phaseDemolished: "phase-new" },
    { type: "assign_elements_to_group", groupId: RATING_SWAP_GROUP, ids: [RATING_SWAP_WALL, RATING_SWAP_DOOR, RATING_CHECK_DOOR] },
    {
      type: "create_view", viewId: RATING_SWAP_PLAN, name: "Rating swap: door RS1 in the STC 45 partition", viewType: "floor_plan",
      crop: { min: { x: -22600, y: 21900 }, max: { x: -17400, y: 23600 } },
      props: { level: "Level 1", scale: 48, viewTemplateId: "vt-arch-plan", phaseId: "phase-esc-1", phaseFilterId: "pf-all", groupDisplay: { [RATING_SWAP_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: RATING_SWAP_SHEET, number: "A-1140", name: "DOOR TYPE SWAP RATINGS", discipline: "architecture", group: "Architectural", sortOrder: 1140, titleBlock: "ansi_b_mutinybim" },
    {
      type: "add_field_block", itemId: RATING_SWAP_BLOCK, sheetId: RATING_SWAP_SHEET, at: { x: 180, y: 22 }, textSize: 1.8,
      block: { template: "Type swap ratings", subjectId: RATING_SWAP_DOOR, title: "DOOR RS1: PROPOSED TYPE SWAP (LIVE)", calc: { template: RATING_SWAP_SHEET_ID, options: { typeId: RATING_SWAP_PROPOSED_TYPE } } },
    },
    {
      type: "add_field_block", itemId: DOOR_HANDOVER_BLOCK, sheetId: RATING_SWAP_SHEET, at: { x: 172, y: 112 }, textSize: 1.4,
      block: { template: "Door handover", subjectId: RATING_CHECK_DOOR, title: "DOOR RS2: HANDOVER REVIEW (LIVE)", calc: { template: DOOR_HANDOVER_SHEET_ID } },
    },
    {
      type: "create_view", viewId: RATING_SWAP_ELEVATION, name: "Door RS1, elevation", viewType: "elevation",
      crop: { min: { x: -300, y: -300 }, max: { x: 4600, y: 3900 } },
      props: {
        scale: 96, discipline: "architecture", phaseId: "phase-esc-1", phaseFilterId: "pf-all", groupDisplay: { [RATING_SWAP_GROUP]: "show" },
        // The server merges the G-708 branch demo after seeding. Its duplicate
        // ceiling datum would cross this sheet's title block. Keep L1 Ceiling.
        hiddenElementIds: [SHOWCASE_CEILING_LEVEL],
        section: { start: { x: -22300, y: 21700 }, end: { x: -17700, y: 21700 }, depthMm: 1500, direction: 1, showInDisciplines: ["architecture"] },
      },
    },
    { type: "place_viewport", viewportId: "vp-a1140-rating-swap", sheetId: RATING_SWAP_SHEET, viewId: RATING_SWAP_PLAN, center: { x: 95, y: 150 } },
    // Leave the full handover table above the elevation and its title clear of the title block.
    { type: "place_viewport", viewportId: "vp-a1140-rating-swap-elevation", sheetId: RATING_SWAP_SHEET, viewId: RATING_SWAP_ELEVATION, center: { x: 266, y: 225 } },
    {
      type: "create_text_note", itemId: "note-a1140-rating-swap", ownerId: RATING_SWAP_SHEET, at: { x: 19, y: 22 }, width: 150, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A DOOR TYPE SWAP, CHECKED AGAINST EVERY RATING", bold: true }] },
        { runs: [{ text: "Door RS1 is a 45-minute, STC 45 hollow-metal door in the interior partition type (acoustic gypsum, STC 45). The proposed type keeps the 45-minute fire rating but has no sound class." }] },
        { runs: [{ text: "The block reads fire resistance, smoke barrier and sound class the same way: the door's own value, else its type's. It prints each rating now and with the proposed type, the host wall's ratings, and what the swap would lose. Here it loses the STC." }] },
        { runs: [{ text: "The block is live. Edit the door, its type, the proposed type or the wall and it reprints. Nothing is retyped. Below: door RS1 in plan and in elevation." }] },
        { runs: [{ text: "Run building.ratings for door rating-swap-door with typeId type-door-hm-45 to get the same rows. The door-type-ratings example keeps a door whose swap would drop its STC and retypes one whose swap keeps both." }] },
      ],
    },
  ];
}

/** What architecture.opening_rating_below_wall reads for RS1 and RS2, in the words its finding uses. */
export function ratingCheckLines(elements: Readonly<Record<string, BimElement>>): string[] {
  const wall = elements[RATING_SWAP_WALL];
  if (wall?.kind !== "wall") throw new Error("A-1140 needs the rating swap wall.");
  return [RATING_SWAP_DOOR, RATING_CHECK_DOOR].map((id) => {
    const door = elements[id];
    if (door?.kind !== "opening") throw new Error(`A-1140 needs door ${id}.`);
    const short = openingRatingShortfalls(elements, door, wall);
    return short.length === 0
      ? `${door.mark}: not flagged. It matches the wall in every kind the check compares.`
      : `${door.mark}: flagged. ${short.map(({ wall: w, opening: o }) => `${w.label}: ${o.text ?? "not rated"}, wall ${w.text}`).join("; ")}.`;
  });
}

/** A-1140's note on the model check, from the model as seeded so far. */
export function showcaseRatingCheckNote(model: ModelState): readonly Command[] {
  return [{
    type: "create_text_note", itemId: RATING_CHECK_NOTE, ownerId: RATING_SWAP_SHEET, at: { x: 19, y: 195 }, width: 150, textSize: 2.4,
    paragraphs: [
      { runs: [{ text: "MODEL CHECK: DOOR OR WINDOW RATED BELOW ITS WALL", bold: true }] },
      { runs: [{ text: "architecture.opening_rating_below_wall compares each door and window with the wall it sits in, kind by kind, through the same rating read: sound class, smoke barrier and any add-on's kind. Fire is left to the rating table, since a code lets a door in a rated wall be rated lower." }] },
      { runs: [{ text: "Door RS2 already has the fire-only type." }] },
      ...ratingCheckLines(model.elements).map((text) => ({ runs: [{ text }] })),
    ],
  }];
}
