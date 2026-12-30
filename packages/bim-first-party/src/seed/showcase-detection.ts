// SPDX-License-Identifier: Apache-2.0
import { ceilingHeightAt, asElementId, lengthText, spaceAt, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { detectionReview, type DetectionAnswer, type DetectionProblem } from "@permitzip/bim-pack-electrical";

/** E-943 (#228): smoke and CO devices in two Level 1 rooms, against requirements made up for the example. The alarm is hidden in every other view. */
export const DETECTION_SHEET = "sheet-e943";
const GROUP = "group-e943", PLAN = "view-e943-plan", ALARM = "e943-ca-1";
const FT = 304.8;
const SPOT = { x: Math.round(41 * FT), y: Math.round(12 * FT) };
/** Below the ceiling, to the alarm's placement point. */
const DROP_MM = 40;
const COMBO: PartTypeDefinition = {
  familyName: "Combination smoke and CO alarm", typeName: "Sample", category: "electrical_device",
  typeParams: [{ name: "fire_alarm_senses", label: "Senses", kind: "text" }, { name: "fire_alarm_listing", label: "Listing, as the product states it", kind: "text" }],
  typeValues: { fire_alarm_senses: "smoke, co", fire_alarm_listing: "Example listing" }, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "cylinder", center: [0, 0, 0], radius: 70, height: 40, axis: "z" }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 150, pen: "medium" }, { kind: "circle", center: [0, 0], radius: 75, fill: "solid" }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

export function showcaseDetection(model: ModelState): readonly Command[] {
  const ceiling = ceilingHeightAt(model.elements, asElementId("L1"), SPOT);
  if (!ceiling) throw new Error("Showcase: E-943 needs the studio's ceiling");
  return [
    { type: "create_group", groupId: GROUP, name: "E-943 Smoke and CO devices", defaultVisibility: "hide" },
    { type: "place_part", partId: ALARM, typeId: "showcase:combination-alarm@1", partType: COMBO, levelId: "L1", position: SPOT, offsetMm: ceiling.heightMm - DROP_MM, mark: "CA-1" },
    { type: "assign_elements_to_group", ids: [ALARM], groupId: GROUP },
  ];
}

/** The requirement on the sheet, made up for the example. */
export function showcaseDetectionReview(model: ModelState) {
  const studio = spaceAt(model.elements, asElementId("L1"), SPOT);
  if (!studio) throw new Error("Showcase: E-943's alarm is in no space");
  return detectionReview(model.elements, [studio.id, "sp-103"].map((spaceId) => ({ spaceId, senses: ["smoke", "co"] as const, source: "Example owner standard, rev A", belowCeilingMaxMm: Math.round(FT), fromWallMinMm: 100 })));
}

const WHY: Readonly<Record<DetectionProblem, string>> = {
  too_close_to_ceiling: "too close to the ceiling", too_far_below_ceiling: "too far below the ceiling", too_close_to_wall: "too close to a wall", listing_not_stated: "no listing stated",
  no_ceiling_over_it: "no ceiling over it", sloped_ceiling: "under a sloped ceiling", no_single_outline: "in a space with no single outline",
};
function line(a: DetectionAnswer): string {
  if (a.status === "as_stated") return `agrees, ${a.meets.length} of ${a.needed}.`;
  if (!a.others.length) return `doesn't agree. No device for it in the room.`;
  return `${a.status === "unknown" ? "can't be told" : "doesn't agree"}. ${a.others.map((d) => `${d.mark}: ${d.problems.map((p) => WHY[p]).join(", ")}`).join("; ")}.`;
}

/** Run after `showcaseDetection`. */
export function showcaseDetectionSheet(model: ModelState): readonly Command[] {
  const review = showcaseDetectionReview(model);
  return [
    {
      type: "create_view", viewId: PLAN, name: "Smoke and CO devices", viewType: "floor_plan", crop: { min: { x: Math.round(17 * FT), y: -300 }, max: { x: Math.round(44 * FT), y: Math.round(29 * FT) } },
      props: { level: "Level 1", discipline: "electrical", scale: 36, groupDisplay: { [GROUP]: "show" }, hiddenCategories: ["grids", "lighting_fixtures", "air_terminal", "run_labels", "opening_tags", "equipment", "electrical_equipment"] },
    },
    { type: "create_sheet", sheetId: DETECTION_SHEET, number: "E-943", name: "SMOKE AND CO DEVICES", discipline: "electrical", group: "Electrical", sortOrder: 943 },
    { type: "place_viewport", viewportId: "vp-e943-plan", sheetId: DETECTION_SHEET, viewId: PLAN, center: { x: 400, y: 330 } },
    {
      type: "create_text_note", itemId: "note-e943", ownerId: DETECTION_SHEET, at: { x: 110, y: 90 }, width: 580, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "SMOKE AND CO DEVICES AGAINST A STATED REQUIREMENT", bold: true }] },
        { runs: [{ text: `The example asks for smoke and CO sensing in each room, within ${lengthText(Math.round(FT), "imperial")} of the ceiling. It isn't a code rule.` }] },
        ...review.requirements.map((a) => ({ runs: [{ text: `${a.space}, ${a.sense === "co" ? "CO" : "smoke"}: `, bold: true }, { text: line(a) }] })),
        { runs: [{ text: "fireAlarm.detection checked this when the Showcase was built. Spacing, coverage and circuits aren't part of it." }] },
      ],
    },
  ];
}
