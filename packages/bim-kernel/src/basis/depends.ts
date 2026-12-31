import type { PackSet } from "../packs/set";
import { activePackSet } from "../packs/scope";
import type { BimElement } from "../types";
import { readBasis, storedValueBasis } from "./read";
import { BASIS_NOT_RECORDED, basisTable, type BasisId, type ValueBasis } from "./types";

/**
 * What a result depends on, read off the records it used (#2315). A result
 * names its inputs (a whole record, or one value on it by the key the record
 * stores it under: `height`, `zz.risers`), and this says how far
 * along each one is, which is weakest, and which are placeholders. It writes
 * nothing and guesses nothing: an input with no basis reads "not recorded",
 * and a rung this release doesn't know is kept as stored but not ranked.
 */

/** The rung a placeholder carries: a value somebody put in to stand for one nobody has yet. */
export const BASIS_PLACEHOLDER: BasisId = "assumed";

/** One input a result depends on, with the basis it reads. */
export interface BasisInput {
  readonly elementId: string;
  /** The value's key on the record; absent for the whole record. */
  readonly key?: string;
  readonly kind: string;
  /** Null when nothing is recorded. */
  readonly basis: ValueBasis | null;
  /** The rung's label ("Assumed"), a rung this release doesn't know as stored, or "not recorded". */
  readonly words: string;
  /** Where the basis was read: the value's own entry, the record's, or nowhere. */
  readonly from: "value" | "record" | "none";
}

/** The inputs taken together. */
export interface BasisSummary {
  /** The earliest rung among the inputs that have a registered one; null when none has. */
  readonly weakest: BasisId | null;
  readonly weakestWords: string | null;
  /** Inputs at the placeholder rung, in input order. */
  readonly placeholders: readonly BasisInput[];
  /** Inputs with nothing recorded. */
  readonly notRecorded: readonly BasisInput[];
  /** Inputs whose rung this release doesn't know: kept, not ranked. */
  readonly unranked: readonly BasisInput[];
  /** In words: "Weakest: Assumed. Depends on a placeholder: stair stair-main." */
  readonly summary: string;
}

/** Words for one basis: the rung's label ("Assumed"), an unknown rung id as stored, or "not recorded". */
export function basisWordsOf(basis: ValueBasis | null, set: PackSet = activePackSet()): string {
  if (!basis) return BASIS_NOT_RECORDED;
  return basisTable(set).row(basis.maturity)?.label ?? basis.maturity;
}

/** One basis input for any requirement or parameter value, not only a stored model record. */
export function basisInputOf(
  ref: { readonly elementId: string; readonly key?: string; readonly kind: string },
  basis: ValueBasis | null,
  from: BasisInput["from"] = basis ? "value" : "none",
  set: PackSet = activePackSet(),
): BasisInput {
  return {
    elementId: ref.elementId,
    ...(ref.key !== undefined ? { key: ref.key } : {}),
    kind: ref.kind,
    basis,
    words: basisWordsOf(basis, set),
    from: basis ? from : "none",
  };
}

/** Counts of inputs by recording state and maturity rung id. */
export interface BasisCounts {
  readonly total: number;
  readonly notRecorded: number;
  readonly placeholder: number;
  readonly unranked: number;
  /** Recorded inputs counted by rung id (e.g. `{ assumed: 1, measured: 2 }`). */
  readonly byMaturity: Readonly<Record<string, number>>;
}

/** A full basis rollup: the inputs, `summarizeBasis`, and explicit maturity counts. */
export interface BasisRollup extends BasisSummary {
  readonly inputs: readonly BasisInput[];
  readonly counts: BasisCounts;
}

/**
 * The inputs one reference adds. A value with its own entry reads it; a value
 * without one reads the record's. A value with its own entry on a record that
 * reads weaker adds the record too: a measured width doesn't make a placeholder
 * stair real.
 */
export function basisInputsOf(el: BimElement, key?: string, set: PackSet = activePackSet()): BasisInput[] {
  const ref = { elementId: el.id, ...(key !== undefined ? { key } : {}), kind: el.kind };
  const record = readBasis(el, { set });
  const recordBasis = record.known ? record.basis : null;
  const recordInput: BasisInput = { ...ref, basis: recordBasis, words: basisWordsOf(recordBasis, set), from: recordBasis ? "record" : "none" };
  if (key === undefined) return [recordInput];
  const own = storedValueBasis(el, key);
  if (!own) return [recordInput];
  const valueInput: BasisInput = { ...ref, basis: own, words: basisWordsOf(own, set), from: "value" };
  const table = basisTable(set);
  const ownRow = table.row(own.maturity);
  const recordRow = recordBasis ? table.row(recordBasis.maturity) : undefined;
  // If either rung is unknown, neither can safely supersede the other.
  // A pack may register a rung at or below assumed. A placeholder is still a dependency.
  const placeholder = recordBasis?.maturity === BASIS_PLACEHOLDER && own.maturity !== BASIS_PLACEHOLDER;
  if (recordBasis && (placeholder || !ownRow || !recordRow || recordRow.order < ownRow.order)) {
    const { key: _key, ...whole } = recordInput;
    return [whole, valueInput];
  }
  return [valueInput];
}

function named(input: BasisInput): string {
  const kind = (input.kind.split(".").pop() ?? input.kind).replace(/_/g, " ");
  return `${kind} ${input.elementId}${input.key !== undefined ? ` ${input.key}` : ""}`;
}

/** The weakest rung, the placeholders and the gaps among `inputs`, in words. */
export function summarizeBasis(inputs: readonly BasisInput[], set: PackSet = activePackSet()): BasisSummary {
  const table = basisTable(set);
  let weakest: { id: BasisId; label: string; order: number } | null = null;
  const placeholders: BasisInput[] = [];
  const notRecorded: BasisInput[] = [];
  const unranked: BasisInput[] = [];
  for (const input of inputs) {
    if (!input.basis) {
      notRecorded.push(input);
      continue;
    }
    if (input.basis.maturity === BASIS_PLACEHOLDER) placeholders.push(input);
    const row = table.row(input.basis.maturity);
    if (!row) {
      unranked.push(input);
      continue;
    }
    if (!weakest || row.order < weakest.order) weakest = { id: row.id, label: row.label, order: row.order };
  }
  const parts = [weakest ? `Weakest: ${weakest.label}.` : "No input has a known rung."];
  if (placeholders.length) parts.push(`Depends on ${placeholders.length === 1 ? "a placeholder" : `${placeholders.length} placeholders`}: ${placeholders.map(named).join(", ")}.`);
  if (notRecorded.length) parts.push(`Not recorded: ${notRecorded.map(named).join(", ")}.`);
  if (unranked.length) parts.push(`Rung not known here: ${unranked.map((i) => `${named(i)} (${i.basis?.maturity ?? ""})`).join(", ")}.`);
  return { weakest: weakest?.id ?? null, weakestWords: weakest?.label ?? null, placeholders, notRecorded, unranked, summary: parts.join(" ") };
}

/** Roll up `inputs` using `summarizeBasis` and explicit counts per maturity rung. */
export function rollupBasis(inputs: readonly BasisInput[], set: PackSet = activePackSet()): BasisRollup {
  const summary = summarizeBasis(inputs, set);
  const byMaturity: Record<string, number> = {};
  for (const input of inputs) {
    if (!input.basis) continue;
    byMaturity[input.basis.maturity] = (byMaturity[input.basis.maturity] ?? 0) + 1;
  }
  return {
    ...summary,
    inputs: [...inputs],
    counts: {
      total: inputs.length,
      notRecorded: summary.notRecorded.length,
      placeholder: summary.placeholders.length,
      unranked: summary.unranked.length,
      byMaturity,
    },
  };
}
