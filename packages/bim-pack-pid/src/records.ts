import { asElementId, draftElements, finish, guard, isLiveElement, recordsOfKinds, refuse, TrackedReader, type BimElement, type ElementId, type ParamValue } from "@permitzip/bim-kernel";
import type { ElementKindItem, PackCommandDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { PID_RECORD, PLACE_ON_PID, type PidRecordKind } from "./ids";
import { placesProblem } from "./points";

/**
 * A P&ID's own records. Everything about a device (its tag, type, size, normal position, construction stage) stays on
 * the device in the model. These records say only where it sits on the paper, and hold what has no device: pipe paths,
 * signal lines, control functions and short notes. Each value is text, stored as `pid.<field>`.
 */
export type Elements = Readonly<Record<string, BimElement>>;
type Field = readonly [name: string, label: string];

const ALIGN = ["start", "middle", "end"] as const;
/** The fields that hold places, and the word each place may end with. */
const PLACES: Readonly<Record<string, readonly string[]>> = { at: [], bubble: [], path: [], dots: [], text_at: [], label_at: ALIGN, arrows: ["r", "l", "u", "d"] };

export const PID_FIELDS: Readonly<Record<PidRecordKind, readonly Field[]>> = {
  [PID_RECORD.sheet]: [["diagram", "P&ID"], ["listed_by", "Device value that names its P&ID"], ["left_out", "Left out on purpose"], ["later", "Later stages"], ["position_from", "Device value that holds the normal position"], ["line_from", "Pipe value that holds the line number"], ["unit", "Symbol scale"], ["missing", "Devices not in the model"], ["paper", "Paper width, height and margin"]],
  [PID_RECORD.tag]: [["diagram", "P&ID"], ["of", "Device"], ["tag", "Tag"], ["symbol", "Symbol"], ["at", "Position"], ["turn", "Turned"], ["label", "Label position"], ["bubble", "Bubble position"], ["style", "Style"], ["suffix", "Text after the tag"]],
  [PID_RECORD.line]: [["diagram", "P&ID"], ["line", "Line number"], ["path", "Path"], ["arrows", "Flow arrows"], ["dots", "Junctions"], ["label", "Label"], ["label_at", "Label position"], ["later", "Drawn as later work"], ["pen", "Pen"]],
  [PID_RECORD.markup]: [["diagram", "P&ID"], ["form", "Form"], ["path", "Points"], ["text", "Text"], ["text_at", "Text position"], ["style", "Style"], ["of", "About"]],
};
const LABEL: Readonly<Record<PidRecordKind, string>> = { [PID_RECORD.sheet]: "P&ID sheet", [PID_RECORD.tag]: "P&ID tag", [PID_RECORD.line]: "P&ID line", [PID_RECORD.markup]: "P&ID markup" };
export const MARKUP_FORMS = ["text", "signal", "box", "function", "interlock", "sheet_link"] as const;

const PREFIX = "pid.";
const KINDS = Object.values(PID_RECORD);

/** A record's stored values, or a device's; anything else has none. */
export function valueOf(el: BimElement | undefined, key: string): string {
  if (!el || !("values" in el)) return "";
  const values: unknown = el.values;
  if (typeof values !== "object" || values === null) return "";
  const v: unknown = Reflect.get(values, key);
  return typeof v === "string" ? v.trim() : typeof v === "number" || typeof v === "boolean" ? String(v) : "";
}
/** One of a P&ID record's own fields by its short name; "" when it isn't set. */
export const fieldOf = (record: BimElement | undefined, name: string): string => valueOf(record, PREFIX + name);

/** A P&ID's records of one kind, in id order. */
export function recordsOn(els: Elements, kind: PidRecordKind, diagram: string): BimElement[] {
  return recordsOfKinds(els, [kind]).filter((el) => isLiveElement(el) && fieldOf(el, "diagram") === diagram).sort((a, b) => (a.id < b.id ? -1 : 1));
}

function fieldProblem(name: string, value: string): string | null {
  const options = PLACES[name];
  if (name === "at" && (!value.trim() || value.includes("@") || /\s/.test(value.trim()))) return "at takes one fixed point in millimetres on the paper, like 120,45.";
  if (options === undefined || value === "") return null;
  return placesProblem(name, value, options);
}

export const PID_KIND_ROWS: readonly ElementKindItem[] = KINDS.map((kind) => ({
  kind,
  label: LABEL[kind],
  nature: "record",
  upgrade: { newForOlderPeers: true },
  values: PID_FIELDS[kind].map(([name, label]) => ({ key: PREFIX + name, label, unit: "", authored: true })),
  // Deleting a device names its tag first, and takes the tag along only when asked to.
  ...(kind === PID_RECORD.tag ? { describes: (el: BimElement) => [fieldOf(el, "of")].filter((of) => of !== "") } : {}),
  validateValues: (_el: BimElement, incoming: Readonly<Record<string, ParamValue | null>>) => {
    for (const [key, value] of Object.entries(incoming)) {
      const problem = key.startsWith(PREFIX) ? fieldProblem(key.slice(PREFIX.length), String(value ?? "")) : null;
      if (problem) return problem;
    }
    return null;
  },
}));

const id = z.string().trim().min(1).max(120);
const SCHEMA = z.strictObject({
  type: z.literal(PLACE_ON_PID),
  diagram: z.string().trim().min(1).max(60),
  records: z.array(z.strictObject({ id, kind: z.enum(KINDS), values: z.record(z.string(), z.string().max(4000)) })).min(1).max(2000),
});

/** Puts records on one P&ID. A record whose id exists is replaced whole. */
export const PLACE_COMMAND: PackCommandDef = {
  type: PLACE_ON_PID,
  schema: SCHEMA,
  execute(model, command) {
    return guard(() => {
      const parsed = SCHEMA.safeParse(command);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return refuse("invalid_value", `${PLACE_ON_PID}: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "it doesn't read"}`);
      }
      const { diagram, records } = parsed.data;
      const working = draftElements(model.elements);
      const touched: ElementId[] = [];
      for (const record of records) {
        const recordId = asElementId(record.id);
        const was = working[recordId];
        if (was && String(was.kind) !== record.kind) refuse("already_exists", `${record.id} is already another item in this model. Give the P&ID record an id of its own.`, [recordId]);
        const known = PID_FIELDS[record.kind].map(([name]) => name);
        for (const [name, value] of Object.entries(record.values)) {
          if (!known.includes(name) || name === "diagram") refuse("invalid_value", `${record.id}: a ${LABEL[record.kind]} has no "${name}". It takes ${known.filter((n) => n !== "diagram").join(", ")}.`, [recordId]);
          const problem = fieldProblem(name, value);
          if (problem) refuse("invalid_value", `${record.id}: ${problem}`, [recordId]);
        }
        if (record.kind === PID_RECORD.tag && record.values.at === undefined) refuse("invalid_value", `${record.id}: give the symbol a fixed point in at, like 120,45.`, [recordId]);
        const form = record.values.form ?? "";
        if (record.kind === PID_RECORD.markup && !MARKUP_FORMS.some((f) => f === form)) refuse("invalid_value", `${record.id}: form is one of ${MARKUP_FORMS.join(", ")}.`, [recordId]);
        const values = Object.fromEntries(Object.entries({ diagram, ...record.values }).map(([name, value]) => [PREFIX + name, value]));
        const stored: object = { ...(was ?? { id: recordId, kind: record.kind, version: 0, authoredRev: {}, partition: { level: "project", zone: "documents", discipline: "mechanical" } }), values };
        // An add-on's record kind has no type of its own in the kernel's union.
        working[recordId] = stored as BimElement;
        touched.push(recordId);
      }
      return finish(new TrackedReader(model), working, touched, [], () => [], { summary: [`Placed ${records.length} item${records.length === 1 ? "" : "s"} on P&ID ${diagram}`] });
    });
  },
};
