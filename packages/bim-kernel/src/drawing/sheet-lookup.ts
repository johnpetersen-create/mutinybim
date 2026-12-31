// SPDX-License-Identifier: Apache-2.0
import type { sheetsShowingElements, shownOnSheets } from "./sheets-showing";

// Field providers and calc-sheet templates load while drawing views are still initializing.
// Routing sheet lookup through this registration avoids a calc-sheets <-> drawing/views cycle.
let lookup: typeof shownOnSheets | undefined;
export function registerSheetLookup(read: typeof shownOnSheets): void {
  lookup = read;
}

export const locatingSheets: typeof shownOnSheets = (...args) => lookup?.(...args) ?? [];

let showingLookup: typeof sheetsShowingElements | undefined;
export function registerSheetsShowingLookup(read: typeof sheetsShowingElements): void {
  showingLookup = read;
}

export const readSheetsShowingElements: typeof sheetsShowingElements = (...args) => showingLookup?.(...args) ?? [];
