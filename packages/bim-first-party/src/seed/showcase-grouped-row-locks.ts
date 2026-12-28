// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartTypeDefinition, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });

/** A plain proof marker with one editable text parameter, so a grouped schedule row has something to change. */
export const SHOWCASE_GROUPED_ROW_MARKER: PartTypeDefinition = partDefinition("Grouped row lock marker", {
  typeName: "Zone marker",
  typeMark: "ZM",
  category: "generic",
  description: "A proof-only marker whose zone note is edited from one grouped schedule row.",
  typeParams: [],
  typeValues: {},
  instanceParams: [{ name: "zone_note", label: "Zone note", kind: "text", default: "Open office" }],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 100], size: [600, 600, 200] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "grouped-row-lock-marker-1" },
});

/** One row for the three markers (`itemize: false`), so a cell edit asks to change every item on the row. */
export const SHOWCASE_GROUPED_ROW_SCHEDULE: ScheduleDefinitionV2 = {
  name: "ZONE MARKERS (ONE ROW)",
  source: { kind: "classes", classes: ["gen.generic_model"], includeSubclasses: true },
  columns: [
    { id: "type_name", kind: "field", path: "type_name", heading: "TYPE" },
    { id: "count", kind: "field", path: "count", heading: "QTY" },
    { id: "zone_note", kind: "parameter", path: "zone_note", heading: "ZONE" },
  ],
  filters: [{ path: "type_name", op: "equals", value: "Zone marker" }],
  sort: [{ path: "type_name", direction: "asc" }],
  groups: [{ path: "type_name", header: false, footer: false, totals: false }],
  grandTotals: false,
  itemize: false,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "" },
};

/** The same markers one per row (`itemize: true`), so the print shows which zone notes the grouped edit changed. */
export const SHOWCASE_GROUPED_ROW_DETAIL: ScheduleDefinitionV2 = {
  ...SHOWCASE_GROUPED_ROW_SCHEDULE,
  name: "ZONE MARKERS (EACH ITEM)",
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "zone_note", kind: "parameter", path: "zone_note", heading: "ZONE" },
  ],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  itemize: true,
};

/**
 * G-466: a grouped schedule row whose items are partly locked. Editing the ZONE
 * cell changes the two unlocked markers and leaves ZM-2 (locked) as it is.
 */
export function showcaseGroupedRowLocksSheet(): readonly Command[] {
  const typeId = "grouped-row-lock-marker";
  const groupId = "group-g466-grouped-row-locks";
  const viewId = "view-sched-g466-zone-markers";
  const detailViewId = "view-sched-g466-zone-marker-items";
  const sheetId = "sheet-g466-grouped-row-locks";
  const ids = ["zm-1", "zm-2", "zm-3"] as const;
  const zones = ["North", "South", "East"] as const;
  return [
    { type: "save_part_types", label: "Showcase grouped row lock marker", types: [{ typeId, definition: SHOWCASE_GROUPED_ROW_MARKER }] },
    { type: "create_group", groupId, name: "G-466 Grouped Row Lock Proof", description: "Markers listed only on the G-466 schedule.", defaultVisibility: "hide" },
    ...ids.map((partId, i): Command => ({
      type: "place_part",
      partId,
      typeId,
      levelId: "L1",
      position: pt(262_000 + i * 3_000, 250_000),
      mark: partId.toUpperCase(),
      values: { zone_note: zones[i] ?? "" },
    })),
    { type: "assign_elements_to_group", ids: [...ids], groupId },
    { type: "set_element_locks", ids: ["zm-2"], locked: true },
    { type: "create_view", viewId, name: "Zone Markers (One Row)", viewType: "schedule", props: { discipline: "general", scheduleV2: SHOWCASE_GROUPED_ROW_SCHEDULE } },
    { type: "create_view", viewId: detailViewId, name: "Zone Markers (Each Item)", viewType: "schedule", props: { discipline: "general", scheduleV2: SHOWCASE_GROUPED_ROW_DETAIL } },
    {
      type: "create_sheet",
      sheetId,
      number: "G-466",
      name: "GROUPED ROW EDIT WITH A LOCKED ITEM",
      discipline: "general",
      group: "Coordination",
      sortOrder: 8466,
      titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note",
      itemId: "note-g466-grouped-row-locks",
      ownerId: sheetId,
      at: { x: 22, y: 22 },
      width: 316,
      textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "GROUPED ROW EDIT WITH A LOCKED ITEM", bold: true }] },
        { runs: [{ text: "The schedule lists ZM-1, ZM-2 and ZM-3 on one row. ZM-2 is locked." }] },
        { runs: [{ text: "Editing the ZONE cell asks: “Changes 2 of 3 items on this row. 1 is locked and stays as it is.” The other two change as one undo step, and the item list below prints their new zone." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g466-zone-markers", sheetId, viewId, center: { x: 120, y: 120 } },
    { type: "place_viewport", viewportId: "vp-g466-zone-marker-items", sheetId, viewId: detailViewId, center: { x: 260, y: 120 } },
  ];
}
