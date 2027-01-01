// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";

/**
 * Where a gravity transfer's inputs are stored, and how they are read back.
 *
 * A gravity transfer set is a `component` of category `gravity_transfer` and
 * class `struct.gravity_transfer`. It stores only what the engineer states:
 * the floor and roof framing sets it carries, the area loads on them with
 * their sources, and the engineer's review (which bearings they verified, and
 * a digest of what they reviewed). The path itself (spans, walls, posts,
 * foundations, reactions) is worked out from the framing and the model on
 * every read, so an edit to the geometry, the loads or the supports changes
 * it, and a review of an older path reads as stale.
 *
 * No load is ever defaulted: an unset case carries nothing and is reported.
 * The project's Structural Load Criteria are not read here; a script can copy
 * a criterion in, with its source, and the set then says so.
 *
 * Text values hold at most 400 characters. Every JSON value is checked where
 * it is read; a value that can't be read is reported in words, never read as
 * empty and written back.
 */

export const GRAVITY_TRANSFER_CLASS = "struct.gravity_transfer";
export const GRAVITY_TRANSFER_CATEGORY = "gravity_transfer";
export const TRANSFER_TEXT_MAX = 400;
export const LOAD_SOURCE_MAX = 160;

export const TRANSFER_KEYS = {
  framing: "struct.gravity_transfer_framing",
  floorLoads: "struct.gravity_transfer_floor_loads",
  roofLoads: "struct.gravity_transfer_roof_loads",
  added: "struct.gravity_transfer_added_loads",
  added2: "struct.gravity_transfer_added_loads_2",
  review: "struct.gravity_transfer_review",
  verified: "struct.gravity_transfer_verified_supports",
} as const;

export const isGravityTransfer = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === GRAVITY_TRANSFER_CLASS;

const CLASSES = [GRAVITY_TRANSFER_CLASS];
const GROUP = "Gravity transfer";
const pset = (property: string) => ({ pset: "MutinyBIM_GravityTransfer", property });
type Param = PackParameterSet["parameters"][number];
const text = (key: string, label: string, description: string, property: string): Param => ({ key, label, classes: CLASSES, valueType: "text", maxLength: TRANSFER_TEXT_MAX, group: GROUP, description, ifc: pset(property) });

/** The gravity transfer set's values: each one typed by a person, none worked out. */
export function gravityTransferParameters(): PackParameterSet["parameters"] {
  return [
    text(TRANSFER_KEYS.framing, "Framing carried", "The floor and roof framing sets whose loads this transfer carries, as a JSON list of element ids. Walls, posts and footings under them are found from the model. Never inferred.", "FramingCarried"),
    text(TRANSFER_KEYS.floorLoads, "Floor loads", "The area loads on the listed floor framing, JSON: dead and floor_live, each { psf, source }. Horizontal projection. An unset case carries nothing.", "FloorLoads"),
    text(TRANSFER_KEYS.roofLoads, "Roof loads", "The area loads on the listed roof framing, JSON: dead, roof_live, snow, wind_down and wind_up, each { psf, source }, on the horizontal projection. wind_up is the size of the lift. An unset case carries nothing. Trusses carry their supplier's reactions instead.", "RoofLoads"),
    text(TRANSFER_KEYS.added, "Added loads", "Loads on walls that no framing set gives, JSON list: a wall's own weight, a rim, a chimney. Each: id, on (wall id), case, plf from the wall's start or between from_mm and to_mm, or lb at at_mm, and source. On a framing set instead of a wall: lb at x_mm and y_mm in plan.", "AddedLoads"),
    text(TRANSFER_KEYS.added2, "Added loads (2)", "More added loads, as in the first added loads field.", "AddedLoads2"),
    text(TRANSFER_KEYS.review, "Engineer's review", "Written when an engineer reviews the path, JSON: by, date, source, and the digests of the geometry, loads and supports reviewed. A change to any of them makes the review stale.", "Review"),
    text(TRANSFER_KEYS.verified, "Verified bearings", "The supports (walls, posts, footings, members) whose bearing the engineer verified in the review, as a JSON list of element ids, or [\"*\"] for every bearing on the path.", "VerifiedBearings"),
  ];
}

const psf = z.strictObject({ psf: z.number().finite().nonnegative().max(1000), source: z.string().trim().min(3).max(LOAD_SOURCE_MAX) });
export type StatedAreaLoad = z.infer<typeof psf>;
const floorLoads = z.strictObject({ dead: psf.optional(), floor_live: psf.optional() });
const roofLoads = z.strictObject({ dead: psf.optional(), roof_live: psf.optional(), snow: psf.optional(), wind_down: psf.optional(), wind_up: psf.optional() });
const along = z.number().finite().min(-1_000).max(1_000_000);
const addedLoad = z.strictObject({
  id: z.string().trim().min(1).max(24), on: z.string().trim().min(1).max(200), case: z.enum(["dead", "floor_live", "roof_live", "snow", "wind_down", "wind_up"]),
  plf: z.number().finite().positive().max(100_000).optional(), from_mm: along.optional(), to_mm: along.optional(),
  lb: z.number().finite().positive().max(10_000_000).optional(), at_mm: along.optional(),
  x_mm: z.number().finite().optional(), y_mm: z.number().finite().optional(),
  /** On a dead line load along a steel wall that states its own weight: this is something else, such as brick on its face. */
  not_own_weight: z.literal(true).optional(),
  source: z.string().trim().min(3).max(LOAD_SOURCE_MAX),
}).superRefine((v, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: "custom", message });
  if ((v.plf === undefined) === (v.lb === undefined)) bad("is a line load (plf) or a point load (lb), one of them");
  if ((v.x_mm === undefined) !== (v.y_mm === undefined)) bad("a load on framing needs x_mm and y_mm");
  if (v.x_mm !== undefined && (v.lb === undefined || v.at_mm !== undefined)) bad("a load at x_mm and y_mm is a point load (lb), with no at_mm");
  if (v.lb !== undefined && v.at_mm === undefined && v.x_mm === undefined) bad("a point load needs at_mm");
  if (v.lb !== undefined && (v.from_mm !== undefined || v.to_mm !== undefined)) bad("a point load has no from_mm or to_mm");
  if (v.plf !== undefined && v.at_mm !== undefined) bad("a line load has no at_mm");
  if (v.not_own_weight && (v.case !== "dead" || v.plf === undefined)) bad("not_own_weight is for a dead line load along a wall");
  if (v.from_mm !== undefined && v.to_mm !== undefined && v.to_mm <= v.from_mm) bad("to_mm is past from_mm");
});
export type StatedAddedLoad = z.infer<typeof addedLoad>;
export type FloorLoads = z.infer<typeof floorLoads>;
export type RoofLoads = z.infer<typeof roofLoads>;
const ids = z.array(z.string().trim().min(1).max(200)).max(60);
const review = z.strictObject({
  by: z.string().trim().min(2).max(80),
  date: z.string().trim().min(4).max(40),
  source: z.string().trim().min(3).max(LOAD_SOURCE_MAX),
  geometry: z.string().max(40),
  loads: z.string().max(40),
  supports: z.string().max(40),
});
export type TransferReview = z.infer<typeof review>;

export interface GravityTransferSettings {
  readonly framing: readonly string[];
  readonly floorLoads: FloorLoads;
  readonly roofLoads: RoofLoads;
  /** Loads on walls that no framing set gives. */
  readonly added: readonly StatedAddedLoad[];
  readonly review: TransferReview | null;
  readonly verified: readonly string[];
}

export interface ReadTransferSettings {
  readonly settings: GravityTransferSettings;
  /** Values that are stored but can't be read, in words. */
  readonly problems: readonly string[];
}

function parsed<T>(el: BimElement, key: string, schema: z.ZodType<T>, what: string, problems: string[]): T | undefined {
  const raw = el.kind === "component" ? el.values?.[key] : undefined;
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") {
    problems.push(`${what} is not text`);
    return undefined;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    problems.push(`${what} is not JSON`);
    return undefined;
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    problems.push(`${what}: ${r.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}`);
    return undefined;
  }
  return r.data;
}

export function readTransferSettings(el: BimElement): ReadTransferSettings {
  const problems: string[] = [];
  const added = [TRANSFER_KEYS.added, TRANSFER_KEYS.added2].flatMap((k) => parsed(el, k, z.array(addedLoad).max(20), "Added loads", problems) ?? []);
  if (new Set(added.map((l) => l.id)).size !== added.length) problems.push("Added loads: two have the same id");
  const framing = parsed(el, TRANSFER_KEYS.framing, ids, "Framing carried", problems) ?? [];
  return {
    settings: {
      framing,
      floorLoads: parsed(el, TRANSFER_KEYS.floorLoads, floorLoads, "Floor loads", problems) ?? {},
      roofLoads: parsed(el, TRANSFER_KEYS.roofLoads, roofLoads, "Roof loads", problems) ?? {},
      added,
      review: parsed(el, TRANSFER_KEYS.review, review, "Engineer's review", problems) ?? null,
      verified: parsed(el, TRANSFER_KEYS.verified, ids, "Verified bearings", problems) ?? [],
    },
    problems,
  };
}

/** The values to store for a set, each within the text limit, or why not. */
export function transferSettingValues(s: { readonly framing: readonly string[]; readonly floorLoads?: FloorLoads; readonly roofLoads?: RoofLoads; readonly added?: readonly StatedAddedLoad[] }): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const out: Record<string, string | null> = {
    [TRANSFER_KEYS.framing]: JSON.stringify(s.framing),
    [TRANSFER_KEYS.floorLoads]: s.floorLoads && Object.keys(s.floorLoads).length ? JSON.stringify(floorLoads.parse(s.floorLoads)) : null,
    [TRANSFER_KEYS.roofLoads]: s.roofLoads && Object.keys(s.roofLoads).length ? JSON.stringify(roofLoads.parse(s.roofLoads)) : null,
  };
  if (s.added) {
    // Whole loads, packed into the two fields in order.
    const chunks: string[] = [];
    for (const l of s.added.map((x) => addedLoad.parse(x))) {
      const last = chunks[chunks.length - 1];
      const next = last ? `${last.slice(0, -1)},${JSON.stringify(l)}]` : null;
      if (next && next.length <= TRANSFER_TEXT_MAX) chunks[chunks.length - 1] = next;
      else chunks.push(JSON.stringify([l]));
    }
    if (chunks.length > 2) return { refused: `the ${s.added.length} added loads take more than the two ${TRANSFER_TEXT_MAX}-character fields. Shorten their sources, or add equal loads together` };
    out[TRANSFER_KEYS.added] = chunks[0] ?? null;
    out[TRANSFER_KEYS.added2] = chunks[1] ?? null;
  }
  for (const [k, v] of Object.entries(out)) if (v && v.length > TRANSFER_TEXT_MAX) return { refused: `${k} would be ${v.length} characters; at most ${TRANSFER_TEXT_MAX}. Shorten the sources or carry fewer framing sets in one transfer.` };
  return { values: out };
}

export function reviewValues(r: TransferReview, verified: readonly string[]): { readonly values: Readonly<Record<string, string>> } | { readonly refused: string } {
  const values = { [TRANSFER_KEYS.review]: JSON.stringify(review.parse(r)), [TRANSFER_KEYS.verified]: JSON.stringify(ids.parse([...verified])) };
  for (const [k, v] of Object.entries(values)) if (v.length > TRANSFER_TEXT_MAX) return { refused: `${k} would be ${v.length} characters; at most ${TRANSFER_TEXT_MAX}. List fewer verified bearings, or verify every bearing with ["*"].` };
  return { values };
}
