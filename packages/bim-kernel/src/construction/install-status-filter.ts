// SPDX-License-Identifier: Apache-2.0
import { elementValues, isLiveElement } from "../store";
import type { BimElement } from "../types";
import { installStatusOn, readInstallRecord } from "./install-status";
import { constructionStages, stageMembersOf } from "./members";
import { datesOf, isPlannedDate, stateAt } from "./stage-dates";

/**
 * The installed-status view filter (#2291): which colour each element takes
 * when the live model is coloured by what site recorded on a day. The editor
 * colours by this read, and `schedule.installStatusFilter` returns the same
 * answer to a script, so a person and a script never see two answers.
 *
 * Only elements with something to say are classed: an element in a
 * construction stage, or one with an installed record. Every other element
 * keeps its own look. A record that can't be read is its own class, never
 * shown as not started. A deleted element (a tombstone) is never classed,
 * whatever record it kept.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** In legend order: the most done first. */
export const INSTALL_FILTER_CLASSES = ["inspected", "installed", "late", "not_started", "unreadable"] as const;
export type InstallFilterClass = (typeof INSTALL_FILTER_CLASSES)[number];

/** Plain words for each class, for a legend. */
export const INSTALL_FILTER_LABELS: Readonly<Record<InstallFilterClass, string>> = {
  inspected: "Inspected",
  installed: "Installed",
  late: "Late (due, not installed)",
  not_started: "Not installed yet",
  unreadable: "Record can't be read",
};

export interface InstallFilterGroup {
  readonly status: InstallFilterClass;
  readonly label: string;
  /** Element ids in this class, sorted. */
  readonly elementIds: readonly string[];
}

export interface InstallStatusFilter {
  /** The day read (YYYY-MM-DD). A step recorded after it doesn't count yet. */
  readonly on: string;
  /** One group per class, in legend order, empty ones included so a legend keeps its order. */
  readonly groups: readonly InstallFilterGroup[];
  /** Elements classed in all. */
  readonly classed: number;
  /** Why each unreadable record can't be read, by element id. */
  readonly problems: readonly { readonly elementId: string; readonly message: string }[];
}

/** A problem with the day in words, or null. */
export function installStatusFilterProblem(on: unknown): string | null {
  if (typeof on !== "string" || !isPlannedDate(on)) return `"${String(on)}" is not a date. Write it as YYYY-MM-DD, for example 2026-12-20`;
  return null;
}

/**
 * Each element's class on `on`. An element in a stage whose planned finish
 * has passed by `on` (finish day included), with no install counted by then,
 * is late. Throws on a bad day (`installStatusFilterProblem`).
 */
export function installStatusFilter(elements: Elements, on: string): InstallStatusFilter {
  const problem = installStatusFilterProblem(on);
  if (problem) throw new Error(problem);
  const due = new Set<string>();
  const staged = new Set<string>();
  const members = stageMembersOf(elements);
  for (const stage of constructionStages(elements)) {
    const dates = datesOf(stage);
    const complete = dates !== null && stateAt(dates.start, dates.finish, on) === "complete";
    for (const id of members.byStage.get(String(stage.id)) ?? []) {
      if (!isLiveElement(elements[id])) continue;
      staged.add(id);
      if (complete) due.add(id);
    }
  }
  const byClass = new Map<InstallFilterClass, string[]>(INSTALL_FILTER_CLASSES.map((c) => [c, []]));
  const problems: { elementId: string; message: string }[] = [];
  for (const el of elementValues(elements)) {
    if (!isLiveElement(el)) continue;
    const id = String(el.id);
    const hasRecord = "installStatus" in el && el.installStatus !== undefined;
    if (!hasRecord && !staged.has(id)) continue;
    const read = readInstallRecord(el);
    let cls: InstallFilterClass;
    if ("problem" in read) {
      cls = "unreadable";
      problems.push({ elementId: id, message: read.problem });
    } else {
      const now = installStatusOn(read.record, on);
      cls = now !== "not_started" ? now : due.has(id) ? "late" : "not_started";
    }
    byClass.get(cls)?.push(id);
  }
  const groups = INSTALL_FILTER_CLASSES.map((status) => ({ status, label: INSTALL_FILTER_LABELS[status], elementIds: (byClass.get(status) ?? []).sort() }));
  return {
    on,
    groups,
    classed: groups.reduce((n, g) => n + g.elementIds.length, 0),
    problems: problems.sort((a, b) => a.elementId.localeCompare(b.elementId)),
  };
}
