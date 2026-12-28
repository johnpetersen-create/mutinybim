// SPDX-License-Identifier: Apache-2.0
import { areaText, elementsOfKind, formScheduleSupport, lengthText, unitSystemOf, type FormScheduleDef, type FormTemplate, type ModelState } from "@permitzip/bim-kernel";
import { roomConstraintName, roomConstraints, type RoomConstraints } from "./room-constraints";

/** The form kind of a room's layout constraints, live from the model (#2289). */
export const ROOM_CONSTRAINTS_FORM_KIND = "architecture.room_constraints";

const template: FormTemplate = {
  name: "Room layout constraints", title: "Room layout constraints", header: { columns: 1, fields: [] }, notes: [],
  body: { layout: "rows", columns: [
    { heading: "WHAT", value: "{kind}", widthMm: 26, align: "left" },
    { heading: "NAME", value: "{name}", widthMm: 34, align: "left" },
    { heading: "SIZE / SIDE", value: "{detail}", widthMm: 48, align: "left" },
    { heading: "STANDING IN IT", value: "{standing}", widthMm: 70, align: "left" },
  ] },
};

const SWING: Readonly<Record<RoomConstraints["doors"][number]["swing"], string>> = {
  in: "swings in", out: "swings out", both: "swings both ways", none: "does not swing", unknown: "swing not read",
};
const SOURCE: Readonly<Record<RoomConstraints["keepOut"][number]["source"], string>> = {
  door_swing: "leaf swing", door_path: "clear path in", part_clearance: "part clearance",
};

/** A long list cut to its first few, with how many more. */
const few = (items: readonly string[], n = 3): string => (items.length <= n ? items.join(", ") : `${items.slice(0, n).join(", ")} +${items.length - n} more`);

/**
 * A room's doors, windows, keep-clear zones (with whatever stands in each) and what stands on its floor, grouped by
 * kind. Re-read at every revision: the stored schedule holds only the room and the column template.
 */
export const ROOM_CONSTRAINTS_FORM: FormScheduleDef = {
  kind: ROOM_CONSTRAINTS_FORM_KIND, label: template.name, template, boundTo: "space",
  subjects: (model) => elementsOfKind(model.elements, "space").map(({ id, number, name }) => ({ id, name: [number, name].filter(Boolean).join(" ") })),
  readOnlyHint: "Move the furniture, doors or parts in the room to change it.",
  evaluate(model, def) {
    const problem = (reason: string) => formScheduleSupport.empty(def, "ROOM LAYOUT CONSTRAINTS", reason);
    const space = def.elementId ? model.elements[def.elementId] : undefined;
    if (space?.kind !== "space") return problem("Select a room to read its layout constraints.");
    let read: RoomConstraints;
    try {
      read = roomConstraints(model as ModelState, { spaceId: space.id });
    } catch (error) {
      return problem(error instanceof Error ? error.message : String(error));
    }
    const units = unitSystemOf(model as Pick<ModelState, "elements" | "settings">);
    const len = (mm: number) => lengthText(mm, units);
    const name = (id: string) => roomConstraintName(model as ModelState, id);
    const rows: Array<{ ids: readonly string[]; value: (path: string) => string }> = [];
    const row = (ids: readonly string[], cells: Record<string, string>) => rows.push({ ids, value: (key) => cells[key] ?? "" });
    for (const d of read.doors) row([d.id], { kind: "DOOR", name: d.mark || d.id, detail: `${len(d.widthMm)} wide, ${SWING[d.swing]}` });
    for (const w of read.windows) row([w.id], { kind: "WINDOW", name: w.mark || w.id, detail: `${len(w.widthMm)} wide, sill ${len(w.sillMm)}` });
    for (const k of read.keepOut) {
      row([k.of, ...k.standing], { kind: "KEEP CLEAR", name: k.label, detail: SOURCE[k.source], standing: k.standing.length ? few(k.standing.map(name)) : read.unread.length ? "not checked" : "clear" });
    }
    const kinds = new Map<string, string[]>();
    for (const o of read.obstructions) kinds.set(o.kind, [...(kinds.get(o.kind) ?? []), o.id]);
    for (const [kind, ids] of [...kinds.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      row(ids, { kind: "ON THE FLOOR", name: kind.replace(/^[a-z]+\./, "").replace(/_/g, " "), detail: `${ids.length}`, standing: few(ids.map(name)) });
    }
    const form = formScheduleSupport.listForm(model, def, rows);
    const unread = read.unread.length
      ? ` Unread on level: ${few(read.unread.map(name))}. Clear status withheld.`
      : "";
    const outer = read.obstructions.filter((o) => o.grade === "outer").length;
    return {
      ...form,
      title: `${form.title} — ${[read.number, read.name].filter(Boolean).join(" ")}`,
      footer: `Floor ${areaText(read.areaMm2, units)}. Bodies ${len(read.bandMm.bottom)} to ${len(read.bandMm.top)} above floor. Door path ${len(read.approachMm)} deep.${outer ? ` ${outer} outer hull(s).` : ""}${unread} No compliance verdict.`,
    };
  },
};
