// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { DOOR_CLEARANCE_CABINET_TYPE } from "./showcase-door-clearance";
import { RECORDED_FINDING_GAME } from "./showcase-finding-game.recorded";

export const FINDING_GAME_VIEW = "view-g458-finding-game";
const sheetId = "sheet-g458-finding-game";
const planId = "view-g458-finding-game-plan";
/** Samples, so the building's own schedules leave them out. */
export const EXCLUDE_FINDING_GAME = { path: "group_id", op: "not_equals", value: "group-g458-finding-game" } as const;
const groupId = EXCLUDE_FINDING_GAME.value;
const FLOOR = "showcase-finding-floor";
const PLAIN = "showcase-finding-cabinet";
// P-109's sample: two doors with something in the way, on purpose.
const P109 = "group-p109-door-clearance";
const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(300_000 + xFt * FT), y: Math.round(262_000 + yFt * FT) });

/** A floor to walk on at P-109's two doors, and a cabinet in nobody's way. Run after that sheet. */
export const findingGameGround: readonly Command[] = [
  {
    type: "create_element", elementId: FLOOR, levelId: "L1", kind: "slab",
    placement: { kind: "area", outline: [at(-4, -6), at(18, -6), at(18, 20), at(-4, 20)] }, size: { thicknessMm: 150 },
  },
  { type: "place_part", partId: PLAIN, typeId: DOOR_CLEARANCE_CABINET_TYPE, levelId: "L1", position: at(13.5, 17), mark: "G458-C1", discipline: "architecture" },
];

/** G-458: a walk game `games.fromFindings` made of what the checks find on P-109. Run after that sheet. It adds no mistake of its own. */
export function showcaseFindingGameSheet(): readonly Command[] {
  const show = { discipline: "general", groupDisplay: { [groupId]: "show", [P109]: "show" } } as const;
  const stands = RECORDED_FINDING_GAME.flatMap((c) => (c.type === "place_part" ? [c.partId] : []));
  return [
    { type: "create_group", groupId, name: "G-458 Game from findings", description: "Call stands at P-109's doors; show on their own views only.", defaultVisibility: "hide" },
    ...findingGameGround,
    ...RECORDED_FINDING_GAME,
    { type: "assign_elements_to_group", groupId, ids: [FLOOR, PLAIN, ...stands] },
    // A game's own view shows the whole model. This one is printed, so it keeps to its box.
    { type: "set_view_properties", viewId: FINDING_GAME_VIEW, props: { ...show, visualStyle: "shaded_edges", cropView: true } },
    {
      type: "set_3d_view_camera", viewId: FINDING_GAME_VIEW,
      camera: { eye: { ...at(38, 24), z: 10_500 }, target: { ...at(7, 7), z: 700 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 9000 },
    },
    { type: "set_3d_crop_box", viewId: FINDING_GAME_VIEW, box: { center: { ...at(7, 7), z: 1400 }, halfSize: { x: 3500, y: 4300, z: 1700 }, rotationDeg: 0 } },
    { type: "create_view", viewId: planId, name: "Mistakes at two doors, plan", viewType: "floor_plan", crop: { min: at(-5, -7), max: at(19, 21) }, props: { ...show, level: "Level 1", scale: 48 } },
    { type: "create_sheet", sheetId, number: "G-458", name: "GAME FROM FINDINGS", discipline: "general", group: "Coordination", sortOrder: 8458, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g458-finding-game", ownerId: sheetId, at: { x: 22, y: 20 }, width: 312, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "A GAME MADE FROM THE MODEL'S OWN FINDINGS", bold: true }] },
        { runs: [{ text: "The checks report two things in the way of the doors on P-109. games.fromFindings put a stand by each, one by a mistake its author saw and no check looks for (a cabinet in full view of the entry), and one by a thing no finding names. Open the 3D view, start a walk and call the stands that are by something wrong: a right call says what the matter is, a wrong one costs points. The stands cause no finding, and leave the way past open. Made again after a fix, that stand goes and the others keep their numbers. The find-the-mistakes script makes one on any level, or builds a small plant room to try it in. The find-the-mistakes-questions script turns the numbers people called into questions." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g458-walk", sheetId, viewId: FINDING_GAME_VIEW, center: { x: 104, y: 150 }, scale: 76 },
    { type: "place_viewport", viewportId: "vp-g458-plan", sheetId, viewId: planId, center: { x: 254, y: 150 }, scale: 72 },
  ];
}
