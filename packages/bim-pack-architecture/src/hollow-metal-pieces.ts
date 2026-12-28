// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type PartModel3, type PartTypeDefinition, type ScheduleColumnDef, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { HOLLOW_METAL_APART_MODEL, HOLLOW_METAL_DATA_PARAM, HOLLOW_METAL_OPENING_MODEL } from "./hollow-metal-part";
import type { HollowMetalDetail, HollowMetalMember, HollowMetalPiece, Pt } from "./hollow-metal";

/**
 * The steel of a pressed-metal frame laid flat, one part type for each row of its cut list: the three blanks before
 * they are folded, and the loose plates and clips. Each is a real solid with real holes, visible side up. Its plan
 * symbol draws the same outline and holes, and each bend line with its number, from the same points.
 */

/** Every piece of a frame is in this family, and the cut list filters on it. */
export const HOLLOW_METAL_PIECE_GROUP = "Hollow metal piece";

/** What a frame can be made without: the end of each one's mark. */
export const HOLLOW_METAL_OPTIONAL_PIECES = ["P3"] as const;

/** What a type made by this add-on is, read from what it carries inside: a person may rename the type or its family, and may call a parameter of their own `apart`. Null for any other type. */
export function hollowMetalTypeIs(def: PartTypeDefinition): "opening" | "apart" | "piece" | null {
  const has = (name: string) => def.typeParams.some((p) => p.name === name);
  if (def.model?.id === HOLLOW_METAL_OPENING_MODEL && has(HOLLOW_METAL_DATA_PARAM)) return "opening";
  if (def.model?.id === PIECE_MODEL && has(PIECE_PARAM)) return "piece";
  return def.model?.id === HOLLOW_METAL_APART_MODEL ? "apart" : null;
}

export interface HollowMetalPieceType {
  readonly mark: string;
  readonly qty: number;
  readonly definition: PartTypeDefinition;
}

/** A closed line, or a round hole. */
type Loop = readonly Pt[] | { readonly at: Pt; readonly r: number };
type Sketch = PartModel3["sketches"][number];
type PieceSymbol = PartModel3["symbols"][number];

const PIECE_MODEL = "hollow_metal_piece";
const PIECE_PARAM = "hm_piece";
const STEEL = "part.hm_steel";
const ALL_LEVELS: PieceSymbol["detailLevels"] = ["coarse", "medium", "fine"];
/** Bend numbers on paper, millimeters, at the scale the blanks are drawn at. */
const BEND_TEXT = { height: 2.3, clear: 5 / 3, upClear: 17 / 3 } as const;

/** The first of these scales a size fits the paper at, or the last. */
export const scaleToFit = (scales: readonly [number, ...number[]], fits: (scale: number) => boolean): number => scales.find(fits) ?? Math.max(...scales);
/** The scale the blanks are drawn at, so three of them fit one under another. None has a feet-and-inches name, so each prints as a ratio. */
export const hollowMetalFlatScale = ({ profile }: HollowMetalDetail) => scaleToFit([6, 7, 9, 11], (scale) => profile.blankWidth / scale <= 50);

const fine = (n: number) => Math.round(n * 1e4) / 1e4 + 0;
/** What a schedule prints. */
const shown = (n: number) => Math.round(n * 100) / 100 + 0;

const loopPoints = (loop: Loop): readonly Pt[] => ("r" in loop ? [loop.at] : loop);

/** The piece's outline, then its holes: one sketch for the solid and for the symbol. */
function outlineSketch(loops: readonly Loop[]): Sketch {
  return {
    id: "outline", name: "Outline and holes", plane: "base", constraints: [],
    points: loops.flatMap((loop, n) => loopPoints(loop).map(([u, v], p) => ({ id: `p${n}_${p}`, u: fine(u), v: fine(v) }))),
    entities: loops.map((loop, n) => ("r" in loop
      ? { kind: "circle", id: `e${n}`, center: `p${n}_0`, radius: loop.r }
      : { kind: "polyline", id: `e${n}`, points: loop.map((_, p) => `p${n}_${p}`), closed: true })),
  };
}

type BendLine = { readonly bend: number; readonly from: Pt; readonly to: Pt };
function bendSketch(bendLines: readonly BendLine[]): Sketch {
  return {
    id: "bends", name: "Bend lines", plane: "base", constraints: [],
    points: bendLines.flatMap(({ bend, from, to }) => [from, to].map(([u, v], i) => ({ id: `b${bend}_${i}`, u: fine(u), v: fine(v) }))),
    entities: bendLines.map(({ bend }) => ({ kind: "line", id: `b${bend}`, a: `b${bend}_0`, b: `b${bend}_1` })),
  };
}

/** Each bend's number past the blank's far end. The two that fold the other way say so, a step further out, clear of the bend beside them. */
function bendNumbers(detail: HollowMetalDetail, member: HollowMetalMember): NonNullable<PieceSymbol["texts"]> {
  const scale = hollowMetalFlatScale(detail), heightMm = fine(BEND_TEXT.height * scale);
  return member.bendLines.map(({ bend, from }) => {
    const up = detail.profile.bends.some(({ id, fold }) => id === bend && fold === "up");
    return {
      at: [fine(member.length + (up ? BEND_TEXT.upClear : BEND_TEXT.clear) * scale), fine(from[1] - heightMm / 2)],
      text: up ? `${bend} UP` : String(bend), heightMm, anchor: "start",
    };
  });
}

function pieceModel(detail: HollowMetalDetail, piece: HollowMetalPiece): PartModel3 {
  const member = piece.member ? detail.members[piece.member] : null;
  const blank: readonly Pt[] = member?.blank ?? [[0, 0], [piece.lengthMm, 0], [piece.lengthMm, piece.widthMm], [0, piece.widthMm]];
  const holes: readonly Loop[] = member
    ? member.preps.flatMap(({ hole }) => (hole === null ? [] : [hole.kind === "rect" ? hole.drawn : { at: hole.drawn, r: hole.r }]))
    : piece.holes;
  const bends = member?.bendLines ?? piece.bends.map((line, i) => ({ bend: i + 1, ...line }));
  return {
    schema: 3, id: PIECE_MODEL, referencePlanes: [], bodies: [], joints: [], closures: [], types: [],
    sketches: [outlineSketch([blank, ...holes]), ...(bends.length > 0 ? [bendSketch(bends)] : [])],
    profiles: [{ id: "steel", name: "Steel", sketch: "outline", outer: { edges: ["e0"] }, ...(holes.length > 0 ? { holes: holes.map((_, i) => ({ edges: [`e${i + 1}`] })) } : {}) }],
    features: [{ kind: "extrude", id: "sheet", name: piece.name, operation: "join", profile: "steel", start: 0, end: piece.steelMm, material: STEEL }],
    symbols: [
      { id: "outline", name: "Outline and holes", view: "plan", detailLevels: ALL_LEVELS, sketch: "outline", pen: "medium" },
      ...(bends.length > 0 ? [{ id: "bends", name: "Bend lines", view: "plan" as const, detailLevels: ALL_LEVELS, sketch: "bends", pen: "thin" as const, ...(member ? { texts: bendNumbers(detail, member) } : {}) }] : []),
    ],
    // The symbol alone: with the solid's own edges too, every line would print twice.
    planDisplay: "symbol",
  };
}

const NUMBERS = [
  { name: "hm_steel", label: "Steel (mm)", of: (p: HollowMetalPiece) => p.steelMm },
  { name: "hm_width", label: "Width (mm)", of: (p: HollowMetalPiece) => p.widthMm },
  { name: "hm_length", label: "Length (mm)", of: (p: HollowMetalPiece) => p.lengthMm },
  { name: "hm_mass", label: "Mass, each (kg)", of: (p: HollowMetalPiece) => p.massKg },
] as const;

/** One part type for each row of the cut list, in its order. Place `qty` of each. */
export function hollowMetalPieceTypes(detail: HollowMetalDetail): readonly HollowMetalPieceType[] {
  return detail.pieces.map((piece) => ({
    mark: piece.mark,
    qty: piece.qty,
    definition: partDefinition(HOLLOW_METAL_PIECE_GROUP, {
      typeName: `${piece.mark} ${piece.name}`,
      typeMark: piece.mark,
      category: "generic",
      description: piece.member ? `${piece.name}, flat, before it is folded. Visible side up.` : piece.bends.length > 0 ? `${piece.name}, flat, before it is folded.` : `${piece.name}, flat.`,
      typeParams: [{ name: PIECE_PARAM, label: "Piece", kind: "text", maxLength: 80 }, ...NUMBERS.map(({ name, label }) => ({ name, label, kind: "number" as const }))],
      typeValues: { [PIECE_PARAM]: piece.name, ...Object.fromEntries(NUMBERS.map(({ name, of }) => [name, shown(of(piece))])) },
      instanceParams: [],
      connectors: [],
      geometry: [],
      symbol: [],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "hollow-metal-1" },
      materials: [{ id: STEEL, name: "Sheet steel", color: "#8f989e", roughness: 0.45, metalness: 0.7 }],
      model: pieceModel(detail, piece),
    }),
  }));
}

const column = (path: string, heading: string, digits?: number): ScheduleColumnDef => ({ id: path, kind: "field", path, heading, ...(digits === undefined ? {} : { precision: { kind: "decimals", digits } }) });

/** One row for each mark, counting the flat pieces placed and not the openings: lay one set flat for each frame to be made. Millimetres are plain numbers, so they print as such in a feet-and-inches model. */
export const HOLLOW_METAL_CUT_LIST: ScheduleDefinitionV2 = {
  name: "CUT LIST",
  source: { kind: "classes", classes: ["gen.generic_model"], includeSubclasses: true },
  columns: [
    column("type_mark", "MARK"),
    column("count", "QTY"),
    column(`param.${PIECE_PARAM}`, "PIECE"),
    column("param.hm_steel", "STEEL (mm)", 1),
    column("param.hm_width", "WIDTH (mm)", 2),
    column("param.hm_length", "LENGTH (mm)", 1),
    column("param.hm_mass", "KG EACH", 2),
  ],
  filters: [{ path: "family", op: "equals", value: HOLLOW_METAL_PIECE_GROUP }],
  sort: [{ path: "type_mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: false,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
};
