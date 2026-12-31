// SPDX-License-Identifier: Apache-2.0
import {
  ffeFinishLegend as readFfeFinishLegend,
  ffeSchedule as readFfeSchedule,
  ffeScheduleDefinition,
  ffeValues as checkFfeValues,
  type FfeField,
  type FfeFinishLegendMissingItem,
  type FfeFinishLegendWarningKind,
  type FfeProcurementField,
  type FfeSourceKind,
  type FfeSourceStatus,
  type FfeValuesInput,
} from "@permitzip/bim-pack-architecture";
import { LEAD_TIME_MAX_WEEKS, type ModelState } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { spaceIdOf } from "./kit-room-constraints";
import { onCompleteWorking, onWorking } from "./working";

/**
 * The FF&E schedule from furniture types and placed library parts (#2307). `building.ffeValues` checks the values and
 * keys them by the architecture add-on's FF&E parameters, to store on a furniture element type (`create_element_type`
 * values, or `set_element_values` on the type) or directly on a placed library part (`set_element_values`).
 * `building.ffeSchedule` reads them back with counts, rooms (inferred), procurement lead-time status and long-lead
 * flags; `building.ffeFinishLegend` aggregates unique finishes with missing-finish warnings; `documents.ffeSchedule`
 * makes the live schedule view (which exports cleanly to CSV via `documents.exportModel(ctx, { format: "csv", scope: { view } })`).
 * Nothing is guessed and no price is stored.
 */

/** FF&E values for a furniture type or placed library part. Every field is optional; give at least one. Sizes are the vendor's, kept apart from the modelled box. */
export interface FfeValuesSpec {
  readonly tag?: string;
  readonly vendor?: string;
  readonly itemCode?: string;
  readonly finish?: string;
  readonly fabric?: string;
  readonly vendorSize?: { readonly width?: Measure; readonly depth?: Measure; readonly height?: Measure };
  /** Order to delivery, like units.of("time", 8, "wk"). Needs `source`: no lead time is guessed. */
  readonly leadTime?: Measure;
  /** Where the vendor's values came from: a quote number, a catalogue page. */
  readonly source?: string;
  /** The revision or date of that source. Needs `source`. */
  readonly sourceRevision?: string;
}

export interface FfeScheduleSpec {
  /** Only pieces standing in these rooms, by space id or number. Absent: every FF&E piece (furniture and placed FF&E library parts). */
  readonly rooms?: readonly string[];
  /** The revision each source is at now, as you know it. An item quoting an older one reads "stale"; a source you leave out reads "not_checked". */
  readonly current?: readonly { readonly source: string; readonly revision: string }[];
  /** Flag items whose sourced lead time exceeds this duration, like units.of("time", 8, "wk"). Missing or unsourced lead times are never flagged. */
  readonly longLeadOver?: Measure;
}

export interface FfeScheduleRow {
  readonly tag: string | null;
  /** The element type's name, else the piece's own type name (or library part family/type name). */
  readonly name: string;
  /** Native furniture component or placed library part. */
  readonly sourceKind: FfeSourceKind;
  readonly typeId: string | null;
  readonly vendor: string | null;
  readonly itemCode: string | null;
  readonly finish: string | null;
  readonly fabric: string | null;
  /** As the vendor states it. Each is null when not given. */
  readonly vendorSize: { readonly width: Measure | null; readonly depth: Measure | null; readonly height: Measure | null };
  /** The modelled box as placed. The vendor's size never changes it. Null only for a library part whose bounds can't be resolved. */
  readonly modelledSize: { readonly width: Measure; readonly depth: Measure; readonly height: Measure | null } | null;
  readonly quantity: number;
  readonly ids: readonly string[];
  /** The rooms they stand in, worked out from where each stands (basis "inferred"). */
  readonly rooms: readonly { readonly room: string; readonly number: string | null; readonly name: string | null; readonly quantity: number; readonly basis: "inferred" }[];
  readonly inNoRoom: number;
  /** The fields this item has no value for. */
  readonly missing: readonly FfeField[];
  /** What the vendor states about supply. `leadTime` is null when none is given or it has no source (then `unsourcedLeadTime` holds it). */
  readonly procurement: {
    readonly leadTime: Measure | null;
    readonly unsourcedLeadTime: Measure | null;
    readonly source: string | null;
    readonly sourceRevision: string | null;
    readonly sourceStatus: FfeSourceStatus;
    readonly longLead: boolean;
    readonly missing: readonly FfeProcurementField[];
  };
}

export interface FfeScheduleResult {
  readonly rows: readonly FfeScheduleRow[];
  readonly quantity: number;
  /** How many rows have no value for each field: tag, vendor, itemCode, finish, fabric, vendorSize. */
  readonly missing: Readonly<Record<FfeField, number>>;
  /** Tags more than one item carries. */
  readonly sharedTags: readonly { readonly tag: string; readonly items: number }[];
  /** How many rows lack each procurement value, how many quote a stale source, and how many exceed `longLeadOver`. */
  readonly procurement: {
    readonly missing: Readonly<Record<FfeProcurementField, number>>;
    readonly stale: number;
    readonly longLead: number;
    readonly longLeadOver: Measure | null;
  };
}

export interface FfeFinishLegendSpec {
  /** Only FF&E standing in these rooms, by space id or number. Absent: every FF&E piece. */
  readonly rooms?: readonly string[];
}

export interface FfeFinishLegendEntryResult {
  readonly finish: string;
  readonly vendors: readonly string[];
  readonly tags: readonly string[];
  readonly itemCodes: readonly string[];
  readonly fabrics: readonly string[];
  readonly rooms: readonly { readonly room: string; readonly number: string | null; readonly name: string | null; readonly quantity: number; readonly basis: "inferred" }[];
  readonly inNoRoom: number;
  readonly quantity: number;
  readonly itemCount: number;
  readonly ids: readonly string[];
}

export interface FfeFinishLegendWarningResult {
  readonly kind: FfeFinishLegendWarningKind;
  readonly ids: readonly string[];
  readonly message: string;
}

export interface FfeFinishLegendResult {
  readonly entries: readonly FfeFinishLegendEntryResult[];
  readonly totalQuantity: number;
  readonly finishedQuantity: number;
  readonly missingFinishQuantity: number;
  readonly missingFinishItems: readonly FfeFinishLegendMissingItem[];
  readonly warnings: readonly FfeFinishLegendWarningResult[];
}

export interface FfeScheduleViewSpec {
  readonly name?: string;
  readonly id?: string;
  readonly rooms?: readonly string[];
  readonly procurement?: boolean;
  /** Add a LONG LEAD column flagging items whose sourced lead time exceeds this duration, like units.of("time", 8, "wk"). Also shows procurement columns. */
  readonly longLeadOver?: Measure;
}

const VALUES_OPTIONS = knownOptionKeys<FfeValuesSpec>({ tag: true, vendor: true, itemCode: true, finish: true, fabric: true, vendorSize: true, leadTime: true, source: true, sourceRevision: true });
const SIZE_OPTIONS = knownOptionKeys<NonNullable<FfeValuesSpec["vendorSize"]>>({ width: true, depth: true, height: true });
const SCHEDULE_OPTIONS = knownOptionKeys<FfeScheduleSpec>({ rooms: true, current: true, longLeadOver: true });
const LEGEND_OPTIONS = knownOptionKeys<FfeFinishLegendSpec>({ rooms: true });
const VIEW_OPTIONS = knownOptionKeys<FfeScheduleViewSpec>({ name: true, id: true, rooms: true, procurement: true, longLeadOver: true });
const len = (mm: number): Measure => measure("length", mm, "mm");

function sizeMm(m: Measure | undefined, what: string): number | undefined {
  if (m === undefined) return undefined;
  if (!m || typeof m !== "object" || m.kind !== "length") throw new ScriptRunError(`building.ffeValues: vendorSize.${what} is a length, like units.in(26).`);
  return measureIn(m, "mm");
}

function weeksOf(m: Measure | undefined, caller: string, fieldName: string): number | undefined {
  if (m === undefined) return undefined;
  if (!m || typeof m !== "object" || m.kind !== "time") throw new ScriptRunError(`${caller}: ${fieldName} is a time, like units.of("time", 8, "wk").`);
  return measureIn(m, "wk");
}

function thresholdWeeksOf(m: Measure | undefined, caller: string): number | undefined {
  const weeks = weeksOf(m, caller, "longLeadOver");
  if (weeks === undefined) return undefined;
  if (!Number.isFinite(weeks) || weeks < 0 || weeks > LEAD_TIME_MAX_WEEKS) {
    throw new ScriptRunError(`${caller}: longLeadOver must be from 0 to ${LEAD_TIME_MAX_WEEKS} weeks.`);
  }
  return weeks;
}

/** Checks FF&E values and keys them by parameter, to store on a furniture element type or placed library part. Throws with the reason when refused. */
export function ffeValues(spec: FfeValuesSpec): Readonly<Record<string, number | string | boolean>> {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("building.ffeValues: give { tag, vendor, itemCode, finish, fabric, vendorSize, leadTime, source, sourceRevision }.");
  assertKnownOptions(spec, VALUES_OPTIONS, "building.ffeValues");
  if (spec.vendorSize !== undefined) assertKnownOptions(spec.vendorSize, SIZE_OPTIONS, "building.ffeValues.vendorSize");
  const input: Record<string, string | number | undefined> = {
    tag: spec.tag, vendor: spec.vendor, itemCode: spec.itemCode, finish: spec.finish, fabric: spec.fabric,
    vendorWidthMm: sizeMm(spec.vendorSize?.width, "width"), vendorDepthMm: sizeMm(spec.vendorSize?.depth, "depth"), vendorHeightMm: sizeMm(spec.vendorSize?.height, "height"),
    leadTimeWeeks: weeksOf(spec.leadTime, "building.ffeValues", "leadTime"), source: spec.source, sourceRevision: spec.sourceRevision,
  };
  for (const k of Object.keys(input)) if (input[k] === undefined) delete input[k];
  const out = checkFfeValues(input as FfeValuesInput);
  if ("refused" in out) throw new ScriptRunError(`building.ffeValues: ${out.refused}`);
  return out.values;
}

/** The FF&E schedule of the furniture and placed FF&E library parts: one row per item with its source kind, quantity, rooms (inferred), values and long-lead status, blanks counted. */
export function ffeSchedule(ctx: ScriptContext, spec: FfeScheduleSpec = {}): FfeScheduleResult {
  assertKnownOptions(spec, SCHEDULE_OPTIONS, "building.ffeSchedule");
  if (spec.rooms !== undefined && !Array.isArray(spec.rooms)) throw new ScriptRunError("building.ffeSchedule: rooms must be a list of room ids or numbers.");
  if (spec.current !== undefined && !Array.isArray(spec.current)) throw new ScriptRunError("building.ffeSchedule: current must be a list of { source, revision }.");
  const longLeadOverWeeks = thresholdWeeksOf(spec.longLeadOver, "building.ffeSchedule");
  return onCompleteWorking(ctx, "building.ffeSchedule", (model: ModelState) => {
    const read = readFfeSchedule(model, {
      ...(spec.rooms ? { roomIds: spec.rooms.map((r) => spaceIdOf(model, r, "building.ffeSchedule")) } : {}),
      ...(spec.current ? { current: spec.current } : {}),
      ...(longLeadOverWeeks !== undefined ? { longLeadOverWeeks } : {}),
    });
    if ("refused" in read) throw new ScriptRunError(`building.ffeSchedule: ${read.refused}`);
    const opt = (mm: number | null): Measure | null => (mm === null ? null : len(mm));
    const weeks = (n: number | null): Measure | null => (n === null ? null : measure("time", n, "wk"));
    return {
      quantity: read.quantity,
      missing: read.missing, sharedTags: read.sharedTags,
      procurement: {
        missing: read.procurement.missing,
        stale: read.procurement.stale,
        longLead: read.procurement.longLead,
        longLeadOver: weeks(read.procurement.longLeadOverWeeks),
      },
      rows: read.rows.map((r) => ({
        tag: r.tag, name: r.name, sourceKind: r.sourceKind, typeId: r.typeId, vendor: r.vendor, itemCode: r.itemCode, finish: r.finish, fabric: r.fabric,
        vendorSize: { width: opt(r.vendorSizeMm.width), depth: opt(r.vendorSizeMm.depth), height: opt(r.vendorSizeMm.height) },
        modelledSize: r.modelledSizeMm === null ? null : { width: len(r.modelledSizeMm.width), depth: len(r.modelledSizeMm.depth), height: opt(r.modelledSizeMm.height) },
        quantity: r.quantity, ids: r.ids, inNoRoom: r.inNoRoom, missing: r.missing,
        rooms: r.rooms.map((x) => ({ room: x.roomId, number: x.number, name: x.name, quantity: x.quantity, basis: x.basis })),
        procurement: {
          leadTime: weeks(r.procurement.leadTimeWeeks), unsourcedLeadTime: weeks(r.procurement.unsourcedLeadTimeWeeks),
          source: r.procurement.source, sourceRevision: r.procurement.sourceRevision, sourceStatus: r.procurement.sourceStatus,
          longLead: r.procurement.longLead, missing: r.procurement.missing,
        },
      })),
    };
  }, "building.ffeSchedule counts every piece of furniture and placed FF&E library part and the rooms they stand in. Set reads: { all: true } and run the script again.");
}

/** Aggregates unique stated finishes across scheduled FF&E items (native furniture and placed library parts), with vendors, item codes, rooms, quantities and missing-finish warnings. */
export function ffeFinishLegend(ctx: ScriptContext, spec: FfeFinishLegendSpec = {}): FfeFinishLegendResult {
  assertKnownOptions(spec, LEGEND_OPTIONS, "building.ffeFinishLegend");
  if (spec.rooms !== undefined && !Array.isArray(spec.rooms)) throw new ScriptRunError("building.ffeFinishLegend: rooms must be a list of room ids or numbers.");
  return onCompleteWorking(ctx, "building.ffeFinishLegend", (model: ModelState) => {
    const read = readFfeFinishLegend(model, {
      ...(spec.rooms ? { roomIds: spec.rooms.map((r) => spaceIdOf(model, r, "building.ffeFinishLegend")) } : {}),
    });
    if ("refused" in read) throw new ScriptRunError(`building.ffeFinishLegend: ${read.refused}`);
    return {
      totalQuantity: read.totalQuantity,
      finishedQuantity: read.finishedQuantity,
      missingFinishQuantity: read.missingFinishQuantity,
      missingFinishItems: read.missingFinishItems,
      warnings: read.warnings,
      entries: read.entries.map((e) => ({
        finish: e.finish,
        vendors: e.vendors,
        tags: e.tags,
        itemCodes: e.itemCodes,
        fabrics: e.fabrics,
        rooms: e.rooms.map((x) => ({ room: x.roomId, number: x.number, name: x.name, quantity: x.quantity, basis: x.basis })),
        inNoRoom: e.inNoRoom,
        quantity: e.quantity,
        itemCount: e.itemCount,
        ids: e.ids,
      })),
    };
  }, "building.ffeFinishLegend reads every scheduled FF&E piece and the rooms they stand in. Set reads: { all: true } and run the script again.");
}

/** Creates the live FF&E schedule view: furniture and placed FF&E library parts by tag, item, item code and room, with FF&E values, optional procurement/long-lead columns and a count. Returns its view id. */
export function ffeScheduleView(ctx: ScriptContext, input: FfeScheduleViewSpec = {}): string {
  assertKnownOptions(input, VIEW_OPTIONS, "documents.ffeSchedule");
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.trim() === "")) throw new ScriptRunError("documents.ffeSchedule: name must be text.");
  if (input.rooms !== undefined && !Array.isArray(input.rooms)) throw new ScriptRunError("documents.ffeSchedule: rooms must be a list of room ids or numbers.");
  if (input.procurement !== undefined && typeof input.procurement !== "boolean") throw new ScriptRunError("documents.ffeSchedule: procurement must be true or false.");
  const longLeadOverWeeks = thresholdWeeksOf(input.longLeadOver, "documents.ffeSchedule");
  const rooms = input.rooms;
  const definition = onWorking(ctx, "documents.ffeSchedule", (model) =>
    ffeScheduleDefinition({
      ...(input.name ? { name: input.name.trim() } : {}),
      ...(input.procurement ? { procurement: true } : {}),
      ...(longLeadOverWeeks !== undefined ? { longLeadOverWeeks } : {}),
      ...(rooms ? { roomIds: rooms.map((r) => spaceIdOf(model, r, "documents.ffeSchedule")) } : {}),
    }));
  const viewId = input.id ?? ctx.id("ffe-schedule");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { discipline: "architecture", scheduleV2: definition } });
  return viewId;
}

export type { FfeField, FfeFinishLegendMissingItem, FfeFinishLegendWarningKind, FfeProcurementField, FfeSourceKind, FfeSourceStatus } from "@permitzip/bim-pack-architecture";
