// SPDX-License-Identifier: Apache-2.0
import {
  LEAD_TIME_MAX_WEEKS, LEAD_TIME_SOURCE_PARAM, LEAD_TIME_WEEKS_PARAM, asElementId, elementsOfKind, elementTypeValue, isLiveElement, isPlaced, lengthText, levelOf, localBounds, mountedGeometry, resolveGeometry, spaceAt,
  type BimElement, type Component, type ElementId, type ModelState, type ParamValue, type PartInstance, type PartTypeElement, type ScheduleColumnDef, type ScheduleDefinitionV2, type ScheduleFilter, type Space,
} from "@permitzip/bim-kernel";
import type { PackParameter, PackParameterSet } from "@permitzip/bim-pack/runtime";

/**
 * An FF&E schedule from furniture types and placed library parts (#2307): each
 * item's tag, vendor, item code, finish, fabric and the vendor's stated size,
 * how many are placed and the rooms they stand in. The values are this add-on's
 * parameters, stored on a furniture element type (an instance's own value wins)
 * or on a placed library part / its part type, so the schedule and the model
 * can't drift apart.
 *
 * Nothing is guessed: a blank value stays blank and is counted. The vendor's
 * size is kept apart from the modelled box; setting it never moves or
 * resizes anything. Rooms are worked out from where each piece stands, so
 * they are marked inferred. No price is stored or printed here.
 *
 * A lead time is only as good as where it came from (#263), so one is refused
 * without a source. The source's revision is compared only with the revision
 * the caller says is current: nothing here contacts a supplier. Long-lead items
 * are flagged only when a threshold is given, and only from a sourced lead time.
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
/** The room a component or placed FF&E part stands in, by where it stands ("201 Open office"). */
export const COMPONENT_ROOM_FIELD = "component_room";
/** The id of the room a component or placed FF&E part stands in, for a schedule filtered to rooms. */
export const COMPONENT_ROOM_ID_FIELD = "component_room_id";

/** Unified FF&E schedule field paths (read from both native furniture components and placed library parts). */
export const FFE_INCLUDED_FIELD = "ffe_included";
export const FFE_SOURCE_KIND_FIELD = "ffe_item_kind";
export const FFE_ROW_KEY_FIELD = "ffe_item_key";
export const FFE_ITEM_FIELD = "ffe_item";
export const FFE_TAG_FIELD = "ffe_tag";
export const FFE_VENDOR_FIELD = "ffe_vendor";
export const FFE_ITEM_CODE_FIELD = "ffe_item_code";
export const FFE_FINISH_FIELD = "ffe_finish";
export const FFE_FABRIC_FIELD = "ffe_fabric";
export const FFE_VENDOR_WIDTH_FIELD = "ffe_vendor_width";
export const FFE_VENDOR_DEPTH_FIELD = "ffe_vendor_depth";
export const FFE_VENDOR_HEIGHT_FIELD = "ffe_vendor_height";
export const FFE_LEAD_TIME_FIELD = "ffe_lead_time";
export const FFE_SOURCED_LEAD_WEEKS_FIELD = "ffe_sourced_lead_weeks";
export const FFE_SOURCE_FIELD = "ffe_source";
export const FFE_SOURCE_REVISION_FIELD = "ffe_source_revision";

const GROUP = "FF&E";
/** Classes that carry FF&E parameters and can appear in an FF&E schedule: native furniture components and placed generic library parts. */
export const FFE_CLASSES = ["arch.component", "gen.generic_model"] as const;
const TEXT_MAX = 120;
/** The largest stated size taken, mm (20 m). */
export const FFE_SIZE_MAX_MM = 20_000;

/** The FF&E parameters, on furniture (`arch.component`) and placed library parts (`gen.generic_model`). Set them on the element type or part; an instance's own value wins. */
export const FFE_PARAMETERS: readonly PackParameter[] = [
  { key: FFE_TAG_KEY, label: "FF&E tag", classes: FFE_CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The tag the FF&E schedule and the plans call this item by (CH-1)." },
  { key: FFE_VENDOR_KEY, label: "Vendor", classes: FFE_CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "Who makes or supplies the item." },
  { key: FFE_ITEM_CODE_KEY, label: "Item code", classes: FFE_CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The vendor's item or catalogue code, as the vendor writes it." },
  { key: FFE_FINISH_KEY, label: "Finish", classes: FFE_CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The finish or colour, as the vendor names it." },
  { key: FFE_FABRIC_KEY, label: "Fabric", classes: FFE_CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The fabric or upholstery, as the vendor names it. Blank for an item with none." },
  { key: FFE_VENDOR_WIDTH_KEY, label: "Vendor width", classes: FFE_CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "The width the vendor states. Kept apart from the modelled box; it moves nothing." },
  { key: FFE_VENDOR_DEPTH_KEY, label: "Vendor depth", classes: FFE_CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "The depth the vendor states. Kept apart from the modelled box; it moves nothing." },
  { key: FFE_VENDOR_HEIGHT_KEY, label: "Vendor height", classes: FFE_CLASSES, valueType: "quantity", kind: "length", unit: "mm", group: GROUP, description: "The height the vendor states. Kept apart from the modelled box; it moves nothing." },
  { key: FFE_LEAD_TIME_KEY, label: "Lead time", classes: FFE_CLASSES, valueType: "quantity", kind: "time", unit: "wk", group: GROUP, description: "Weeks from order to delivery, as the vendor states it. Used only with a source." },
  { key: FFE_SOURCE_KEY, label: "Source", classes: FFE_CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "Where the vendor's values came from: a quote number, a catalogue page or a call." },
  { key: FFE_SOURCE_REVISION_KEY, label: "Source revision", classes: FFE_CLASSES, valueType: "text", maxLength: TEXT_MAX, group: GROUP, description: "The revision or date of that source." },
];

/** The FF&E parameter set the add-on contributes. */
export const FFE_PARAMETER_SET: PackParameterSet = { id: "architecture.ffe", label: "FF&E", parameters: FFE_PARAMETERS };

/** FF&E values to store on a furniture type or placed library part. Every field is optional; give at least one. Sizes in mm. */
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

/** Pack parameter keys that explicitly mark a placed library part as an FF&E item. */
const FFE_PACK_KEYS: readonly string[] = FFE_PARAMETERS.map((p) => p.key);
/** Plain part-type / instance parameter names that explicitly mark a placed library part as an FF&E item. */
const FFE_PART_EXPLICIT_KEYS: readonly string[] = [
  "ffe_tag", "ffe_vendor", "ffe_item_code", "ffe_finish", "ffe_fabric",
  "ffe_vendor_width_mm", "ffe_vendor_depth_mm", "ffe_vendor_height_mm",
  "ffe_lead_time_weeks", "ffe_source", "ffe_source_revision",
];

const usableWeeks = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= LEAD_TIME_MAX_WEEKS;
const validLongLeadThreshold = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= LEAD_TIME_MAX_WEEKS;

/**
 * The values to store (`create_element_type` values, or `set_element_values` on a type or placed library part), keyed by parameter,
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

/** Where a scheduled FF&E item comes from: a native furniture component or a placed library part. */
export type FfeSourceKind = "furniture" | "library_part";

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
  /** True only when a long-lead threshold was given and this item has a sourced lead time above it. Never guesses missing lead times. */
  readonly longLead: boolean;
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
  /** The element type's name, else the piece's own type name (or library part family/type name). */
  readonly name: string;
  /** Native furniture component or placed library part. */
  readonly sourceKind: FfeSourceKind;
  /** The element type or part type the values come from. Null for pieces with none. */
  readonly typeId: ElementId | null;
  readonly vendor: string | null;
  readonly itemCode: string | null;
  readonly finish: string | null;
  readonly fabric: string | null;
  /** As the vendor states it, mm. Each is null when not given. */
  readonly vendorSizeMm: { readonly width: number | null; readonly depth: number | null; readonly height: number | null };
  /** The modelled box, mm, as placed. The vendor's size never changes it. Null only for a library part whose bounds can't be resolved. */
  readonly modelledSizeMm: { readonly width: number; readonly depth: number; readonly height: number | null } | null;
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
  /** Pieces counted (native furniture + placed FF&E library parts). */
  readonly quantity: number;
  /** How many rows have no value for each field. A blank is counted, never filled. */
  readonly missing: Readonly<Record<FfeField, number>>;
  /** Tags more than one item carries. Which item each belongs to is for a person to settle. */
  readonly sharedTags: readonly { readonly tag: string; readonly items: number }[];
  /** How many rows lack each procurement value, how many quote a stale source, and how many exceed `longLeadOverWeeks`. */
  readonly procurement: {
    readonly missing: Readonly<Record<FfeProcurementField, number>>;
    readonly stale: number;
    readonly longLead: number;
    readonly longLeadOverWeeks: number | null;
  };
}

export interface FfeScheduleOptions {
  /** Only pieces standing in these rooms (spaces), by id. Absent: every FF&E piece. */
  readonly roomIds?: readonly string[];
  /** The revision each source is at now, as the caller knows it. A source not listed reads `not_checked`. */
  readonly current?: readonly { readonly source: string; readonly revision: string }[];
  /** Flag items whose sourced lead time exceeds this many weeks. Absent: nothing is flagged. */
  readonly longLeadOverWeeks?: number;
}

/** The room (space) a piece of furniture, casework or placed library part stands in, from its plan point on its level; the smallest when they overlap. */
export function componentRoom(elements: ModelState["elements"], el: BimElement): Space | null {
  if (el.kind === "component") {
    const levelId = levelOf(elements, el)?.id;
    return levelId ? spaceAt(elements, levelId, el.position, isLiveElement) : null;
  }
  if (el.kind === "part" && isPlaced(el)) {
    const levelId = levelOf(elements, el)?.id;
    return levelId ? spaceAt(elements, levelId, el.position, isLiveElement) : null;
  }
  return null;
}

/** "201 Open office", as the schedule prints a room. */
export function roomLabel(space: Pick<Space, "number" | "name">): string | null {
  const text = [space.number, space.name].map((s) => (s ?? "").trim()).filter((s) => s !== "").join(" ");
  return text === "" ? null : text;
}

type FfePiece = Component | PartInstance;

const tenth = (mm: number): number => Math.round(mm * 10) / 10;
const nonBlankText = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const nonGenericText = (v: unknown): string | null => {
  const t = nonBlankText(v);
  return t !== null && t.toLowerCase() !== "generic" ? t : null;
};
const positiveNumber = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

function partTypeOf(elements: ModelState["elements"], part: PartInstance): PartTypeElement | null {
  const type = elements[part.typeId];
  return type?.kind === "part_type" ? type : null;
}

function hasPopulatedKey(record: Readonly<Record<string, ParamValue>> | undefined, keys: readonly string[]): boolean {
  if (!record) return false;
  for (const key of keys) {
    const v = record[key];
    if (typeof v === "string" && v.trim() !== "") return true;
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return true;
  }
  return false;
}

/**
 * True when a placed library `part` carries explicit FF&E metadata or belongs
 * to an explicit furniture/FF&E class or category. Plain generic or MEP parts
 * (even those carrying BOM `manufacturer` or `lead_time_weeks`) are NOT FF&E
 * unless they explicitly declare FF&E metadata or furniture classification.
 */
export function isFfeLibraryPart(elements: ModelState["elements"], el: BimElement | undefined): el is PartInstance {
  if (el?.kind !== "part" || !isLiveElement(el) || !isPlaced(el)) return false;
  if (el.classId === "arch.component") return true;
  const pt = partTypeOf(elements, el);
  if (pt && (pt.definition.category as string) === "furniture") return true;
  if (hasPopulatedKey(el.values, FFE_PACK_KEYS)) return true;
  if (hasPopulatedKey(el.values, FFE_PART_EXPLICIT_KEYS)) return true;
  if (pt && hasPopulatedKey(pt.definition.typeValues, FFE_PART_EXPLICIT_KEYS)) return true;
  return false;
}

const isFurnitureComponent = (el: BimElement | undefined): el is Component => el?.kind === "component" && isLiveElement(el) && el.category === "furniture";

/** Single source of truth: true when an element belongs on the FF&E schedule (native furniture component or placed FF&E library part). */
export function isFfeElement(elements: ModelState["elements"], el: BimElement | undefined): el is FfePiece {
  return isFurnitureComponent(el) || isFfeLibraryPart(elements, el);
}

/** Whether a scheduled FF&E element is native furniture or a placed library part. */
export function ffeSourceKindOf(el: BimElement): FfeSourceKind | null {
  if (el.kind === "component") return "furniture";
  if (el.kind === "part") return "library_part";
  return null;
}

/** Display name for an FF&E item (component element type name, else component typeName; for a part, its family and distinct type name). */
export function ffeItemName(elements: ModelState["elements"], piece: BimElement): string | null {
  if (piece.kind === "component") {
    const type = piece.typeId === undefined ? undefined : elements[piece.typeId];
    return type?.kind === "element_type" && type.name.trim() !== "" ? type.name.trim() : piece.typeName;
  }
  if (piece.kind === "part") {
    const type = partTypeOf(elements, piece);
    if (!type) return piece.id;
    const fam = type.definition.familyName.trim();
    const tn = type.definition.typeName.trim();
    if (fam && tn && tn.toLowerCase() !== fam.toLowerCase() && tn.toLowerCase() !== "standard") return `${fam}: ${tn}`;
    return fam || tn || piece.id;
  }
  return null;
}

/** Grouping key combining source kind, item name and item code so native furniture and library parts never collapse into one row. */
export function ffeItemGroupKey(elements: ModelState["elements"], piece: BimElement): string | null {
  const sourceKind = ffeSourceKindOf(piece);
  const name = ffeItemName(elements, piece);
  if (sourceKind === null || name === null) return null;
  const code = ffeTextValue(elements, piece, "itemCode") ?? "";
  return `${sourceKind}|${name}|${code}`;
}

function firstPartParam(elements: ModelState["elements"], part: PartInstance, keys: readonly string[]): ParamValue | undefined {
  const pt = partTypeOf(elements, part);
  for (const key of keys) {
    const own = part.values[key];
    if (own !== undefined) return own;
    const typed = pt?.definition.typeValues[key];
    if (typed !== undefined) return typed;
  }
  return undefined;
}

/** Reads an FF&E text field from either a furniture component (own/element_type) or a placed library part (pack param → part/type FF&E param → BOM product fallback). */
export function ffeTextValue(
  elements: ModelState["elements"],
  piece: BimElement,
  field: "tag" | "vendor" | "itemCode" | "finish" | "fabric" | "source" | "sourceRevision",
): string | null {
  if (piece.kind === "component") {
    const key = field === "tag" ? FFE_TAG_KEY
      : field === "vendor" ? FFE_VENDOR_KEY
      : field === "itemCode" ? FFE_ITEM_CODE_KEY
      : field === "finish" ? FFE_FINISH_KEY
      : field === "fabric" ? FFE_FABRIC_KEY
      : field === "source" ? FFE_SOURCE_KEY
      : FFE_SOURCE_REVISION_KEY;
    return nonBlankText(elementTypeValue(elements, piece, key));
  }
  if (piece.kind !== "part") return null;
  switch (field) {
    case "tag":
      return nonBlankText(firstPartParam(elements, piece, [FFE_TAG_KEY, "ffe_tag"]));
    case "vendor":
      return nonBlankText(firstPartParam(elements, piece, [FFE_VENDOR_KEY, "ffe_vendor", "vendor"]))
        ?? nonGenericText(firstPartParam(elements, piece, ["manufacturer"]));
    case "itemCode":
      return nonBlankText(firstPartParam(elements, piece, [FFE_ITEM_CODE_KEY, "ffe_item_code", "item_code"]))
        ?? nonGenericText(firstPartParam(elements, piece, ["model_number", "model"]));
    case "finish":
      return nonBlankText(firstPartParam(elements, piece, [FFE_FINISH_KEY, "ffe_finish", "finish"]));
    case "fabric":
      return nonBlankText(firstPartParam(elements, piece, [FFE_FABRIC_KEY, "ffe_fabric", "fabric"]));
    case "source":
      return nonBlankText(firstPartParam(elements, piece, [FFE_SOURCE_KEY, "ffe_source", LEAD_TIME_SOURCE_PARAM]));
    case "sourceRevision":
      return nonBlankText(firstPartParam(elements, piece, [FFE_SOURCE_REVISION_KEY, "ffe_source_revision", "source_revision"]));
  }
}

/** Reads a vendor stated dimension (mm) from either a furniture component or a placed library part. */
export function ffeVendorSizeMm(elements: ModelState["elements"], piece: BimElement, dim: "width" | "depth" | "height"): number | null {
  if (piece.kind === "component") {
    const key = dim === "width" ? FFE_VENDOR_WIDTH_KEY : dim === "depth" ? FFE_VENDOR_DEPTH_KEY : FFE_VENDOR_HEIGHT_KEY;
    const n = positiveNumber(elementTypeValue(elements, piece, key));
    return n === null ? null : tenth(n);
  }
  if (piece.kind !== "part") return null;
  const keys = dim === "width"
    ? [FFE_VENDOR_WIDTH_KEY, "ffe_vendor_width_mm", "vendor_width_mm"]
    : dim === "depth"
      ? [FFE_VENDOR_DEPTH_KEY, "ffe_vendor_depth_mm", "vendor_depth_mm"]
      : [FFE_VENDOR_HEIGHT_KEY, "ffe_vendor_height_mm", "vendor_height_mm"];
  const n = positiveNumber(firstPartParam(elements, piece, keys));
  return n === null ? null : tenth(n);
}

/** Reads raw stored lead time weeks (before source check) for either a component or a placed library part. */
function rawLeadTimeWeeks(elements: ModelState["elements"], piece: BimElement): number | null {
  if (piece.kind === "component") {
    const stored = elementTypeValue(elements, piece, FFE_LEAD_TIME_KEY);
    return usableWeeks(stored) ? stored : null;
  }
  if (piece.kind !== "part") return null;
  const stored = firstPartParam(elements, piece, [FFE_LEAD_TIME_KEY, "ffe_lead_time_weeks", LEAD_TIME_WEEKS_PARAM]);
  return usableWeeks(stored) ? stored : null;
}

/** Sourced lead time in weeks, or null when missing or unsourced (never guesses or uses unsourced values). */
export function ffeSourcedLeadWeeks(elements: ModelState["elements"], piece: BimElement): number | null {
  const weeks = rawLeadTimeWeeks(elements, piece);
  if (weeks === null) return null;
  return ffeTextValue(elements, piece, "source") === null ? null : weeks;
}

function ffeProcurementOf(
  elements: ModelState["elements"],
  piece: FfePiece,
  current: ReadonlyMap<string, string>,
  longLeadOverWeeks: number | null,
): FfeProcurement {
  const weeks = rawLeadTimeWeeks(elements, piece);
  const source = ffeTextValue(elements, piece, "source");
  const sourceRevision = ffeTextValue(elements, piece, "sourceRevision");
  const now = source === null ? undefined : current.get(source);
  const leadTimeWeeks = source === null ? null : weeks;
  const given = { leadTime: leadTimeWeeks, source, sourceRevision };
  return {
    leadTimeWeeks,
    unsourcedLeadTimeWeeks: source === null ? weeks : null,
    source,
    sourceRevision,
    sourceStatus: source === null ? "no_source" : now === undefined || sourceRevision === null ? "not_checked" : now === sourceRevision ? "current" : "stale",
    longLead: longLeadOverWeeks !== null && leadTimeWeeks !== null && leadTimeWeeks > longLeadOverWeeks,
    missing: PROCUREMENT_FIELDS.filter((f) => given[f] === null),
  };
}

function modelledSizeMmOf(elements: ModelState["elements"], piece: FfePiece): { readonly width: number; readonly depth: number; readonly height: number | null } | null {
  if (piece.kind === "component") {
    return { width: tenth(piece.size.x), depth: tenth(piece.size.y), height: piece.height === undefined ? null : tenth(piece.height) };
  }
  const pt = partTypeOf(elements, piece);
  if (!pt) return null;
  try {
    const prims = mountedGeometry(resolveGeometry(pt.definition, piece.values), piece.mount);
    if (prims.length === 0) return null;
    const b = localBounds(prims);
    // Part local frame: x along facing direction (depth), y across width, z up (height).
    const depth = tenth(b.max[0] - b.min[0]);
    const width = tenth(b.max[1] - b.min[1]);
    const height = tenth(b.max[2] - b.min[2]);
    if (width <= 0 && depth <= 0 && height <= 0) return null;
    return { width, depth, height: height > 0 ? height : null };
  } catch {
    return null;
  }
}

/** The FF&E schedule of the furniture and placed FF&E library parts in the model: one row per distinct item (source kind, type, values and modelled size), sorted by tag. */
export function ffeSchedule(model: Pick<ModelState, "elements">, options: FfeScheduleOptions = {}): FfeSchedule | { readonly refused: string } {
  const wanted = options.roomIds === undefined ? null : new Set(options.roomIds);
  if (wanted) {
    const strangers = [...wanted].filter((id) => { const r = model.elements[id]; return !(r && isLiveElement(r) && r.kind === "space"); });
    if (strangers.length > 0) return { refused: `${strangers.join(", ")} isn't a room (space) in this model.` };
  }
  if (options.longLeadOverWeeks !== undefined && !validLongLeadThreshold(options.longLeadOverWeeks)) {
    return { refused: `longLeadOverWeeks must be a number of weeks from 0 to ${LEAD_TIME_MAX_WEEKS}.` };
  }
  const longLeadOverWeeks = options.longLeadOverWeeks ?? null;
  const current = new Map<string, string>();
  for (const c of options.current ?? []) {
    const source = typeof c?.source === "string" ? c.source.trim() : "", revision = typeof c?.revision === "string" ? c.revision.trim() : "";
    if (source === "" || revision === "") return { refused: "Each current source needs its name and its revision as text." };
    if (current.has(source)) return { refused: `${source} is listed twice as a current source. Give it once.` };
    current.set(source, revision);
  }

  type Acc = Omit<FfeRow, "quantity" | "ids" | "rooms" | "inNoRoom" | "missing"> & { ids: ElementId[]; rooms: Map<string, { number: string | null; name: string | null; quantity: number }>; inNoRoom: number };
  const rows = new Map<string, Acc>();
  const pieces: FfePiece[] = [
    ...elementsOfKind(model.elements, "component").filter(isFurnitureComponent),
    ...elementsOfKind(model.elements, "part").filter((p): p is PartInstance => isFfeLibraryPart(model.elements, p)),
  ];
  for (const piece of pieces) {
    const room = componentRoom(model.elements, piece);
    if (wanted && (room === null || !wanted.has(room.id))) continue;
    const type = piece.kind === "component"
      ? (piece.typeId !== undefined && model.elements[piece.typeId]?.kind === "element_type" ? asElementId(piece.typeId) : null)
      : (model.elements[piece.typeId]?.kind === "part_type" ? asElementId(piece.typeId) : null);
    const item = {
      tag: ffeTextValue(model.elements, piece, "tag"),
      name: ffeItemName(model.elements, piece) ?? piece.id,
      sourceKind: (piece.kind === "part" ? "library_part" : "furniture") as FfeSourceKind,
      typeId: type,
      vendor: ffeTextValue(model.elements, piece, "vendor"),
      itemCode: ffeTextValue(model.elements, piece, "itemCode"),
      finish: ffeTextValue(model.elements, piece, "finish"),
      fabric: ffeTextValue(model.elements, piece, "fabric"),
      vendorSizeMm: {
        width: ffeVendorSizeMm(model.elements, piece, "width"),
        depth: ffeVendorSizeMm(model.elements, piece, "depth"),
        height: ffeVendorSizeMm(model.elements, piece, "height"),
      },
      modelledSizeMm: modelledSizeMmOf(model.elements, piece),
      procurement: ffeProcurementOf(model.elements, piece, current, longLeadOverWeeks),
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
    || a.sourceKind.localeCompare(b.sourceKind)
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
      longLead: out.filter((r) => r.procurement.longLead).length,
      longLeadOverWeeks,
    },
  };
}

export const FFE_SCHEDULE_NAME = "FF&E schedule";

const field = (id: string, path: string, heading: string, widthMm: number): ScheduleColumnDef => ({ id, kind: "field", path, heading, widthMm });

export interface FfeScheduleDefinitionOptions {
  readonly name?: string;
  /** Only FF&E standing in these rooms (spaces), by id. Absent: all. Empty: none. */
  readonly roomIds?: readonly string[];
  /**
   * Also print the lead time, its source and the source's revision. Pieces on one line that differ print as varying;
   * `ffeSchedule` gives each its own row. Absent: the schedule as it has always printed (unless `longLeadOverWeeks` is given).
   */
  readonly procurement?: boolean;
  /**
   * Add a `LONG LEAD (OVER N WK)` column flagging items whose sourced lead time exceeds this many weeks
   * (also enables the procurement columns). Missing or unsourced lead times stay blank and are never flagged.
   */
  readonly longLeadOverWeeks?: number;
}

/**
 * The FF&E schedule as a live v2 schedule: native furniture and placed FF&E library parts grouped by tag, source kind,
 * item, item code and the room they stand in, with a count. It reads the model each time it draws, opens in the grid,
 * exports cleanly to CSV and prints on a sheet. A blank stays blank.
 */
export function ffeScheduleDefinition(options: FfeScheduleDefinitionOptions = {}): ScheduleDefinitionV2 {
  const over = options.longLeadOverWeeks;
  if (over !== undefined && !validLongLeadThreshold(over)) {
    throw new Error(`longLeadOverWeeks must be a number of weeks from 0 to ${LEAD_TIME_MAX_WEEKS}`);
  }
  const showProcurement = Boolean(options.procurement) || over !== undefined;
  const filters: ScheduleFilter[] = [{ path: FFE_INCLUDED_FIELD, op: "equals", value: "yes" }];
  if (options.roomIds !== undefined) {
    const kept = options.roomIds.map((id) => id.trim()).filter((id) => id !== "");
    // An explicit empty list selects nothing; an empty "in" list is invalid.
    filters.push(kept.length > 0 ? { path: COMPONENT_ROOM_ID_FIELD, op: "in", value: kept } : { path: FFE_INCLUDED_FIELD, op: "absent" });
  }
  return {
    name: options.name ?? FFE_SCHEDULE_NAME,
    source: { kind: "classes", classes: FFE_CLASSES, includeSubclasses: true },
    columns: [
      field("tag", FFE_TAG_FIELD, "TAG", 16),
      field("type", FFE_ITEM_FIELD, "ITEM", 34),
      field("vendor", FFE_VENDOR_FIELD, "VENDOR", 30),
      field("item_code", FFE_ITEM_CODE_FIELD, "ITEM CODE", 22),
      field("finish", FFE_FINISH_FIELD, "FINISH", 28),
      field("fabric", FFE_FABRIC_FIELD, "FABRIC", 24),
      field("width", FFE_VENDOR_WIDTH_FIELD, "W (VENDOR)", 25),
      field("depth", FFE_VENDOR_DEPTH_FIELD, "D (VENDOR)", 25),
      field("height", FFE_VENDOR_HEIGHT_FIELD, "H (VENDOR)", 25),
      ...(showProcurement ? [
        { ...field("lead_time", FFE_LEAD_TIME_FIELD, "LEAD TIME", 20), unit: "wk" as const },
        field("source", FFE_SOURCE_FIELD, "SOURCE", 34),
        field("source_revision", FFE_SOURCE_REVISION_FIELD, "SOURCE REV.", 22),
      ] : []),
      ...(over !== undefined ? [{
        id: "long_lead",
        kind: "formula" as const,
        heading: `LONG LEAD (OVER ${over} WK)`,
        expression: `if({${FFE_SOURCED_LEAD_WEEKS_FIELD}} > ${over}, "LONG LEAD", "")`,
        widthMm: 30,
      }] : []),
      field("room", COMPONENT_ROOM_FIELD, "ROOM (BY LOCATION)", 30),
      { id: "count", kind: "field", path: "count", heading: "QTY", widthMm: 12, total: true },
    ],
    filters,
    sort: [
      { path: FFE_TAG_FIELD, direction: "asc" },
      { path: FFE_ITEM_FIELD, direction: "asc" },
      { path: FFE_SOURCE_KIND_FIELD, direction: "asc" },
      { path: FFE_ITEM_CODE_FIELD, direction: "asc" },
      { path: FFE_ROW_KEY_FIELD, direction: "asc" },
      { path: COMPONENT_ROOM_FIELD, direction: "asc" },
      { path: COMPONENT_ROOM_ID_FIELD, direction: "asc" },
    ],
    groups: [
      { path: FFE_TAG_FIELD, header: false, footer: false, totals: false },
      { path: FFE_ROW_KEY_FIELD, header: false, footer: false, totals: false },
      { path: COMPONENT_ROOM_ID_FIELD, header: false, footer: false, totals: false },
    ],
    grandTotals: true,
    itemize: false,
    showAutoCount: false,
    presentation: { kind: "list" },
    display: { textSizeMm: 2, emptyText: "NO FURNITURE PLACED" },
  };
}
