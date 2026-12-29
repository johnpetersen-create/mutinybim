// SPDX-License-Identifier: Apache-2.0
import { ffeSchedule as readFfeSchedule, ffeScheduleDefinition, ffeValues as checkFfeValues, type FfeField, type FfeValuesInput } from "@permitzip/bim-pack-architecture";
import type { ModelState } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { spaceIdOf } from "./kit-room-constraints";
import { onCompleteWorking, onWorking } from "./working";

/**
 * The FF&E schedule from furniture types (#2307). `building.ffeValues` checks the values and keys them by the
 * architecture add-on's FF&E parameters, to store on a furniture element type (`create_element_type` values, or
 * `set_element_values` on the type). `building.ffeSchedule` reads them back with counts and rooms, and
 * `documents.ffeSchedule` makes the live schedule view. Nothing is guessed and no price is stored.
 */

/** FF&E values for a furniture type. Every field is optional; give at least one. Sizes are the vendor's, kept apart from the modelled box. */
export interface FfeValuesSpec {
  readonly tag?: string;
  readonly vendor?: string;
  readonly itemCode?: string;
  readonly finish?: string;
  readonly fabric?: string;
  readonly vendorSize?: { readonly width?: Measure; readonly depth?: Measure; readonly height?: Measure };
}

export interface FfeScheduleSpec {
  /** Only pieces standing in these rooms, by space id or number. Absent: every piece of furniture. */
  readonly rooms?: readonly string[];
}

export interface FfeScheduleRow {
  readonly tag: string | null;
  /** The element type's name, else the piece's own type name. */
  readonly name: string;
  readonly typeId: string | null;
  readonly vendor: string | null;
  readonly itemCode: string | null;
  readonly finish: string | null;
  readonly fabric: string | null;
  /** As the vendor states it. Each is null when not given. */
  readonly vendorSize: { readonly width: Measure | null; readonly depth: Measure | null; readonly height: Measure | null };
  /** The modelled box as placed. The vendor's size never changes it. */
  readonly modelledSize: { readonly width: Measure; readonly depth: Measure; readonly height: Measure | null };
  readonly quantity: number;
  readonly ids: readonly string[];
  /** The rooms they stand in, worked out from where each stands (basis "inferred"). */
  readonly rooms: readonly { readonly room: string; readonly number: string | null; readonly name: string | null; readonly quantity: number; readonly basis: "inferred" }[];
  readonly inNoRoom: number;
  /** The fields this item has no value for. */
  readonly missing: readonly FfeField[];
}

export interface FfeScheduleResult {
  readonly rows: readonly FfeScheduleRow[];
  readonly quantity: number;
  /** How many rows have no value for each field: tag, vendor, itemCode, finish, fabric, vendorSize. */
  readonly missing: Readonly<Record<FfeField, number>>;
}

const VALUES_OPTIONS = knownOptionKeys<FfeValuesSpec>({ tag: true, vendor: true, itemCode: true, finish: true, fabric: true, vendorSize: true });
const SIZE_OPTIONS = knownOptionKeys<NonNullable<FfeValuesSpec["vendorSize"]>>({ width: true, depth: true, height: true });
const SCHEDULE_OPTIONS = knownOptionKeys<FfeScheduleSpec>({ rooms: true });
const VIEW_OPTIONS = knownOptionKeys<{ name?: string; id?: string; rooms?: readonly string[] }>({ name: true, id: true, rooms: true });
const len = (mm: number): Measure => measure("length", mm, "mm");

function sizeMm(m: Measure | undefined, what: string): number | undefined {
  if (m === undefined) return undefined;
  if (!m || typeof m !== "object" || m.kind !== "length") throw new ScriptRunError(`building.ffeValues: vendorSize.${what} is a length, like units.in(26).`);
  return measureIn(m, "mm");
}

/** Checks FF&E values and keys them by parameter, to store on a furniture element type. Throws with the reason when refused. */
export function ffeValues(spec: FfeValuesSpec): Readonly<Record<string, number | string | boolean>> {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("building.ffeValues: give { tag, vendor, itemCode, finish, fabric, vendorSize }.");
  assertKnownOptions(spec, VALUES_OPTIONS, "building.ffeValues");
  if (spec.vendorSize !== undefined) assertKnownOptions(spec.vendorSize, SIZE_OPTIONS, "building.ffeValues.vendorSize");
  const input: Record<string, string | number | undefined> = {
    tag: spec.tag, vendor: spec.vendor, itemCode: spec.itemCode, finish: spec.finish, fabric: spec.fabric,
    vendorWidthMm: sizeMm(spec.vendorSize?.width, "width"), vendorDepthMm: sizeMm(spec.vendorSize?.depth, "depth"), vendorHeightMm: sizeMm(spec.vendorSize?.height, "height"),
  };
  for (const k of Object.keys(input)) if (input[k] === undefined) delete input[k];
  const out = checkFfeValues(input as FfeValuesInput);
  if ("refused" in out) throw new ScriptRunError(`building.ffeValues: ${out.refused}`);
  return out.values;
}

/** The FF&E schedule of the furniture placed: one row per item with its quantity, rooms (inferred) and values, and the blanks counted. */
export function ffeSchedule(ctx: ScriptContext, spec: FfeScheduleSpec = {}): FfeScheduleResult {
  assertKnownOptions(spec, SCHEDULE_OPTIONS, "building.ffeSchedule");
  if (spec.rooms !== undefined && !Array.isArray(spec.rooms)) throw new ScriptRunError("building.ffeSchedule: rooms must be a list of room ids or numbers.");
  return onCompleteWorking(ctx, "building.ffeSchedule", (model: ModelState) => {
    const read = readFfeSchedule(model, spec.rooms ? { roomIds: spec.rooms.map((r) => spaceIdOf(model, r, "building.ffeSchedule")) } : {});
    if ("refused" in read) throw new ScriptRunError(`building.ffeSchedule: ${read.refused}`);
    const opt = (mm: number | null): Measure | null => (mm === null ? null : len(mm));
    return {
      quantity: read.quantity,
      missing: read.missing,
      rows: read.rows.map((r) => ({
        tag: r.tag, name: r.name, typeId: r.typeId, vendor: r.vendor, itemCode: r.itemCode, finish: r.finish, fabric: r.fabric,
        vendorSize: { width: opt(r.vendorSizeMm.width), depth: opt(r.vendorSizeMm.depth), height: opt(r.vendorSizeMm.height) },
        modelledSize: { width: len(r.modelledSizeMm.width), depth: len(r.modelledSizeMm.depth), height: opt(r.modelledSizeMm.height) },
        quantity: r.quantity, ids: r.ids, inNoRoom: r.inNoRoom, missing: r.missing,
        rooms: r.rooms.map((x) => ({ room: x.roomId, number: x.number, name: x.name, quantity: x.quantity, basis: x.basis })),
      })),
    };
  }, "building.ffeSchedule counts every piece of furniture and the rooms they stand in. Set reads: { all: true } and run the script again.");
}

/** Creates the live FF&E schedule view: furniture by tag, item, item code and room, with the FF&E values and a count. rooms: only furniture standing in these rooms, by space id or number. Returns its view id. */
export function ffeScheduleView(ctx: ScriptContext, input: { readonly name?: string; readonly id?: string; readonly rooms?: readonly string[] } = {}): string {
  assertKnownOptions(input, VIEW_OPTIONS, "documents.ffeSchedule");
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.trim() === "")) throw new ScriptRunError("documents.ffeSchedule: name must be text.");
  if (input.rooms !== undefined && !Array.isArray(input.rooms)) throw new ScriptRunError("documents.ffeSchedule: rooms must be a list of room ids or numbers.");
  const rooms = input.rooms;
  const definition = onWorking(ctx, "documents.ffeSchedule", (model) =>
    ffeScheduleDefinition({ ...(input.name ? { name: input.name.trim() } : {}), ...(rooms ? { roomIds: rooms.map((r) => spaceIdOf(model, r, "documents.ffeSchedule")) } : {}) }));
  const viewId = input.id ?? ctx.id("ffe-schedule");
  ctx.edit({ type: "create_view", viewId, name: definition.name, viewType: "schedule", props: { discipline: "architecture", scheduleV2: definition } });
  return viewId;
}

export type { FfeField } from "@permitzip/bim-pack-architecture";
