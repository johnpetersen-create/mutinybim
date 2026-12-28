// SPDX-License-Identifier: Apache-2.0
import {
  houseFramingCommands, proposeHouseFraming as propose, sawnStock, type HouseFloorStock, type HouseFramingItem, type HouseFramingSpec, type HouseRoofStock, type HouseWallStock,
} from "@permitzip/bim-pack-structural";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.proposeHouseFraming / applyHouseFraming: wood framing for a whole
 * house, proposed first and stored only when applied.
 *
 * The engineer states the stock and the longest spans to accept; the proposal
 * finds what the model's floors, roofs and walls can bear on, tries the
 * arrangements with the same readers that draw and check the framing, and gives
 * its reasons. Framing that is there already is kept as it is, so the proposal
 * can be run again after the model or the framing is changed.
 */

export interface HouseFloorSpec {
  /** "2x10". */
  readonly joistSize: string;
  readonly spacing: Measure;
  /** The longest joist span to accept: your own number, never read from a table here. */
  readonly maxSpan: Measure;
  readonly rimSize?: string;
  readonly headerPlies?: number;
  readonly trimmerPlies?: number;
  /** Used where walls and beams leave a joist too long. */
  readonly girder?: { readonly size: string; readonly postSize: string; readonly maxPostSpacing: Measure; /** How far the posts' feet are below the top of the joists. */ readonly postBaseBelowJoists: Measure };
}
export interface HouseRoofSpec {
  readonly rafterSize: string;
  readonly spacing: Measure;
  readonly ridge: { readonly kind: "board" | "beam"; readonly size: string; readonly postSize?: string; readonly maxPostSpacing?: Measure; /** The world height of the posts' feet; the roof's own level when left out. */ readonly postBase?: Measure };
  readonly hipSize?: string;
  /** The valley rafter where roofs cross: "2-2x10". */
  readonly valleySize?: string;
  /** The plate laid flat along the valleys where one roof is built over the other: "2x8". */
  readonly valleyPlateSize?: string;
  readonly headerPlies?: number;
  readonly trimmerPlies?: number;
  readonly rafterTies?: { readonly size: string; readonly abovePlate: Measure; readonly every?: number };
  readonly collarTies?: { readonly size: string; readonly belowRidge: Measure; readonly every?: number };
}
export interface HouseWallSpec {
  readonly studSize: string;
  readonly studSpacing: Measure;
  readonly topPlates?: 1 | 2;
  readonly headerSize?: string;
  readonly jacksPerSide?: number;
  readonly kingsPerSide?: number;
  /** Walls you say are bearing, whatever is found on them. */
  readonly bearing?: readonly string[];
  /** How you classify the walls nothing is found to stand on. Left out, they stay "manual" until you say. */
  readonly others?: "bearing" | "non_bearing";
}
export interface ProposeHouseFramingSpec {
  /** Leave one out to propose nothing for it. */
  readonly floors?: HouseFloorSpec;
  readonly roofs?: HouseRoofSpec;
  readonly walls?: HouseWallSpec;
  readonly only?: readonly string[];
  readonly except?: readonly string[];
  readonly levels?: readonly string[];
}
export interface ApplyHouseFramingOptions {
  /** Keys of "manual" items to store as well, to finish by hand. */
  readonly include?: readonly string[];
  /** Keys of items to leave out. */
  readonly skip?: readonly string[];
}

const fail = (call: string, why: string): never => { throw new ScriptRunError(`${call}: ${why}`); };
const SPEC = knownOptionKeys<ProposeHouseFramingSpec>({ floors: true, roofs: true, walls: true, only: true, except: true, levels: true });
const FLOORS = knownOptionKeys<HouseFloorSpec>({ joistSize: true, spacing: true, maxSpan: true, rimSize: true, headerPlies: true, trimmerPlies: true, girder: true });
const GIRDER = knownOptionKeys<NonNullable<HouseFloorSpec["girder"]>>({ size: true, postSize: true, maxPostSpacing: true, postBaseBelowJoists: true });
const ROOFS = knownOptionKeys<HouseRoofSpec>({ rafterSize: true, spacing: true, ridge: true, hipSize: true, valleySize: true, valleyPlateSize: true, headerPlies: true, trimmerPlies: true, rafterTies: true, collarTies: true });
const RIDGE = knownOptionKeys<HouseRoofSpec["ridge"]>({ kind: true, size: true, postSize: true, maxPostSpacing: true, postBase: true });
const WALLS = knownOptionKeys<HouseWallSpec>({ studSize: true, studSpacing: true, topPlates: true, headerSize: true, jacksPerSide: true, kingsPerSide: true, bearing: true, others: true });
const APPLY = knownOptionKeys<ApplyHouseFramingOptions>({ include: true, skip: true });

function specOf(call: string, spec: ProposeHouseFramingSpec): HouseFramingSpec {
  assertKnownOptions(spec, SPEC, call);
  if (!spec.floors && !spec.roofs && !spec.walls) fail(call, "state the stock for floors, roofs or walls. Nothing is assumed.");
  const len = (what: string, m: Measure | undefined, positive = true): number => {
    if (!m || m.kind !== "length") return fail(call, `${what} is a length such as units.in(16).`);
    const v = measureIn(m, "mm");
    if (!Number.isFinite(v) || (positive && !(v > 0))) return fail(call, `${what} must be more than 0.`);
    return v;
  };
  const size = (what: string, label: string | undefined): string => {
    const text = label?.replace(/\s/g, "").toLowerCase() ?? "";
    if (!sawnStock(text)) return fail(call, `${what} "${label ?? ""}" is not a sawn or built-up size this framing reads (2x10, 3-2x12).`);
    return text;
  };
  const opt = <T, K extends string>(key: K, v: T | undefined): { readonly [P in K]?: T } => (v === undefined ? {} : { [key]: v }) as { readonly [P in K]?: T };
  let floors: HouseFloorStock | undefined;
  if (spec.floors) {
    const f = spec.floors;
    assertKnownOptions(f, FLOORS, `${call} floors`);
    if (f.girder) assertKnownOptions(f.girder, GIRDER, `${call} floors.girder`);
    floors = {
      joistSize: size("floors.joistSize", f.joistSize), spacingMm: len("floors.spacing", f.spacing), maxSpanMm: len("floors.maxSpan", f.maxSpan),
      ...opt("rimSize", f.rimSize && size("floors.rimSize", f.rimSize)), ...opt("headerPlies", f.headerPlies), ...opt("trimmerPlies", f.trimmerPlies),
      ...opt("girder", f.girder && { size: size("floors.girder.size", f.girder.size), postSize: size("floors.girder.postSize", f.girder.postSize), maxPostSpacingMm: len("floors.girder.maxPostSpacing", f.girder.maxPostSpacing), postBaseMm: len("floors.girder.postBaseBelowJoists", f.girder.postBaseBelowJoists) }),
    };
  }
  let roofs: HouseRoofStock | undefined;
  if (spec.roofs) {
    const r = spec.roofs;
    assertKnownOptions(r, ROOFS, `${call} roofs`);
    if (!r.ridge) fail(call, 'roofs.ridge is { kind: "board" or "beam", size }.');
    assertKnownOptions(r.ridge, RIDGE, `${call} roofs.ridge`);
    if (r.ridge.kind !== "board" && r.ridge.kind !== "beam") fail(call, 'roofs.ridge.kind is "board" or "beam".');
    if (r.ridge.kind === "beam" && (!r.ridge.postSize || !r.ridge.maxPostSpacing)) fail(call, "a ridge beam stands on posts: state roofs.ridge.postSize and roofs.ridge.maxPostSpacing.");
    if (r.ridge.kind === "beam" && r.rafterTies) fail(call, "rafterTies hold the thrust of a ridge board; with a ridge beam leave them out.");
    roofs = {
      rafterSize: size("roofs.rafterSize", r.rafterSize), spacingMm: len("roofs.spacing", r.spacing), ridge: r.ridge.kind, ridgeSize: size("roofs.ridge.size", r.ridge.size),
      ...opt("ridgePosts", r.ridge.kind === "beam" ? { size: size("roofs.ridge.postSize", r.ridge.postSize), maxSpacingMm: len("roofs.ridge.maxPostSpacing", r.ridge.maxPostSpacing), ...opt("baseZMm", r.ridge.postBase && len("roofs.ridge.postBase", r.ridge.postBase, false)) } : undefined),
      ...opt("hipSize", r.hipSize && size("roofs.hipSize", r.hipSize)), ...opt("valleySize", r.valleySize && size("roofs.valleySize", r.valleySize)), ...opt("valleyPlateSize", r.valleyPlateSize && size("roofs.valleyPlateSize", r.valleyPlateSize)),
      ...opt("headerPlies", r.headerPlies), ...opt("trimmerPlies", r.trimmerPlies),
      ...opt("rafterTies", r.rafterTies && { size: size("roofs.rafterTies.size", r.rafterTies.size), abovePlateMm: len("roofs.rafterTies.abovePlate", r.rafterTies.abovePlate, false), every: r.rafterTies.every ?? 1 }),
      ...opt("collarTies", r.collarTies && { size: size("roofs.collarTies.size", r.collarTies.size), belowRidgeMm: len("roofs.collarTies.belowRidge", r.collarTies.belowRidge, false), every: r.collarTies.every ?? 1 }),
    };
  }
  let walls: HouseWallStock | undefined;
  if (spec.walls) {
    const w = spec.walls;
    assertKnownOptions(w, WALLS, `${call} walls`);
    if (w.others !== undefined && w.others !== "bearing" && w.others !== "non_bearing") fail(call, 'walls.others is "bearing" or "non_bearing".');
    walls = { studSize: size("walls.studSize", w.studSize), spacingMm: len("walls.studSpacing", w.studSpacing), ...opt("topPlates", w.topPlates), ...opt("headerSize", w.headerSize && size("walls.headerSize", w.headerSize)), ...opt("jacksPerSide", w.jacksPerSide), ...opt("kingsPerSide", w.kingsPerSide), ...opt("bearing", w.bearing), ...opt("others", w.others) };
  }
  return { ...opt("floors", floors), ...opt("roofs", roofs), ...opt("walls", walls), ...opt("only", spec.only), ...opt("except", spec.except), ...opt("levels", spec.levels) };
}

export const houseFraming = {
  /**
   * What wood framing the model's floors, roofs and walls could have, from the stock you state. Changes nothing. Each
   * item is "frame" (complete, ready to apply), "keep" (framed already), "manual" (the closest attempt and what it
   * lacks) or "leave", with its reasons and the walls and beams it bears on.
   */
  proposeHouseFraming(ctx: ScriptContext, spec: ProposeHouseFramingSpec): readonly HouseFramingItem[] {
    return propose(elementsOf(ctx), specOf("structural.proposeHouseFraming", spec), unitsOf(ctx));
  },

  /**
   * Store the proposal's "frame" items as ordinary framing sets, which frameFloor, frameRoof and frameWall then change.
   * Anything framed already is left as it is. Gives the new sets' ids by item key.
   */
  applyHouseFraming(ctx: ScriptContext, items: readonly HouseFramingItem[], options: ApplyHouseFramingOptions = {}): Readonly<Record<string, string>> {
    const call = "structural.applyHouseFraming";
    assertKnownOptions(options, APPLY, call);
    const keys = new Set(items.map((i) => i.key));
    for (const k of [...(options.include ?? []), ...(options.skip ?? [])]) if (!keys.has(k)) fail(call, `there is no item ${k} in the proposal.`);
    const skip = new Set(options.skip ?? []);
    const made: Record<string, string> = {};
    const commands = houseFramingCommands(elementsOf(ctx), items.filter((i) => !skip.has(i.key)), (key) => (made[key] = ctx.id(`${key.split(":")[0] ?? "house"}-framing`)), options.include);
    for (const c of commands) ctx.edit(c as Parameters<ScriptContext["edit"]>[0]);
    return made;
  },
};
