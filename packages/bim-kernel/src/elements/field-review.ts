// SPDX-License-Identifier: Apache-2.0
import { UnitError, measureIn, type Measure } from "@permitzip/bim-units";
import { canonicalJson } from "../canonical";
import { elementClass } from "../categories/element";
import { executeCommand, type Command } from "../commands";
import { fieldValueProblem, withPackParameters } from "../fields/pack-parameters";
import { recordPayloadKeyOf } from "../graph/record-bedrock";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { organizationLockWords, organizationLocksForWrite } from "../organization/rules";
import { withModelStatePacks } from "../packs/scope";
import { activeClassRegistry, type FieldDef } from "../registry";
import { isLiveElement } from "../store";
import { storedField } from "../stored-record";
import type { BimElement, ElementId, ModelState, ParamValue } from "../types";
import { lockedRefusal } from "./lock-words";
import { quantityValues } from "./quantity-values";

/** At most this many records in one field review (#2340). The group and phase reviews take a whole selection. */
export const MAX_FIELD_REVIEW_IDS = 64;

/** How one selected record fares in a field review: changed by the command, or left out and why. */
export type FieldReviewStatus = "eligible" | "already_set" | "locked" | "unavailable" | "incompatible" | "refused";

/** One selected record in a field review; `reason` says in words why it is left out. */
export interface FieldReviewRow {
  readonly id: string;
  readonly status: FieldReviewStatus;
  readonly reason?: string;
}

/** The value a field review sets: text or a choice, yes or no, a measure for a quantity, or null to clear the record's own value. */
export type FieldReviewValue = string | boolean | Measure | null;

/** Read-only review of one registered instance field on a mixed selection. */
export type InstanceFieldReview =
  | {
      readonly ok: true;
      readonly total: number;
      /** The field's key, as `set_element_values` stores it. */
      readonly field: string;
      /** Its label on the first record that has it, else the key. */
      readonly label: string;
      readonly eligible: number;
      readonly unchanged: number;
      readonly locked: number;
      readonly unavailable: number;
      /** The field isn't registered for the record's class, or the value doesn't fit it there. */
      readonly incompatible: number;
      /** The model refused the change on this record, or it would change more than this field. */
      readonly refused: number;
      /** Each selected record once, in selection order. */
      readonly rows: readonly FieldReviewRow[];
      /** Sets only this field on the eligible records; null when none can change. */
      readonly command: Extract<Command, { type: "set_element_values" }> | null;
    }
  | { readonly ok: false; readonly message: string };

type SetValues = Extract<Command, { type: "set_element_values" }>;
type Written = Readonly<Record<string, ParamValue | null>>;

const isMeasure = (v: unknown): v is Measure =>
  typeof v === "object" && v !== null && typeof (v as Measure).kind === "string" && typeof (v as Measure).value === "number";

/** The field as registered for this record's own class, when it is an instance value `set_element_values` writes. */
function instanceField(model: ModelState, el: BimElement, key: string): FieldDef | string {
  const cls = elementClass(model.elements, el);
  if (!cls) return "It has no class, so it has no registered fields.";
  const field = withPackParameters(activeClassRegistry()).field(cls, key);
  if (!field || field.key !== key) return `"${key}" isn't a registered field of a ${cls}.`;
  const writer = field.writer;
  if (writer.kind !== "command" || writer.command !== "set_element_values" || writer.argument !== key || writer.scope === "type" || (field.binding !== undefined && field.binding !== "instance")) {
    return `"${field.label}" isn't a value set on each ${cls} here, so this review can't change it.`;
  }
  return field;
}

/** What `set_element_values` stores for this value on a record of this field, or why it doesn't fit. */
function writtenValues(field: FieldDef, key: string, value: FieldReviewValue): Written | string {
  if (value === null) {
    return field.writer.kind === "command" && field.writer.valueUnit ? quantityValues(key, null, field.writer.valueUnit) : { [key]: null };
  }
  if (field.valueType === "boolean" || field.valueType === "text" || field.valueType === "choice") {
    const choices = field.choices ?? field.constraint?.choices;
    const problem = fieldValueProblem(choices ? { ...field, choices } : field, value);
    if (problem) return `${problem}.`;
    return typeof value === "boolean" || typeof value === "string" ? { [key]: value } : `"${field.label}" cannot take a measure.`;
  }
  if (field.valueType === "quantity" && field.kind && field.unit) {
    if (!isMeasure(value) || value.kind !== field.kind || !Number.isFinite(value.value)) return `"${field.label}" takes a ${field.kind} measure.`;
    const stamp = field.writer.kind === "command" ? field.writer.valueUnit : undefined;
    const stored = field.storedUnit ?? field.unit;
    try {
      const limit = measureIn(value, stored);
      const number = stamp && stamp !== stored ? measureIn(value, stamp) : limit;
      if (!Number.isFinite(number) || !Number.isFinite(limit)) return `"${field.label}" is outside the range of ${stored}.`;
      const { min, max } = field.constraint ?? {};
      if ((min !== undefined && limit < min) || (max !== undefined && limit > max)) return `"${field.label}" is between ${min ?? "any"} and ${max ?? "any"} ${stored}.`;
      return stamp ? quantityValues(key, number, stamp) : { [key]: number };
    } catch (error) {
      if (error instanceof UnitError) return error.message;
      throw error;
    }
  }
  return `"${field.label}" can't be set to a typed value by this review.`;
}

function ownValues(el: BimElement): Readonly<Record<string, unknown>> {
  const values = storedField(el, "values");
  return typeof values === "object" && values !== null ? (values as Readonly<Record<string, unknown>>) : {};
}

const same = (a: unknown, b: ParamValue | null) =>
  typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)) : (a ?? null) === (b ?? null);

/** A record's own property, read without trusting its shape. */
const own = (el: BimElement, name: string): unknown => Object.hasOwn(el, name) ? storedField(el, name) : undefined;

/** Edit bookkeeping every write may touch. */
const BOOKKEEPING = new Set(["version", "authoredRev", "schemaVersion"]);
/** What a first write records: the class the element was recognised as. */
const STAMP = new Set(["classId", "classSource"]);

/** Everything about a record except the written keys and edit bookkeeping, to prove the edit changes nothing else. */
function untouched(el: BimElement, keys: ReadonlySet<string>, stamped: boolean): string {
  const keep = (bag: unknown) => Object.fromEntries(Object.entries(typeof bag === "object" && bag !== null ? bag : {}).filter(([k]) => !keys.has(k)));
  const rest = Object.entries(el).filter(([k]) => !BOOKKEEPING.has(k) && k !== "values" && k !== "valueBasis" && !(stamped && STAMP.has(k)));
  return canonicalJson([Object.fromEntries(rest), keep(own(el, "values")), keep(own(el, "valueBasis"))]);
}

/** Only the written keys changed, apart from bookkeeping and the class a first write stamps (the class this review checked). */
function onlyFieldChanged(model: ModelState, before: BimElement, after: BimElement, keys: ReadonlySet<string>): boolean {
  const stamped = own(before, "classId") === undefined && own(after, "classSource") === "recognised" && own(after, "classId") === elementClass(model.elements, before);
  return untouched(before, keys, stamped) === untouched(after, keys, stamped);
}

/**
 * Review setting one registered instance field on explicit selected ids, or
 * with null clearing each record's own value (its type's value then shows).
 * Each record gets a row: the field must be registered for that record's own
 * class and written by `set_element_values`; a lock, a refusal from the model
 * or any change beyond this field leaves it out with the reason. The command
 * is checked against the model as one edit before it is returned. Changes nothing.
 */
export function previewInstanceField(model: ModelState, selectedIds: readonly string[], key: string, value: FieldReviewValue): InstanceFieldReview {
  return withModelStatePacks(model, () => reviewField(model, selectedIds, key, value));
}

function reviewField(model: ModelState, selectedIds: readonly string[], key: string, value: FieldReviewValue): InstanceFieldReview {
  if (typeof key !== "string" || !key.trim()) return { ok: false, message: "Name one registered field." };
  if (value !== null && typeof value !== "string" && typeof value !== "boolean" && !isMeasure(value)) return { ok: false, message: "Give text, yes or no, a measure, or null to clear the value." };
  const invalid = { ok: false as const, message: "Select a list of nonblank element ids." };
  if (!Array.isArray(selectedIds)) return invalid;
  const selection = new Set<string>();
  for (let i = 0; i < selectedIds.length; i++) {
    const id: unknown = selectedIds[i];
    if (typeof id !== "string" || !id.trim() || id.length > ELEMENT_ID_MAX_LENGTH) return invalid;
    selection.add(id);
    if (selection.size > MAX_FIELD_REVIEW_IDS) return { ok: false, message: `Select at most ${MAX_FIELD_REVIEW_IDS} elements to review one field at once.` };
  }
  if (selection.size === 0) return invalid;

  const rows = new Map<string, FieldReviewRow>();
  const writes = new Map<string, Written>();
  let label: string | undefined;
  for (const id of selection) {
    const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    if (!isLiveElement(el)) {
      rows.set(id, { id, status: "unavailable", reason: `${id} no longer exists.` });
      continue;
    }
    if (el.kind === "service_catalog" || recordPayloadKeyOf(el.kind) !== null) {
      rows.set(id, { id, status: "unavailable", reason: "Select a model element instead of a project record." });
      continue;
    }
    const field = instanceField(model, el, key);
    if (typeof field === "string") {
      rows.set(id, { id, status: "incompatible", reason: field });
      continue;
    }
    label ??= field.label;
    const written = writtenValues(field, key, value);
    if (typeof written === "string") {
      rows.set(id, { id, status: "incompatible", reason: written });
      continue;
    }
    const now = ownValues(el);
    if (Object.entries(written).every(([k, v]) => same(now[k], v))) {
      rows.set(id, { id, status: "already_set", reason: value === null ? "It has no value of its own." : `"${field.label}" is already that value.` });
      continue;
    }
    const pinned = lockedRefusal(el);
    if (pinned) {
      rows.set(id, { id, status: "locked", reason: `${pinned}.` });
      continue;
    }
    rows.set(id, { id, status: "eligible" });
    writes.set(id, written);
  }
  for (const lock of organizationLocksForWrite(model.elements, [...writes.keys()] as ElementId[])) {
    rows.set(lock.elementId, { id: lock.elementId, status: "locked", reason: organizationLockWords(lock) });
    writes.delete(lock.elementId);
  }

  // One command writes one set of values. A record of a class that stores the field another way is reviewed on its own.
  const first = [...writes.values()][0];
  const shared = first ? canonicalJson(first) : "";
  for (const [id, written] of writes) {
    if (canonicalJson(written) === shared) continue;
    rows.set(id, { id, status: "refused", reason: "Its class stores this field differently from the others. Review it on its own." });
    writes.delete(id);
  }
  const command = first ? proveCommand(model, writes, first, rows) : null;
  const list = [...rows.values()];
  const count = (status: FieldReviewStatus) => list.reduce((n, r) => (r.status === status ? n + 1 : n), 0);
  return {
    ok: true,
    total: selection.size,
    field: key,
    label: label ?? key,
    eligible: count("eligible"),
    unchanged: count("already_set"),
    locked: count("locked"),
    unavailable: count("unavailable"),
    incompatible: count("incompatible"),
    refused: count("refused"),
    rows: list,
    command,
  };
}

/**
 * Run the command on a copy of the model until it is accepted and changes
 * only the written keys of the eligible records. A record the model refuses,
 * or that would change in any other way, is left out with the reason.
 */
function proveCommand(model: ModelState, writes: Map<string, Written>, values: Written, rows: Map<string, FieldReviewRow>): SetValues | null {
  const keys = new Set(Object.keys(values));
  const leaveOut = (ids: Iterable<string>, reason: string) => {
    for (const id of ids) {
      rows.set(id, { id, status: "refused", reason });
      writes.delete(id);
    }
  };
  while (writes.size > 0) {
    const command: SetValues = { type: "set_element_values", elementIds: [...writes.keys()], values: { ...values } };
    const result = executeCommand(model, command);
    if (!result.ok) {
      const named = result.error.elementIds.filter((id) => writes.has(id));
      const reason = result.error.message.endsWith(".") ? result.error.message : `${result.error.message}.`;
      leaveOut(named.length ? named : [...writes.keys()], reason);
      continue;
    }
    const changedElsewhere = result.changedIds.filter((id) => !writes.has(id));
    if (changedElsewhere.length) {
      leaveOut([...writes.keys()], `Setting it would also change ${changedElsewhere.length === 1 ? "another record" : `${changedElsewhere.length} other records`}. Change it where that is shown.`);
      break;
    }
    const spread = [...writes.keys()].filter((id) => {
      const before = model.elements[id];
      const after = result.model.elements[id];
      return !before || !after || !onlyFieldChanged(model, before, after, keys);
    });
    if (spread.length) {
      leaveOut(spread, "Setting it would change more of the element than this field, such as its shape. Change it on its own.");
      continue;
    }
    return command;
  }
  return null;
}
