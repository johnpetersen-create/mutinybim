// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, componentBaseMm, componentHeightMm, nearbyPlacements, reconcilePlacements, elementMarkText, elementsOfKind, elementTypeValue, isLiveElement, isPlaced, levelOf, spaceAt,
  type BimElement, type Component, type ElementId, type ModelState, type PartInstance,
} from "@permitzip/bim-kernel";

/**
 * The furniture and casework placed in the model, counted by mark, kind, size and product, and compared with a list
 * a person gives and with a schedule already in the model. It is a check, not another schedule: rows print from the
 * schedule. A mark or product nobody gave stays blank.
 */

export type FurnitureProblemKind = "no_mark" | "no_product" | "in_no_room" | "mark_shared" | "two_marks" | "same_place" | "not_placed" | "counts_differ" | "product_differs" | "not_listed" | "not_scheduled";

export interface FurnitureRow {
  /** Null when it has none. */
  readonly mark: string | null;
  readonly name: string;
  /** furniture, casework, or part for a placed library part. */
  readonly category: "furniture" | "casework" | "part";
  /** Manufacturer and model, from the piece or its type. Null when neither is given. */
  readonly product: string | null;
  /** Null for a library part, whose shape isn't one box. */
  readonly sizeMm: { readonly width: number; readonly depth: number; readonly height: number | null } | null;
  readonly quantity: number;
  readonly ids: readonly ElementId[];
  /** The rooms they stand in, with how many. `spaceId` is null for those in none. */
  readonly rooms: readonly { readonly spaceId: ElementId | null; readonly number: string | null; readonly quantity: number }[];
}

export interface FurnitureProblem {
  readonly problem: FurnitureProblemKind;
  readonly ids: readonly ElementId[];
  readonly message: string;
}

export interface FurnitureList {
  readonly rows: readonly FurnitureRow[];
  readonly quantity: number;
  readonly problems: readonly FurnitureProblem[];
}

/** One line of the list to compare with. */
export interface FurnitureListLine {
  readonly mark: string;
  readonly quantity: number;
  /** Leave out to compare the count alone. */
  readonly product?: string;
}

export interface FurnitureListOptions {
  /** Only these pieces: furniture, casework or placed library parts. Default: every piece of furniture and casework. */
  readonly ids?: readonly string[];
  /** Only pieces standing in these rooms. */
  readonly spaceIds?: readonly string[];
  readonly expected?: readonly FurnitureListLine[];
  /** The elements a schedule in the model lists. */
  readonly scheduledIds?: readonly string[];
}

/** Two pieces of one category this close, at one height, stand on one spot, mm. */
const SAME_PLACE_MM = 25;

type Piece = Component | PartInstance;
const isPiece = (el: BimElement | undefined): el is Component => el?.kind === "component" && isLiveElement(el) && (el.category === "furniture" || el.category === "casework");
export const isFurniturePiece = (el: BimElement): boolean => isPiece(el);

const some = (ids: readonly string[]): string => `${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ` and ${ids.length - 3} more` : ""}`;
const are = (n: number): string => (n === 1 ? "is" : "are");
/** Products differ by letter case and spacing between two lists far more often than by name. */
const sameText = (a: string, b: string): boolean => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

function productOf(model: ModelState, piece: Piece): string | null {
  const text = (key: string): string | null => {
    const v = elementTypeValue(model.elements, piece, key);
    return typeof v === "string" && v.trim() !== "" && v.trim().toLowerCase() !== "generic" ? v.trim() : null;
  };
  const words = [text("manufacturer"), text("model_number") ?? text("model")].filter((w) => w !== null);
  return words.length > 0 ? words.join(" ") : null;
}

function nameOf(model: ModelState, piece: Piece): string {
  if (piece.kind === "component") return piece.typeName;
  const type = model.elements[piece.typeId];
  return type?.kind === "part_type" ? type.definition.familyName : piece.id;
}

export function furnitureList(model: ModelState, options: FurnitureListOptions = {}): FurnitureList | { readonly refused: string } {
  const strangers = (options.spaceIds ?? []).filter((id) => {
    const room = model.elements[id];
    return room?.kind !== "space" || !isLiveElement(room);
  });
  if (strangers.length > 0) return { refused: `${strangers.join(", ")} isn't a room in this model.` };
  const wrong = (options.ids ?? []).filter((id) => { const el = model.elements[id]; return !isPiece(el) && !(el?.kind === "part" && isLiveElement(el) && isPlaced(el)); });
  if (wrong.length > 0) return { refused: `${wrong.join(", ")} isn't furniture, casework or a placed part in this model.` };
  const marks = (options.expected ?? []).map((l) => l.mark.trim());
  if (marks.some((m) => m === "")) return { refused: "Give each line of the list a mark." };
  const twice = marks.filter((m, i) => marks.indexOf(m) !== i);
  if (twice.length > 0) return { refused: `${[...new Set(twice)].join(", ")} is on the list twice. Add the two lines together.` };
  if ((options.expected ?? []).some((l) => !Number.isInteger(l.quantity) || l.quantity < 0)) return { refused: "Give a whole number of pieces on each line of the list." };

  const rooms = options.spaceIds && new Set(options.spaceIds);
  const pieces = (options.ids ? [...new Set(options.ids)].map((id) => model.elements[id]) : elementsOfKind(model.elements, "component"))
    .filter((el: BimElement | undefined): el is Piece => isPiece(el) || (options.ids !== undefined && el?.kind === "part"))
    .map((piece) => {
      const levelId = levelOf(model.elements, piece)?.id;
      return { piece, levelId, room: levelId ? spaceAt(model.elements, levelId, piece.position, isLiveElement) : null };
    })
    .filter(({ room }) => rooms === undefined || (room !== null && rooms.has(room.id)));

  type Item = Pick<FurnitureRow, "name" | "category" | "product" | "sizeMm">;
  const expected = options.expected ? new Map(options.expected.map(line => [line.mark.trim(), line.quantity])) : undefined;
  const tenth = (mm: number): number => Math.round(mm * 10) / 10;
  const counts = reconcilePlacements<Item>(pieces.map(({ piece, room }) => {
    const height = piece.kind === "component" ? componentHeightMm(piece) : null;
    return {
      id: piece.id, mark: elementMarkText(piece).trim() || null, quantity: 1,
      location: room ? { id: room.id, label: room.number || room.name } : null,
      item: {
        name: nameOf(model, piece), category: piece.kind === "part" ? "part" : piece.category === "casework" ? "casework" : "furniture", product: productOf(model, piece),
        sizeMm: piece.kind === "part" ? null : { width: tenth(piece.size.x), depth: tenth(piece.size.y), height: height === null ? null : tenth(height) },
      },
    };
  }), expected);
  if ("refused" in counts) return counts;
  const rows = counts.rows.map(({ mark, item, ids, quantity, locations }): FurnitureRow => ({
    ...item, mark, quantity, ids, rooms: locations.map(({ id, label, quantity }) => ({ spaceId: id, number: label, quantity })),
  }))
    .sort((a, b) => Number(a.mark === null) - Number(b.mark === null) || (a.mark ?? "").localeCompare(b.mark ?? "", "en", { numeric: true }) || a.name.localeCompare(b.name) || (a.ids[0] ?? "").localeCompare(b.ids[0] ?? ""));

  const problems: FurnitureProblem[] = [];
  const say = (problem: FurnitureProblemKind, ids: readonly ElementId[], message: string): void => void problems.push({ problem, ids, message });
  for (const row of rows) {
    const what = `${[row.mark, row.name].filter(Boolean).join(" ")} (${some(row.ids)})`;
    if (row.mark === null) say("no_mark", row.ids, `${what} has no mark.`);
    if (row.product === null) say("no_product", row.ids, `${what} has no manufacturer or model.`);
  }
  const outside = pieces.filter((p) => p.room === null).map((p) => p.piece.id);
  if (outside.length > 0) say("in_no_room", outside, `${outside.length} of ${pieces.length} ${pieces.length === 1 ? "piece" : "pieces"} ${are(outside.length)} in no room (${some(outside)}).`);
  for (const [mark, group] of counts.byMark) if (group.rows.length > 1)
    say("mark_shared", group.ids, `Mark ${mark} stands for ${group.rows.length} different pieces, sizes or products.`);
  for (const group of counts.multipleMarks)
    say("two_marks", group.flatMap(row => row.ids), `${group[0]?.item.name} in one size and product has ${group.length} marks: ${group.map(row => row.mark).join(", ")}.`);

  const components = pieces.flatMap(({ piece, levelId }) => piece.kind === "component"
    ? [{ id: piece.id, category: piece.category, levelId, base: componentBaseMm(piece), position: piece.position }] : []);
  for (const [q, p] of nearbyPlacements(components, SAME_PLACE_MM)) {
    if (q.category === p.category && Math.abs(q.base - p.base) <= SAME_PLACE_MM)
      say("same_place", [q.id, p.id], `${q.id} and ${p.id} stand on the same spot, so one is counted twice.`);
  }
  for (const { kind, mark, ids, placed: n, expected: wanted } of counts.differences) {
    const are = n === 1 ? "is" : "are";
    if (kind === "not_placed") say(kind, ids, `The list has ${wanted} of ${mark}. None is placed.`);
    else if (kind === "counts_differ") say(kind, ids, `The list has ${wanted} of ${mark}. ${n} ${are} placed.`);
    else say(kind, ids, `${n} of ${mark} ${are} placed. The list doesn't have it.`);
  }
  for (const line of options.expected ?? []) {
    const mark = line.mark.trim(), wanted = line.product;
    if (wanted === undefined) continue;
    const others = counts.byMark.get(mark)?.rows.filter(r => r.item.product !== null && !sameText(r.item.product, wanted)) ?? [];
    if (others.length > 0) say("product_differs", others.flatMap(r => r.ids), `The list has ${wanted} for ${mark}. The model has ${[...new Set(others.map(r => r.item.product))].join(" and ")}.`);
  }
  if (options.scheduledIds) {
    const on = new Set(options.scheduledIds), off = pieces.map((p) => p.piece.id).filter((id) => !on.has(id));
    if (off.length > 0) say("not_scheduled", off.map(asElementId), `${some(off)} ${are(off.length)} placed but not on the schedule.`);
  }
  return { rows, quantity: counts.quantity, problems };
}
