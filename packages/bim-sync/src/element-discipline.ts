// SPDX-License-Identifier: Apache-2.0
import { isKnownDiscipline, isStoredDiscipline, partitionOf, type BimElement, type Discipline } from "@permitzip/bim-kernel";

/**
 * Sheet designator letters (the drawing-set convention: "E-101", "M1.01",
 * "FP-201") and the discipline each names. Two letters are tried first.
 */
const SHEET_DESIGNATORS: Readonly<Record<string, Discipline>> = {
  FP: "fire_protection",
  F: "fire_protection",
  A: "architecture",
  I: "architecture",
  S: "structure",
  M: "mechanical",
  H: "mechanical",
  P: "plumbing",
  E: "electrical",
  C: "civil",
  G: "general",
};

/** The discipline a sheet number names ("E-101" → electrical), or null when its letters name none. */
export function sheetNumberDiscipline(sheetNumber: string): Discipline | null {
  const letters = /^\s*([A-Za-z]{1,2})(?=[\s.\-_]*\d)/.exec(sheetNumber)?.[1]?.toUpperCase();
  if (!letters) return null;
  return SHEET_DESIGNATORS[letters] ?? (letters.length === 2 ? (SHEET_DESIGNATORS[letters[0] ?? ""] ?? null) : null);
}

/**
 * The discipline an element belongs to for reading and filtering, computed
 * on read so stored models need no rewrite. A partition says where an
 * element syncs; for most elements that is also its discipline. Two kinds
 * are stored in a partition that does not name their discipline: a service
 * link sits in the global partition (architecture) and reads as its trade
 * (its adapter when that is a discipline), and a sheet sits in the default
 * partition (mechanical) and reads as the discipline it was given, else
 * the one its number names ("E-101": electrical), else its stored one.
 */
export function elementDiscipline(el: BimElement): Discipline {
  if (el.kind === "service_link") {
    const adapter = el.adapter;
    return adapter && isKnownDiscipline(adapter) ? adapter : el.trade;
  }
  if (el.kind === "sheet") {
    // The discipline the sheet was given (create_sheet's `discipline`) wins; else what its number names.
    const given = el.props?.discipline;
    return (isStoredDiscipline(given) ? given : null) ?? sheetNumberDiscipline(el.number) ?? partitionOf(el).discipline;
  }
  return partitionOf(el).discipline;
}
