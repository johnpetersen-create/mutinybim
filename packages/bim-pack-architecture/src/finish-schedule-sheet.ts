// SPDX-License-Identifier: Apache-2.0
import { areaText, asElementId, elementLevel, hostedIds, layerSetOf, lengthText, projectLayerSetRecordId, projectMaterialRecordId, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { roomFinishSchedule, roomsOn, type RoomFinish } from "./finish-schedule";

/** `architecture.room_finishes` as a live block: the finishes of one level's rooms, read from the model each time the sheet draws. */
export const ROOM_FINISHES_SHEET_ID = "architecture.room_finishes";

const OPTIONS = ["rooms", "areas"];
/** Kinds whose arrival or edit can change a room's finishes. */
const FINISHED: ReadonlySet<string> = new Set(["space", "wall", "opening", "slab", "ceiling", "component"]);

export function roomFinishesSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !OPTIONS.includes(k));
  if (unknown.length > 0) return { refused: `Room finishes takes ${OPTIONS.join(" and ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on a level." };
  if (o.rooms !== undefined && typeof o.rooms !== "string") return { refused: "rooms is a list of room numbers, such as 101, 102." };
  if (o.areas !== undefined && typeof o.areas !== "boolean") return { refused: "areas is true or false." };
  const numbers = o.rooms?.split(",").map((t) => t.trim()).filter(Boolean);
  const r = roomFinishSchedule(model, { levelId: String(request.subjectId), ...(numbers ? { numbers } : {}) });
  if ("refused" in r) return r;

  const { elements } = model;
  const units = unitSystemOf(model);
  const typeOf = (id: string): ElementId[] => {
    const el = elements[id];
    return el && "typeId" in el && typeof el.typeId === "string" ? [asElementId(el.typeId)] : [];
  };
  const area = (m2: number | null): string => (m2 === null ? "area not known" : areaText(m2 * 1e6, units));
  const height = (c: { lowMm: number; highMm: number }): string => (c.highMm - c.lowMm < 0.5 ? lengthText(c.lowMm, units) : `${lengthText(c.lowMm, units)} to ${lengthText(c.highMm, units)}`);
  const words = (all: readonly RoomFinish[], rest: string | null): string =>
    [...all.map((f) => `${f.name ?? "Not stated"}${o.areas === false ? "" : ` ${area(f.areaM2)}`}`), ...(rest ? [rest] : [])].join("; ");
  const problems = r.rooms.flatMap((room) => room.problems);
  const level = elements[r.levelId];
  const read = r.rooms.flatMap((room) => [room.spaceId, ...[...room.floor, ...room.walls, ...room.ceiling].flatMap((f) => [...f.elementIds, ...(f.materialId && elements[projectMaterialRecordId(f.materialId)] ? [projectMaterialRecordId(f.materialId)] : [])]), ...room.problems.flatMap((p) => p.elementIds)]);
  const layers = read.flatMap((id) => {
    const el = elements[id];
    const set = el && layerSetOf(elements, el);
    const record = set && projectLayerSetRecordId(set.id);
    return record && elements[record] ? [record] : [];
  });
  const hosted = read.filter((id) => elements[id]?.kind === "wall").flatMap((id) => [...hostedIds(elements, id)].map(asElementId));
  return {
    template: ROOM_FINISHES_SHEET_ID,
    title: `${level?.kind === "level" ? level.name : r.levelId}: room finishes`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: problems.length }, basis: problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Read from", note: "The material on each room's floor, wall faces and ceiling. Floor and ceiling areas are in plan. Wall areas are less openings." },
      { section: "Not listed", note: r.notChecked.join(" ") },
    ],
    sections: [
      {
        title: "Rooms",
        headers: ["No.", "Room", "Floor", "Walls", "Ceiling", "Height"],
        rows: r.rooms.length > 0
          ? r.rooms.map((room) => [
              room.number, room.name,
              words(room.floor, null) || "Not drawn",
              words(room.walls, null) || "Not known",
              words(room.ceiling, room.ceiling.length > 0 && room.noCeilingM2 > 0.01 ? "part open" : null) || "Not drawn",
              [...new Set(room.ceiling.map(height))].join("; "),
            ])
          : [["none", "", "", "", "", ""]],
      },
      ...(problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([r.levelId, ...roomsOn(elements, r.levelId).map((s) => s.id), ...read, ...layers, ...hosted, ...read.flatMap(typeOf)])],
  };
}

export const ROOM_FINISHES_SHEET: CalcSheetTemplateRow = {
  id: ROOM_FINISHES_SHEET_ID,
  label: "Room finishes",
  discipline: "architecture",
  subjectKinds: ["level"],
  build: (model, request) => roomFinishesSheetSpec(model, request),
  // A floor, ceiling or finish drawn later has no id to watch yet.
  additionalReads: (model, request) => (el: BimElement) => FINISHED.has(el.kind) && elementLevel(model.elements, el)?.id === request.subjectId,
};
