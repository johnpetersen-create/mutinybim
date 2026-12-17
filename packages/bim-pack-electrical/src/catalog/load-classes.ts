import { z } from "zod";
import { ELECTRICAL_LOAD_CLASSES, type ElectricalLoadClass } from "@permitzip/bim-kernel";
import { activePackSet, defineExtensionPoint, type PackSet } from "@permitzip/bim-kernel/packs";

/**
 * The load classes demand rules are written by: an open list this add-on owns
 * (`LOAD_CLASS_POINT`). The eight classes the NEC standard method has a rule
 * for are its built-in rows; another add-on adds its own (a range, a dryer,
 * EV charging) so a project or firm demand profile can have a line for it.
 *
 * A class carries no demand factor. Under the registered NEC rules a class
 * they have no rule for is counted at 100% on its own line; a different
 * factor is a firm's or a project's decision, written in a demand profile.
 */

/** One load class. */
export interface LoadClassRow {
  /** The id a profile line, a connection type and a part's `load_class` name: lower case, digits and underscores ("ev_charging"). */
  readonly id: string;
  /** What schedules and pickers print ("EV charging"). */
  readonly label: string;
  /** Other words people write for it ("ev", "evse"). Folded like ids: case, spaces and hyphens don't matter. */
  readonly aliases?: readonly string[];
  /** Runs 3 hours or more when nothing on the load says. Absent: the demand rules in force decide. */
  readonly continuousByDefault?: boolean;
  /** Where it sorts in pickers and on schedules; the built-ins are 10, 20 … 80. Absent: after those that give one, in set order. */
  readonly order?: number;
}

/** A load class id. Any registered row's id; the kernel's `ElectricalLoadClass` names only the built-in eight. */
export type LoadClassId = string;

const LABELS: Readonly<Record<ElectricalLoadClass, string>> = {
  lighting: "Lighting",
  receptacle: "Receptacles",
  kitchen: "Kitchen equipment",
  motor: "Motors",
  hvac: "HVAC equipment",
  heating: "Heating",
  cooling: "Cooling",
  other: "Other",
};

/** Words people write in a load class field, onto the built-in classes. */
const ALIASES: Readonly<Record<ElectricalLoadClass, readonly string[]>> = {
  lighting: ["light", "lights"],
  receptacle: ["receptacles", "outlet", "power"],
  kitchen: ["220.56", "220.56_kitchen", "kitchen_equipment"],
  motor: ["motors"],
  hvac: ["mechanical"],
  heating: ["heat"],
  cooling: [],
  other: ["continuous", "water_heating", "water_heater"],
};

/** The classes the registered NEC rules have a row for, in their printed order. The same objects on every call. */
export const BUILTIN_LOAD_CLASSES: readonly LoadClassRow[] = ELECTRICAL_LOAD_CLASSES.map((id, i) => ({ id, label: LABELS[id], aliases: ALIASES[id], order: (i + 1) * 10 }));

/**
 * Load classes (v1). No `idOf`: a class id is the bare word a demand profile
 * names ("ev_charging"), not a registry id. The first row with an id wins, in
 * set order (built-ins, first-party packs, then the model's packs), and an
 * alias never replaces an id or an earlier alias.
 */
export const LOAD_CLASS_POINT = defineExtensionPoint<LoadClassRow>({ id: "electrical.load_class", version: 1, label: "Load classes", builtins: () => BUILTIN_LOAD_CLASSES });

const ID_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

/** What is wrong with contributed rows, in words (the conformance suite prints it). */
export function loadClassRowProblems(rows: readonly LoadClassRow[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if (typeof r.id !== "string" || !ID_PATTERN.test(r.id)) out.push(`load class ${String(r.id)}: the id must be lower-case letters, digits and underscores, starting with a letter (40 at most)`);
    if (typeof r.label !== "string" || r.label.trim() === "") out.push(`load class ${String(r.id)} has no label`);
    if (r.order !== undefined && !Number.isFinite(r.order)) out.push(`load class ${String(r.id)}: order must be a number`);
  }
  return out;
}

/** How a typed class is compared: case, spaces and hyphens folded. */
function fold(text: string): string {
  return text.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

interface Ranked {
  readonly row: LoadClassRow;
  /** Position in the ordered list. */
  readonly rank: number;
}

interface LoadClassTable {
  /** In printed order. */
  readonly rows: readonly LoadClassRow[];
  readonly ids: readonly string[];
  readonly byId: ReadonlyMap<string, Ranked>;
  /** Folded id or alias → id. */
  readonly byWord: ReadonlyMap<string, string>;
}

function buildTable(set: PackSet): LoadClassTable {
  const first = new Map<string, { readonly row: LoadClassRow; readonly at: number }>();
  for (const row of set.items(LOAD_CLASS_POINT)) if (!first.has(row.id)) first.set(row.id, { row, at: first.size });
  const ordered = [...first.values()].sort((a, b) => (a.row.order ?? Number.POSITIVE_INFINITY) - (b.row.order ?? Number.POSITIVE_INFINITY) || a.at - b.at).map((x) => x.row);
  const byId = new Map<string, Ranked>();
  const byWord = new Map<string, string>();
  ordered.forEach((row, rank) => byId.set(row.id, { row, rank }));
  // Ids first, so no alias can take a class's own word; then aliases in set order.
  for (const { row } of first.values()) byWord.set(fold(row.id), row.id);
  for (const { row } of first.values()) {
    for (const alias of row.aliases ?? []) {
      const word = fold(alias);
      if (word !== "" && !byWord.has(word)) byWord.set(word, row.id);
    }
  }
  return { rows: ordered, ids: ordered.map((r) => r.id), byId, byWord };
}

/** One table per pack set: a lookup on a per-load path is a memo hit and a map read. */
function table(): LoadClassTable {
  return activePackSet().memo("electrical.load_class#table", buildTable);
}

/** The registered load classes, in printed order. The same list on every call under one pack set. */
export function loadClasses(): readonly LoadClassRow[] {
  return table().rows;
}

/** The registered class ids, in printed order. */
export function loadClassIds(): readonly string[] {
  return table().ids;
}

/** Whether `id` is a registered load class, exactly as stored (no aliases, no case folding). */
export function isLoadClass(id: unknown): id is LoadClassId {
  return typeof id === "string" && table().byId.has(id);
}

/** The registered row for an id, or null. */
export function loadClassOf(id: string): LoadClassRow | null {
  return table().byId.get(id)?.row ?? null;
}

/** What a class prints as. An id nothing registers prints as itself, never nothing. */
export function loadClassLabel(id: string): string {
  return table().byId.get(id)?.row.label ?? id;
}

/** A load class from what someone typed ("220.56 Kitchen", "HVAC", a registered id or alias), or null when it names none. */
export function parseLoadClass(text: string): LoadClassId | null {
  const t = table();
  if (t.byId.has(text)) return text;
  return t.byWord.get(fold(text)) ?? null;
}

/** Whether a registered class says it runs 3 hours or more when the load itself doesn't say. */
export function loadClassContinuousByDefault(id: string): boolean {
  return table().byId.get(id)?.row.continuousByDefault === true;
}

/** Sort key for class rows: registered classes in printed order, then anything else by id. */
export function compareLoadClasses(a: string, b: string): number {
  if (a === b) return 0;
  const t = table();
  const ra = t.byId.get(a)?.rank;
  const rb = t.byId.get(b)?.rank;
  if (ra !== undefined && rb !== undefined) return ra - rb;
  if (ra !== undefined) return -1;
  if (rb !== undefined) return 1;
  return a < b ? -1 : 1;
}

/** "lighting, receptacle, …": the registered ids, for a refusal that names what can be chosen. */
export function loadClassList(): string {
  return table().ids.join(", ");
}

/**
 * A registered load class as a schema field, checked against the pack set in
 * force when the value is read, so a class another add-on registers is taken
 * and anything else is refused with the list that can be chosen.
 */
export function loadClassSchema() {
  return z
    .string()
    .max(40)
    .superRefine((v, ctx) => {
      if (!isLoadClass(v)) ctx.addIssue({ code: "custom", message: `"${v}" is not a registered load class. Choose one of ${loadClassList()}.` });
    });
}
