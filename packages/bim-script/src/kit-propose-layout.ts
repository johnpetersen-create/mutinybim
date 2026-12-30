// SPDX-License-Identifier: Apache-2.0
import { proposeRoomLayout, type LayoutItem } from "@permitzip/bim-pack-architecture";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { spaceIdOf } from "./kit-room-constraints";
import type { RoomLayoutClash } from "./kit-room-layout";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** Pieces of one size to find places for. */
export interface LayoutItemSpec {
  /** Names the pieces: "desk" gives desk-1, desk-2. */
  readonly key: string;
  readonly label?: string;
  readonly count: number;
  readonly width: Measure;
  readonly depth: Measure;
  readonly height: Measure;
  /** Its bottom above the floor. Default 0. */
  readonly baseOffset?: Measure;
  /** `wall`: its back on a wall, facing the room. `open`: anywhere on the floor, nearest the middle first. */
  readonly place: "wall" | "open";
  /** Floor to keep free of bodies in front of it, and on each side. Default 0. */
  readonly clearFront?: Measure;
  readonly clearSides?: Measure;
  /** Default furniture. */
  readonly category?: "furniture" | "casework";
}

export interface LayoutProposalSpec {
  /** The room, by id or number. */
  readonly space: string;
  /** Names this layout. Ids start with it, so a second run finds the pieces placed before. */
  readonly name: string;
  readonly items: readonly LayoutItemSpec[];
  /** Between the places tried. Default 150 mm. A smaller step finds tighter arrangements and takes longer. */
  readonly step?: Measure;
  /** Placed parts to treat as pieces too, by id. */
  readonly also?: readonly string[];
  /** Ids to read as not there. */
  readonly setAside?: readonly string[];
  /** How deep a door's clear path reaches into the room. Default 48 in., a layout default and not a code value. */
  readonly approach?: Measure;
  /** How far a piece may overlap something and still only touch it. Default 1 mm, at most 50 mm. */
  readonly touch?: Measure;
}

/** What to give building.furniture for one piece. */
export interface LayoutPlacement {
  readonly id: string;
  readonly level: string;
  readonly at: PlanPoint;
  readonly width: Measure;
  readonly depth: Measure;
  readonly height: Measure;
  readonly baseOffset: Measure;
  readonly rotationDeg: number;
  readonly category: "furniture" | "casework";
  readonly label: string;
}

export interface LayoutProposalPiece {
  readonly item: string;
  /** kept: in the model already, and left where it stands. */
  readonly state: "new" | "kept";
  readonly place: LayoutPlacement;
  /** The floor it needs, its own included. */
  readonly clearZone: readonly PlanPoint[];
}

export interface LayoutProposalItem {
  readonly item: string;
  readonly wanted: number;
  readonly kept: number;
  /** Places tried, and how many hold one piece by itself. */
  readonly tried: number;
  readonly fits: number;
  /** What stopped the other places, most often first. A place stopped by two things counts under each. */
  readonly against: readonly { readonly what: RoomLayoutClash["kind"] | "unread"; readonly places: number }[];
}

export interface LayoutProposalResult {
  readonly space: string;
  readonly number: string;
  readonly name: string;
  /** none_found: no arrangement among the places tried. stopped: the search reached its limit first. kept_piece_problem: see problems. */
  readonly status: "found" | "none_found" | "stopped" | "kept_piece_problem";
  readonly step: Measure;
  readonly pieces: readonly LayoutProposalPiece[];
  readonly items: readonly LayoutProposalItem[];
  /** Pieces placed before that no longer match their item or no longer fit. */
  readonly problems: readonly { readonly id: string; readonly why: string }[];
}

const HELPER = "building.proposeLayout";
const OPTIONS = knownOptionKeys<LayoutProposalSpec>({ space: true, name: true, items: true, step: true, also: true, setAside: true, approach: true, touch: true });
const ITEM_OPTIONS = knownOptionKeys<LayoutItemSpec>({ key: true, label: true, count: true, width: true, depth: true, height: true, baseOffset: true, place: true, clearFront: true, clearSides: true, category: true });

const len = (mm: number): Measure => measure("length", Math.round(mm * 10) / 10, "mm");
function mm(value: Measure | undefined, what: string): number {
  if (value?.kind !== "length") throw new ScriptRunError(`${HELPER}: ${what} must be a length with a unit, such as units.in(30).`);
  return measureIn(value, "mm");
}
const orZero = (value: Measure | undefined, what: string): number => (value === undefined ? 0 : mm(value, what));

function itemOf(spec: LayoutItemSpec): LayoutItem {
  assertKnownOptions(spec, ITEM_OPTIONS, "proposeLayout.items");
  const label = spec.label ?? spec.key, say = (what: string): string => `the ${what} of ${label}`;
  return {
    key: spec.key, label, count: spec.count, place: spec.place,
    widthMm: mm(spec.width, say("width")), depthMm: mm(spec.depth, say("depth")), heightMm: mm(spec.height, say("height")), baseMm: orZero(spec.baseOffset, say("base")),
    clearFrontMm: orZero(spec.clearFront, say("clear front")), clearSideMm: orZero(spec.clearSides, say("clear sides")),
  };
}

export function proposeLayout(ctx: ScriptContext, spec: LayoutProposalSpec): LayoutProposalResult {
  assertKnownOptions(spec, OPTIONS, "proposeLayout");
  if (!Array.isArray(spec.items)) throw new ScriptRunError(`${HELPER}: items is a list of what to place.`);
  const items = spec.items.map(itemOf);
  const stepMm = spec.step === undefined ? 150 : mm(spec.step, "step");
  const approachMm = spec.approach === undefined ? undefined : mm(spec.approach, "approach"), touchMm = spec.touch === undefined ? undefined : mm(spec.touch, "touch");
  return onCompleteWorking(ctx, HELPER, (model) => {
    const spaceId = spaceIdOf(model, spec.space, HELPER);
    const got = proposeRoomLayout(model, {
      spaceId, name: spec.name, items, stepMm, ...(spec.also ? { also: spec.also } : {}), ...(spec.setAside ? { setAside: spec.setAside } : {}),
      ...(approachMm === undefined ? {} : { approachMm }), ...(touchMm === undefined ? {} : { touchMm }),
    });
    if ("refused" in got) throw new ScriptRunError(`${HELPER}: ${got.refused}`);
    const space = model.elements[spaceId], level = space?.kind === "space" ? space.levelId ?? "" : "";
    return {
      space: got.spaceId, number: got.number, name: got.name, status: got.status, step: len(got.stepMm), items: got.items, problems: got.problems,
      pieces: got.pieces.flatMap((p): LayoutProposalPiece[] => {
        const item = items.find((i) => i.key === p.item);
        if (!item) return [];
        return [{
          item: p.item, state: p.state, clearZone: p.clearZone.map((q) => ({ x: len(q.x), y: len(q.y) })),
          place: {
            id: p.id, level, at: { x: len(p.at.x), y: len(p.at.y) }, width: len(item.widthMm), depth: len(item.depthMm), height: len(item.heightMm), baseOffset: len(item.baseMm),
            rotationDeg: Math.round(p.rotationDeg * 1e6) / 1e6, category: spec.items.find((i) => i.key === p.item)?.category ?? "furniture", label: item.label,
          },
        }];
      }),
    };
  }, `${HELPER} reads everything standing on the room's level. Set reads: { all: true } and run the script again.`);
}
