// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * The parts of a wall's framing that are there only because the engineer asked for them: how a corner and a tee are
 * built, where the plates are joined, blocking behind a fixture, and the pocket a beam sits in. Each is stated, never
 * inferred, and a wall that states none is framed as it was before these existed.
 */

/** How the through wall's end is built at a corner. */
export type CornerDetail = "doubled" | "three_stud" | "california";
/** What stands in a wall where another one meets its face. */
export type TeeDetail = "two_stud" | "flat_stud" | "ladder";
export const CORNER_DETAILS = ["doubled", "three_stud", "california"] as const;
export const TEE_DETAILS = ["two_stud", "flat_stud", "ladder"] as const;

/** Where the plates are joined, from the wall's start, and the least a joint in one top plate may be from a joint in the other. */
export interface PlateSplices {
  readonly lapMm?: number;
  readonly lower: readonly number[];
  readonly upper: readonly number[];
  readonly bottom: readonly number[];
}
/** Flat blocking between the studs, behind something fixed to one face. */
export interface FixtureBacking {
  readonly id: string;
  readonly fromMm: number;
  readonly toMm: number;
  /** Its middle, above the wall's base. */
  readonly heightMm: number;
  /** Nominal size, laid with its wide face to the room ("2x8"). */
  readonly size: string;
  /** The face it is flush with: left or right of the wall, looking from its start to its end. */
  readonly side: "left" | "right";
}
/** Where a beam ends in the wall: studs under it, a stud each side, and the top plates cut if it reaches them. */
export interface BeamPocket {
  readonly id: string;
  readonly atMm: number;
  readonly widthMm: number;
  readonly depthMm: number;
  /** The beam's underside above the wall's base. */
  readonly bearingMm: number;
  /** Studs under it, side by side, each the wall's stud size. */
  readonly plies: number;
}
export interface FramingDetails {
  readonly corner?: CornerDetail;
  readonly tee?: TeeDetail;
  /** Up the wall between the blocks of a ladder tee, centre to centre. */
  readonly ladderSpacingMm?: number;
  readonly splices?: PlateSplices;
  readonly backing?: readonly FixtureBacking[];
  readonly pockets?: readonly BeamPocket[];
}

const at = z.number().finite().min(-1000).max(1_000_000);
const over0 = z.number().finite().positive().max(100_000);
const id = z.string().trim().min(1).max(24).regex(/^[A-Za-z0-9_.-]+$/, "is letters, digits, _ . or -");
const joints = z.array(at).max(12).optional();
const SPLICES = z.strictObject({ lap_mm: over0.optional(), lower: joints, upper: joints, bottom: joints });
const BACKING = z.array(z.strictObject({ id, from_mm: at, to_mm: at, z_mm: over0, size: z.string().trim().min(3).max(8), side: z.enum(["left", "right"]) }).refine((b) => b.to_mm > b.from_mm, "ends before it starts")).max(8);
const POCKETS = z.array(z.strictObject({ id, at_mm: at, width_mm: over0, depth_mm: over0, bearing_mm: over0, plies: z.number().int().min(1).max(6) })).max(6);

type Read<T> = { readonly value: T | null; readonly problem: string | null };
function parsed<S, T>(raw: unknown, what: string, schema: z.ZodType<S>, make: (v: S) => T): Read<T> {
  if (raw === undefined || raw === null || raw === "") return { value: null, problem: null };
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return { value: null, problem: `the ${what} are not valid JSON` }; }
  }
  const r = schema.safeParse(value);
  if (!r.success) return { value: null, problem: `the ${what} can't be read: ${r.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}` };
  if (Array.isArray(r.data) && new Set(r.data.map((x: { id: string }) => x.id)).size !== r.data.length) return { value: null, problem: `two of the ${what} have the same id` };
  return { value: make(r.data), problem: null };
}
const inOrder = (list: readonly number[] | undefined) => [...new Set(list ?? [])].sort((a, b) => a - b);

export const readPlateSplices = (raw: unknown): Read<PlateSplices> => parsed(raw, "plate splices", SPLICES, (v) => ({ ...(v.lap_mm !== undefined ? { lapMm: v.lap_mm } : {}), lower: inOrder(v.lower), upper: inOrder(v.upper), bottom: inOrder(v.bottom) }));
export const readFixtureBacking = (raw: unknown): Read<readonly FixtureBacking[]> => parsed(raw, "backing entries", BACKING, (v) => v.map((b) => ({ id: b.id, fromMm: b.from_mm, toMm: b.to_mm, heightMm: b.z_mm, size: b.size, side: b.side })));
export const readBeamPockets = (raw: unknown): Read<readonly BeamPocket[]> => parsed(raw, "beam pockets", POCKETS, (v) => v.map((p) => ({ id: p.id, atMm: p.at_mm, widthMm: p.width_mm, depthMm: p.depth_mm, bearingMm: p.bearing_mm, plies: p.plies })));

const r1 = (v: number) => Math.round(v * 10) / 10;
type Stored = { readonly value: string | null } | { readonly refused: string };
function stored(value: unknown, read: (raw: unknown) => Read<unknown>, what: string): Stored {
  const text = JSON.stringify(value);
  const { problem } = read(text);
  if (problem) return { refused: problem };
  return text.length > 400 ? { refused: `the ${what} take ${text.length} characters, more than the 400 a wall's framing holds. Use fewer, or shorter ids.` } : { value: text };
}
export function plateSpliceValue(s: PlateSplices | null): Stored {
  if (!s || !(s.lower.length || s.upper.length || s.bottom.length)) return { value: null };
  const list = (name: string, v: readonly number[]) => (v.length ? { [name]: v.map(r1) } : {});
  return stored({ ...(s.lapMm !== undefined ? { lap_mm: r1(s.lapMm) } : {}), ...list("lower", s.lower), ...list("upper", s.upper), ...list("bottom", s.bottom) }, readPlateSplices, "plate splices");
}
export const fixtureBackingValue = (list: readonly FixtureBacking[]): Stored => (list.length ? stored(list.map((b) => ({ id: b.id, from_mm: r1(b.fromMm), to_mm: r1(b.toMm), z_mm: r1(b.heightMm), size: b.size, side: b.side })), readFixtureBacking, "backing entries") : { value: null });
export const beamPocketValue = (list: readonly BeamPocket[]): Stored => (list.length ? stored(list.map((p) => ({ id: p.id, at_mm: r1(p.atMm), width_mm: r1(p.widthMm), depth_mm: r1(p.depthMm), bearing_mm: r1(p.bearingMm), plies: p.plies })), readBeamPockets, "beam pockets") : { value: null });
