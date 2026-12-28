// SPDX-License-Identifier: Apache-2.0
import type { shownOnSheets } from "./sheets-showing";

// Field providers load while command handlers are still initializing. Importing
// the renderer here would register view commands before their registry exists.
let lookup: typeof shownOnSheets | undefined;
export function registerSheetLookup(read: typeof shownOnSheets): void {
  lookup = read;
}

export const locatingSheets: typeof shownOnSheets = (...args) => lookup?.(...args) ?? [];
