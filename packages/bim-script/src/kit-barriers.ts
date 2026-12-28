// SPDX-License-Identifier: Apache-2.0
import { parseCommand } from "@permitzip/bim-kernel";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { mm } from "./kit-material-spec";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Water, air, vapor and thermal control on the parts, walls and roofs already
 * in a model: which piece is part of which control, which goes over which, how
 * each edge stops. The Architecture add-on measures the laps from the bodies
 * and works out the install order (its `architecture.barriers` read).
 */

/** An element's id, or anything placed that has one. */
export type BarrierSubject = string | { readonly id: string };
const idOf = (s: BarrierSubject): string => (typeof s === "string" ? s : s.id).trim();

export type BarrierControlName = "water" | "air" | "vapor" | "thermal";
export type BarrierBondName = "adhered" | "welded" | "sealed" | "fastened" | "loose";
export type BarrierEdgeName = "top" | "bottom" | "start" | "end" | "out" | "in" | "north" | "south" | "east" | "west";
export type BarrierEndName = "sealed" | "welded" | "termination_bar" | "reglet" | "under_cap" | "end_dam" | "continuous" | "drip_edge" | "open_to_drain";

export interface BarrierPieceSpec {
  /** The wall, floor, roof, sweep or placed part it is. */
  readonly element: BarrierSubject;
  /** One layer of a wall, floor or roof: its material id, or its number counted from the outside or the top. */
  readonly layer?: string | number;
  /** Bodies of a placed part, by the id they were drawn with. Absent: the whole part. */
  readonly body?: string | readonly string[];
  readonly controls: BarrierControlName | readonly BarrierControlName[];
  /** What it is put on. It tells the weather side, and that it goes in first. Absent: the wall the part is mounted on. */
  readonly substrate?: BarrierSubject;
  /** What findings and the install order call it. Absent: the element's name and layer. */
  readonly name?: string;
  readonly id?: string;
}

export interface BarrierLapSpec {
  /** The piece outside, or on top. */
  readonly over: BarrierSubject;
  readonly under: BarrierSubject;
  /** The shortest lap somebody requires. Give `basis` with it. Absent: the lap is measured and listed as not checked. */
  readonly required?: Measure;
  /** Where the required lap comes from. */
  readonly basis?: string;
  /** adhered, welded and sealed stop air. fastened and loose only shed water. */
  readonly bond?: BarrierBondName;
  /** The upper piece is left loose and laid down once the lower one is in, as a wall sheet is over a head flashing. */
  readonly foldedBack?: boolean;
  /** Whether the two materials may touch, as somebody states it. Give `compatibleBasis` with it. */
  readonly compatible?: boolean;
  readonly compatibleBasis?: string;
  readonly id?: string;
}

export interface BarrierEndSpec {
  readonly piece: BarrierSubject;
  /** On a wall: top, bottom, start, end (along it), out, in (across it). Elsewhere: top, bottom, north, south, east, west. */
  readonly edges: BarrierEdgeName | readonly BarrierEdgeName[];
  /** The edges of a wall layer round this door, window or opening. Absent: the edges of its outline, which say nothing about its openings. */
  readonly opening?: BarrierSubject;
  readonly end: BarrierEndName;
  /** What the edge reaches: a piece, or any element. Needed for sealed, welded, under_cap and continuous. */
  readonly to?: BarrierSubject;
  /** Where the end detail comes from. */
  readonly basis?: string;
  readonly id?: string;
}

export interface BarrierReviewSpec {
  /** Only these pieces, with their laps and findings. Absent: every piece. */
  readonly pieces?: readonly BarrierSubject[];
}

/** Every length in mm and every area in mm². */
export interface BarrierReview {
  readonly pieces: readonly {
    readonly id: string; readonly name: string; readonly elementId: string; readonly layer?: string; readonly bodies: readonly string[]; readonly controls: readonly string[];
    /** Its material's name, empty when the element has none. */
    readonly material: string;
    readonly thicknessMm: number | null; readonly areaMm2: number;
    /** False when there is no body to measure; `problem` says why. */
    readonly measured: boolean; readonly problem?: string;
  }[];
  readonly laps: readonly {
    readonly id: string; readonly over: string; readonly under: string;
    /** Measured, at its shortest. */
    readonly lapMm: number | null;
    readonly requiredMm: number | null; readonly basis: string; readonly bond: string; readonly foldedBack: boolean;
    readonly compatible: boolean | null; readonly compatibleBasis: string;
    /** Across the fall, along it, or on a level surface. */
    readonly lies: "across" | "along" | "level" | null;
    readonly runMm: number; readonly areaMm2: number;
  }[];
  readonly edges: readonly {
    readonly piece: string; readonly side: BarrierEdgeName; readonly openingId?: string; readonly lengthMm: number; readonly lappedMm: number;
    /** Length by how it ends. */
    readonly ends: Readonly<Partial<Record<BarrierEndName, number>>>;
    /** Length with no lap and no stated end. */
    readonly bareMm: number;
  }[];
  readonly order: readonly { readonly step: number; readonly action: "install" | "close_lap"; readonly pieceId: string; readonly lapId?: string; readonly text: string }[];
  readonly findings: readonly {
    readonly rule: string; readonly severity: "error" | "warning" | "info"; readonly recordId: string; readonly elementIds: readonly string[];
    readonly at: { readonly x: number; readonly y: number; readonly z: number }; readonly message: string; readonly fix: string;
  }[];
  /** What nobody has stated, so it was not checked. None of it is a pass. */
  readonly notChecked: readonly { readonly what: string; readonly recordId: string; readonly message: string }[];
}

const PIECE_OPTIONS = knownOptionKeys<BarrierPieceSpec>({ element: true, layer: true, body: true, controls: true, substrate: true, name: true, id: true });
const LAP_OPTIONS = knownOptionKeys<BarrierLapSpec>({ over: true, under: true, required: true, basis: true, bond: true, foldedBack: true, compatible: true, compatibleBasis: true, id: true });
const END_OPTIONS = knownOptionKeys<BarrierEndSpec>({ piece: true, edges: true, opening: true, end: true, to: true, basis: true, id: true });
const REVIEW_OPTIONS = knownOptionKeys<BarrierReviewSpec>({ pieces: true });

const many = <T extends string>(one: T | readonly T[]): readonly T[] => (typeof one === "string" ? [one] : one);

/** Sends one record with the add-on's own command, checked by its schema here so a wrong field is refused at the call. */
function state(ctx: ScriptContext, label: string, list: "pieces" | "laps" | "ends", record: Readonly<Record<string, unknown>>): void {
  const given = Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined));
  const parsed = parseCommand({ type: "architecture.state_barriers", [list]: [given] });
  if (!parsed.success) throw new ScriptRunError(`${label}: ${parsed.error.issues[0]?.message ?? "it can't be read"}.`);
  ctx.edit(parsed.data);
}

export const barriers = {
  /** Says that an element, one layer of it or some of its bodies is part of the water, air, vapor or thermal control. Returns the piece's id. */
  piece(ctx: ScriptContext, spec: BarrierPieceSpec): string {
    assertKnownOptions(spec, PIECE_OPTIONS, "barriers.piece");
    const id = spec.id?.trim() || ctx.id("barrier");
    state(ctx, "barriers.piece", "pieces", {
      id, element: idOf(spec.element), layer: spec.layer === undefined ? undefined : String(spec.layer), body: spec.body === undefined ? undefined : many(spec.body),
      controls: many(spec.controls), substrate: spec.substrate === undefined ? undefined : idOf(spec.substrate), name: spec.name,
    });
    return id;
  },

  /** Says which of two pieces goes over the other. The lap itself is measured from their bodies. Returns the lap's id. */
  lap(ctx: ScriptContext, spec: BarrierLapSpec): string {
    assertKnownOptions(spec, LAP_OPTIONS, "barriers.lap");
    if (spec.required !== undefined && !spec.basis?.trim()) throw new ScriptRunError("barriers.lap: say where the required lap comes from with basis (a data sheet, a detail, a code section).");
    if (spec.compatible !== undefined && !spec.compatibleBasis?.trim()) throw new ScriptRunError("barriers.lap: say who states whether the materials are compatible with compatibleBasis.");
    const id = spec.id?.trim() || ctx.id("lap");
    state(ctx, "barriers.lap", "laps", {
      id, over: idOf(spec.over), under: idOf(spec.under), requiredMm: spec.required === undefined ? undefined : mm(spec.required, "The required lap"), basis: spec.basis, bond: spec.bond,
      foldedBack: spec.foldedBack, compatible: spec.compatible, compatibleBasis: spec.compatibleBasis,
    });
    return id;
  },

  /** Says how some edges of a piece stop: sealed to a frame, turned into a reglet, open to drain. Returns the end's id. */
  end(ctx: ScriptContext, spec: BarrierEndSpec): string {
    assertKnownOptions(spec, END_OPTIONS, "barriers.end");
    const id = spec.id?.trim() || ctx.id("edge_end");
    state(ctx, "barriers.end", "ends", {
      id, piece: idOf(spec.piece), edges: many(spec.edges), opening: spec.opening === undefined ? undefined : idOf(spec.opening), end: spec.end,
      to: spec.to === undefined ? undefined : idOf(spec.to), basis: spec.basis,
    });
    return id;
  },

  /** Every piece, lap and edge as measured, the install order, what the checks find and what nobody has stated. */
  review(ctx: ScriptContext, spec: BarrierReviewSpec = {}): BarrierReview {
    assertKnownOptions(spec, REVIEW_OPTIONS, "barriers.review");
    return ctx.read<BarrierReview>("architecture.barriers", spec.pieces ? { pieces: spec.pieces.map(idOf) } : {});
  },
};
