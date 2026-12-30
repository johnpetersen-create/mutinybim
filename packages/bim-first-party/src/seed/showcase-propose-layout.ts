// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { proposeRoomLayout, type LayoutItem, type LayoutProposal } from "@permitzip/bim-pack-architecture";
import { showcaseTable } from "./showcase-table";

/**
 * A-1177 (#262): furniture placed by `building.proposeLayout`. The walls, door, column and pieces are saved, in their
 * own group. As on A-1114, the room is drawn in a copy of the model that is never saved, because every whole-building
 * check would count it.
 */
export const PROPOSE_LAYOUT = { sheetId: "sheet-a1177", groupId: "group-a1177", viewId: "view-a1177-plan", tableId: "note-a1177-items", spaceId: "sp-a1177-office", doorId: "a1177-door", name: "a1177" } as const;
const { sheetId, groupId, viewId, tableId, spaceId, doorId, name } = PROPOSE_LAYOUT;
type SeedRunner = (model: ModelState, commands: readonly Command[]) => ModelState;

// Beside the break room of A-1104, well past it.
const at = (x: number, y: number) => ({ x: 440_000 + x, y: 560_000 + y });
const CORNERS = [at(0, 0), at(6200, 0), at(6200, 4200), at(0, 4200)] as const;
const item = (key: string, label: string, count: number, widthMm: number, depthMm: number, heightMm: number, more: Partial<LayoutItem>): LayoutItem =>
  ({ key, label, count, widthMm, depthMm, heightMm, baseMm: 0, place: "wall", clearFrontMm: 0, clearSideMm: 0, ...more });
const ITEMS: readonly LayoutItem[] = [
  item("desk", "Desk", 3, 1500, 750, 740, { clearFrontMm: 900 }),
  item("cabinet", "File cabinet", 1, 900, 450, 1300, { clearFrontMm: 600 }),
  item("table", "Table", 1, 750, 750, 740, { place: "open", clearFrontMm: 300, clearSideMm: 300 }),
];

function shell(): readonly Command[] {
  const ids = ["a1177-wall-s", "a1177-wall-e", "a1177-wall-n", "a1177-wall-w"];
  return [
    ...ids.map((elementId, i): Command => ({
      type: "create_element", elementId, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: CORNERS[i] ?? CORNERS[0], end: CORNERS[(i + 1) % 4] ?? CORNERS[0] }, size: { heightMm: 2700, thicknessMm: 200 },
    })),
    { type: "create_hosted", elementId: doorId, kind: "opening", openingType: "door", hostId: "a1177-wall-s", s: 1100, side: 1, mark: "PL-1", size: { widthMm: 900, heightMm: 2100 }, values: { "architecture.door_operation": "SINGLE_SWING_LEFT" } },
    { type: "create_element", elementId: "a1177-column", kind: "column", levelId: "L1", placement: { kind: "point", position: at(4300, 1500) }, size: { widthMm: 300, depthMm: 300, heightMm: 2700 } },
  ];
}

/** What the read proposes for the office, from a copy of `model` with the room drawn in it. */
export function readShowcaseLayout(model: ModelState, run: SeedRunner): LayoutProposal {
  const copy = run(model, [{ type: "create_space", spaces: [{ spaceId, levelId: "L1", number: "PL-101", name: "OFFICE", outline: [at(100, 100), at(6100, 100), at(6100, 4100), at(100, 4100)] }] }]);
  const got = proposeRoomLayout(copy, { spaceId, name, items: ITEMS, stepMm: 150 });
  if ("refused" in got) throw new Error(`Showcase A-1177: ${got.refused}`);
  return got;
}

export function showcaseProposeLayout(model: ModelState, run: SeedRunner): readonly Command[] {
  const built = shell();
  const got = readShowcaseLayout(run(model, built), run);
  if (got.status !== "found") throw new Error(`Showcase A-1177: ${got.status}`);
  const pieces = got.pieces.map((p): Command => {
    const of = ITEMS.find((i) => i.key === p.item);
    if (!of) throw new Error(`Showcase A-1177: ${p.item}`);
    return {
      type: "create_element", elementId: p.id, kind: "component", category: p.item === "cabinet" ? "casework" : "furniture", levelId: "L1", label: of.label,
      placement: { kind: "point", position: { x: Math.round(p.at.x), y: Math.round(p.at.y) }, rotationDeg: Math.round(p.rotationDeg) }, size: { widthMm: of.widthMm, depthMm: of.depthMm, heightMm: of.heightMm },
    };
  });
  const ids = [...built, ...pieces].flatMap((c) => ("elementId" in c && typeof c.elementId === "string" ? [c.elementId] : []));
  const words: Readonly<Record<string, string>> = { outside_room: "outside the room", body: "a wall or column", piece: "another piece", door_swing: "the door's swing", door_path: "the door's clear path", part_clearance: "a part's clear zone", unread: "something unread" };
  return [
    ...built, ...pieces,
    { type: "create_group", groupId, name: "A-1177 Proposed layout", description: "Synthetic office shown only on A-1177.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view", viewId, name: "Proposed office layout", viewType: "floor_plan", crop: { min: at(-400, -400), max: at(6600, 4600) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId, number: "A-1177", name: "PROPOSED ROOM LAYOUT", discipline: "architecture", group: "Architectural", sortOrder: 1177, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1177-plan", sheetId, viewId, center: { x: 98, y: 130 }, scale: 48 },
    showcaseTable(sheetId, tableId, 2.2, 205, 78, 125, "PLACES TRIED", [
      "Item | Wanted | Tried | Fit alone | Most often stopped by",
      ...got.items.map((i) => [ITEMS.find((x) => x.key === i.item)?.label ?? i.item, i.wanted, i.tried, i.fits, words[i.against[0]?.what ?? ""] ?? "nothing"].join(" | ")),
    ]),
    {
      type: "create_text_note", itemId: "note-a1177", ownerId: sheetId, at: { x: 205, y: 125 }, width: 125, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "FURNITURE PLACED BY building.proposeLayout", bold: true }] },
        { runs: [{ text: "Each piece was given a place where the layout check finds it clear and nothing stands in the floor it needs. It is the first arrangement found, not the best one." }] },
        { runs: [{ text: "Sizes and clear distances are made up, and no code is applied. It proposes. A person looks at the preview before the pieces are placed." }] },
        { runs: [{ text: "Running it again keeps these pieces where they stand. The table is from when the Showcase was built. Example: propose-room-layout." }] },
      ],
    } as Command,
  ];
}
