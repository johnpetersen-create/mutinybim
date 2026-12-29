// SPDX-License-Identifier: Apache-2.0
import { floorRoomCoverage, lengthText, type Command, type FloorRoomCoverage, type Level, type ModelState } from "@permitzip/bim-kernel";

/**
 * G-468 (#2322): room coverage on a slab that is not a box. The saved
 * Level 2 floor slab has a stair opening, two round pipe bores and two
 * rooftop unit openings cut through it. building.floorRoomCoverage used to
 * refuse it as "not a flat rectangle without holes"; it now takes the
 * openings out of the floor area and reads the three Level 2 spaces against
 * what is left. The fourth Level 2 space sits on the terrace slab and is
 * reported as outside this one.
 *
 * The same read in contact mode (horizontal_contact) compares each room's
 * modeled floor with the slab's flat top instead of its level. Read with the
 * Level 1 reception space below, plan mode leaves that space out only as
 * "another level"; contact mode says how far below the slab top its floor is.
 *
 * The note's figures come from the read on the seeded model, not typed in.
 */
export const FLOOR_COVERAGE_SHEET = "sheet-g468-floor-coverage";
export const FLOOR_COVERAGE_PLAN = "view-g468-plan";
export const FLOOR_COVERAGE_NOTE = "note-g468-floor-coverage";
export const FLOOR_COVERAGE_SLAB = "slab-l2-main";
/** The three spaces on the slab, then the terrace space that is not. */
export const FLOOR_COVERAGE_SPACES = ["sp-201", "sp-202", "sp-203", "sp-204"] as const;
/** The Level 1 space under the slab, read in contact mode beside the four Level 2 spaces. */
export const FLOOR_CONTACT_BELOW = "sp-103";

const FT = 304.8;
const M2_PER_FT2 = 0.09290304;

/** The read the sheet prints. */
export function showcaseFloorCoverageRead(model: ModelState): FloorRoomCoverage {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  return floorRoomCoverage(model.elements, FLOOR_COVERAGE_SLAB, FLOOR_COVERAGE_SPACES, levels);
}

/** The contact-mode read the sheet prints: the four Level 2 spaces and the Level 1 space below. */
export function showcaseFloorContactRead(model: ModelState): FloorRoomCoverage {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  return floorRoomCoverage(model.elements, FLOOR_COVERAGE_SLAB, [...FLOOR_COVERAGE_SPACES, FLOOR_CONTACT_BELOW], levels, "horizontal_contact");
}

function contactLines(read: FloorRoomCoverage): string[] {
  if (read.status !== "checked") return [`Not checked: ${read.reason}`];
  const top = read.contactElevation?.value ?? NaN;
  return [
    `Slab top: ${lengthPair(top)} above project zero. Floors there: ${read.checkedRoomIds.join(", ")}, claiming ${areaText(read.coveredArea.value)}.`,
    ...read.excluded.filter((e) => e.code === "vertical_separation").map((e) =>
      `${e.roomId}: floor ${lengthPair(Math.abs(e.verticalGap?.value ?? NaN))} ${(e.verticalGap?.value ?? 0) > 0 ? "above" : "below"} the slab top, not counted.`),
  ];
}

/** "3.658 m (12'-0")", like the areas: metres, then feet and inches. */
export const lengthPair = (m: number) => `${m.toFixed(3)} m (${lengthText(m * 1000, "imperial")})`;

/** "80.42 m² (865.6 sq ft)". */
export const areaText = (m2: number) => `${m2.toFixed(2)} m² (${(m2 / M2_PER_FT2).toFixed(1)} sq ft)`;

function readLines(read: FloorRoomCoverage, grossM2: number): string[] {
  if (read.status !== "checked") return [`Not checked: ${read.reason}`];
  const outside = read.excluded.filter((e) => e.code === "outside").map((e) => e.roomId);
  return [
    `Slab outline: ${areaText(grossM2)}. Openings taken out: ${areaText(grossM2 - read.floorArea.value)}.`,
    `Net floor: ${areaText(read.floorArea.value)}. Claimed by ${read.checkedRoomIds.join(", ")}: ${areaText(read.coveredArea.value)}.`,
    `Unclaimed: ${areaText(read.unclaimed.area.value)} in ${read.unclaimed.regionCount} regions. Claimed twice: ${areaText(read.overlap.area.value)} in ${read.overlap.regionCount} regions.`,
    ...(outside.length ? [`Outside this slab: ${outside.join(", ")} (it sits on the terrace slab).`] : []),
  ];
}

/** G-468's plan, sheet and note, from the model as seeded so far. */
export function showcaseFloorCoverageSheet(model: ModelState): readonly Command[] {
  const slab = model.elements[FLOOR_COVERAGE_SLAB];
  if (slab?.kind !== "slab") throw new Error("G-468 needs the Level 2 floor slab.");
  const outline = slab.placement?.kind === "area" ? slab.placement.outline : slab.outline;
  const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // The slab is a box in plan; its openings are what the read now handles.
  const grossM2 = ((maxX - minX) * (maxY - minY)) / 1e6;
  const read = showcaseFloorCoverageRead(model);
  return [
    {
      type: "create_view", viewId: FLOOR_COVERAGE_PLAN, name: "Level 2 floor slab, its openings and spaces", viewType: "floor_plan",
      crop: { min: { x: minX - 2 * FT, y: minY - 2 * FT }, max: { x: maxX + 2 * FT, y: maxY + 2 * FT } },
      props: { level: "Level 2", scale: 96, viewTemplateId: "vt-arch-plan" },
    },
    { type: "create_sheet", sheetId: FLOOR_COVERAGE_SHEET, number: "G-468", name: "SLAB ROOM COVERAGE", discipline: "general", group: "Coordination", sortOrder: 8468, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g468-plan", sheetId: FLOOR_COVERAGE_SHEET, viewId: FLOOR_COVERAGE_PLAN, center: { x: 85, y: 140 } },
    {
      type: "create_text_note", itemId: FLOOR_COVERAGE_NOTE, ownerId: FLOOR_COVERAGE_SHEET, at: { x: 185, y: 50 }, width: 135, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: ROOM COVERAGE ON A SLAB WITH OPENINGS", bold: true }] },
        { runs: [{ text: "building.floorRoomCoverage reads which part of a slab no room claims and where rooms overlap. It used to check only flat rectangles without openings, so this slab was not checked." }] },
        { runs: [{ text: "It now reads any straight-edged slab: notched, with openings, with diagonal edges or sloped in one plane. Openings come out of the floor area. The two round pipe bores are read as their 64-sided outlines." }] },
        { runs: [{ text: `Read of ${FLOOR_COVERAGE_SLAB} with ${FLOOR_COVERAGE_SPACES.join(", ")}:`, bold: true }] },
        ...readLines(read, grossM2).map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: `Contact mode, adding ${FLOOR_CONTACT_BELOW} on Level 1 below:`, bold: true }] },
        { runs: [{ text: "Plan mode only says a room is on another level. Contact mode compares each room's modeled floor with the slab's flat top, on any level." }] },
        ...contactLines(showcaseFloorContactRead(model)).map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "Run it: the floor-room-coverage example with showcase on reads this slab without editing. Off, it builds an L-shaped, a diagonal and a sloped slab and reads each. The floor-room-contact example with showcase on prints both modes." }] },
      ],
    },
  ];
}
