// SPDX-License-Identifier: Apache-2.0
import {
  HOLLOW_METAL_DEFAULT, HOLLOW_METAL_OPTIONAL_PIECES, hollowMetalApartType, hollowMetalDetail, hollowMetalForLeaf, hollowMetalOpeningType, hollowMetalPieceTypes, hollowMetalTypeIs, hollowMetalWallChange, readHollowMetal, frameWallChain,
  type FaceId, type HollowMetalDetail, type HollowMetalHand, type HollowMetalOpening, type HollowMetalPrep,
} from "@permitzip/bim-pack-architecture";
import { canonicalJson, unitSystemOf, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { refuseExtraUnit } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onWorkingIfAny, withWorkingEdits } from "./working";

/**
 * building.hollowMetalFrame: one pressed-steel door frame and its leaf from one set of inputs, as part types: the
 * opening that swings, the same frame drawn apart, and each piece of steel flat. The Architecture add-on does the
 * sheet-metal maths (`hollow-metal.ts`); this file reads the script's measures.
 */

export interface HollowMetalFrameSizes {
  readonly throat: Measure;
  readonly depth: Measure;
  readonly blankWidth: Measure;
  readonly pieces: readonly Omit<HollowMetalFramePiece, "type">[];
  readonly preps: readonly HollowMetalFramePrep[];
}
export interface HollowMetalWallFrameInfo {
  readonly partId: string;
  readonly mark: string;
  readonly beforeBlankWidth: Measure;
  readonly afterBlankWidth: Measure;
  readonly before: HollowMetalFrameSizes;
  readonly after: HollowMetalFrameSizes;
}

/** Reuse the Architecture planner. A partial model can hide the drawing or another placement of this type. */
export function changeHollowMetalWall(ctx: ScriptContext, wallId: string, thickness: Measure): readonly HollowMetalWallFrameInfo[] {
  const helper = "building.hollowMetalWallChange";
  if (typeof wallId !== "string" || !wallId.trim()) throw new ScriptRunError(`${helper}: give a wall id.`);
  if (typeof thickness !== "object" || thickness === null || thickness.kind !== "length" || !Number.isFinite(thickness.value)) {
    throw new ScriptRunError(`${helper}: give a thickness with a length unit, such as units.mm(190).`);
  }
  const made = onCompleteWorking(ctx, helper, (model) => hollowMetalWallChange(model, wallId, measureIn(thickness, "mm")));
  if (!made.ok) throw new ScriptRunError(`${helper}: ${made.problems.join(" ")}`);
  withWorkingEdits(ctx, helper, () => ctx.editSteps(made.command));
  return made.frames.map(({ partId, mark, before, after }) => ({
    partId, mark, before: frameSizes(before), after: frameSizes(after), beforeBlankWidth: length(before.profile.blankWidth), afterBlankWidth: length(after.profile.blankWidth),
  }));
}

/** Find hosts by the same physical and phase predicate as the wall-change planner.
 * Only endpoint-connected equal-width walls with overlapping vertical extents
 * are joined to a unique host. No edits; ambiguous host lists stay ambiguous. */
export function hollowMetalFrameWalls(ctx: ScriptContext, partId: string): { readonly hostIds: readonly string[]; readonly joinedIds: readonly string[] } {
  return onCompleteWorking(ctx, "building.hollowMetalFrameWalls", (model) => frameWallChain(model, partId));
}

export interface HollowMetalFrameSpec {
  readonly mark: string;
  /** From the pull side, hinges are on the left for `LHR` and `RH`, on the right for `RHR` and `LH`. `LHR` and `RHR` have the key on the pull side, `LH` and `RH` on the push side. Default `LHR`. */
  readonly hand?: HollowMetalHand;
  /** The wall's whole thickness, boards included. Default 124 mm. */
  readonly wall?: Measure;
  /** Default `steel_stud`. */
  readonly wallKind?: "steel_stud" | "masonry" | "existing";
  /** The door leaf itself, not the frame. Default 915 mm. */
  readonly leafWidth?: Measure;
  /** Default 2134 mm. A taller leaf gets more hinges, and they and the silencers are spaced to suit. The lock stays at its height. */
  readonly leafHeight?: Measure;
  /** How wide the frame looks from the front. Default 50 mm. */
  readonly face?: Measure;
  /** The frame's steel. It is bent to an inside radius of its own thickness. Default 1.6 mm. */
  readonly steel?: Measure;
  /** The jamb's whole depth. Leave out this and `throat` to work it out from the wall. */
  readonly depth?: Measure;
  /** Between the jamb's two returns, where the wall goes. */
  readonly throat?: Measure;
  /** False leaves out the plate a closer screws to, for a frame too shallow to hold one. Default true. */
  readonly closer?: boolean;
  /** Use it again to change this frame: every one placed follows, and a piece it no longer has is deleted with every one placed, and `notes` names them. Sizes left out go back to their defaults. */
  readonly id?: string;
}

export interface HollowMetalFramePiece {
  readonly mark: string;
  readonly name: string;
  /** How many one frame needs. A cut list counts the flats placed, so place this many for each opening. */
  readonly qty: number;
  /** The piece's part type: a flat plate, its length along x and its width along y. */
  readonly type: string;
  readonly length: Measure;
  readonly width: Measure;
}

/** One hole or seat for a hinge, strike, silencer or lock. */
export interface HollowMetalFramePrep {
  /** Such as `HJ-hinge-1`, lowest first. The leaf's start with `LEAF`. */
  readonly id: string;
  readonly on: "hinge_jamb" | "strike_jamb" | "head" | "leaf";
  readonly what: string;
  /** Its center, up from the floor. */
  readonly fromFloor: Measure;
  readonly height: Measure;
  /** Across the flat blank, from the free edge of the pull-side return: where it starts and ends. None on the leaf. */
  readonly flat?: readonly [Measure, Measure];
}

export interface HollowMetalFrameInfo {
  /** The frame with its leaf in it. Its origin is mid-opening, at the floor, on the pull face; the wall is toward +y. */
  readonly opening: string;
  /** The same frame drawn apart. */
  readonly apart: string;
  readonly pieces: readonly HollowMetalFramePiece[];
  /** The folded section, face by face from the pull side to the push side, outside sizes. */
  readonly profile: readonly { readonly name: string; readonly size: Measure }[];
  /** Every hole and seat, the frame's then the leaf's. */
  readonly preps: readonly HollowMetalFramePrep[];
  /** Across the flat sheet each member is folded from. */
  readonly blankWidth: Measure;
  readonly depth: Measure;
  readonly throat: Measure;
  /** The hole to leave in the wall. */
  readonly holeWidth: Measure;
  readonly holeHeight: Measure;
  /** From the pull face to the middle of the wall. */
  readonly wallCenter: Measure;
  readonly notes: readonly string[];
}

const OPTIONS = knownOptionKeys<HollowMetalFrameSpec>({ mark: true, hand: true, wall: true, wallKind: true, leafWidth: true, leafHeight: true, face: true, steel: true, depth: true, throat: true, closer: true, id: true });
const HELPER = "building.hollowMetalFrame";
const FACE_NAMES: Readonly<Record<FaceId, string>> = {
  B1: "Return, pull side", F1: "Face, pull side", R1: "Rabbet, leaf side", S1: "Stop, leaf side", W: "Soffit",
  S2: "Stop, far side", R2: "Rabbet, far side", F2: "Face, push side", B2: "Return, push side",
};
const PREP_ON = { HJ: "hinge_jamb", SJ: "strike_jamb", HD: "head", LEAF: "leaf" } as const;
const length = (mm: number): Measure => ({ kind: "length", value: mm / 1000 });

const refuse = (why: string): never => { throw new ScriptRunError(`${HELPER}: ${why}`); };
const shown = (value: unknown): string => (typeof value === "number" ? String(value) : JSON.stringify(value) ?? typeof value);

/** Millimeters. Only `undefined` is left out: a null, a zero or a bare number is an input someone got wrong, never a default. */
function lengthMm(given: unknown, what: string): number | undefined {
  if (given === undefined) return undefined;
  if (typeof given !== "object" || given === null || !("kind" in given) || !("value" in given)) return refuse(`\`${what}\` is a length with its unit, such as units.mm(124), and it was given ${shown(given)}. Give a length, or leave it out.`);
  if (given.kind !== "length") return refuse(`\`${what}\` is a length such as units.mm(124); the value given is a ${String(given.kind).replace(/_/g, " ")}.`);
  refuseExtraUnit(given, `${HELPER}: \`${what}\``);
  if (typeof given.value !== "number" || !Number.isFinite(given.value)) return refuse(`\`${what}\` is a length with no number in it (${shown(given.value)}). Give one such as units.mm(124).`);
  // A measure is kept in meters. Rounding here gives back the size that was typed.
  return Math.round(measureIn({ kind: "length", value: given.value }, "mm") * 1e6) / 1e6;
}

function openingOf(spec: HollowMetalFrameSpec): HollowMetalOpening {
  const base = HOLLOW_METAL_DEFAULT;
  if (typeof spec.mark !== "string" || !spec.mark.trim()) refuse('give the frame a `mark`, such as "HM-1".');
  if (spec.id !== undefined && (typeof spec.id !== "string" || !spec.id.trim())) refuse(`\`id\` is text such as "frame-1", and it was given ${shown(spec.id)}. Give one, or leave it out.`);
  if (spec.closer !== undefined && typeof spec.closer !== "boolean") refuse(`\`closer\` is true or false, and it was given ${shown(spec.closer)}.`);
  const wall = lengthMm(spec.wall, "wall"), face = lengthMm(spec.face, "face"), steel = lengthMm(spec.steel, "steel"), depth = lengthMm(spec.depth, "depth"), throat = lengthMm(spec.throat, "throat");
  if (depth !== undefined && throat !== undefined) refuse("give the frame's `depth` or its `throat`, not both. Each sets the other.");
  const opening = hollowMetalForLeaf(base, lengthMm(spec.leafWidth, "leafWidth") ?? base.leaf.widthMm, lengthMm(spec.leafHeight, "leafHeight") ?? base.leaf.heightMm);
  return {
    ...opening,
    mark: spec.mark,
    // A hand or a kind of wall that isn't one is refused with the ones there are.
    hand: spec.hand === undefined ? base.hand : spec.hand,
    wall: { kind: spec.wallKind === undefined ? base.wall.kind : spec.wallKind, thicknessMm: wall ?? base.wall.thicknessMm },
    jamb: depth !== undefined ? { by: "depth", depthMm: depth } : throat !== undefined ? { by: "throat", throatMm: throat } : base.jamb,
    steel: steel === undefined ? base.steel : { ...base.steel, thicknessMm: steel, insideRadiusMm: steel },
    closer: spec.closer === false ? null : base.closer,
    profile: face === undefined ? base.profile : { ...base.profile, faceMm: face },
  };
}

export function hollowMetalFrameInputs(ctx: ScriptContext, id: string): HollowMetalFrameSpec | null {
  const definition = ctx.model.ofKind("part_type").find((type) => type.id === id)?.definition;
  if (!definition || hollowMetalTypeIs(definition) !== "opening") return null;
  const read = readHollowMetal(definition);
  if (!read.ok) return null;
  const { opening } = read.detail;
  const { jamb, leaf, wall } = opening;
  const spec: HollowMetalFrameSpec = {
    id, mark: opening.mark, hand: opening.hand, wallKind: wall.kind, wall: length(wall.thicknessMm),
    leafWidth: length(leaf.widthMm), leafHeight: length(leaf.heightMm), face: length(opening.profile.faceMm),
    steel: length(opening.steel.thicknessMm), closer: opening.closer !== null,
    ...(jamb.by === "depth" ? { depth: length(jamb.depthMm) } : jamb.by === "throat" ? { throat: length(jamb.throatMm) } : {}),
  };
  // A custom prep or bend the kit cannot express must not silently revert to the defaults.
  return canonicalJson(openingOf(spec)) === canonicalJson(opening) ? spec : null;
}

function prepInfo({ id, on, what, centreFromFloor, height, hole }: HollowMetalPrep): HollowMetalFramePrep {
  const across = hole === null ? undefined : hole.kind === "rect" ? hole.u : [hole.u - hole.r, hole.u + hole.r] as const;
  return { id, on: PREP_ON[on], what, fromFloor: length(centreFromFloor), height: length(height), ...(across ? { flat: [length(across[0]), length(across[1])] as const } : {}) };
}

function frameSizes(detail: HollowMetalDetail): HollowMetalFrameSizes {
  return {
    throat: length(detail.size.throat), depth: length(detail.size.depth), blankWidth: length(detail.profile.blankWidth),
    pieces: detail.pieces.map((piece) => ({ mark: piece.mark, name: piece.name, qty: piece.qty, length: length(piece.lengthMm), width: length(piece.widthMm) })),
    preps: [...detail.members.HJ.preps, ...detail.members.SJ.preps, ...detail.members.HD.preps, ...detail.leafPreps].map(prepInfo),
  };
}

export function hollowMetalFrame(ctx: ScriptContext, spec: HollowMetalFrameSpec): HollowMetalFrameInfo {
  if (typeof spec !== "object" || spec === null) refuse('give its inputs, such as { mark: "HM-1", wall: units.mm(124) }.');
  assertKnownOptions(spec, OPTIONS, HELPER);
  const result = hollowMetalDetail(openingOf(spec), onWorkingIfAny(ctx, unitSystemOf));
  if (!result.ok) throw new ScriptRunError(`${HELPER}: ${spec.mark} can't be made. ${result.problems.join(" ")}`);
  const { detail } = result;
  const { mark } = detail.opening;
  const id = spec.id ?? ctx.id("hollow-metal");
  const apart = `${id}-apart`;
  const typeIdOf = (tail: string) => `${id}-${tail.toLowerCase()}`;
  const flats = hollowMetalPieceTypes(detail).map((flat) => ({ ...flat, type: typeIdOf(flat.mark.slice(mark.length + 1)) }));
  const types: { readonly typeId: string; readonly definition: PartTypeDefinition }[] = [
    { typeId: id, definition: hollowMetalOpeningType(detail) },
    { typeId: apart, definition: hollowMetalApartType(detail) },
    ...flats.map(({ type, definition }) => ({ typeId: type, definition })),
  ];
  // Listing them refuses a script that doesn't read part types. Read as none, a frame already here would pass for a new one.
  const before = new Map<string, PartTypeDefinition>(ctx.model.ofKind("part_type").map((type) => [type.id, type.definition]));
  for (const { typeId, definition } of types) {
    const other = before.get(typeId);
    if (other && hollowMetalTypeIs(other) !== hollowMetalTypeIs(definition)) refuse(`the part type "${typeId}" is already ${other.typeName}, and this frame would write over it. Give the frame another \`id\`.`);
  }
  const saved = before.get(id), notes = [...detail.notes];
  // What this frame was made of until now, worked again from its own saved inputs.
  const had = saved && readHollowMetal(saved);
  const hadPieces = new Map(had?.ok ? had.detail.pieces.map((piece) => [typeIdOf(piece.mark.slice(had.detail.opening.mark.length + 1)), piece.qty] as const) : []);
  const added = !saved ? [] : flats.filter(({ type }) => !before.has(type));
  // One it is made without now would stay on the cut list. Its id alone doesn't make a type this frame's.
  const left = HOLLOW_METAL_OPTIONAL_PIECES.map(typeIdOf).flatMap((type) => {
    const definition = before.get(type);
    return definition && hollowMetalTypeIs(definition) === "piece" && !flats.some((flat) => flat.type === type) ? [{ type, name: definition.typeName }] : [];
  });
  // Saving the same frame again is no change.
  const changed = types.filter(({ typeId, definition }) => {
    const was = before.get(typeId);
    return !was || canonicalJson(was) !== canonicalJson(definition);
  });
  const save = () => {
    if (changed.length) ctx.edit({ type: "save_part_types", label: `Hollow metal frame ${mark}`, types: changed });
    for (const { type, name } of left) {
      if (!hadPieces.has(type)) {
        notes.push(`${name} is left from an earlier frame with this id. Delete it, or a cut list still counts it.`);
        continue;
      }
      const laid = ctx.model.ofKind("part").filter((part) => part.typeId === type);
      // Someone may have placed one by hand, so each is named.
      notes.push(`This frame no longer has a ${name}, so that piece was deleted${laid.length ? `, with every one placed (${laid.length}): ${laid.map((part) => part.mark || part.id).join(", ")}` : ""}.`);
      ctx.edit({ type: "delete_elements", ids: [...laid.map((part) => part.id), type], policy: "disconnect" });
    }
  };
  if (left.some(({ type }) => hadPieces.has(type))) withWorkingEdits(ctx, HELPER, save);
  else save();
  for (const { mark: piece } of added) notes.push(`${piece} is new on this frame. Lay it flat too, or a cut list misses it.`);
  for (const flat of flats) {
    const previous = hadPieces.get(flat.type);
    if (previous !== undefined && previous !== flat.qty && before.has(flat.type)) {
      notes.push(`${flat.mark} changed from ${previous} to ${flat.qty} per frame. Adjust the flats already placed so the cut list counts the right number.`);
    }
  }
  const { size } = detail, sizes = frameSizes(detail);
  return {
    ...sizes, opening: id, apart,
    pieces: sizes.pieces.map((piece) => {
      const flat = flats.find((one) => one.mark === piece.mark);
      if (!flat) throw new ScriptRunError(`${HELPER}: ${piece.mark} has no part type.`);
      return { ...piece, type: flat.type };
    }),
    profile: detail.profile.faces.map(({ id: face, visible }) => ({ name: FACE_NAMES[face], size: length(visible) })),
    holeWidth: length(size.holeWidth), holeHeight: length(size.holeHeight), wallCenter: length(size.wallY),
    notes,
  };
}
