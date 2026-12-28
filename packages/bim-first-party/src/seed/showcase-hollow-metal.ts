// SPDX-License-Identifier: Apache-2.0
import { OPENING_SILL_KEY, type Command } from "@permitzip/bim-kernel";
import {
  HOLLOW_METAL_APART_X, HOLLOW_METAL_DEFAULT, hollowMetalDetail, hollowMetalSheetCommands, hollowMetalSheetId, hollowMetalViewIds, type HollowMetalOpening,
} from "@permitzip/bim-pack-architecture";

/**
 * G-460: one hollow metal opening from one set of inputs. The door in its wall, the same frame taken apart, its steel
 * laid flat, and the drawings a shop would work from. The Architecture add-on makes the drawing, so the sheet follows
 * when someone changes the wall (`hollowMetalWallChange`).
 */

const KEY = "g460", STEM = "showcase-hollow-metal";
/** Samples, so the building's own schedules leave them out. */
export const HOLLOW_METAL_GROUP = "group-g460-hollow-metal";
/** The hole in the wall, never shown: the wall stays cut, and the hole's own lines stay off the jamb detail. */
export const HOLLOW_METAL_HOLE_GROUP = "group-g460-hole";
const origin = { x: 60_000, y: 980_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** What the sheet and its tests share. */
export const SHOWCASE_HOLLOW_METAL = {
  origin, sheet: hollowMetalSheetId(KEY), views: hollowMetalViewIds(KEY), wall: `${STEM}-wall`,
  opening: { partId: `${STEM}-opening`, mark: "HM-1" },
  apart: { partId: `${STEM}-apart`, mark: "HM-1 APART", x: HOLLOW_METAL_APART_X },
  /** The prefix of every flat blank and loose piece. */
  piece: `${STEM}-piece`,
} as const;

const FLOOR = { x0: -1900, y0: -4600, x1: 5000, y1: 1400 } as const;
/** `y` is its center line, which stays put whatever it is thick. */
const WALL = { from: -1700, to: 1500, y: 77, height: 2700 } as const;

/** G-460: the opening, the frame taken apart, its steel laid flat, and the drawings and lists worked from one set of inputs. */
export function showcaseHollowMetalSheet(opening: HollowMetalOpening = HOLLOW_METAL_DEFAULT): readonly Command[] {
  const result = hollowMetalDetail(opening);
  if (!result.ok) throw new Error(`The hollow metal opening on G-460: ${result.problems.join(" ")}`);
  const { size } = result.detail, floorId = `${STEM}-floor`, wallId = SHOWCASE_HOLLOW_METAL.wall, holeId = `${STEM}-hole`;
  const { parts, views, sheet } = hollowMetalSheetCommands(result.detail, { key: KEY, stem: STEM, wall: at(0, WALL.y), levelId: "L1", level: "Level 1", groupId: HOLLOW_METAL_GROUP });
  return [
    { type: "create_group", groupId: HOLLOW_METAL_GROUP, name: "G-460 Hollow metal", description: "Synthetic opening; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_group", groupId: HOLLOW_METAL_HOLE_GROUP, name: "G-460 Hole in the wall", description: "Cuts the wall for HM-1. Leave it hidden: the wall stays cut.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(FLOOR.x0, FLOOR.y0), at(FLOOR.x1, FLOOR.y0), at(FLOOR.x1, FLOOR.y1), at(FLOOR.x0, FLOOR.y1)] }, size: { thicknessMm: 150 } },
    { type: "create_element", elementId: wallId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(WALL.from, WALL.y), end: at(WALL.to, WALL.y) }, size: { heightMm: WALL.height, thicknessMm: opening.wall.thicknessMm } },
    { type: "create_hosted", elementId: holeId, kind: "opening", openingType: "opening", hostId: wallId, s: -WALL.from, side: 1, size: { widthMm: size.holeWidth, heightMm: size.holeHeight }, values: { [OPENING_SILL_KEY]: 0 } },
    ...parts,
    { type: "assign_elements_to_group", groupId: HOLLOW_METAL_GROUP, ids: [floorId, wallId, ...parts.map(({ partId }) => partId)] },
    { type: "assign_elements_to_group", groupId: HOLLOW_METAL_HOLE_GROUP, ids: [holeId] },
    ...views,
    { type: "create_sheet", sheetId: SHOWCASE_HOLLOW_METAL.sheet, number: "G-460", name: "HOLLOW METAL FRAME, SHOP DRAWING", discipline: "general", group: "Coordination", sortOrder: 8460 },
    ...sheet,
  ];
}
