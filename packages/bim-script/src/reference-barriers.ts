// SPDX-License-Identifier: Apache-2.0
import type { KitEntry } from "./reference-entries";

/** Reference entries for the `barriers` namespace, and the types a script's author sees. */

/** A wall whose outer layer is a sheet, and a strip of flashing over its bottom edge: what the examples below state things about. */
const SETUP = `    const level = building.level(ctx, { name: "Barrier level", elevation: units.ft(0) });
    const sheet = rendering.defineMaterial(ctx, { id: "project.example_sheet", name: "Wall sheet", color: "#7fb7d9" });
    const studs = rendering.defineMaterial(ctx, { id: "project.example_studs", name: "Studs", color: "#ead9a8" });
    const layers = rendering.defineLayerSet(ctx, { id: "project.example_wall", name: "Wall", layers: [{ material: sheet, thickness: units.in(0.04) }, { material: studs, thickness: units.in(6) }] });
    const wall = building.wall(ctx, { level, from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(10), y: units.ft(0) }, height: units.ft(9), thickness: units.in(6.04) });
    rendering.setFaceMaterials(ctx, wall, { exteriorSide: "right" });
    rendering.setLayerSet(ctx, wall, layers);
    const strip = parts.part("Base strip", { type: "Sample", category: "generic" });
    strip.box({ length: units.ft(10), width: units.in(0.04), height: units.in(8) }, { id: "leaf" });
    ctx.edit({ type: "save_part_types", label: "Base strip", types: [{ typeId: "example.base_strip", definition: strip.build() }] });
    const placed = equipment.place(ctx, { level, type: "example.base_strip", at: { x: units.ft(5), y: units.in(-3.04) }, height: units.in(-4) });
    const wrb = barriers.piece(ctx, { element: wall, layer: sheet, controls: ["water", "air"], name: "Wall sheet" });
    const base = barriers.piece(ctx, { element: placed, controls: ["water", "air"], substrate: wall, name: "Base strip" });
`;
const script = (body: string): string => `import { barriers, building, defineScript, equipment, parts, rendering, units } from "@permitzip/bim-script";\nexport default defineScript({\n  kind: "layout",\n  reads: { all: true },\n  parameters: {},\n  run(ctx) {\n${SETUP}${body}\n  },\n});\n`;

const TOPICS = ["barriers", "waterproofing", "water barrier", "air barrier", "vapor retarder", "vapor barrier", "thermal control", "control layer", "building enclosure", "envelope", "membrane", "flashing", "WRB"];

export const BARRIER_ENTRIES: readonly KitEntry[] = [
  {
    name: "barriers.piece",
    summary:
      "Say that something already in the model is part of the water, air, vapor or thermal control: a placed part, some bodies of one (`body`), one layer of a wall, floor or roof (`layer`, by material id or by number from the outside or the top), or a sweep. It adds a record, not a shape, so sections, 3D and quantities keep using the one body. `substrate` is what the piece is put on; it tells which side faces the weather. A wall layer takes that from the wall's exterior side (`rendering.setFaceMaterials`). Draw each leaf of a bent flashing as its own flat body, touching the next one, and lay lapped sheets within 3 mm of each other. Returns the piece's id for `barriers.lap` and `barriers.end`.",
    topics: [...TOPICS, "sill pan", "head flashing", "jamb flashing", "self-adhered flashing", "fluid-applied membrane", "layer of a wall", "roof membrane"],
    signature: "piece(ctx: ScriptContext, spec: BarrierPieceSpec): string",
    example: script(`    ctx.report("Pieces", barriers.review(ctx, { pieces: [wrb, base] }).pieces.map((p) => [p.name, p.material, p.areaMm2]));`),
  },
  {
    name: "barriers.lap",
    summary:
      "Say which of two pieces goes over the other (outside on a wall, on top on a roof). The lap is measured from the bodies, never typed. `required` is the shortest lap somebody asks for and needs `basis`, who asks for it; without it the lap is listed as not checked. The model check then finds a lap that leads water behind the lower piece (barrier-reversed-lap, from the real slope of the wall, sill or roof), one that is too short (barrier-short-lap), pieces that don't meet (barrier-gap), and an air, vapor or level water lap whose `bond` doesn't seal (barrier-lap-not-sealed). `foldedBack` is for a sheet left loose and laid down after the lower piece is in, as at a window head. `compatible` repeats what somebody states about the two materials, with `compatibleBasis`; it is never worked out.",
    topics: [...TOPICS, "lap", "overlap", "shingle lap", "reverse lap", "backwater lap", "lap length", "seam", "compatibility", "barrier-reversed-lap", "barrier-short-lap", "barrier-gap", "barrier-lap-not-sealed", "barrier-drawn-other-way", "barrier-not-compatible"],
    signature: "lap(ctx: ScriptContext, spec: BarrierLapSpec): string",
    example: script(`    barriers.lap(ctx, { over: wrb, under: base, required: units.in(4), basis: "Sample detail", bond: "adhered", foldedBack: true });\n    ctx.report("Lap", barriers.review(ctx).laps.map((l) => [l.lapMm, l.requiredMm]));`),
  },
  {
    name: "barriers.end",
    summary:
      "Say how some edges of a piece stop where nothing laps them: sealed or welded to something, at a termination bar, in a reglet, under a cap, at an end dam, continuous with the next piece, at a drip edge, or open to drain. A length with no lap and no stated end is found by the model check: barrier-edge-no-end where it lies against another piece or is the outline, barrier-gap at an opening or where the next piece stops short. An end dam covers every edge of the leaf turned up at that end. sealed, welded, under_cap and continuous name what they reach with `to`, a piece or any element, and the check measures whether they get there. An open edge that faces uphill is found too (barrier-open-edge-uphill). On a wall the edges are top, bottom, start, end, out and in; elsewhere top, bottom, north, south, east and west. Without `opening` it is about the outline of the piece only: give each door, window or opening in a wall layer its own laps or its own end.",
    topics: [...TOPICS, "termination", "termination bar", "reglet", "counterflashing", "end dam", "drip edge", "sealant", "weep", "edge of a membrane", "barrier-edge-no-end", "barrier-open-edge-uphill"],
    signature: "end(ctx: ScriptContext, spec: BarrierEndSpec): string",
    example: script(`    barriers.end(ctx, { piece: wrb, edges: ["top", "start", "end"], end: "termination_bar", basis: "Sample detail" });\n    ctx.report("Edges", barriers.review(ctx).edges.filter((e) => e.bareMm > 0).map((e) => [e.piece, e.side, e.bareMm]));`),
  },
  {
    name: "barriers.review",
    summary:
      "Everything the model knows about its barrier pieces, measured now: each piece with its material, thickness and area; each lap with its measured and required length, run and area; each edge with how much is lapped, ended or bare; the install order (under before over; a wall's layers and what is put on them as they lie, out from the layer whose function is structure; a folded-back sheet laid down last); what the checks find, with the place in mm; and `notChecked`, what nobody has stated (a required lap, a bond, whether two materials may touch). Nothing in `notChecked` is a pass. It reports what passes through a piece with nothing sealing round it too. Read the whole model: `reads: { all: true }`.",
    topics: [...TOPICS, "install order", "installation sequence", "flashing order", "quantities", "membrane area", "sealant length", "continuity", "penetration", "pipe through a membrane", "check laps", "barrier-install-loop", "barrier-piece-missing"],
    signature: "review(ctx: ScriptContext, spec?: BarrierReviewSpec): BarrierReview",
    example: script(`    barriers.lap(ctx, { over: wrb, under: base, bond: "adhered", foldedBack: true });\n    const review = barriers.review(ctx);\n    ctx.report("Order", review.order.map((s) => s.text));\n    ctx.report("Found", review.findings.map((f) => f.message));\n    ctx.report("Not checked", review.notChecked.map((n) => n.message));`),
  },
];

/** The namespace's option and result types, for `kitDeclarations()`. */
export const BARRIER_DECLARATIONS = `/** An element's id, or anything placed that has one. */
export type BarrierSubject = string | { readonly id: string };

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
  /** The shortest lap somebody requires. Give \`basis\` with it. Absent: the lap is measured and listed as not checked. */
  readonly required?: Measure;
  /** Where the required lap comes from. */
  readonly basis?: string;
  /** adhered, welded and sealed stop air. fastened and loose only shed water. */
  readonly bond?: BarrierBondName;
  /** The upper piece is left loose and laid down once the lower one is in, as a wall sheet is over a head flashing. */
  readonly foldedBack?: boolean;
  /** Whether the two materials may touch, as somebody states it. Give \`compatibleBasis\` with it. */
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
    /** False when there is no body to measure; \`problem\` says why. */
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
`;
