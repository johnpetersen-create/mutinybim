// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { HatchPattern } from "../annotation/detailing";
import { elementValues, isLiveElement } from "../store";
import type { BimElement } from "../types";
import { installStatusOn, readInstallRecord } from "./install-status";
import { constructionStages, stageMembersOf } from "./members";
import { datesOf, isPlannedDate, stateAt } from "./stage-dates";

/**
 * The installed-status view filter (#2291): which colour or printed hatch each
 * element takes when a view shows what site recorded on a day. The editor,
 * printed drawings (`buildViewScene`), and `schedule.installStatusFilter` all
 * read this same classification, so a person on screen, a printed sheet, and a
 * script never see two answers.
 *
 * Only elements with something to say are classed: an element in a
 * construction stage, or one with an installed record. Every other element
 * keeps its own look (unless the saved view filter sets `other`). A record
 * that can't be read is its own class, never shown as not started. A deleted
 * element (a tombstone) is never classed, whatever record it kept.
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

/** How a status class (or unclassed elements) draws in a view with a saved status filter. */
export const INSTALL_STATUS_VIEW_MODES = ["show", "halftone", "hide"] as const;
export type InstallStatusViewMode = (typeof INSTALL_STATUS_VIEW_MODES)[number];

/** Monochrome-legible printed hatch pattern for one installed-status class. */
export interface InstallStatusHatchSpec {
  readonly pattern: HatchPattern;
  /** Paper-space line spacing, mm. */
  readonly spacingMm: number;
  /** Plain words for legends and keys. */
  readonly label: string;
}

/**
 * Distinct monochrome-legible printed hatches by installed status (#2291):
 * every pattern crosses both horizontal and vertical geometry and remains
 * distinguishable in pure black-and-white print.
 */
export const INSTALL_STATUS_HATCHES: Readonly<Record<InstallFilterClass, InstallStatusHatchSpec>> = {
  inspected: { pattern: "crosshatch", spacingMm: 2.5, label: "Crosshatch (45° / -45°)" },
  installed: { pattern: "diagonal", spacingMm: 2.5, label: "Diagonal (45°)" },
  late: { pattern: "diagonal_reverse", spacingMm: 1.8, label: "Reverse diagonal (-45°, tight)" },
  not_started: { pattern: "dots", spacingMm: 2.2, label: "Dots (stipple)" },
  unreadable: { pattern: "acoustic", spacingMm: 2.0, label: "Dashed crosshatch" },
};

/**
 * Saved installed-status filter on a view (`ViewProps.installStatusFilter`, #2291):
 * filters elements by recorded status on `on` against the 4D plan, applies
 * consistently in both 2D drawings and the live editor, and prints monochrome
 * status hatches on drawings unless `hatch` is `false`.
 */
export interface ViewInstallStatusFilter {
  /** The day read (YYYY-MM-DD). A step recorded after it doesn't count yet. */
  readonly on: string;
  /** Per-class visibility or halftone. Absent classes draw normally (`"show"`). */
  readonly display?: Readonly<Partial<Record<InstallFilterClass, InstallStatusViewMode>>>;
  /** Elements neither in a construction stage nor carrying an install record. Absent: `"show"`. */
  readonly other?: InstallStatusViewMode;
  /** Printed drawings: hatch classed elements by status for B&W legibility. Absent or `true`: on; `false`: off. */
  readonly hatch?: boolean;
}

const installFilterModeSchema = z.enum(INSTALL_STATUS_VIEW_MODES);

export const viewInstallStatusFilterSchema: z.ZodType<ViewInstallStatusFilter> = z
  .object({
    on: z.string().refine(isPlannedDate, 'on must be a date written YYYY-MM-DD, for example 2026-12-20'),
    display: z
      .object({
        inspected: installFilterModeSchema.optional(),
        installed: installFilterModeSchema.optional(),
        late: installFilterModeSchema.optional(),
        not_started: installFilterModeSchema.optional(),
        unreadable: installFilterModeSchema.optional(),
      })
      .strict()
      .optional(),
    other: installFilterModeSchema.optional(),
    hatch: z.boolean().optional(),
  })
  .strict();

/** A problem with a saved view installed-status filter in words, or null. */
export function viewInstallStatusFilterProblem(value: unknown): string | null {
  const parsed = viewInstallStatusFilterSchema.safeParse(value);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  if (!issue) return "Invalid installed-status view filter.";
  if (issue.path[0] === "on") return `Installed-status view filter: ${installStatusFilterProblem((value as Record<string, unknown> | null)?.on) ?? issue.message}`;
  return `Installed-status view filter (${issue.path.join(".") || "value"}): ${issue.message}`;
}

/** Canonical form stored on a view: omits default `"show"` entries and empty `display` objects. */
export function normalizeViewInstallStatusFilter(filter: ViewInstallStatusFilter): ViewInstallStatusFilter {
  const displayEntries = Object.entries(filter.display ?? {}).filter(([, mode]) => mode !== undefined && mode !== "show") as Array<[InstallFilterClass, InstallStatusViewMode]>;
  const display = displayEntries.length > 0 ? (Object.fromEntries(displayEntries) as Partial<Record<InstallFilterClass, InstallStatusViewMode>>) : undefined;
  return {
    on: filter.on,
    ...(display ? { display } : {}),
    ...(filter.other !== undefined && filter.other !== "show" ? { other: filter.other } : {}),
    ...(filter.hatch !== undefined ? { hatch: filter.hatch } : {}),
  };
}

/** Cache of per-element status class maps per elements table and date for O(1) drawing/display lookups. */
const classMapCache = new WeakMap<Elements, Map<string, ReadonlyMap<string, InstallFilterClass>>>();

/**
 * Each classed element's status on `on`, keyed by element id. Cached per
 * immutable `elements` record and date, so drawing, 3D display, and multiple
 * views reading the same day share one pass.
 */
export function installStatusClassMap(elements: Elements, on: string): ReadonlyMap<string, InstallFilterClass> {
  let byDate = classMapCache.get(elements);
  if (!byDate) {
    byDate = new Map();
    classMapCache.set(elements, byDate);
  }
  const cached = byDate.get(on);
  if (cached) return cached;
  const filter = installStatusFilter(elements, on);
  const map = new Map<string, InstallFilterClass>();
  for (const g of filter.groups) {
    for (const id of g.elementIds) map.set(id, g.status);
  }
  byDate.set(on, map);
  return map;
}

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
