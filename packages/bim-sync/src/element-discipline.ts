// SPDX-License-Identifier: Apache-2.0
import { isKnownDiscipline, isLiveElement, isStoredDiscipline, partitionOf, reviewPartition, type Partition, type BimElement, type Discipline, type ModelState } from "@permitzip/bim-kernel";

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
 * Summary counts, network rows and element searches must describe the same area.
 * Keep the review rules for shared types and redlines. Sheet designators and
 * circuit adapters are search hints only and cannot grant review authority.
 */
export function readPartition(el: BimElement, elements?: ModelState["elements"]): Partition {
  const area = reviewPartition(el);
  if (el.kind === "service_link") {
    const adapter = el.adapter;
    return { ...area, discipline: adapter && isKnownDiscipline(adapter) ? adapter : el.trade };
  }
  // Viewports and ordinary annotations inherit their sheet's stored trade.
  // Follow its current search discipline only when the sheet is loaded.
  const owner = el.kind === "viewport" ? elements?.[el.sheetId]
    : el.kind === "drawing_item" && el.shape !== "markup" ? elements?.[el.ownerId] : el;
  if (owner?.kind === "sheet" && isLiveElement(owner) && area.discipline === partitionOf(owner).discipline) {
    const given = owner.props?.discipline;
    const discipline = isStoredDiscipline(given) ? given : sheetNumberDiscipline(owner.number);
    if (discipline) return { ...area, discipline };
  }
  return area;
}

export function elementDiscipline(el: BimElement, elements?: ModelState["elements"]): Discipline {
  return readPartition(el, elements).discipline;
}
