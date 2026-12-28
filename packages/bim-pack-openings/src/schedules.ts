/** The door hardware schedule (a library schedule template) and the hardware-set form schedule. */
import { storedFields, catalogRecords, formScheduleSupport, type FormScheduleDef, type FormScheduleDefinition, type FormTemplate, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import type { LibraryRow } from "@permitzip/bim-pack/runtime";
import { HARDWARE_SET_SCHEMA } from "./hardware-sets";
import { DOOR_SCHEDULE_KEY, DOOR_SCHEDULE_TEMPLATE_ID, EGRESS_DOOR_KEY, HARDWARE_SET_FORM_KIND, HARDWARE_SET_KEY, HARDWARE_SET_TYPE } from "./ids";
import { quoted } from "./text";

const DOOR_SCHEDULE_DEFINITION: ScheduleDefinitionV2 = {
  name: "Door hardware schedule",
  source: { kind: "classes", classes: ["arch.door"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "type", kind: "field", path: "type", heading: "TYPE" },
    { id: "width", kind: "field", path: "width", heading: "WIDTH" },
    { id: "height", kind: "field", path: "height", heading: "HEIGHT" },
    { id: "fire_rating", kind: "field", path: "fire_rating", heading: "RATING" },
    { id: "handing", kind: "field", path: "handing", heading: "HANDING" },
    { id: "swing", kind: "field", path: "swing", heading: "OPERATION" },
    { id: HARDWARE_SET_KEY, kind: "field", path: HARDWARE_SET_KEY, heading: "HARDWARE SET" },
    // Batch 12: the door's exit designation as typed (blank when left blank; a door with a load is then an exit door).
    { id: EGRESS_DOOR_KEY, kind: "field", path: EGRESS_DOOR_KEY, heading: "EXIT" },
  ],
  filters: [],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
};

export const DOOR_SCHEDULE: LibraryRow & { readonly item: { readonly id: string; readonly definition: ScheduleDefinitionV2 } } = {
  section: "scheduleTemplates",
  item: {
    id: DOOR_SCHEDULE_TEMPLATE_ID,
    revision: 2,
    key: DOOR_SCHEDULE_KEY,
    name: "Door hardware schedule",
    discipline: "architecture",
    description: "Every door with its rating, handing, operation, the hardware set it names and its exit designation (Openings add-on).",
    definition: DOOR_SCHEDULE_DEFINITION,
  },
};

const FIELDS = ["id", "name", "closingDevice", "latching", "holdOpen", "pairHardware", "handed", "electrifiedLock", "egressSide", "mechanicalLock", "closingLeaves", "egressRestraints"] as const;

/** OP-6 and batch 7: a set saved without these fields has no such lock, and the form says so. */
const ABSENT: Readonly<Partial<Record<(typeof FIELDS)[number], string>>> = { electrifiedLock: "none", mechanicalLock: "none" };

export const HARDWARE_SET_TEMPLATE: FormTemplate = {
  name: "Hardware sets",
  title: "HARDWARE SETS",
  header: { columns: 1, fields: [] },
  body: {
    layout: "rows",
    columns: [
      { heading: "SET", value: "{id}", align: "left" },
      { heading: "NAME", value: "{name}", align: "left" },
      { heading: "CLOSING", value: "{closingDevice}" },
      { heading: "CLOSING LEAVES", value: "{closingLeaves}" },
      { heading: "LATCHING", value: "{latching}" },
      { heading: "HOLD-OPEN", value: "{holdOpen}" },
      { heading: "PAIR", value: "{pairHardware}" },
      { heading: "HANDED", value: "{handed}" },
      // Batch 12: before the lock columns, so the electrified pair and the mechanical lock keep their places at the end.
      { heading: "EGRESS RESTRAINTS", value: "{egressRestraints}" },
      { heading: "ELECTRIFIED", value: "{electrifiedLock}" },
      { heading: "EGRESS SIDE", value: "{egressSide}" },
      { heading: "MECHANICAL LOCK", value: "{mechanicalLock}" },
    ],
  },
  notes: [],
};

/**
 * A stored field as the form prints it. Review fix: a value that isn't text (null included) says so, never a blank
 * cell. Batch 10: the record is checked as a whole, as the checks read it, so a field the hardware-set schema faults
 * (a value outside its choices, or half of the electrified lock and egress side pair) is marked, never shown as an
 * ordinary value; a field it needs but the record lacks reads "missing".
 */
function cellText(v: unknown, faulted: boolean, absent: string): string {
  if (v === undefined) return faulted ? "missing" : absent;
  if (typeof v !== "string") return `unreadable (${quoted(String(v), 20)})`;
  // Batch 11: quoted, so a stray space shows (the form trims cell edges, never the inside).
  return faulted ? `invalid (${JSON.stringify(quoted(v, 20))})` : v;
}

/**
 * Batch 12: the passive restraints as one cell, "label (release); ...", or "none" for a set that lists none. A list the
 * schema faults is marked, never printed as if it read.
 */
function restraintsText(v: unknown, faulted: boolean): string {
  if (v === undefined) return "none";
  if (faulted || !Array.isArray(v)) return `invalid (${quoted(JSON.stringify(v) ?? String(v), 20)})`;
  if (v.length === 0) return "none";
  return v.map((r: { label: string; release: string }) => `${r.label} (${r.release === "with_latch" ? "with latch" : "separate"})`).join("; ");
}

/** The record's fields the hardware-set schema faults, by name. */
function faultedFields(entry: unknown): ReadonlySet<string> {
  const parsed = HARDWARE_SET_SCHEMA.safeParse(entry);
  return new Set(parsed.success ? [] : parsed.error.issues.map((i) => String(i.path[0] ?? "")));
}

function evaluateHardwareSets(model: Pick<ModelState, "elements">, def: FormScheduleDefinition) {
  const rows = catalogRecords(model, HARDWARE_SET_TYPE).map((r) => {
    const entry = storedFields(r.entry);
    const faulted = faultedFields(entry);
    const map = new Map<string, string>(FIELDS.map((f) => [f, f === "egressRestraints" ? restraintsText(entry[f], faulted.has(f)) : cellText(entry[f], faulted.has(f), ABSENT[f] ?? "")]));
    return { ids: [r.id as string], value: (path: string) => map.get(path) ?? "" };
  });
  return formScheduleSupport.listForm(model, def, rows);
}

export const HARDWARE_SET_FORM: FormScheduleDef = {
  kind: HARDWARE_SET_FORM_KIND,
  label: "Hardware sets (Openings)",
  evaluate: evaluateHardwareSets,
  template: HARDWARE_SET_TEMPLATE,
};
