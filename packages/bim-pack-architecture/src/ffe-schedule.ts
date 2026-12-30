// SPDX-License-Identifier: Apache-2.0
import {
  LEAD_TIME_MAX_WEEKS, asElementId, elementsOfKind, elementTypeValue, isLiveElement, lengthText, levelOf, spaceAt,
  type BimElement, type Component, type ElementId, type ModelState, type ParamValue, type ScheduleColumnDef, type ScheduleDefinitionV2, type ScheduleFilter, type Space,
} from "@permitzip/bim-kernel";
import type { PackParameter, PackParameterSet } from "@permitzip/bim-pack/runtime";

/**
 * An FF&E schedule from furniture types (#2307): each item's tag, vendor, item
 * code, finish, fabric and the vendor's stated size, how many are placed and
 * the rooms they stand in. The values are this add-on's parameters, stored on
 * the furniture's element type (an instance's own value wins), so the
 * schedule and the model can't drift apart.
 *
 * Nothing is guessed: a blank value stays blank and is counted. The vendor's
 * size is kept apart from the modelled box; setting it never moves or
 * resizes anything. Rooms are worked out from where each piece stands, so
 * they are marked inferred. No price is stored or printed here.
 *
 * A lead time is only as good as where it came from (#263), so one is refused
 * without a source. The source's revision is compared only with the revision
 * the caller says is current: nothing here contacts a supplier.
 */

export const FFE_TAG_KEY = "architecture.ffe_tag";
export const FFE_VENDOR_KEY = "architecture.ffe_vendor";
export const FFE_ITEM_CODE_KEY = "architecture.ffe_item_code";
export const FFE_FINISH_KEY = "architecture.ffe_finish";
export const FFE_FABRIC_KEY = "architecture.ffe_fabric";
export const FFE_VENDOR_WIDTH_KEY = "architecture.ffe_vendor_width_mm";
export const FFE_VENDOR_DEPTH_KEY = "architecture.ffe_vendor_depth_mm";
export const FFE_VENDOR_HEIGHT_KEY = "architecture.ffe_vendor_height_mm";
/** Weeks from order to delivery, as the vendor states it. */
export const FFE_LEAD_TIME_KEY = "architecture.ffe_lead_time_weeks";
/** Where the vendor's values came from: a quote number, a catalogue page. */
export const FFE_SOURCE_KEY = "architecture.ffe_source";
/** The revision or date of that source. */
export const FFE_SOURCE_REVISION_KEY = "architecture.ffe_source_revision";
/** A component's category, as a schedule filters on it. */
export const COMPONENT_CATEGORY_FIELD = "component_category";
/** The room a component stands in, by where it stands ("201 Open office"). */
export const COMPONENT_ROOM_FIELD = "component_room";
/** The id of the room a component stands in, for a schedule filtered to rooms. */
export const COMPONENT_ROOM_ID_FIELD = "component_room_id";

const GROUP = "FF&E";
const CLASSES = ["arch.component"];
const TEXT_MAX = 120;
/** The largest stated size taken, mm (20 m). */
export const FFE_SIZE_MAX_MM = 20_000;

/** The FF&E parameters, on furniture and casework (`arch.component`). Set them on the element type; an instance's own value wins. */
export const FFE_PARAMETERS: readonly PackParameter[] = [
  { key: FFE_TAG_KEY, label: "FF&E tag", classes: CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The tag the FF&E schedule and the plans call this item by (CH-1)." },
  { key: FFE_VENDOR_KEY, label: "Vendor", classes: CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "Who makes or supplies the item." },
  { key: FFE_ITEM_CODE_KEY, label: "Item code", classes: CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The vendor's item or catalogue code, as the vendor writes it." },
  { key: FFE_FINISH_KEY, label: "Finish", classes: CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The finish or colour, as the vendor names it." },
  { key: FFE_FABRIC_KEY, label: "Fabric", classes: CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The fabric or upholstery, as the vendor names it. Blank for an item with none." },
  { key: FFE_VENDOR_WIDTH_KEY, label: "Vendor width", classes: CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "The width the vendor states. Kept apart from the modelled box; it moves nothing." },
  { key: FFE_VENDOR_DEPTH_KEY, label: "Vendor depth", classes: CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "The depth the vendor states. Kept apart from the modelled box; it moves nothing." },
  { key: FFE_VENDOR_HEIGHT_KEY, label: "Vendor height", classes: CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "The height the vendor states. Kept apart from the modelled box; it moves nothing." },
  { key: FFE_LEAD_TIME_KEY, label: "Lead time", classes: CLASSES, valueType: "quantity", kind: "time", unit: "wk", group: GROUP, description: "Weeks from order to delivery, as the vendor states it. Used only with a source." },
  { key: FFE_SOURCE_KEY, label: "Source", classes: CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "Where the vendor's values came from: a quote number, a catalogue page or a call." },
  { key: FFE_SOURCE_REVISION_KEY, label: "Source revision", classes: CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The revision or date of that source." },
];

/** The FF&E parameter set the add-on contributes. */
export const FFE_PARAMETER_SET: PackParameterSet = { id: "architecture.ffe", label: "FF&E", parameters: FFE_PARAMETERS };

/** FF&E values to store on a furniture type. Every field is optional; give at least one. Sizes in mm. */
export interface FfeValuesInput {
  readonly tag?: string;
  readonly vendor?: string;
  readonly itemCode?: string;
  readonly finish?: string;
  readonly fabric?: string;
  readonly vendorWidthMm?: number;
  readonly vendorDepthMm?: number;
  readonly vendorHeightMm?: number;
  /** Weeks from order to delivery, more than 0 and at most 520. Needs `source`. */
  readonly leadTimeWeeks?: number;
  /** Where the vendor's values came from: a quote number, a catalogue page. */
  readonly source?: string;
  /** The revision or date of that source. Needs `source`. */
  readonly sourceRevision?: string;
}

const TEXT_FIELDS = [["tag", FFE_TAG_KEY], ["vendor", FFE_VENDOR_KEY], ["itemCode", FFE_ITEM_CODE_KEY], ["finish", FFE_FINISH_KEY], ["fabric", FFE_FABRIC_KEY], ["source", FFE_SOURCE_KEY], ["sourceRevision", FFE_SOURCE_REVISION_KEY]] as const;
const SIZE_FIELDS = [["vendorWidthMm", FFE_VENDOR_WIDTH_KEY], ["vendorDepthMm", FFE_VENDOR_DEPTH_KEY], ["vendorHeightMm", FFE_VENDOR_HEIGHT_KEY]] as const;
const KNOWN_INPUT: ReadonlySet<string> = new Set([...[...TEXT_FIELDS, ...SIZE_FIELDS].map(([name]) => name), "leadTimeWeeks"]);
// Control characters would print as nothing on a sheet and break a later table export.
const CONTROL = /[\u0000-\u001f\u007f]/;

const usableWeeks = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= LEAD_TIME_MAX_WEEKS;

/**
 * The values to store (`create_element_type` values, or `set_element_values` on the type), keyed by parameter,
 * or why they are refused: an unknown field, blank or over-long text, a control character, a size that isn't a
 * positive length up to 20 m, a lead time or a source revision with no source, or nothing given.
 */
export function ffeValues(input: FfeValuesInput): { readonly values: Readonly<Record<string, ParamValue>> } | { readonly refused: string } {
  if (input === null || typeof input !== "object") return { refused: "Give the FF&E values as an object: { tag, vendor, itemCode, finish, fabric, vendorWidthMm, vendorDepthMm, vendorHeightMm, leadTimeWeeks, source, sourceRevision }." };
  const unknown = Object.keys(input).filter((k) => !KNOWN_INPUT.has(k));
  if (unknown.length > 0) return { refused: `${unknown.join(", ")} isn't an FF&E value. Use tag, vendor, itemCode, finish, fabric, vendorWidthMm, vendorDepthMm, vendorHeightMm, leadTimeWeeks, source or sourceRevision.` };
  const values: Record<string, ParamValue> = {};
  for (const [name, key] of TEXT_FIELDS) {
    const v = input[name];
    if (v === undefined) continue;
    if (typeof v !== "string" || v.trim() === "") return { refused: `${name} must be text. Leave it out when it isn't known: a blank is never stored.` };
    if (CONTROL.test(v)) return { refused: `${name} has a control character in it.` };
    if (v.trim().length > TEXT_MAX) return { refused: `${name} must be at most ${TEXT_MAX} characters.` };
    values[key] = v.trim();
  }
  for (const [name, key] of SIZE_FIELDS) {
    const v = input[name];
    if (v === undefined) continue;
    const rounded = typeof v === "number" && Number.isFinite(v) ? tenth(v) : 0;
    if (rounded <= 0 || v > FFE_SIZE_MAX_MM) {
      // This helper has no model settings. Show both units, rounding the upper bound down.
      const limit = `${lengthText(FFE_SIZE_MAX_MM, "metric")} (${lengthText(FFE_SIZE_MAX_MM, "imperial", { round: "down" })})`;
      return { refused: `${name} must be a length above zero after rounding and at most ${limit}.` };
    }
    values[key] = rounded;
  }
  if (input.leadTimeWeeks !== undefined) {
    const weeks = input.leadTimeWeeks;
    if (!usableWeeks(weeks)) return { refused: `leadTimeWeeks must be more than 0 and at most ${LEAD_TIME_MAX_WEEKS}.` };
    if (input.source === undefined) return { refused: "leadTimeWeeks needs its source, such as a quote or a catalogue page: no lead time is guessed." };
    values[FFE_LEAD_TIME_KEY] = weeks;
  }
  if (input.sourceRevision !== undefined && input.source === undefined) return { refused: "sourceRevision needs the source it belongs to." };
  if (Object.keys(values).length === 0) return { refused: "Give at least one FF&E value." };
  return { values };
}

/** The fields a row counts when blank. */
export type FfeField = "tag" | "vendor" | "itemCode" | "finish" | "fabric" | "vendorSize";
const FFE_FIELDS: readonly FfeField[] = ["tag", "vendor", "itemCode", "finish", "fabric", "vendorSize"];

/**
 * How an item's source compares with the revisions the caller says are current. `not_checked`: the caller gave no current
 * revision for this source, or the item records none. `no_source`: the item doesn't say where its values came from.
 */
export type FfeSourceStatus = "current" | "stale" | "not_checked" | "no_source";
export type FfeProcurementField = "leadTime" | "source" | "sourceRevision";
const PROCUREMENT_FIELDS: readonly FfeProcurementField[] = ["leadTime", "source", "sourceRevision"];

/** What the vendor states about supply, and where it came from. */
export interface FfeProcurement {
  /** Weeks from order to delivery. Null when not given, or when `unsourcedLeadTimeWeeks` holds one that isn't used. */
  readonly leadTimeWeeks: number | null;
  /** A stored lead time with no source beside it. It is shown so it can be fixed, never used. */
  readonly unsourcedLeadTimeWeeks: number | null;
  readonly source: string | null;
  readonly sourceRevision: string | null;
  readonly sourceStatus: FfeSourceStatus;
  /** The procurement values this item doesn't give. */
  readonly missing: readonly FfeProcurementField[];
}

export interface FfeRoom {
  /** The room or space it stands in. */
  readonly roomId: ElementId;
  readonly number: string | null;
  readonly name: string | null;
  readonly quantity: number;
  /** Worked out from where each piece stands, not typed in. */
  readonly basis: "inferred";
}

export interface FfeRow {
  readonly tag: string | null;
  /** The element type's name, else the piece's own type name. */
  readonly name: string;
  /** The element type the values come from. Null for pieces with none. */
  readonly typeId: ElementId | null;
  readonly vendor: string | null;
  readonly itemCode: string | null;
  readonly finish: string | null;
  readonly fabric: string | null;
  /** As the vendor states it, mm. Each is null when not given. */
  readonly vendorSizeMm: { readonly width: number | null; readonly depth: number | null; readonly height: number | null };
  /** The modelled box, mm, as placed. The vendor's size never changes it. */
  readonly modelledSizeMm: { readonly width: number; readonly depth: number; readonly height: number | null };
  readonly quantity: number;
  readonly ids: readonly ElementId[];
  readonly rooms: readonly FfeRoom[];
  /** How many of these stand in no room. */
  readonly inNoRoom: number;
  /** The fields this item has no value for. */
  readonly missing: readonly FfeField[];
  readonly procurement: FfeProcurement;
}

export interface FfeSchedule {
  readonly rows: readonly FfeRow[];
  /** Pieces counted. */
  readonly quantity: number;
  /** How many rows have no value for each field. A blank is counted, never filled. */
  readonly missing: Readonly<Record<FfeField, number>>;
  /** Tags more than one item carries. Which item each belongs to is for a person to settle. */
  readonly sharedTags: readonly { readonly tag: string; readonly items: number }[];
  /** How many rows lack each procurement value, and how many quote a source that is no longer current. */
  readonly procurement: { readonly missing: Readonly<Record<FfeProcurementField, number>>; readonly stale: number };
}

export interface FfeScheduleOptions {
  /** Only pieces standing in these rooms (spaces), by id. Absent: every piece of furniture. */
  readonly roomIds?: readonly string[];
  /** The revision each source is at now, as the caller knows it. A source not listed reads `not_checked`. */
  readonly current?: readonly { readonly source: string; readonly revision: string }[];
}

/** The room (space) a piece of furniture or casework stands in, from its plan point on its level; the smallest when they overlap. */
export function componentRoom(elements: ModelState["elements"], el: BimElement): Space | null {
  if (el.kind !== "component") return null;
  const levelId = levelOf(elements, el)?.id;
  return levelId ? spaceAt(elements, levelId, el.position, isLiveElement) : null;
}

/** "201 Open office", as the schedule prints a room. */
export function roomLabel(space: Pick<Space, "number" | "name">): string | null {
  const text = [space.number, space.name].map((s) => (s ?? "").trim()).filter((s) => s !== "").join(" ");
  return text === "" ? null : text;
}

const isFurniture = (el: BimElement | undefined): el is Component => el?.kind === "component" && isLiveElement(el) && el.category === "furniture";
const tenth = (mm: number): number => Math.round(mm * 10) / 10;

function nameOf(model: Pick<ModelState, "elements">, piece: Component): string {
  const type = piece.typeId === undefined ? undefined : model.elements[piece.typeId];
  return type?.kind === "element_type" && type.name.trim() !== "" ? type.name.trim() : piece.typeName;
}

/** The FF&E schedule of the furniture in the model: one row per distinct item (type, values and modelled size), sorted by tag. */
export function ffeSchedule(model: Pick<ModelState, "elements">, options: FfeScheduleOptions = {}): FfeSchedule | { readonly refused: string } {
  const wanted = options.roomIds === undefined ? null : new Set(options.roomIds);
  if (wanted) {
    const strangers = [...wanted].filter((id) => { const r = model.elements[id]; return !(r && isLiveElement(r) && r.kind === "space"); });
    if (strangers.length > 0) return { refused: `${strangers.join(", ")} isn't a room (space) in this model.` };
  }
  const current = new Map<string, string>();
  for (const c of options.current ?? []) {
    const source = typeof c?.source === "string" ? c.source.trim() : "", revision = typeof c?.revision === "string" ? c.revision.trim() : "";
    if (source === "" || revision === "") return { refused: "Each current source needs its name and its revision as text." };
    if (current.has(source)) return { refused: `${source} is listed twice as a current source. Give it once.` };
    current.set(source, revision);
  }
  const text = (piece: Component, key: string): string | null => {
    const v = elementTypeValue(model.elements, piece, key);
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  };
  const size = (piece: Component, key: string): number | null => {
    const v = elementTypeValue(model.elements, piece, key);
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? tenth(v) : null;
  };
  const procurementOf = (piece: Component): FfeProcurement => {
    const stored = elementTypeValue(model.elements, piece, FFE_LEAD_TIME_KEY);
    const weeks = usableWeeks(stored) ? stored : null;
    const source = text(piece, FFE_SOURCE_KEY), sourceRevision = text(piece, FFE_SOURCE_REVISION_KEY);
    const now = source === null ? undefined : current.get(source);
    const leadTimeWeeks = source === null ? null : weeks;
    const given = { leadTime: leadTimeWeeks, source, sourceRevision };
    return {
      leadTimeWeeks, unsourcedLeadTimeWeeks: source === null ? weeks : null, source, sourceRevision,
      sourceStatus: source === null ? "no_source" : now === undefined || sourceRevision === null ? "not_checked" : now === sourceRevision ? "current" : "stale",
      missing: PROCUREMENT_FIELDS.filter((f) => given[f] === null),
    };
  };
  type Acc = Omit<FfeRow, "quantity" | "ids" | "rooms" | "inNoRoom" | "missing"> & { ids: ElementId[]; rooms: Map<string, { number: string | null; name: string | null; quantity: number }>; inNoRoom: number };
  const rows = new Map<string, Acc>();
  for (const piece of elementsOfKind(model.elements, "component")) {
    if (!isFurniture(piece)) continue;
    const room = componentRoom(model.elements, piece);
    if (wanted && (room === null || !wanted.has(room.id))) continue;
    const type = piece.typeId !== undefined && model.elements[piece.typeId]?.kind === "element_type" ? asElementId(piece.typeId) : null;
    const item = {
      tag: text(piece, FFE_TAG_KEY), name: nameOf(model, piece), typeId: type,
      vendor: text(piece, FFE_VENDOR_KEY), itemCode: text(piece, FFE_ITEM_CODE_KEY), finish: text(piece, FFE_FINISH_KEY), fabric: text(piece, FFE_FABRIC_KEY),
      vendorSizeMm: { width: size(piece, FFE_VENDOR_WIDTH_KEY), depth: size(piece, FFE_VENDOR_DEPTH_KEY), height: size(piece, FFE_VENDOR_HEIGHT_KEY) },
      modelledSizeMm: { width: tenth(piece.size.x), depth: tenth(piece.size.y), height: piece.height === undefined ? null : tenth(piece.height) },
      procurement: procurementOf(piece),
    };
    const key = JSON.stringify(item);
    let acc = rows.get(key);
    if (!acc) {
      acc = { ...item, ids: [], rooms: new Map(), inNoRoom: 0 };
      rows.set(key, acc);
    }
    acc.ids.push(piece.id);
    if (room === null) {
      acc.inNoRoom += 1;
      continue;
    }
    const at = acc.rooms.get(room.id) ?? { number: (room.number ?? "").trim() || null, name: (room.name ?? "").trim() || null, quantity: 0 };
    at.quantity += 1;
    acc.rooms.set(room.id, at);
  }
  const out: FfeRow[] = [...rows.values()].map(({ ids, rooms, inNoRoom, ...item }) => {
    const missing = FFE_FIELDS.filter((f) => f === "vendorSize"
      ? item.vendorSizeMm.width === null && item.vendorSizeMm.depth === null && item.vendorSizeMm.height === null
      : item[f] === null);
    return {
      ...item, quantity: ids.length, ids: ids.slice().sort(), inNoRoom, missing,
      rooms: [...rooms.entries()]
        .map(([roomId, r]): FfeRoom => ({ roomId: asElementId(roomId), number: r.number, name: r.name, quantity: r.quantity, basis: "inferred" }))
        .sort((a, b) => (a.number ?? "").localeCompare(b.number ?? "", "en", { numeric: true }) || a.roomId.localeCompare(b.roomId)),
    };
  });
  out.sort((a, b) => Number(a.tag === null) - Number(b.tag === null)
    || (a.tag ?? "").localeCompare(b.tag ?? "", "en", { numeric: true })
    || a.name.localeCompare(b.name)
    || (a.ids[0] ?? "").localeCompare(b.ids[0] ?? ""));
  const missing = Object.fromEntries(FFE_FIELDS.map((f) => [f, out.filter((r) => r.missing.includes(f)).length])) as Record<FfeField, number>;
  const tags = new Map<string, number>();
  for (const { tag } of out) if (tag !== null) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  return {
    rows: out, quantity: out.reduce((n, r) => n + r.quantity, 0), missing,
    sharedTags: [...tags].filter(([, items]) => items > 1).map(([tag, items]) => ({ tag, items })),
    procurement: {
      missing: Object.fromEntries(PROCUREMENT_FIELDS.map((f) => [f, out.filter((r) => r.procurement.missing.includes(f)).length])) as Record<FfeProcurementField, number>,
      stale: out.filter((r) => r.procurement.sourceStatus === "stale").length,
    },
  };
}

export const FFE_SCHEDULE_NAME = "FF&E schedule";

const field = (id: string, path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id, kind: "field", path, heading, widthMm });

export interface FfeScheduleDefinitionOptions {
  readonly name?: string;
  /** Only furniture standing in these rooms (spaces), by id. Absent: all. Empty: none. */
  readonly roomIds?: readonly string[];
  /**
   * Also print the lead time, its source and the source's revision. Pieces on one line that differ print as varying;
   * `ffeSchedule` gives each its own row. Absent: the schedule as it has always printed.
   */
  readonly procurement?: boolean;
}

/**
 * The FF&E schedule as a live v2 schedule: furniture grouped by tag, type, item code and the room it stands in,
 * with a count. It reads the model each time it draws, opens in the grid and prints on a sheet. A blank stays blank.
 */
export function ffeScheduleDefinition(options: FfeScheduleDefinitionOptions = {}): ScheduleDefinitionV2 {
  const filters: ScheduleFilter[] = [{ path: COMPONENT_CATEGORY_FIELD, op: "equals", value: "furniture" }];
  if (options.roomIds !== undefined) {
    const kept = options.roomIds.map((id) => id.trim()).filter((id) => id !== "");
    // An explicit empty list selects nothing; an empty "in" list is invalid.
    filters.push(kept.length > 0 ? { path: COMPONENT_ROOM_ID_FIELD, op: "in", value: kept } : { path: COMPONENT_CATEGORY_FIELD, op: "absent" });
  }
  return {
    name: options.name ?? FFE_SCHEDULE_NAME,
    source: { kind: "classes", classes: CLASSES, includeSubclasses: true },
    columns: [
      field("tag", FFE_TAG_KEY, "TAG", 16),
      field("type", "type", "ITEM", 34),
      field("vendor", FFE_VENDOR_KEY, "VENDOR", 30),
      field("item_code", FFE_ITEM_CODE_KEY, "ITEM CODE", 22),
      field("finish", FFE_FINISH_KEY, "FINISH", 28),
      field("fabric", FFE_FABRIC_KEY, "FABRIC", 24),
      field("width", FFE_VENDOR_WIDTH_KEY, "W (VENDOR)", 25),
      field("depth", FFE_VENDOR_DEPTH_KEY, "D (VENDOR)", 25),
      field("height", FFE_VENDOR_HEIGHT_KEY, "H (VENDOR)", 25),
      ...(options.procurement ? [
        field("lead_time", FFE_LEAD_TIME_KEY, "LEAD TIME", 20),
        field("source", FFE_SOURCE_KEY, "SOURCE", 34),
        field("source_revision", FFE_SOURCE_REVISION_KEY, "SOURCE REV.", 22),
      ] : []),
      field("room", COMPONENT_ROOM_FIELD, "ROOM (BY LOCATION)", 30),
      { id: "count", kind: "field", path: "count", heading: "QTY", widthMm: 12, total: true },
    ],
    filters,
    sort: [
      { path: FFE_TAG_KEY, direction: "asc" },
      { path: "type", direction: "asc" },
      { path: FFE_ITEM_CODE_KEY, direction: "asc" },
      { path: COMPONENT_ROOM_FIELD, direction: "asc" },
      { path: COMPONENT_ROOM_ID_FIELD, direction: "asc" },
    ],
    groups: [
      { path: FFE_TAG_KEY, header: false, footer: false, totals: false },
      { path: "type", header: false, footer: false, totals: false },
      { path: FFE_ITEM_CODE_KEY, header: false, footer: false, totals: false },
      { path: COMPONENT_ROOM_ID_FIELD, header: false, footer: false, totals: false },
    ],
    grandTotals: true,
    itemize: false,
    showAutoCount: false,
    presentation: { kind: "list" },
    display: { textSizeMm: 2, emptyText: "NO FURNITURE PLACED" },
  };
}
