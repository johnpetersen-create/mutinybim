// SPDX-License-Identifier: Apache-2.0
import { asElementId, recordedModelCode, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { elementRatings, ratingSourceOf, type ElementRatingRead } from "@permitzip/bim-kernel/rated-routes";
import { openingRatingShortfalls } from "./opening-rating-rule";
import { scheduleFireRatingText } from "./ratings";

/**
 * The door handover review (#2324): for one door, the fire rating its
 * schedule prints, every rating the door carries, its host wall's ratings
 * with the wall type's own, and the building code the model records, read
 * together through the rating registry. It lists what to look at before the
 * handover in words. It never works out the rating a code requires and
 * never approves a door: it reads the three sources side by side.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const DOOR_HANDOVER_SHEET_ID = "architecture.door_handover";
const BUILDING_CODE_KEY = "code_of_record.building";

/** What the review leaves to a person, every time. */
export const DOOR_HANDOVER_NOT_CHECKED = [
  "The rating the code requires for the wall and the door.",
  "The labels, frames and hardware on site.",
] as const;

export interface DoorHandoverWall {
  readonly id: string;
  readonly typeId: string | null;
  readonly typeName: string | null;
  /** In force on the wall: its own value, else its type's. */
  readonly ratings: readonly ElementRatingRead[];
  /** The wall type's ratings alone; null when the wall has no type. */
  readonly typeRatings: readonly ElementRatingRead[] | null;
}

export interface DoorHandoverRead {
  readonly doorId: string;
  readonly mark: string;
  /** What the door schedule's RATING column prints for this door; null when it prints nothing. */
  readonly scheduleRating: string | null;
  /** Every rating the door carries: its own value, else its type's. */
  readonly ratings: readonly ElementRatingRead[];
  /** The wall the door sits in; null when its host isn't a wall. */
  readonly wall: DoorHandoverWall | null;
  /** The model's recorded building code (`code_of_record.building`); null when none, or more than one, is recorded. */
  readonly code: { readonly code: string; readonly edition: string } | null;
  /** What to look at before the handover, in words. Empty when the sources read and nothing stands out. */
  readonly notes: readonly string[];
  readonly notChecked: readonly string[];
}

const typeIdOf = (el: BimElement): string | undefined => ("typeId" in el && typeof el.typeId === "string" && el.typeId ? el.typeId : undefined);
const fireOf = (rows: readonly ElementRatingRead[]) => rows.find((r) => r.kind === "fire_resistance") ?? null;

/** One door's handover review, or why it can't be read. Read only. */
export function doorHandoverReview(model: Pick<ModelState, "elements">, doorId: string): DoorHandoverRead | { readonly refused: string } {
  const elements: Elements = model.elements;
  const door = elements[doorId];
  if (!door || ("deleted" in door && door.deleted === true)) return { refused: `No door "${doorId}" in the model.` };
  if (door.kind !== "opening" || door.openingType !== "door") return { refused: `"${doorId}" is a ${door.kind === "opening" ? door.openingType.replace(/_/g, " ") : door.kind.replace(/_/g, " ")}, not a door.` };
  const name = door.mark.trim() || door.id;
  const now = elementRatings(elements, door);
  if (now.unreadType !== undefined) return { refused: `Door ${name}'s type "${now.unreadType}" is not in the read, so its ratings can't be read.` };

  const code = recordedModelCode(model, "building");
  const scheduleRating = scheduleFireRatingText(elements, door);
  const notes: string[] = [];
  if (!code) notes.push("No single building code is recorded for the model (code_of_record.building), so there is no edition to read the door rating against.");
  if (scheduleRating?.endsWith(" (not read)")) notes.push(`The door schedule prints "${scheduleRating.slice(0, -" (not read)".length)}" for ${name}, which does not read as a fire rating.`);

  const host = elements[door.hostId];
  let wall: DoorHandoverWall | null = null;
  if (host?.kind !== "wall") {
    notes.push(`Door ${name} is not in a wall, so there is no wall rating to compare.`);
  } else {
    const hostTypeId = typeIdOf(host);
    const hostType = hostTypeId ? elements[hostTypeId] : undefined;
    const wallRead = elementRatings(elements, host);
    if (wallRead.unreadType !== undefined) return { refused: `Door ${name}'s wall type "${wallRead.unreadType}" is not in the read, so its ratings can't be read.` };
    const typeName = hostType?.kind === "element_type" ? hostType.name : null;
    wall = {
      id: host.id, typeId: hostTypeId ?? null, typeName,
      ratings: wallRead.ratings,
      typeRatings: hostType ? elementRatings(elements, hostType).ratings : null,
    };
    const wallName = typeName ? `wall "${typeName}"` : `wall ${host.id}`;
    const source = ratingSourceOf(elements, host, "fire_resistance");
    const wallFire = fireOf(wallRead.ratings);
    const doorFire = fireOf(now.ratings);
    if (source?.differsFromType) {
      const typeText = wall.typeRatings ? fireOf(wall.typeRatings)?.text ?? null : null;
      notes.push(`Wall ${host.id} sets its own fire resistance (${wallFire?.text ?? "not rated"}); ${hostTypeId ? `its type says ${typeText ?? "not rated"}` : "it has no type"}.`);
    }
    const wallHours = wallFire?.value ?? null;
    const doorHours = doorFire?.value ?? null;
    const wallText = wallFire?.text ?? "not rated";
    const doorText = doorFire?.text ?? "not rated";
    if (wallHours !== null && wallHours > 0 && (doorHours === null || doorHours <= 0)) {
      notes.push(`Door ${name} has no fire rating in a ${wallText} ${wallName}.`);
    } else if (wallHours !== null && doorHours !== null && doorHours < wallHours) {
      notes.push(`Door ${name} is ${doorText} in a ${wallText} ${wallName}: check the door rating ${code ? `${code.code}` : "the code"} gives for that wall.`);
    } else if (doorHours !== null && doorHours > 0 && (wallHours === null || wallHours <= 0)) {
      notes.push(`Door ${name} is ${doorText}, but its ${wallName} has no fire resistance.`);
    }
    for (const { wall: w, opening: o } of openingRatingShortfalls(elements, door, host)) {
      notes.push(`${w.label}: door ${name} ${o.text ?? "not rated"}, wall ${w.text}.`);
    }
  }
  return { doorId: door.id, mark: door.mark, scheduleRating, ratings: now.ratings, wall, code, notes, notChecked: DOOR_HANDOVER_NOT_CHECKED };
}

const cell = (text: string | null | undefined) => text ?? "not rated";

/** `architecture.door_handover` as a live block on one door: redrawn when the door, its type, its wall, the wall's type or the code record changes. */
export function doorHandoverSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const options = Object.keys(request.options ?? {});
  if (options.length > 0) return { refused: `The door handover block takes no options; ${options.join(", ")} is not one.` };
  if (!request.subjectId) return { refused: "Place the door handover block on a door." };
  const read = doorHandoverReview(model, request.subjectId);
  if ("refused" in read) return read;
  const door = model.elements[read.doorId];
  const reads: ElementId[] = [asElementId(read.doorId)];
  const doorType = door ? typeIdOf(door) : undefined;
  if (doorType) reads.push(asElementId(doorType));
  if (read.wall) {
    reads.push(asElementId(read.wall.id));
    if (read.wall.typeId) reads.push(asElementId(read.wall.typeId));
  }
  const name = read.mark.trim() || read.doorId;
  const typeRow = (kind: string) => read.wall?.typeRatings?.find((r) => r.kind === kind)?.text;
  return {
    template: DOOR_HANDOVER_SHEET_ID,
    title: `Door ${name} handover: ${read.notes.length === 0 ? "nothing to look at" : `${read.notes.length} thing${read.notes.length === 1 ? "" : "s"} to look at`}`,
    inputs: [{ key: "notes", label: "Things to look at", unit: "1", bind: { from: "typed", value: read.notes.length }, basis: read.code ? `${read.code.code} recorded for the model` : "no building code recorded" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Read side by side", note: "building.doorHandover gives the same rows." },
      { section: "Not checked", note: DOOR_HANDOVER_NOT_CHECKED.join(" ") },
    ],
    sections: [
      {
        title: "Sources",
        headers: ["Source", "Reads"],
        rows: [
          ["Door schedule RATING", read.scheduleRating ?? "(blank)"],
          ["Building code of record", read.code ? `${read.code.code}${read.code.edition && !read.code.code.includes(read.code.edition) ? ` (${read.code.edition})` : ""}` : "none recorded"],
          ["Host wall type", read.wall ? read.wall.typeName ?? "(no type)" : "(not in a wall)"],
        ],
      },
      {
        title: "Ratings",
        headers: ["Rating", "Door", "Wall", "Wall type"],
        rows: read.ratings.map((r) => {
          const w = read.wall?.ratings.find((x) => x.kind === r.kind);
          return [r.label, cell(r.text), read.wall ? cell(w?.text) : "-", read.wall?.typeRatings ? cell(typeRow(r.kind)) : "-"];
        }),
      },
      { title: "To look at before the handover", headers: ["#", "Note"], rows: read.notes.length > 0 ? read.notes.map((n, i) => [String(i + 1), n]) : [["-", "(none) the sources read and agree"]] },
    ],
    result: { key: "notes", label: "Things to look at before the handover" },
    reads,
  };
}

export const DOOR_HANDOVER_SHEET: CalcSheetTemplateRow = {
  id: DOOR_HANDOVER_SHEET_ID,
  label: "Door handover: schedule rating, wall ratings and code of record side by side",
  discipline: "architecture",
  subjectKinds: ["opening"],
  build: (model, request) => doorHandoverSheetSpec(model, request),
  // A building code recorded, changed or withdrawn later redraws the block.
  additionalReads: () => (el) => el.kind === "determination" && el.determination?.key === BUILDING_CODE_KEY,
};
