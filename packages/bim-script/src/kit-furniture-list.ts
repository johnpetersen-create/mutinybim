// SPDX-License-Identifier: Apache-2.0
import { furnitureList as readFurnitureList, type FurnitureListLine } from "@permitzip/bim-pack-architecture";
import type { ModelState } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { scheduledElementIds } from "./kit-documents";
import { spaceIdOf } from "./kit-room-constraints";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** One line of a furniture list to compare with. */
export interface FurnitureListLineSpec {
  readonly mark: string;
  readonly quantity: number;
  /** Manufacturer and model as the model gives them. Leave out to compare the count alone. */
  readonly product?: string;
}

export interface FurnitureListSpec {
  /** Only pieces standing in these rooms, by id or number. */
  readonly rooms?: readonly string[];
  /** Only these pieces: furniture, casework or placed library parts, by id. Default: every piece of furniture and casework. */
  readonly ids?: readonly string[];
  /** The list to compare with, such as a supplier's or an owner's. */
  readonly expected?: readonly FurnitureListLineSpec[];
  /** A schedule view in the model, by id. Pieces it leaves out are named. */
  readonly schedule?: string;
}

export interface FurnitureListRow {
  /** Null when it has none. */
  readonly mark: string | null;
  readonly name: string;
  readonly category: "furniture" | "casework" | "part";
  /** Manufacturer and model, from the piece or its type. Null when neither is given. */
  readonly product: string | null;
  /** Null for a library part, whose shape isn't one box. */
  readonly size: { readonly width: Measure; readonly depth: Measure; readonly height: Measure | null } | null;
  readonly quantity: number;
  readonly ids: readonly string[];
  /** The rooms they stand in, with how many. space is null for those in none. */
  readonly rooms: readonly { readonly space: string | null; readonly number: string | null; readonly quantity: number }[];
}

export interface FurnitureListResult {
  readonly rows: readonly FurnitureListRow[];
  readonly quantity: number;
  /** What to sort out, in plain words, with the pieces it is about. */
  readonly problems: readonly {
    readonly problem: "no_mark" | "no_product" | "in_no_room" | "mark_shared" | "two_marks" | "same_place" | "not_placed" | "counts_differ" | "product_differs" | "not_listed" | "not_scheduled";
    readonly ids: readonly string[];
    readonly message: string;
  }[];
}

const HELPER = "building.furnitureList";
const OPTIONS = knownOptionKeys<FurnitureListSpec>({ rooms: true, ids: true, expected: true, schedule: true });
const LINE_OPTIONS = knownOptionKeys<FurnitureListLineSpec>({ mark: true, quantity: true, product: true });
const len = (mm: number): Measure => measure("length", mm, "mm");

export function furnitureList(ctx: ScriptContext, spec: FurnitureListSpec = {}): FurnitureListResult {
  assertKnownOptions(spec, OPTIONS, "furnitureList");
  const expected = spec.expected?.map((line): FurnitureListLine => {
    assertKnownOptions(line, LINE_OPTIONS, "furnitureList.expected");
    if (typeof line.mark !== "string") throw new ScriptRunError(`${HELPER}: give each line of expected a mark.`);
    return line;
  });
  return onCompleteWorking(ctx, HELPER, (model: ModelState) => {
    const list = readFurnitureList(model, {
      ...(spec.ids ? { ids: spec.ids } : {}), ...(spec.rooms ? { spaceIds: spec.rooms.map((r) => spaceIdOf(model, r, HELPER)) } : {}),
      ...(expected ? { expected } : {}), ...(spec.schedule === undefined ? {} : { scheduledIds: scheduledElementIds(model, spec.schedule) }),
    });
    if ("refused" in list) throw new ScriptRunError(`${HELPER}: ${list.refused}`);
    return {
      quantity: list.quantity, problems: list.problems,
      rows: list.rows.map((r) => ({
        mark: r.mark, name: r.name, category: r.category, product: r.product, quantity: r.quantity, ids: r.ids,
        size: r.sizeMm === null ? null : { width: len(r.sizeMm.width), depth: len(r.sizeMm.depth), height: r.sizeMm.height === null ? null : len(r.sizeMm.height) },
        rooms: r.rooms.map((x) => ({ space: x.spaceId, number: x.number, quantity: x.quantity })),
      })),
    };
  }, `${HELPER} counts every piece. Set reads: { all: true } and run the script again.`);
}
