// SPDX-License-Identifier: Apache-2.0
/** What a view's Show only says. What it leaves out is `show-only.ts`'s, which reads the kinds that read this. */
import type { ViewProps } from "../documents";

export const GUEST_VIEW = "guest:";

const isNames = (stored: unknown): stored is readonly string[] => Array.isArray(stored) && stored.every((one) => typeof one === "string");

/** The disciplines a view shows only; null when it shows everything. A damaged record, one that isn't a list of names, counts as everything, so it can't stop a view. */
export function showOnlyOf(props: ViewProps | undefined): readonly string[] | null {
  const only: unknown = props?.showOnlyDisciplines;
  return !isNames(only) || only.length === 0 || only.includes("all") ? null : only;
}

/** Whether a view that shows some disciplines only leaves out the objects nothing says whose they are. */
export const hidesUnidentified = (props: ViewProps | undefined): boolean => showOnlyOf(props) !== null && props?.showOnlyUnidentified === false;

/**
 * What a guest's copy says in place of a view's Show only. Whose work a thing
 * is follows from its IFC class, or from a discipline the firm made up, and
 * neither is sent. So each thing says which of these views leave it out (`leftOutOf`).
 */
export const guestShowOnly = (viewId: string): string => `${GUEST_VIEW}${viewId}`;
