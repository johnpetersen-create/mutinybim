// SPDX-License-Identifier: Apache-2.0
import type { Dim, PartPrimitive, PartTypeDefinition, PartVisualSource } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import type { Sculpture } from "./sculpt";

/**
 * One kind of structural piece: the part type a person places, its plain authoritative body, and how it is drawn in
 * detail. Both read the same dimensions, so they can't drift apart.
 *
 * Where pieces start from: a level length runs along +x from x = 0, centred on y, its underside at z = 0. An upright
 * stands on z = 0, centred on its point. A connector's back is at x = 0 against what carries it, its seat at z = 0.
 */
export interface Piece {
  /** Never renamed: `builtin:struct-<slug>@1` and `structural.<slug with underscores>` are stored in models. */
  readonly slug: string;
  readonly name: string;
  readonly category: PieceCategory;
  /** What a browser filters by ("Stud", "Hanger"). */
  readonly component: string;
  readonly materials: readonly string[];
  readonly tags: readonly string[];
  readonly description: string;
  readonly origin: string;
  readonly featured?: boolean;
  readonly params: readonly PieceParam[];
  readonly body: readonly PartPrimitive[];
  /** x0, x1, y0, y1 of its outline in plan. */
  readonly plan: readonly [E, E, E, E];
  readonly hosting: "free" | "floor";
  /** Part values the drawing reads besides `params` (a truss's own record). */
  readonly also?: readonly string[];
  /** A definition made elsewhere (a truss's), in place of `params` and `body`. */
  readonly definition?: PartTypeDefinition;
  /** Shorter sizes for its picture in a browser, where a whole length would be a thin line. */
  readonly preview?: Readonly<Record<string, number>>;
  readonly draw: (s: Sculpture, n: (name: string) => number, source: PartVisualSource) => void;
}

export const PIECE_CATEGORIES = ["Dimensional lumber", "Engineered wood", "Trusses", "Connection hardware", "Steel", "Foundations", "Masonry", "Reinforcement", "Cold-formed steel"] as const;
export type PieceCategory = (typeof PIECE_CATEGORIES)[number];

export interface PieceParam {
  readonly name: string;
  readonly label: string;
  readonly kind: "length" | "angle" | "number";
  readonly value: number;
  readonly min: number;
  readonly max: number;
  /** Set on each placed piece; otherwise on the type. */
  readonly each?: true;
}

export const IN = 25.4;
export const FT = 304.8;
export const M = STRUCTURAL_MATERIAL;

/** A number, or a formula in the piece's parameters. */
export type E = number | string;
const dim = (e: E): Dim => (typeof e === "number" ? Math.round(e * 1e4) / 1e4 : { formula: e });
const paren = (e: E) => `(${typeof e === "number" ? Math.round(e * 1e4) / 1e4 : e})`;
const mid = (a: E, b: E): Dim => (typeof a === "number" && typeof b === "number" ? dim((a + b) / 2) : dim(`(${paren(a)} + ${paren(b)}) / 2`));
const gap = (a: E, b: E): Dim => (typeof a === "number" && typeof b === "number" ? dim(b - a) : dim(`${paren(b)} - ${paren(a)}`));

export const box = (material: string, x0: E, x1: E, y0: E, y1: E, z0: E, z1: E): PartPrimitive =>
  ({ kind: "box", center: [mid(x0, x1), mid(y0, y1), mid(z0, z1)], size: [gap(x0, x1), gap(y0, y1), gap(z0, z1)], material });
export const post = (material: string, x: E, y: E, r: E, z0: E, z1: E): PartPrimitive =>
  ({ kind: "cylinder", center: [dim(x), dim(y), mid(z0, z1)], radius: dim(r), height: gap(z0, z1), axis: "z", material });
/** An outline in x and z, from y0 to y1. */
export const side = (material: string, outline: readonly (readonly [E, E])[], y0: E, y1: E): PartPrimitive =>
  ({ kind: "oriented_extrusion", axis: [0, -1, 0], profile: outline.map(([x, z]) => [dim(x), dim(z)]), z: dim(typeof y1 === "number" ? -y1 : `-${paren(y1)}`), height: gap(y0, y1), material });
/** An outline in y and z, from x0 to x1. */
export const across = (material: string, outline: readonly (readonly [E, E])[], x0: E, x1: E): PartPrimitive =>
  ({ kind: "oriented_extrusion", axis: [1, 0, 0], profile: outline.map(([y, z]) => [dim(y), dim(z)]), z: dim(x0), height: gap(x0, x1), material });
/** An outline in plan, from z0 to z1. */
export const flat = (material: string, outline: readonly (readonly [E, E])[], z0: E, z1: E): PartPrimitive =>
  ({ kind: "extrusion", profile: outline.map(([x, y]) => [dim(x), dim(y)]), z: dim(z0), height: gap(z0, z1), material });
/** A round bar along x, y or z, running `from` to `to` along its own axis, at `u` and `v` across it (y and z for x, x and z for y, x and y for z). */
export const rod = (material: string, axis: "x" | "y" | "z", from: E, to: E, u: E, v: E, r: E): PartPrimitive => ({
  kind: "cylinder", axis, material, radius: dim(r), height: gap(from, to),
  center: axis === "x" ? [mid(from, to), dim(u), dim(v)] : axis === "y" ? [dim(u), mid(from, to), dim(v)] : [dim(u), dim(v), mid(from, to)],
});
export const planMid = mid;
export const planGap = gap;

const param = (kind: PieceParam["kind"], name: string, label: string, value: number, min: number, max: number, each?: true): PieceParam => ({ kind, name, label, value, min, max, ...(each ? { each } : {}) });
/** A length set on each placed piece. */
export const each = (name: string, label: string, value: number, min: number, max: number): PieceParam => param("length", name, label, value, min, max, true);
export const size = (name: string, label: string, value: number, min: number, max: number): PieceParam => param("length", name, label, value, min, max);
export const angle = (name: string, label: string, value: number, min: number, max: number): PieceParam => param("angle", name, label, value, min, max);
export const count = (name: string, label: string, value: number, min: number, max: number): PieceParam => param("number", name, label, value, min, max);

export const LEVEL_ORIGIN = "The left end, centred on the piece's thickness, at its underside. It runs along +x.";
export const UPRIGHT_ORIGIN = "The middle of its foot. It stands along +z.";
export const FACE_ORIGIN = "The middle of the seat against the face that carries it. The carried member leaves along +x.";
