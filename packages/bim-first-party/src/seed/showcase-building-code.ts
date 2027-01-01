// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { BUILDING_CODE_CHECKS, CODE_EDITION, NO_SECTION, reviewBuildingCode, type CodeCheckItem } from "@permitzip/bim-pack-architecture";

/**
 * A-1080: a two-tier open parking deck checked against the building code
 * (IBC 2021 406 parking garages, 1015 guards), beside the Showcase's own
 * U stair (1011). Its sheet prints what the architecture pack's rules
 * measure, so the same results show in the Showcase's lint findings.
 */
const FT = 304.8;
const IN = 25.4;
const GROUP = "group-a1080-building-code";
const VIEW = "view-a1080-building-code";
const SHEET = "sheet-a1080-building-code";
const DECKS = ["a1080-deck-p1", "a1080-deck-p2"] as const;
/** The Showcase's own stair: its results print on the sheet too. */
const STAIR = "stair-main";

// Clear of the campus and of every other witness.
const placed = (xFt: number, yFt: number) => ({ x: Math.round(300_000 + xFt * FT), y: Math.round(-300_000 + yFt * FT) });

export function showcaseBuildingCodeGarage(): readonly Command[] {
  const ids: string[] = [];
  const deck = (elementId: string, levelId: string, mark: string): Command => {
    ids.push(elementId);
    return {
      type: "create_element", elementId, kind: "slab", levelId, classId: "struct.floor_deck",
      placement: { kind: "area", outline: [placed(0, 0), placed(60, 0), placed(60, 40), placed(0, 40)] },
      size: { thicknessMm: Math.round(10 * IN) },
      values: { mark, "struct.occupancy": "parking_garage" },
    };
  };
  // A utility soffit hung under a deck: its top at the deck's underside. Not framing, so the load path doesn't read it.
  const soffit = (elementId: string, x0Ft: number, x1Ft: number, depthIn: number, mark: string): Command => {
    ids.push(elementId);
    return {
      type: "create_element", elementId, kind: "slab", levelId: "L2",
      placement: { kind: "area", outline: [placed(x0Ft, 4), placed(x1Ft, 4), placed(x1Ft, 36), placed(x0Ft, 36)] },
      baseOffsetMm: -Math.round(10 * IN),
      size: { thicknessMm: Math.round(depthIn * IN) },
      values: { mark },
    };
  };
  const wall = (elementId: string, levelId: string, a: readonly [number, number], b: readonly [number, number], heightIn: number): Command => {
    ids.push(elementId);
    return {
      type: "create_element", elementId, kind: "wall", levelId,
      placement: { kind: "line", start: placed(a[0], a[1]), end: placed(b[0], b[1]) },
      size: { heightMm: Math.round(heightIn * IN), thicknessMm: Math.round(8 * IN) },
    };
  };
  const cmds: Command[] = [
    { type: "create_group", groupId: GROUP, name: "A-1080 Parking Garage Code Check", description: "Two parking decks checked against IBC 2021 406 and 1015, shown only on A-1080.", defaultVisibility: "hide" },
    deck(DECKS[0], "L1", "PARKING DECK P1"),
    deck(DECKS[1], "L2", "PARKING DECK P2"),
    // Under P2 (12'-0" floor to floor, 10 in deck): a utility soffit 4 ft wide and 4'-6" deep leaves 6'-8".
    soffit("a1080-soffit", 38, 42, 54, "UTILITY SOFFIT"),
    // Tier P1: closed east and west, 7'-8" walls north and south.
    wall("a1080-wall-p1-w", "L1", [0, 0], [0, 40], 134),
    wall("a1080-wall-p1-e", "L1", [60, 0], [60, 40], 134),
    wall("a1080-wall-p1-s", "L1", [0, 0], [60, 0], 92),
    wall("a1080-wall-p1-n", "L1", [0, 40], [60, 40], 92),
    // Deck P2: 42 in spandrels east, west and south; a 2'-0" curb north.
    wall("a1080-wall-p2-w", "L2", [0, 0], [0, 40], 42),
    wall("a1080-wall-p2-e", "L2", [60, 0], [60, 40], 42),
    wall("a1080-wall-p2-s", "L2", [0, 0], [60, 0], 42),
    wall("a1080-wall-p2-n", "L2", [0, 40], [60, 40], 24),
  ];
  return [
    ...cmds,
    { type: "assign_elements_to_group", groupId: GROUP, ids },
    {
      type: "create_view", viewId: VIEW, name: "Parking deck P2 code check", viewType: "floor_plan",
      crop: { min: placed(-2, -6), max: placed(62, 46) },
      props: { level: "Level 2", discipline: "architecture", scale: 128, groupDisplay: { [GROUP]: "show" } },
    },
  ];
}

const LABEL: Readonly<Record<string, string>> = { [DECKS[0]]: "Deck P1", [DECKS[1]]: "Deck P2", [STAIR]: "Stair" };
const line = (i: CodeCheckItem): string =>
  `${i.status.toUpperCase()} ${i.section === NO_SECTION ? "" : `${i.section.replace(`${CODE_EDITION} `, "")} `}(${LABEL[i.elementIds[0] ?? ""] ?? i.elementIds[0]}) ${i.message}`;

/** The sheet, its note worked out from the model with the code's limits. */
export function showcaseBuildingCodeSheet(model: ModelState): readonly Command[] {
  const defaults = new Map(BUILDING_CODE_CHECKS.map((c) => [c.id, Object.fromEntries(Object.entries(c.params).map(([k, p]) => [k, p.default]))]));
  const items = reviewBuildingCode(model, { params: (id) => defaults.get(id) ?? {}, ids: [...DECKS, STAIR] });
  const fails = items.filter((i) => i.status === "fail");
  const passes = items.filter((i) => i.status === "pass" && (i.rule.startsWith("architecture.garage_") || i.subject === "flight 1"));
  const unverified = items.filter((i) => i.status === "unverified");
  const rows = [
    ...fails.map(line),
    ...passes.map(line),
    ...unverified.slice(0, 2).map(line),
    ...(unverified.length > 2 ? [`UNVERIFIED: ${unverified.length - 2} more stair edges with no guard modelled (railings would be measured).`] : []),
  ];
  return [
    {
      type: "create_sheet", sheetId: SHEET, number: "A-1080", name: "BUILDING CODE CHECK", discipline: "architecture",
      group: "Architectural", sortOrder: 1080, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1080-building-code", ownerId: SHEET, at: { x: 19, y: 20 },
      width: 165, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: `${CODE_EDITION} GEOMETRY CHECK: STAIRS, GUARDS, PARKING`, bold: true }] },
        { runs: [{ text: "Measured by the architecture rules (checks.buildingCode, or architecture.* in checks.rules). Each limit is a rule parameter: checks.configureRules sets the project's value. Geometry only, not a code review." }] },
        ...rows.map((text) => ({ runs: [{ text }] })),
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1080-building-code", sheetId: SHEET, viewId: VIEW, center: { x: 263, y: 140 }, scale: 128, title: "none" },
  ];
}
