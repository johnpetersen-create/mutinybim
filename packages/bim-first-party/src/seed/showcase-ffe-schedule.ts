// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { ffeSchedule, ffeScheduleDefinition, ffeValues, type FfeSchedule, type FfeValuesInput } from "@permitzip/bim-pack-architecture";

/**
 * A-1159: an FF&E schedule from furniture types, in the Level 1 ops office and
 * break room (219A and 219B). Three furniture types carry their FF&E values on
 * the type, and a live FF&E schedule sits beside the plan. The meeting table
 * has no item code on purpose: the schedule prints it blank and the note
 * counts it, from the same read a script gets (`building.ffeSchedule`).
 * Vendor names and codes are invented and labelled illustrative. The pieces
 * are in their own group, shown only on A-1159, and no room is added.
 */

export const FFE_SHEET = "sheet-a1159";
export const FFE_SCHEDULE_VIEW = "view-a1159-ffe-schedule";
export const FFE_GROUP = "group-a1159-ffe";
/** The Showcase's own rooms: 219A (office) and 219B (break), inside ops office 219 on Level 1. */
export const FFE_ROOMS = { office: "sp-219a", meeting: "sp-219b" } as const;
/** The revisions the note checks against. Q-204 has moved on, so the desk reads stale. */
export const FFE_CURRENT_SOURCES = [{ source: "Example quote Q-118", revision: "B" }, { source: "Example quote Q-204", revision: "B" }] as const;
const PLAN = "view-a1159-plan";
const IN = 25.4;
const at = (x: number, y: number) => ({ x, y });

/** Illustrative values. The table has no item code, on purpose. */
const TYPES: readonly { readonly typeId: string; readonly name: string; readonly ffe: FfeValuesInput }[] = [
  { typeId: "a1159-type-chair", name: "Task chair", ffe: { tag: "CH-1", vendor: "Example Seating Co.", itemCode: "TC-200", finish: "Graphite mesh", fabric: "Charcoal knit", vendorWidthMm: 26 * IN, vendorDepthMm: 25 * IN, vendorHeightMm: 40 * IN, leadTimeWeeks: 6, source: "Example quote Q-118", sourceRevision: "B" } },
  { typeId: "a1159-type-desk", name: "Workstation desk", ffe: { tag: "DK-1", vendor: "Example Office Works", itemCode: "WD-1560", finish: "White laminate", vendorWidthMm: 60 * IN, vendorDepthMm: 30 * IN, vendorHeightMm: 29 * IN, leadTimeWeeks: 10, source: "Example quote Q-204", sourceRevision: "A" } },
  { typeId: "a1159-type-table", name: "Meeting table", ffe: { tag: "TB-1", vendor: "Example Tables Ltd.", finish: "White oak", vendorWidthMm: 96 * IN, vendorDepthMm: 42 * IN, vendorHeightMm: 29 * IN } },
];
const SIZE = { chair: [650, 650, 1000], desk: [1500, 750, 740], table: [2400, 1100, 740] } as const;
const PIECES: readonly { readonly id: string; readonly type: 0 | 1 | 2; readonly x: number; readonly y: number }[] = [
  // 219A: move the middle workstation to the north side, clear of the DC4 entrance.
  ...[65_900, 67_700, 69_500].flatMap((x, i) => [
    { id: `a1159-desk-${i + 1}`, type: 1 as const, x, y: i === 1 ? 2_150 : -300 },
    { id: `a1159-chair-${i + 1}`, type: 0 as const, x, y: i === 1 ? 1_250 : 600 },
  ]),
  // 219B: a meeting table with four chairs.
  { id: "a1159-table", type: 2, x: 67_650, y: 5_130 },
  ...([[66_850, 4_200], [68_450, 4_200], [66_850, 6_060], [68_450, 6_060]] as const).map(([x, y], i) => ({ id: `a1159-chair-${i + 4}`, type: 0 as const, x, y })),
];

function valuesOf(input: FfeValuesInput) {
  const out = ffeValues(input);
  if ("refused" in out) throw new Error(`showcase: A-1159 ${out.refused}`);
  return out.values;
}

/** The commands for A-1159, but for its note (`showcaseFfeNote`, run after). */
export function showcaseFfeSchedule(): readonly Command[] {
  const types = TYPES.map((t) => ({ type: "create_element_type", typeId: t.typeId, name: t.name, forKinds: ["component"], values: valuesOf(t.ffe) }));
  const pieces = PIECES.map((p) => {
    const [w, d, h] = SIZE[(["chair", "desk", "table"] as const)[p.type]];
    const t = TYPES[p.type];
    return {
      type: "create_element", elementId: p.id, levelId: "L1", kind: "component", category: "furniture", label: t?.name, typeId: t?.typeId,
      placement: { kind: "point", position: at(p.x, p.y) }, size: { widthMm: w, depthMm: d, heightMm: h },
    };
  });
  const definition = ffeScheduleDefinition({ name: "219A AND 219B — FF&E SCHEDULE", roomIds: Object.values(FFE_ROOMS), procurement: true });
  return [
    ...types,
    ...pieces,
    { type: "create_group", groupId: FFE_GROUP, name: "A-1159 FF&E schedule", description: "Synthetic office floor shown only on A-1159.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: PIECES.map((p) => p.id), groupId: FFE_GROUP },
    {
      type: "create_view", viewId: PLAN, name: "FF&E sample floor", viewType: "floor_plan", crop: { min: at(64_100, -1_700), max: at(71_200, 7_800) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", groupDisplay: { [FFE_GROUP]: "show" }, showReferenceDisciplines: [], hiddenCategories: ["grids"] },
    },
    { type: "create_view", viewId: FFE_SCHEDULE_VIEW, name: definition.name, viewType: "schedule", props: { discipline: "architecture", scheduleV2: definition } },
    { type: "create_sheet", sheetId: FFE_SHEET, number: "A-1159", name: "FF&E SCHEDULE FROM FURNITURE TYPES", discipline: "architecture", group: "Architectural", sortOrder: 1159 },
    { type: "place_viewport", viewportId: "vp-a1159-plan", sheetId: FFE_SHEET, viewId: PLAN, center: { x: 190, y: 330 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1159-ffe-schedule", sheetId: FFE_SHEET, viewId: FFE_SCHEDULE_VIEW, center: { x: 560, y: 330 } },
  ] as readonly Command[];
}

/** A-1159's note: the blanks counted from the same read a script gets (`building.ffeSchedule` on the two rooms). */
export function showcaseFfeNote(model: ModelState): readonly Command[] {
  const read = ffeSchedule(model, { roomIds: Object.values(FFE_ROOMS), current: FFE_CURRENT_SOURCES });
  if ("refused" in read) throw new Error(`showcase: A-1159 ${read.refused}`);
  if (read.quantity !== PIECES.length) throw new Error(`showcase: A-1159 expects ${PIECES.length} pieces in its rooms, read ${read.quantity}`);
  return [{
    type: "create_text_note", itemId: "note-a1159", ownerId: FFE_SHEET, at: { x: 41, y: 58 }, width: 680,
    paragraphs: [
      { runs: [{ text: "FF&E SCHEDULE FROM FURNITURE TYPES", bold: true }] },
      { runs: [{ text: "Tag, vendor, item code, finish, fabric and the vendor's size are stored on each furniture type. The schedule reads them live, with how many stand in each room. Rooms are worked out from where each piece stands." }] },
      { runs: [{ text: `Blank values print blank and are counted, never filled. Items with a blank: ${missingText(read.missing)}. The vendor's size is kept apart from the modelled box. No prices are stored in the model.` }] },
      { runs: [{ text: `A lead time needs its source. ${read.procurement.missing.leadTime} item has no lead time. ${staleText(read)}` }] },
      { runs: [{ text: "Vendor names and item codes are illustrative. Run the example ffe-schedule, or call building.ffeSchedule(ctx)." }] },
    ],
  }] as readonly Command[];
}

/** The items whose source is behind the revision listed as current, named. */
function staleText(read: FfeSchedule): string {
  const stale = read.rows.filter((r) => r.procurement.sourceStatus === "stale");
  if (stale.length === 0) return "Every source checked is current.";
  return stale.map((r) => `${r.tag ?? r.name} is stale: it uses ${r.procurement.source} rev. ${r.procurement.sourceRevision}, and rev. ${FFE_CURRENT_SOURCES.find((c) => c.source === r.procurement.source)?.revision} is current.`).join(" ");
}

function missingText(missing: Readonly<Record<string, number>>): string {
  const words: Readonly<Record<string, string>> = { tag: "tag", vendor: "vendor", itemCode: "item code", finish: "finish", fabric: "fabric", vendorSize: "vendor size" };
  const parts = Object.entries(missing).filter(([, n]) => n > 0).map(([k, n]) => `${words[k] ?? k} ${n}`);
  return parts.length > 0 ? parts.join(", ") : "none";
}
