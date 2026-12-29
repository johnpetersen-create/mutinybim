// SPDX-License-Identifier: Apache-2.0
import { checkRoomLayout, type LayoutPiece } from "@permitzip/bim-pack-architecture";
import type { ModelState } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { spaceIdOf } from "./kit-room-constraints";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** A piece to try in a room before you place it: a box turned about its middle. */
export interface RoomLayoutPieceSpec {
  /** What you call it. Two pieces can't share a label. */
  readonly label: string;
  readonly at: PlanPoint;
  readonly width: Measure;
  readonly depth: Measure;
  readonly height: Measure;
  /** Its bottom above the floor, for a wall cabinet. Default 0. */
  readonly baseOffset?: Measure;
  readonly rotationDeg?: number;
}

export interface RoomLayoutSpec {
  /** The room, by id or number. */
  readonly space: string;
  /** Pieces to try. Leave out to check the furniture and casework standing in the room, and what also names. */
  readonly pieces?: readonly RoomLayoutPieceSpec[];
  /** Placed parts to treat as pieces too, by id, such as a sofa placed from the part library. */
  readonly also?: readonly string[];
  /** Ids to read as not there: a piece you are about to move, or something a person looked at and says isn't in the way. */
  readonly setAside?: readonly string[];
  /** How deep a door's clear path reaches into the room. Default 48 in., a layout default and not a code value. */
  readonly approach?: Measure;
  /** How far a piece may overlap something and still only touch it. Default 1 mm, at most 50 mm. */
  readonly touch?: Measure;
}

/** Something a piece runs into. */
export interface RoomLayoutClash {
  readonly kind: "outside_room" | "body" | "piece" | "door_swing" | "door_path" | "part_clearance";
  /** The element, the other piece, or the door or part whose clear zone it stands in. Null outside the room. */
  readonly with: string | null;
  readonly label: string;
  /** Full floor area shared or outside the room. The touch limit decides whether to report it. */
  readonly overlap: Measure;
}

export interface RoomLayoutPieceResult {
  /** The element's id. A piece being tried has its label here. */
  readonly id: string;
  readonly label: string;
  /** False for a piece being tried. */
  readonly placed: boolean;
  /** clear: nothing found. clash: see clashes. unknown: nothing found, but something couldn't be read exactly. */
  readonly status: "clear" | "clash" | "unknown";
  readonly footprint: readonly PlanPoint[];
  readonly clashes: readonly RoomLayoutClash[];
  /** Bodies read only as a hull larger than they are, which this piece may or may not touch. */
  readonly unsure: readonly string[];
}

export interface RoomLayoutResult {
  readonly space: string;
  readonly number: string;
  readonly name: string;
  readonly approach: Measure;
  readonly pieces: readonly RoomLayoutPieceResult[];
  /** Elements on the level whose body couldn't be read. While any is listed, no piece is called clear. */
  readonly unread: readonly string[];
}

const HELPER = "building.checkLayout";
const OPTIONS = knownOptionKeys<RoomLayoutSpec>({ space: true, pieces: true, also: true, setAside: true, approach: true, touch: true });
const PIECE_OPTIONS = knownOptionKeys<RoomLayoutPieceSpec>({ label: true, at: true, width: true, depth: true, height: true, baseOffset: true, rotationDeg: true });

const len = (mm: number): Measure => measure("length", Math.round(mm * 10) / 10, "mm");
function mm(value: Measure | undefined, what: string): number {
  if (value?.kind !== "length") throw new ScriptRunError(`${HELPER}: ${what} must be a length with a unit, such as units.in(30).`);
  return measureIn(value, "mm");
}

function pieceOf(spec: RoomLayoutPieceSpec): LayoutPiece {
  assertKnownOptions(spec, PIECE_OPTIONS, "checkLayout.pieces");
  if (typeof spec.label !== "string" || spec.label.trim() === "") throw new ScriptRunError(`${HELPER}: give each piece a label.`);
  const say = (what: string): string => `the ${what} of ${spec.label}`;
  return {
    id: spec.label, label: spec.label, at: { x: mm(spec.at?.x, say("place")), y: mm(spec.at?.y, say("place")) },
    widthMm: mm(spec.width, say("width")), depthMm: mm(spec.depth, say("depth")), heightMm: mm(spec.height, say("height")),
    baseMm: spec.baseOffset === undefined ? 0 : mm(spec.baseOffset, say("base")), rotationDeg: spec.rotationDeg ?? 0,
  };
}

export function checkLayout(ctx: ScriptContext, spec: RoomLayoutSpec): RoomLayoutResult {
  assertKnownOptions(spec, OPTIONS, "checkLayout");
  const pieces = spec.pieces?.map(pieceOf);
  const approachMm = spec.approach === undefined ? undefined : mm(spec.approach, "approach"), touchMm = spec.touch === undefined ? undefined : mm(spec.touch, "touch");
  return onCompleteWorking(ctx, HELPER, (model: ModelState) => {
    const check = checkRoomLayout(model, {
      spaceId: spaceIdOf(model, spec.space, HELPER), ...(pieces ? { pieces } : {}), ...(spec.also ? { also: spec.also } : {}), ...(spec.setAside ? { setAside: spec.setAside } : {}),
      ...(approachMm === undefined ? {} : { approachMm }), ...(touchMm === undefined ? {} : { touchMm }),
    });
    if ("refused" in check) throw new ScriptRunError(`${HELPER}: ${check.refused}`);
    return {
      space: check.spaceId, number: check.number, name: check.name, approach: len(check.approachMm), unread: check.unread,
      pieces: check.pieces.map((p) => ({
        id: p.id, label: p.label, placed: p.placed, status: p.status, footprint: p.footprint.map((q) => ({ x: len(q.x), y: len(q.y) })), unsure: p.unsure,
        clashes: p.clashes.map((c) => ({ kind: c.kind, with: c.with, label: c.label, overlap: measure("area", c.overlapMm2 / 1e6, "m2") })),
      })),
    };
  }, `${HELPER} reads everything standing on the room's level. Set reads: { all: true } and run the script again.`);
}
