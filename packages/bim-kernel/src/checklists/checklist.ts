// SPDX-License-Identifier: Apache-2.0
import { installStatusOn, readInstallRecord, type InstallStatus } from "../construction/install-status";
import { shownOnSheets, type ShownOnSheet } from "../drawing/sheets-showing";
import { fieldProviderRegistry } from "../fields/providers";
import { familyOf, roomOf, roomText, typeNameOf } from "../fields/providers/spatial";
import type { Registry } from "../registry/types";
import { elementOrder } from "../store";
import type { BimElement } from "../types";
import {
  matchChecklistElements,
  type ChecklistProblem,
  type ChecklistTemplate,
} from "./match";

export {
  CHECKLIST_FILTER_KEYS,
  CHECKLIST_FILTER_LIST_MAX,
  CHECKLIST_ITEMS_MAX,
  CHECKLIST_ITEM_MAX,
  CHECKLIST_NAME_MAX,
  CHECKLIST_TEMPLATE_KEYS,
  checklistGrids,
  checklistKeysProblem,
  checklistLevels,
  checklistStages,
  checklistTemplateProblem,
  checklistTemplateShapeProblem,
  type ChecklistFilter,
  type ChecklistProblem,
  type ChecklistTemplate,
} from "./match";

/**
 * Checklists read from the model (#2286): a template names what to look at
 * (element classes, optionally families, levels, construction stages and
 * grid locations) and the checks to make
 * in plain words; the read expands it to one row per matching element per
 * check, each with the element's tag, level, room and the sheet that locates
 * it. Nothing is stored: the same template read again after an edit gives
 * the rows of the model as it is then.
 *
 * The shared checklist primitive. Inspection and quality checklists use it
 * as is; other checklists (commissioning, #2287) can build on the same
 * template and expansion. Templates are data a person or a pack supplies;
 * none ships with words copied from a standard.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** One element the checklist covers. */
export interface ChecklistElement {
  readonly elementId: string;
  /** Its mark; null when it has none (the print says NO TAG). */
  readonly tag: string | null;
  /** The class it was taken under (its most specific one in the filter). */
  readonly classId: string;
  /** "Family: Type" for a part; null when it has no type. */
  readonly type: string | null;
  readonly level: { readonly id: string; readonly name: string } | null;
  /** The room it stands in, found by location; null when none holds it. */
  readonly room: { readonly id: string; readonly label: string } | null;
  /** The first sheet that locates it (`shownOnSheets`), or null. */
  readonly sheet: ShownOnSheet | null;
  readonly sheets: readonly ShownOnSheet[];
  /** The construction stage it is assigned to; null when none. */
  readonly stage: { readonly id: string; readonly name: string } | null;
  /** The grid crossing nearest it ("1/A"); null with no plan point or no crossing grid lines. */
  readonly grid: string | null;
  /** Recorded installed/inspected status (`not_started` when unrecorded or unreadable). */
  readonly installStatus: InstallStatus;
}

/** One check on one element. */
export interface ChecklistRow {
  readonly elementId: string;
  readonly tag: string | null;
  /** The check, as the template words it. */
  readonly item: string;
  /** 1 for the template's first check. */
  readonly itemNumber: number;
  readonly levelId: string | null;
  readonly level: string | null;
  readonly roomId: string | null;
  readonly room: string | null;
  readonly sheetId: string | null;
  readonly sheet: string | null;
  readonly stageId: string | null;
  readonly stage: string | null;
  readonly grid: string | null;
  readonly installStatus: InstallStatus;
}

export interface Checklist {
  readonly name: string;
  readonly items: readonly string[];
  /** The elements covered, in print order: level, room, tag, model order. */
  readonly elements: readonly ChecklistElement[];
  /** One row per element per check, in print order then check order. */
  readonly rows: readonly ChecklistRow[];
  /** Plain sentences: what the checklist covers and what it lacks (no room, no tag, no locating sheet). */
  readonly summary: readonly string[];
  /** Elements the filter takes that it couldn't place: on no level while the filter names levels, or with no plan point while it names grids. Never dropped quietly. */
  readonly problems: readonly ChecklistProblem[];
  /** Parts the filter takes that aren't placed yet: they get no rows. */
  readonly notPlaced: readonly string[];
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function typeLabel(elements: Elements, el: BimElement): string | null {
  const family = familyOf(elements, el);
  const type = typeNameOf(elements, el);
  return family && type ? `${family}: ${type}` : (family ?? type);
}

/**
 * Expand a template over the model: one row per element the filter takes per
 * check. Elements are the class index's (the same a live schedule of those
 * classes lists), so the print (`checklistScheduleDefinition`) shows the same
 * elements in the same order. Throws with the reason when the template is refused.
 */
export function checklist(elements: Elements, template: ChecklistTemplate, registry: Registry = fieldProviderRegistry()): Checklist {
  const { name, items, matched, problems, notPlaced, left } = matchChecklistElements(elements, template, registry);
  const covered: ChecklistElement[] = matched.map((m) => {
    const el = m.element;
    const room = roomOf(elements, el);
    const discipline = registry.getClass(m.classId)?.discipline;
    const sheets = shownOnSheets(elements, el, discipline && discipline !== "general" ? discipline : null);
    const statusRead = readInstallRecord(el);
    const installStatus: InstallStatus = "record" in statusRead ? installStatusOn(statusRead.record) : "not_started";
    return {
      elementId: m.elementId,
      tag: m.tag,
      classId: m.classId,
      type: typeLabel(elements, el),
      level: m.level,
      room: room ? { id: room.id, label: roomText(room) ?? room.id } : null,
      sheet: sheets[0] ?? null,
      sheets,
      stage: m.stage,
      grid: m.grid,
      installStatus,
    };
  });
  // Match the live schedule even when two untagged items occupy the same room.
  const slots = elementOrder(elements);
  const key = (e: ChecklistElement) => [e.level?.name ?? "", e.room?.label ?? "", e.tag ?? ""];
  covered.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) {
      const c = COLLATOR.compare(ka[i] as string, kb[i] as string);
      if (c !== 0) return c;
    }
    return (slots.get(a.elementId) ?? Number.MAX_SAFE_INTEGER) - (slots.get(b.elementId) ?? Number.MAX_SAFE_INTEGER);
  });
  const rows: ChecklistRow[] = covered.flatMap((e) => items.map((item, i) => ({
    elementId: e.elementId,
    tag: e.tag,
    item,
    itemNumber: i + 1,
    levelId: e.level?.id ?? null,
    level: e.level?.name ?? null,
    roomId: e.room?.id ?? null,
    room: e.room?.label ?? null,
    sheetId: e.sheet?.sheetId ?? null,
    sheet: e.sheet?.number ?? null,
    stageId: e.stage?.id ?? null,
    stage: e.stage?.name ?? null,
    grid: e.grid,
    installStatus: e.installStatus,
  })));
  const n = covered.length;
  const of = (count: number, one: string, many: string) => `${count} of ${n} element${n === 1 ? "" : "s"} ${count === 1 ? one : many}.`;
  const summary: string[] = [];
  if (n === 0) summary.push("No element matches the checklist's filter.");
  else {
    summary.push(`${n} element${n === 1 ? "" : "s"} × ${items.length} check${items.length === 1 ? "" : "s"} = ${rows.length} row${rows.length === 1 ? "" : "s"}.`);
    const noRoom = covered.filter((e) => !e.room).length;
    const noTag = covered.filter((e) => !e.tag).length;
    const noSheet = covered.filter((e) => !e.sheet).length;
    if (noTag) summary.push(of(noTag, "has no tag", "have no tag"));
    if (noRoom) summary.push(of(noRoom, "is in no room", "are in no room"));
    if (noSheet) summary.push(of(noSheet, "is on no plan or detail sheet", "are on no plan or detail sheet"));
  }
  const out = (count: number, one: string, many: string) => `${count} element${count === 1 ? ` ${one}` : `s ${many}`} and left out; see problems.`;
  if (left.level) summary.push(out(left.level, "is on no level", "are on no level"));
  if (left.grid) summary.push(out(left.grid, "has no plan point", "have no plan point"));
  if (notPlaced.length) summary.push(`${notPlaced.length} part${notPlaced.length === 1 ? " isn't" : "s aren't"} placed yet and get${notPlaced.length === 1 ? "s" : ""} no rows.`);
  return { name, items, elements: covered, rows, summary, problems, notPlaced };
}
