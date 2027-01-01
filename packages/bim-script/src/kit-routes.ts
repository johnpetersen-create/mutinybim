import { tracePath, type PathTrace } from "./kit-trace-path";
import { setSystemProduct } from "./kit-bill-of-materials";
import { branchOptions, type BranchOptions, type BranchOptionsSpec } from "./kit-branch-options";
export type { BranchOption, BranchOptions, BranchOptionsSpec } from "./kit-branch-options";
import { readLineCode, setLineCode, type LineCodeReadout, type LineCodeSpec } from "./kit-line-code";
export type { LineCodeReadout, LineCodeSpec } from "./kit-line-code";
export type { PathTrace, PathPiece } from "./kit-trace-path";
export type {
  AnchorFlag,
  RunSpacingFinding,
  RunSpacingFindingKind,
  RunSupportGap,
  RunSupportSpacing,
  RunSupportStation,
  UnhostedAnchor,
} from "@permitzip/bim-kernel";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import {
  asElementId,
  spiralSeamProblem,
  spiralSeamValues,
  catalogKey,
  collectBranchElements,
  collectRiserElements,
  collectRunElements,
  fittingFamilies,
  isDoubleBranch,
  isPlaced,
  isPlumbLeg,
  legalRunAngles,
  lengthText,
  linkAdapterId,
  linkDesign,
  planOrthogonalLRoute,
  sub3,
  supportAnchorPoints,
  unitSystemOf,
  reviewRouteBasis,
  reviewRouteSelection,
  previewRunDelete,
  runEndIsOpen,
  runPrefixMatches,
  reviewPipeBody,
  measureRunEnds,
  pipeSlopeDownstream,
  routeFittingSlotsFor,
  segmentWidthAxis,
  collectHeightChange,
  planBranchReconnect,
  type BranchReconnectPlan,
  collectRunLevelChange,
  collectBranch,
  anchorPointsFieldPath,
  ANCHOR_POINTS_HINTS_KEY,
  type AnchorPoint as KernelAnchorPoint,
  type AnchorPointSet as KernelAnchorPointSet,
  type BranchCollection,
  type Command,
  type HeightChangeSet,
  type ConduitType,
  type ElementId,
  type FittingFamily,
  type FittingSlot,
  type LegalRunAngles,
  type PipeMaterial,
  type RunAngleConstraintsInput,
  type RiserCollection,
  type RunCollection,
  type RunDeletePreview,
  type RunDomain,
  type RunSize,
  type RouteBasisInput,
  type RouteBasisReview,
  type RouteReviewInput,
  type SystemLinePattern,
  type SystemLineWeight,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { placeHanger as placeHangerImpl, setRodLength as setRodLengthImpl, type PlacedHanger, type PlaceHangerSpec, type SetRodLengthSpec } from "./kit-run-parts";
export type { PlacedHanger, PlaceHangerSpec, RunStation, SetRodLengthSpec } from "./kit-run-parts";
import { runReachability, type ReachableFromOptions, type RunReachability } from "./kit-reachability";
import { reviewRouteProposals, useRouteProposal, type RouteProposalResult, type RouteProposalReview, type RouteReviewSpec } from "./kit-route-proposals";
import { suggestConduitRoutes, type ConduitRouteSuggestions, type ConduitRouteSuggestionSpec } from "./kit-conduit-routes";
import { compareRoutePreview, type RouteCompareSpec, type RouteComparison } from "./kit-route-compare";
import { onCompleteWorking, onUneditedInput, onWorking, onWorkingIfAny, sliceOf, withWorkingEdits } from "./working";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { slopeCommand, slopeOrder } from "./slope-steps";
import { partTypeRef } from "./part-type-ref";
import { resolveSheetElement } from "./sheet-reference";
import { clearSpools, makeSpools, proposeSpools, setSpoolTakeouts, split, spoolNumbers, spoolTakeoff } from "./kit-spools";

/**
 * `routes`: the kit's route helpers. Each one builds the kernel's own
 * `route_run` command and sends it through `ctx.edit`, so the kernel routes
 * it (fittings, branches, rises and drops) and every refusal is the kernel's
 * sentence ("Step 2 (route_run) was refused: Leg 1 would be 120 mm; …").
 * Positions and sizes are measures from the shared unit library. System
 * kinds, sizes and connector ids are the script's: nothing here names a trade.
 */

type RouteRun = Extract<Command, { type: "route_run" }>;
type Endpoint = NonNullable<RouteRun["from"]>;

export interface SpiralSeamSpec {
  readonly pitch: Measure;
  readonly width: Measure;
  readonly rise: Measure;
  readonly seatClearance: Measure;
  readonly phase?: Measure;
}
const SPIRAL_KEYS = knownOptionKeys<SpiralSeamSpec>({ pitch: true, width: true, rise: true, seatClearance: true, phase: true });

export interface RoutePoint {
  readonly x: Measure;
  readonly y: Measure;
  /** Change the run's centreline height here (a rise or drop), above the route's level. */
  readonly height?: Measure;
  /**
   * How the height change at this point is made, overriding the route's `riseStyle`:
   * `"vertical"` (two 90° elbows) or a slope at `"45"`, `"60"`, or `"22.5"` (two elbows of that angle).
   * Absent: uses the route's `riseStyle`.
   */
  readonly riseStyle?: NonNullable<RouteRun["points"][number]["riseStyle"]>;
  /**
   * The elbow at this point's turn (both, at a rise or drop here), over the route's `fittings` and the
   * system's choice: `{ family: "duct.elbow.mitred" }` for the short turn into a drop, while the
   * route's other turns keep the drawn elbow. A family's id alone is shorthand for `{ family }`.
   * `routes.fittingTypes({ domain })` lists the ids.
   */
  readonly fitting?: NonNullable<RouteRun["points"][number]["fitting"]> | string;
}

export interface RouteSpec {
  /** The level the route is drawn on (its id). */
  readonly level: string;
  readonly domain: RouteRun["domain"];
  readonly size: RunSize;
  /** The run's system; created with this kind and name when absent. New pipe systems may opt into planHeadings: "any"; fitting turns stay unchanged. */
  readonly system: RouteRun["system"];
  /** Explicit outside wrap or inside liner. Pass null to model bare duct/pipe with no system-default insulation. */
  readonly insulation?: RouteRun["insulation"] | null;
  /** Centreline height above the level. Absent: the height of what the route starts or ends on. */
  readonly height?: Measure;
  /** For a side `run_branch` on a level trunk, the point at that end must be on the trunk in plan. */
  readonly points: readonly RoutePoint[];
  readonly from?: Endpoint;
  readonly to?: Endpoint;
  /** With "vertices", give every point its exact height and match height to the first point. Use open ends and an any-angle family. */
  readonly riseStyle?: RouteRun["riseStyle"];
  /**
   * At a vertical pipe or round duct end, omit height or match its height for a turn right on the end.
   * Starting on a straight piece's open end (`from: routes.atRunEnd(…)`), a first leg that turns gets its
   * elbow right on that end, with no straight piece first. The kernel refuses a turn it can't make there
   * and says why (for example a piece too short for the elbow, a size change, or a rectangular duct turning
   * up or down). No effect on any other start. Absent: the first leg has to leave the end straight out,
   * and a turning one is refused.
   */
  readonly turnAtStart?: boolean;
  readonly capEnd?: boolean;
  readonly zone?: string;
  /**
   * A family per slot over the system's defaults: `{ elbow_round: { family: "duct.elbow.round_smooth", params: { r_over_w: 1 } } }`.
   * For a continuous PEX water bend, use `{ pipe_elbow_90: { family: "pipe.water.pex_bend_90", params: { r_over_d: 8 } } }`
   * or the corresponding 45° slot and family. The ratio uses the tubing's outside diameter. Verify it for the product.
   * A family's id alone is shorthand for `{ family }` (its parameters at their defaults): `{ elbow_round: "duct.elbow.round_smooth" }`.
   * `{ transition: { family: "duct.transition.eccentric", params: { flat: "top" } } }` where a duct continues at a new size keeps
   * that side flat (read looking from the duct already there into the new one) and puts the new run on the shifted centreline.
   */
  readonly fittings?: RouteFittingsSpec;
  /**
   * Gravity drains and vents: the fall of level legs (`{ rise: units.in(0.25), per: units.ft(1) }` is 1/4 in per foot).
   * Absent: a drain takes the usual slope for the size (1/4 in. per ft up to 3 in., 1/8 above, or the adopted minimum when steeper; sanitary and indirect waste of 8 in. and larger may be given 1/16 under the IPC); a vent stays level, and so does
   * a site drain (`civil.storm`, `civil.sanitary`) or another add-on's own gravity pipe.
   * Given one, they fall as a drain does: into the trunk for a branch, else as `flow` says (a vent: IPC 905.2).
   * Refused on water, gas, duct and conduit, which run as drawn, and on a pumped run.
   */
  readonly slope?: Slope;
  /**
   * Gravity pipe: which way it falls. Absent: into the trunk for a branch (`against_points`), else from the first point to the last (`with_points`). A vent or a site drain needs `slope` with it.
   *
   * Which end `height` sets on a sloped run:
   * - `routes.along` with free ends: `height` always fixes the first point — with `flow: "with_points"` (default) it falls toward the last point (`endHeight = height - slope × run`); with `flow: "against_points"` it rises toward the last point (`endHeight = height + slope × run`). When one end is fixed (`from`/`to`), that end keeps its height.
   * - `routes.branch` off a level trunk: the trunk end stays at `height` (rising toward the far end for `against_points`, falling for `with_points`).
   * - `routes.branch` off a vertical stack/riser (with no `to`): with `flow: "against_points"` (default, draining into the stack), the far (upstream) point stays at `height` and the stack tee slides down (`startHeight = height - slope × run`, `endHeight = height`); with `flow: "with_points"`, the stack tee stays at `height` and the far end falls (`endHeight = height - slope × run`).
   * Read `handle.startHeight` and `handle.endHeight` on the returned `RouteHandle` for the exact saved heights.
   */
  readonly flow?: RouteRun["flow"];
  /**
   * Pressurized / lifted run on a gravity system (e.g. pump discharge rising to an overhead main):
   * skips gravity slope pitching and stamps `flow.pumped: true` on generated segments.
   * Absent: auto-detected when starting from a pumped discharge or continuing a pumped run.
   */
  readonly pumped?: boolean;
  /** New element ids start with this; absent: a fresh id from the run's seed (`ctx.id("run")`). */
  readonly id?: string;
}

/** A fall as a rise over a run, both lengths. */
export interface Slope {
  readonly rise: Measure;
  readonly per: Measure;
}

/** A slope in inches per foot, the kernel's stored form. */
export function slopeInPerFt(slope: Slope): number {
  const per = mm(slope.per, "Slope run");
  if (per <= 0) throw new Error("A slope's run (per) must be longer than zero.");
  return Math.round((mm(slope.rise, "Slope rise") / 25.4 / (per / 304.8)) * 1e6) / 1e6;
}

/** What a helper routed: its id prefix and the kernel's ids for its pieces. */
/** One fitting hosted on a straight piece (`routes.hostedOn`). */
export interface HostedFittingInfo {
  readonly id: string;
  readonly family: string | null;
  readonly label: string;
  /** Distance along the piece from its start, mm. */
  readonly stationMm: number;
  /** Two branches from opposite sides at one point (`branch` and `branch_2`). */
  readonly double: boolean;
  readonly openings: readonly { readonly port: string; readonly joinedTo: { readonly elementId: string; readonly port: string } | null }[];
}

/** A straight piece's cross-section as the model draws it (`routes.section`). */
export interface RunSectionRead {
  readonly segmentId: string;
  readonly size: RunSize;
  /** The piece stands plumb (a riser or a drop), so its width has no level of its own. */
  readonly plumb: boolean;
  /** Unit direction its width lies along, on the model's axes. A round section has one too; it means nothing there. */
  readonly widthAxis: { readonly x: number; readonly y: number; readonly z: number };
  /** Unit direction its height (depth) lies along, square to the width and to the piece. */
  readonly heightAxis: { readonly x: number; readonly y: number; readonly z: number };
}

/** One chosen end of a straight run piece (`routes.measureEnds`). */
export interface RunEndPick {
  readonly segment: string;
  readonly end: "start" | "end";
}

/** Why `routes.measureEnds` gives no number. */
export type RunEndNotMeasuredReason = "missing_run" | "not_run" | "missing_level" | "missing_position" | "same_anchor" | "script_has_edits";

/**
 * `routes.measureEnds`: the straight 3D distance between two run ends, its length in plan and the height between
 * them, each end at its own level's height. `angle` is between the directions from each end into its own run, for
 * two straight runs only; `noAngle` says why it is absent. Centreline numbers, not clearance or length along a run.
 */
export type RunEndMeasure =
  | {
    readonly status: "measured";
    readonly distance: Measure;
    readonly planLength: Measure;
    readonly heightDifference: Measure;
    readonly angle?: Measure;
    readonly noAngle?: "flexible_run" | "zero_length";
  }
  | { readonly status: "not_measured"; readonly reason: RunEndNotMeasuredReason; readonly message: string };

const RUN_END_NOT_MEASURED: Record<RunEndNotMeasuredReason, string> = {
  missing_run: "A chosen run isn't in the model.",
  not_run: "A chosen element isn't a straight run piece.",
  missing_level: "A chosen run's level is missing or has no elevation, so its end has no height.",
  missing_position: "A chosen run end has no usable position.",
  same_anchor: "Both picks are the same end of the same run. Choose two different ends.",
  script_has_edits: "This script has already staged edits. Measure before editing, or apply and run again: the number is for the saved model.",
};
const RUN_END_MEASURE_OPTIONS = knownOptionKeys<{ readonly from: RunEndPick; readonly to: RunEndPick }>({ from: true, to: true });
const RUN_END_PICK_OPTIONS = knownOptionKeys<RunEndPick>({ segment: true, end: true });

/** A partial read must name both runs, so a run left out never reads as missing. Each run brings its own level. */
function requireRunEndReads(ctx: ScriptContext, picks: readonly RunEndPick[]): void {
  const slice = sliceOf(ctx);
  if (!slice || slice.complete) return;
  const { reads } = slice;
  for (const { segment } of picks) {
    const named = reads.all || reads.kinds?.includes("run_segment") || (Array.isArray(reads.ids) && reads.ids.includes(segment));
    if (!named) throw new ScriptReadError(`routes.measureEnds reads ${segment}, which this script's reads don't name. Add "${segment}" to reads.ids, or "run_segment" to reads.kinds.`);
    if (slice.areaOnly && !Object.hasOwn(slice.elements, segment)) throw new ScriptReadError(`routes.measureEnds: ${segment} is outside the level or zone this run loaded. Run again without it.`);
  }
}

export interface RouteHandle {
  readonly prefix: string;
  /** The kernel names segments `<prefix>-s1`, `-s2`, …: the first one is the start of the run. */
  segment(n: number): string;
  /** The command as sent. */
  readonly command: RouteRun;
  /** Resolved centreline height at the start of the first routed piece, above the route's level, as saved (after slope pitching and inherited height). */
  readonly startHeight?: Measure;
  /** Resolved centreline height at the end of the last routed piece, above the route's level, as saved (after slope pitching and inherited height). */
  readonly endHeight?: Measure;
}

function mm(m: Measure, what: string): number {
  if (m.kind !== "length") throw new Error(`${what} is a length; the value given is a ${m.kind}.`);
  refuseExtraUnit(m, what);
  return Math.round(measureIn(m, "mm") * 1000) / 1000;
}

/** A route's `fittings` as a script writes them: per slot, `{ family, params? }`, or the family's id alone. */
export type RouteFittingsSpec = Partial<Record<FittingSlot, NonNullable<RouteRun["fittings"]>[FittingSlot] | string>>;

/**
 * The route command's `fittings`: a family id given alone becomes `{ family }` (the shorthand the refusals used to
 * print, and what agents send), so it routes rather than being refused as "expected object, received string".
 */
function routeFittings(fittings: RouteFittingsSpec): RouteRun["fittings"] {
  return Object.fromEntries(Object.entries(fittings).map(([slot, choice]) => [slot, typeof choice === "string" ? { family: choice } : choice])) as RouteRun["fittings"];
}

/** A height that may be left out, read once. */
const heightIn = (height: Measure | undefined, what: string) => (height ? { elevationMm: mm(height, what) } : {});

function command(ctx: ScriptContext, spec: RouteSpec, overrides: Partial<RouteRun> = {}): RouteRun {
  return {
    type: "route_run",
    idPrefix: spec.id ?? ctx.id("run"),
    levelId: levelOf(ctx, spec.level),
    domain: spec.domain,
    size: spec.size,
    system: spec.system,
    ...(spec.insulation !== undefined ? { insulation: spec.insulation } : {}),
    points: spec.points.map((p, i) => ({ x: mm(p.x, `Point ${i + 1} x`), y: mm(p.y, `Point ${i + 1} y`), ...heightIn(p.height, `Point ${i + 1} height`), ...(p.riseStyle !== undefined ? { riseStyle: p.riseStyle } : {}), ...(p.fitting ? { fitting: typeof p.fitting === "string" ? { family: p.fitting } : p.fitting } : {}) })),
    ...heightIn(spec.height, "Height"),
    ...(spec.from ? { from: spec.from } : {}),
    ...(spec.to ? { to: spec.to } : {}),
    ...(spec.riseStyle ? { riseStyle: spec.riseStyle } : {}),
    ...(spec.turnAtStart ? { turnAtStart: true } : {}),
    ...(spec.capEnd ? { capEnd: true } : {}),
    ...(spec.zone ? { zone: spec.zone } : {}),
    ...(spec.fittings ? { fittings: routeFittings(spec.fittings) } : {}),
    ...(spec.slope ? { slopeInPerFt: slopeInPerFt(spec.slope) } : {}),
    ...(spec.flow ? { flow: spec.flow } : {}),
    ...(spec.pumped !== undefined ? { pumped: spec.pumped } : {}),
    ...overrides,
  };
}

/**
 * A vertical riser's top, for `routes.branch({ face: "top" })`: which end is
 * higher, and the two-way elbow there when the riser turns into a branch.
 * Null when the trunk isn't a vertical straight piece the script can see (the
 * kernel then decides, as for any trunk). Refuses in words when the top is
 * something a run can't go on up out of.
 */
function topOfRiser(ctx: ScriptContext, trunkId: string): { port: "start" | "end"; elbow: { id: string; port: string } | null } | null {
  const seg = ctx.model.find(trunkId);
  if (seg?.kind !== "run_segment") return null;
  if (!isPlumbLeg(sub3(seg.end, seg.start))) return null;
  const port = seg.end.z > seg.start.z ? "end" : "start";
  const link = seg.links[port];
  if (!link) return { port, elbow: null };
  const at = ctx.model.find(link.elementId);
  const elbow = at?.kind === "run_fitting" && at.fittingType === "elbow" && !at.host && at.ports.length === 2 ? at : null;
  if (!elbow) {
    const what = at?.kind === "run_fitting" ? `a ${at.fittingType}` : at?.kind === "run_segment" ? "another straight piece" : at?.kind === "part" ? "a part's connector" : "something the script can't read";
    throw new Error(`The top of ${trunkId} joins ${what}, so a run can't go on up out of it: only an open top or a two-way elbow (the riser turning into its branch) can`);
  }
  const through = elbow.ports.find((p) => p.link?.elementId === seg.id);
  if (!through) throw new Error(`The elbow ${elbow.id} on top of ${trunkId} isn't joined to it`);
  return { port, elbow: { id: elbow.id, port: through.id } };
}

function resolvedRouteHeights(ctx: ScriptContext, prefix: string): { readonly startHeight?: Measure; readonly endHeight?: Measure } {
  return (
    onWorkingIfAny(ctx, (model) => {
      const first = model.elements[`${prefix}-s1`];
      if (first?.kind !== "run_segment") return {};
      let last = first;
      for (let i = 2; ; i++) {
        const next = model.elements[`${prefix}-s${i}`];
        if (next?.kind !== "run_segment") break;
        last = next;
      }
      return {
        startHeight: { kind: "length" as const, value: first.start.z / 1000 },
        endHeight: { kind: "length" as const, value: last.end.z / 1000 },
      };
    }) ?? {}
  );
}

function handle(cmd: RouteRun, heights: { readonly startHeight?: Measure; readonly endHeight?: Measure } = {}): RouteHandle {
  return {
    prefix: cmd.idPrefix,
    segment: (n) => `${cmd.idPrefix}-s${n}`,
    command: cmd,
    ...(heights.startHeight !== undefined ? { startHeight: heights.startHeight } : {}),
    ...(heights.endHeight !== undefined ? { endHeight: heights.endHeight } : {}),
  };
}

function send(ctx: ScriptContext, cmd: RouteRun): RouteHandle {
  ctx.edit(cmd);
  return handle(cmd, resolvedRouteHeights(ctx, cmd.idPrefix));
}

/** A duct bank: conduits of one size in rows and columns, routed side by side along one centreline. */
export interface DuctBankSpec {
  /** The level the bank is drawn on (its id); a buried bank's `height` is below it. */
  readonly level: string;
  /** Every way's size: `routes.conduit(units.in(4), "pvc")`. */
  readonly size: RunSize;
  readonly system: RouteRun["system"];
  /** Rows (stacked, row 1 on top) and columns (side by side, column 1 on the left looking along the route). */
  readonly rows: number;
  readonly columns: number;
  /** Centre to centre, between rows and between columns. */
  readonly spacing: Measure;
  /** Height of the bank's centre above the level (negative: below it). */
  readonly height: Measure;
  /** The bank's centreline in plan, level from end to end; the kernel bends every way at each turn. */
  readonly points: readonly { readonly x: Measure; readonly y: Measure }[];
  /** Cap the far end of every way (spares). */
  readonly capEnds?: boolean;
  readonly zone?: string;
  /** As `routes.along`'s: a family per slot, or its id alone as shorthand for `{ family }`. */
  readonly fittings?: RouteFittingsSpec;
  /** New ids start with this; each way is `<id>-r<row>c<col>`. */
  readonly id?: string;
}

/** What `routes.ductBank` routed: each way's handle (row by row) and the bank's outline across. */
export interface DuctBankHandle {
  readonly prefix: string;
  readonly ways: readonly (RouteHandle & { readonly row: number; readonly column: number })[];
  /** Outside width and height of the conduits as laid (centre spacing plus one outside diameter), before any concrete encasement. */
  readonly width: Measure;
  readonly depth: Measure;
}

/** Spacing needs the product envelope. Nominal trade size alone cannot establish clearance. */
function conduitOdMm(ctx: ScriptContext, size: RunSize): number {
  if (size.shape !== "conduit") throw new ScriptRunError("A duct bank is made of conduit: give `size: routes.conduit(units.in(4), \"pvc\")`.");
  const got = ctx.read<{ products?: readonly { type: string; ductBank: boolean; sizes: readonly { tradeSizeMm: number; outsideDiameterMm: number | null }[] }[]; refused?: string }>("electrical.conduit_products", { type: size.conduitType });
  const product = got.products?.find((p) => p.type === size.conduitType);
  if (product && !product.ductBank) throw new ScriptRunError(`${size.conduitType.toUpperCase()} isn't laid in duct banks; use rigid conduit (PVC, RMC or IMC).`);
  const row = product?.sizes.find((r) => Math.abs(r.tradeSizeMm - size.tradeSizeMm) < 0.5);
  const od = row?.outsideDiameterMm;
  if (od == null || !Number.isFinite(od) || od <= 0) {
    throw new ScriptRunError(got.refused ?? `No outside diameter for this ${size.conduitType.toUpperCase()} trade size. Choose a tabulated rigid conduit size before spacing a duct bank`);
  }
  return od;
}

/** `pts` offset `by` mm to the left of travel, square to each leg, mitred at the turns. */
function offsetPolyline(pts: readonly { x: number; y: number }[], by: number): { x: number; y: number }[] {
  if (Math.abs(by) < 1e-9) return pts.map((p) => ({ ...p }));
  const dirs: { x: number; y: number }[] = [];
  for (const [i, b] of pts.entries()) {
    const a = pts[i - 1];
    if (!a) continue;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-6) throw new ScriptRunError(`Duct bank points ${i} and ${i + 1} are the same point.`);
    dirs.push({ x: (b.x - a.x) / l, y: (b.y - a.y) / l });
  }
  const left = (d: { x: number; y: number }) => ({ x: -d.y, y: d.x });
  return pts.map((p, i) => {
    const before = dirs[i - 1];
    const after = dirs[i];
    if (!before || !after) {
      const only = before ?? after;
      if (!only) throw new ScriptRunError("A duct bank needs at least two points.");
      const n = left(only);
      return { x: p.x + n.x * by, y: p.y + n.y * by };
    }
    const n1 = left(before);
    const n2 = left(after);
    const m = { x: n1.x + n2.x, y: n1.y + n2.y };
    const ml = Math.hypot(m.x, m.y);
    if (ml < 1e-6) throw new ScriptRunError(`The duct bank doubles back at point ${i + 1}.`);
    const cos = (m.x * n1.x + m.y * n1.y) / ml;
    return { x: p.x + (m.x / ml) * (by / cos), y: p.y + (m.y / ml) * (by / cos) };
  });
}

function levelHeightMm(ctx: ScriptContext, levelId: string): number {
  const level = ctx.model.get(levelOf(ctx, levelId));
  const h = level.kind === "level" ? Reflect.get(level, "elevationMm") : undefined;
  if (typeof h !== "number") throw new Error(`${levelId} isn't a level, so a route can't drop to it.`);
  return h;
}

const ROUTE_OPTIONS = knownOptionKeys<RouteSpec>({
  level: true, domain: true, size: true, system: true, insulation: true, height: true, points: true,
  from: true, to: true, riseStyle: true, capEnd: true, zone: true, fittings: true,
  slope: true, flow: true, pumped: true, turnAtStart: true, id: true,
});

export interface TrimExtendRunsOptions {
  /** `axis`: `primaryId` (a riser, a stack, any straight piece) grows or shrinks along its own axis. */
  readonly mode: "corner" | "single" | "multiple" | "axis";
  readonly primaryId: string;
  /** `corner` / `single` / `multiple`: the runs that move. `axis` takes none. */
  readonly targetIds?: readonly string[];
  readonly keepSide?: "auto" | "start" | "end";
  /** `axis`: the end that moves (`top` / `bottom` on a run that isn't level). Absent: the capped end, else the open one. */
  readonly end?: "start" | "end" | "top" | "bottom";
  /** `axis`: where the moved end goes, as a height above the run's level. */
  readonly toHeight?: Measure;
  /** `axis`: how far the moved end goes: positive extends, negative trims. */
  readonly by?: Measure;
  /** `axis`: trim back to this takeoff (tee, wye, tap) hosted on the run. */
  readonly toFitting?: string;
  /** Named terminal cap beyond an inline part. Requires axis mode, an explicit end and by. */
  readonly carryToCap?: string;
  /** `axis` with `toFitting`: `elbow` (the takeoff becomes an elbow, with a reducer on a smaller branch), `cap` (keep it, plug the run just past it), or `auto` (default: an elbow where one fits; for a smaller branch only on drainage and vent systems; else the cap). */
  readonly closeWith?: "auto" | "elbow" | "cap";
  /** `axis` with `toHeight` or `by`: cap the moved end when it is open (a cap already there moves with it). `by: 0` caps it where it is. */
  readonly cap?: boolean;
  readonly id?: string;
}

/** One hole returned by `routes.anchorPoints`, carrying `embedment` as a Measure alongside `embedmentMm` when recorded on the support. */
export interface AnchorPoint extends KernelAnchorPoint {
  /** Stated embedment depth as a length Measure, omitted when unstated. */
  readonly embedment?: Measure;
}

/** What `routes.anchorPoints` returns: drill holes, unhosted rods, skipped supports, and per-run support spacing. */
export interface AnchorPointSet extends Omit<KernelAnchorPointSet, "points"> {
  readonly points: readonly AnchorPoint[];
}

/** What `routes.anchorPoints` reads. */
export interface AnchorPointsOptions {
  /** Only supports placed on these levels (ids or names). Absent: every level. */
  readonly levels?: readonly string[];
  /** Only these parts (ids), whether or not they declare a run. Absent: every placed part that declares the run it carries. */
  readonly supports?: readonly string[];
  /** A hole closer than this to a slab edge or an opening is flagged. Default 6 in. (150 mm). */
  readonly edgeZone?: Measure;
  /** A hole closer than this to a beam face is flagged. Default 6 in. (150 mm). */
  readonly beamZone?: Measure;
  /** Minimum modeled slab thickness to leave above a stated embedment (geometric check only, not capacity design). Default 0. */
  readonly minSlabCover?: Measure;
  /** Optional caller-supplied maximum spacing between consecutive supports along a run. Never defaulted. */
  readonly maxSpacing?: Measure;
  /** Optional per-run-segment maximum spacing overrides (segment id -> length Measure), taking precedence over `maxSpacing`. */
  readonly maxSpacingByRun?: Readonly<Record<string, Measure>>;
  /** Optional caller-supplied maximum distance from a segment end to its nearest support. Absent: uses the segment's effective `maxSpacing`. */
  readonly maxEndDistance?: Measure;
}

const ANCHOR_OPTIONS = knownOptionKeys<AnchorPointsOptions>({
  levels: true, supports: true, edgeZone: true, beamZone: true, minSlabCover: true, maxSpacing: true, maxSpacingByRun: true, maxEndDistance: true,
});

function zoneMm(m: Measure | undefined, name: string): number | undefined {
  if (m === undefined) return undefined;
  refuseExtraUnit(m, `routes.anchorPoints ${name}`);
  if (m.kind !== "length") throw new ScriptRunError(`routes.anchorPoints ${name} must be a length, such as units.in(6).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v) || v < 0) throw new ScriptRunError(`routes.anchorPoints ${name} is a length of zero or more, such as units.in(6).`);
  return v;
}

function requirePositiveAnchorLengthMm(m: Measure, name: string): number {
  refuseExtraUnit(m, `routes.anchorPoints ${name}`);
  if (m.kind !== "length") throw new ScriptRunError(`routes.anchorPoints ${name} must be a length, such as units.ft(10).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v) || v <= 0) throw new ScriptRunError(`routes.anchorPoints ${name} must be a length greater than zero, such as units.ft(10).`);
  return v;
}

function positiveAnchorLengthMm(m: Measure | undefined, name: string): number | undefined {
  return m === undefined ? undefined : requirePositiveAnchorLengthMm(m, name);
}

/** What `routes.placeAnchorPoints` puts on a sheet. */
export interface PlaceAnchorPointsSpec extends Pick<AnchorPointsOptions, "edgeZone" | "beamZone" | "minSlabCover"> {
  /** The support (a placed part id) whose holes the block lists. */
  readonly support: string;
  /** The sheet (id or number) the block goes on. */
  readonly sheet: string;
  /** The block's top-left corner on the sheet, paper mm from its top-left corner (y down). */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** A floor or ceiling plan view (id) that should ring and number this support's holes too. */
  readonly view?: string;
  /** The block's title. Default: "<mark> ANCHOR POINTS". */
  readonly title?: string;
  /** Text cap height on paper. Default the note size. */
  readonly textSize?: Measure;
  /** The block's id. Default a new one. */
  readonly id?: string;
}

const PLACE_ANCHOR_OPTIONS = knownOptionKeys<PlaceAnchorPointsSpec>({ edgeZone: true, beamZone: true, minSlabCover: true, support: true, sheet: true, at: true, view: true, title: true, textSize: true, id: true });

const TRIM_EXTEND_OPTIONS = knownOptionKeys<TrimExtendRunsOptions>({
  mode: true, primaryId: true, targetIds: true, keepSide: true, end: true, toHeight: true, by: true, toFitting: true, carryToCap: true, closeWith: true, cap: true, id: true,
});

export interface CapEndOptions {
  /** The open end to cap: `routes.atRunEnd(pieceId, "start" | "end" | "top" | "bottom")`. */
  readonly at: Endpoint;
  /** Id prefix for the new cap. */
  readonly id?: string;
}

const CAP_END_OPTIONS = knownOptionKeys<CapEndOptions>({ at: true, id: true });
const CAP_END_PORTS: ReadonlySet<string> = new Set(["start", "end", "top", "bottom"]);

export interface ResizeRunsOptions {
  /** The straight pieces that take the new size (a run's `segment(n)` ids). */
  readonly segments: readonly string[];
  readonly size: RunSize;
  /**
   * With one segment: only the stretch between these distances from its start.
   * Taps and wyes on the segment stay where they are, each on the piece that
   * holds it. An end that lands on a tap (within its end clearance) moves just
   * clear of it so the tap stays on the larger main: past the tap when the new
   * size is smaller, over it when larger. The preview reports
   * "stretch end moved off a tap" with where it went.
   */
  readonly from?: Measure;
  readonly to?: Measure;
  /**
   * The transition placed where a neighbour keeps its size; absent: the system's default.
   * An eccentric one (`{ family: "duct.transition.eccentric", params: { flat: "top" } }`) keeps one side flat:
   * `flat` is read looking from the piece that keeps its size into the resized one, and the resized pieces move
   * onto the reducer's shifted centreline with what is joined to them (flat on top keeps the top of duct level).
   */
  readonly transition?: Extract<Command, { type: "resize_stretch" }>["transition"];
  /** Pipe: slide hosted fittings (branch tees and wyes, valves, cleanouts) the least they need to clear the fittings beside them at the new size. */
  readonly slideHosted?: boolean;
  /** Pipe: change only the size. Each piece keeps its own material and spec, and the material in `size` is ignored. */
  readonly keepMaterial?: boolean;
  /**
   * Swap the part at the end of the resized run for another type in the same
   * edit: a grille or diffuser whose neck takes the new size. The part keeps
   * its place, mark and connection, and no transition is placed. `type` is a
   * type id in the model, the starter library or the firm library. Refused
   * when the part isn't on a resized piece, or the new neck still doesn't fit.
   */
  readonly retypeEnd?: { readonly part: string; readonly type: string };
  readonly id?: string;
}

const RESIZE_OPTIONS = knownOptionKeys<ResizeRunsOptions>({
  segments: true, size: true, from: true, to: true, transition: true, slideHosted: true, keepMaterial: true, retypeEnd: true, id: true,
});

export interface SlopeRunOptions {
  /**
   * Straight pieces of one run in the order it drains: the first meets the stack, drain or trunk it
   * drains into, each next one joins the one before. Plumb pieces between them are passed over (they
   * stretch as the level pieces either side of them move).
   */
  readonly segments: readonly string[];
  /** The fall: `{ rise: units.in(0.125), per: units.ft(1) }` is 1/8 in per foot, `{ rise: units.mm(1), per: units.mm(100) }` is 1%. */
  readonly slope: Slope;
  /** Which end of the first piece is its low (downstream) end. Absent: a drain goes the way it is
   * connected (into the pipe it branches into, away from a fixture's outlet), whatever way it falls now; otherwise the way it
   * already slopes. Reading fittings, parts and systems as well as pipe lets it see those connections. */
  readonly toward?: "start" | "end";
  /**
   * Which end of each piece holds its height: `downstream` (default: the end at the stack or drain stays,
   * the far end rises) or `upstream` (the far end stays, the drainage end drops).
   */
  readonly keep?: "downstream" | "upstream";
}

const SLOPE_OPTIONS = knownOptionKeys<SlopeRunOptions>({ segments: true, slope: true, toward: true, keep: true });

export interface AlignElementsOptions {
  readonly referenceId: string;
  readonly elementIds: readonly string[];
  readonly axis?: "center" | "x" | "y" | "elevation";
}

const ALIGN_OPTIONS = knownOptionKeys<AlignElementsOptions>({
  referenceId: true, elementIds: true, axis: true,
});

/** A riser (a stack, a duct riser) named by any one piece of it: a plumb piece, a takeoff on one, a stub off one, or the route that drew it. */
export type RiserRef = string | RouteHandle;

export interface MoveRiserSpec {
  readonly riser: RiserRef;
  /** Where the riser's centreline goes, in plan. Give this or `by`. */
  readonly to?: { readonly x: Measure; readonly y: Measure };
  /** How far to move it, in plan. Give this or `to`. */
  readonly by?: { readonly x: Measure; readonly y: Measure };
  /** Extra elements (such as a fixture or diffuser connected square to the move) to move with the riser in the same edit. */
  readonly also?: readonly (string | { readonly id: string })[];
}

export interface MovedRiser extends RiserCollection {
  /** What the move named (`elementIds` plus any `also` ids); empty when the riser was already there. */
  readonly movedIds: readonly ElementId[];
  /** The move in plan, mm. */
  readonly delta: { readonly x: number; readonly y: number };
}

const MOVE_RISER_OPTIONS = knownOptionKeys<MoveRiserSpec>({ riser: true, to: true, by: true, also: true });

export interface ChangeHeightSpec {
  /** Include supports declared by routes.setSupport on named runs that move. Defaults to false. A stretching riser's supports stay in place. */
  readonly carrySupports?: boolean;
  /**
   * The runs to raise or lower (run segment ids; fittings and parts may be named too). Their fittings and taps go
   * with them, and so do the parts whose every connector joins something that moves.
   */
  readonly ids?: readonly string[];
  /** Also every run segment, run fitting and part the script reads or made whose id starts with one of these (`"sa-3c-"`). */
  readonly prefixes?: readonly string[];
  /** How far: positive raises, negative lowers (`units.mm(-250)`, `units.in(-10)`). */
  readonly by: Measure;
}

export interface ChangedHeight extends HeightChangeSet {
  /** The change in height applied, mm (0 when `by` was 0 and nothing moved). */
  readonly by: number;
}

const CHANGE_HEIGHT_OPTIONS = knownOptionKeys<ChangeHeightSpec>({ ids: true, prefixes: true, by: true, carrySupports: true });
const HEIGHT_KINDS: ReadonlySet<string> = new Set(["run_segment", "run_fitting", "part"]);
/** `move_elements` takes at most this many ids in one edit. */
const MAX_HEIGHT_CHANGE_IDS = 500;

export interface ReconnectBranchSpec {
  /** The branch's run piece at the end being joined, next to the stack. */
  readonly branch: string;
  /** The stack or level collector it joins: the one it is on, or another. */
  readonly into: string;
  /** On a stack: how high the branch's centre meets it, above the branch's own level. Absent: where the branch's line is now. A level collector sets its own. */
  readonly height?: Measure;
  /** Which end of the piece. Absent: the one on a takeoff, else the only open one. */
  readonly end?: "start" | "end";
  /** Id of a new takeoff. */
  readonly id?: string;
}

/** What changed: `commands` is left out, since they have been sent. */
export type ReconnectedBranch = Omit<BranchReconnectPlan, "commands" | "byMm"> & { /** How far the branch moved up (more than 0) or down, mm. */ readonly by: number };

const RECONNECT_BRANCH_OPTIONS = knownOptionKeys<ReconnectBranchSpec>({ branch: true, into: true, height: true, end: true, id: true });

export interface ChangeRunLevelSpec {
  /** The runs: segment and fitting ids. Taps and valves on them, and fittings between them, go too. */
  readonly ids?: readonly string[];
  /** Also every run segment and run fitting the script reads or made whose id starts with one of these (`"stk-a-"`). */
  readonly prefixes?: readonly string[];
  /** The level they go to: its id, or the name of exactly one level the script read. */
  readonly level: string;
  /** "elevation" (default): the same place in the building. "offset": the same height above the new level, so they move up or down. */
  readonly keep?: "elevation" | "offset";
}

export interface ChangedRunLevel {
  readonly levelId: string;
  readonly keep: "elevation" | "offset";
  /** Every piece named or carried, including any already on the level. */
  readonly elementIds: readonly string[];
}

const CHANGE_RUN_LEVEL_OPTIONS = knownOptionKeys<ChangeRunLevelSpec>({ ids: true, prefixes: true, level: true, keep: true });

function riserSeed(ctx: ScriptContext, ref: RiserRef, helper: string): RiserCollection {
  const collected = onWorking(ctx, helper, (m) => {
    if (typeof ref === "string") return collectRiserElements(m.elements, asElementId(ref));
    // A route's pieces are numbered from its start; the plumb one may not be the first.
    for (let n = 1; m.elements[ref.segment(n)]; n++) {
      const found = collectRiserElements(m.elements, asElementId(ref.segment(n)));
      if (found.elementIds.length > 0) return found;
    }
    return collectRiserElements(m.elements, asElementId(ref.segment(1)));
  });
  if (collected.elementIds.length === 0) {
    throw new ScriptRunError(
      `${helper} found no plumb run at ${typeof ref === "string" ? ref : ref.prefix}. Name a piece that runs straight up and down, a takeoff on it or a stub off it, and make sure \`run_segment\` and \`run_fitting\` are in \`reads.kinds\`.`,
    );
  }
  return collected;
}

function serviceLink(ctx: ScriptContext, linkId: string) {
  const link = ctx.model.get(linkId);
  if (link.kind !== "service_link") throw new ScriptRunError(`Expected a service link ID, got ${link.kind} ${linkId}.`);
  return link;
}

export interface SetBranchSystemSpec {
  /** What `routes.branch` returned for the branch, or the id of the fitting it leaves its trunk by. */
  readonly takeoff: string | RouteHandle;
  /** The branch's own system: one in the model, or a new one. Name the trunk's system to put it back. */
  readonly system: RouteSpec["system"];
}

const SET_BRANCH_SYSTEM_OPTIONS = knownOptionKeys<SetBranchSystemSpec>({ takeoff: true, system: true });
const ROUTE_BASIS_OPTIONS = knownOptionKeys<RouteBasisInput>({ system: true, members: true });

export const routes = {
  /**
   * Store the product a system's runs are bought as (busway, cable tray, duct, pipe): manufacturer, model,
   * cut sheet and a lead time with its source. A field left out keeps what is stored; null clears it. The bill
   * of materials by length (`schedule.billOfMaterials` with `runs`, `documents.runBillOfMaterialsSchedule`) reads it.
   */
  setSystemProduct,
  /** Divide pipe or duct segments into prefab spools for review (split at branches, before maxLength, or plan splits along over-long segments). Writes nothing. */
  proposeSpools,
  /** Store spool numbers on their pipe or duct segments (applying planned splits first when given); refuses mixed pipe+duct or moving a segment out of another spool. */
  makeSpools,
  /** Split a straight duct or pipe segment into two joined pieces at a distance along it from its start. */
  split,
  /** Store (or clear with null) a fabricator take-out table on a system (`fab.spool_takeouts`). */
  setSpoolTakeouts,
  /** Take spool numbers off every segment that carries them. */
  clearSpools,
  /** The spool numbers in the model, in natural order. */
  spoolNumbers,
  /** One spool's cut list, fittings, joints and problems, read from the model now. */
  spoolTakeoff,
  /**
   * Every part, segment and fitting reachable from `seeds`, and the segments
   * and fittings (of `system`, when given) none of them reaches. The walk
   * follows `part.links`, `run_fitting.ports[].link`, `run_fitting.host` and
   * `run_segment.links` / `branches` both ways, so equipment joined to a run
   * through a fitting port counts as connected. Reads: `part`, `run_segment`,
   * `run_fitting` (and `mep_system` to name a system).
   */
  reachableFrom(ctx: ScriptContext, options: ReachableFromOptions): RunReachability {
    return onWorking(ctx, "routes.reachableFrom", (model) => runReachability(model, options));
  },
  /** Fold the visible surface of a level flat oval duct. Null restores the smooth shell. */
  setSpiralSeam(ctx: ScriptContext, segmentId: string, spec: SpiralSeamSpec | null): void {
    if (spec !== null && (typeof spec !== "object" || Array.isArray(spec))) {
      throw new ScriptRunError("routes.setSpiralSeam: give the lock dimensions or pass null to clear.");
    }
    if (spec !== null) assertKnownOptions(spec, SPIRAL_KEYS, "routes.setSpiralSeam");
    const run = ctx.model.get(segmentId);
    if (run.kind !== "run_segment" || run.domain !== "duct") throw new ScriptRunError("routes.setSpiralSeam: choose one duct segment.");
    const seam = spec && {
      pitch: mm(spec.pitch, "pitch"), width: mm(spec.width, "width"), rise: mm(spec.rise, "rise"),
      seat: mm(spec.seatClearance, "seatClearance"), phase: spec.phase === undefined ? 0 : mm(spec.phase, "phase"),
    };
    const problem = seam && spiralSeamProblem(run, seam);
    if (problem) throw new ScriptRunError("routes.setSpiralSeam: " + problem);
    ctx.edit({ type: "set_element_values", elementIds: [segmentId], values: spiralSeamValues(seam) });
  },
  /** Declare the segment a placed saddle, hanger or rack supports. Null clears it. */
  setSupport(ctx: ScriptContext, partId: string, segmentId: string | null): void {
    ctx.edit({ type: "set_run_support", partId, segmentId });
  },
  /**
   * Hangs a straight run: a hanger at a point along it, turned to the run, tied to it, with rods as long as
   * you say or up to the slab, deck or beam above (`rods: "to_structure"`). With no `type`, the library clevis
   * that fits the pipe; name a trapeze (`builtin:hanger-trapeze-24@1`) or strut for anything else. Refused: a
   * riser, a hanger too small for the run, a rod length outside the type's limits, nothing above to reach.
   * It places geometry. Load, spacing, rod size and anchors aren't checked.
   */
  placeHanger(ctx: ScriptContext, spec: PlaceHangerSpec): PlacedHanger {
    return placeHangerImpl(ctx, spec);
  },
  /**
   * Changes how long placed hangers' rods are, to a length or to the structure above as it stands now (run it
   * again after the slab or the run moves). Every hanger is checked before any changes.
   */
  setRodLength(ctx: ScriptContext, spec: SetRodLengthSpec): readonly { readonly id: string; readonly rodLengthMm: number }[] {
    return setRodLengthImpl(ctx, spec);
  },
  /**
   * Where to drill for each hanger, trapeze or rack that carries a run: its
   * rods (vertical cylinders up to 1-1/2 in. in its type's geometry, or its
   * insertion when it has none) projected up to the underside of the slab or
   * deck above (deeper under a thickened slab edge), or to the bottom of a
   * beam whose square-ended footprint holds it. Each point gives the
   * support, its run, the host slab and its modeled thickness, the hole in
   * model and shared site coordinates, optional `anchorType` and `embedment` /
   * `embedmentMm` from the support or its type (omitted when unstated, never
   * guessed), the distance to the slab edge, beams and openings, and flags
   * (`on_beam`, `near_beam`, `slab_edge`, `opening`, `over_embedment` when a
   * stated embedment reaches or exceeds the modeled slab thickness or leaves
   * less than `minSlabCover` — geometric slab-thickness check only, not anchor
   * capacity design). Also returns `runSpacing` with consecutive support gaps
   * and end distances along each carried straight run, flagging any over
   * caller-supplied `maxSpacing` / `maxSpacingByRun` / `maxEndDistance`. With
   * `maxSpacing` or `maxEndDistance`, `runsNotChecked` counts the runs with no
   * supports at all and names up to ten; those named in `maxSpacingByRun` get
   * findings instead.
   * Points with nothing above are in `unhosted`, never in `points`. A
   * whole-model read: needs `reads: { all: true }`. `placeAnchorPoints` puts
   * the same holes on a sheet, live.
   */
  anchorPoints(ctx: ScriptContext, options: AnchorPointsOptions = {}): AnchorPointSet {
    assertKnownOptions(options, ANCHOR_OPTIONS, "routes.anchorPoints");
    const levelIds = options.levels?.map((l) => levelOf(ctx, l));
    const edgeZoneMm = zoneMm(options.edgeZone, "edgeZone");
    const beamZoneMm = zoneMm(options.beamZone, "beamZone");
    const minSlabCoverMm = zoneMm(options.minSlabCover, "minSlabCover");
    const maxSpacingMm = positiveAnchorLengthMm(options.maxSpacing, "maxSpacing");
    const maxEndDistanceMm = positiveAnchorLengthMm(options.maxEndDistance, "maxEndDistance");
    let maxSpacingByRunMm: Record<string, number> | undefined;
    if (options.maxSpacingByRun !== undefined) {
      if (!options.maxSpacingByRun || typeof options.maxSpacingByRun !== "object" || Array.isArray(options.maxSpacingByRun)) {
        throw new ScriptRunError("routes.anchorPoints maxSpacingByRun must be an object mapping run segment IDs to length measures.");
      }
      maxSpacingByRunMm = {};
      for (const [segId, value] of Object.entries(options.maxSpacingByRun)) {
        maxSpacingByRunMm[segId] = requirePositiveAnchorLengthMm(value, `maxSpacingByRun["${segId}"]`);
      }
    }
    const raw = onCompleteWorking(ctx, "routes.anchorPoints", (model) => supportAnchorPoints(model, {
      ...(options.supports ? { supportIds: [...options.supports] } : {}),
      ...(levelIds ? { levelIds } : {}),
      ...(edgeZoneMm !== undefined ? { edgeZoneMm } : {}),
      ...(beamZoneMm !== undefined ? { beamZoneMm } : {}),
      ...(minSlabCoverMm !== undefined ? { minSlabCoverMm } : {}),
      ...(maxSpacingMm !== undefined ? { maxSpacingMm } : {}),
      ...(maxSpacingByRunMm !== undefined ? { maxSpacingByRunMm } : {}),
      ...(maxEndDistanceMm !== undefined ? { maxEndDistanceMm } : {}),
    }));
    return {
      ...raw,
      points: raw.points.map((p) => ({
        ...p,
        ...(p.embedmentMm !== undefined ? { embedment: measure("length", p.embedmentMm, "mm") } : {}),
      })),
    };
  },
  /**
   * Put a support's anchor points on a sheet, live: a field block listing its
   * holes (`{anchor_points}` with the support as subject) at `at`, and, with
   * `view`, that plan ringing and numbering them (`anchorPoints` view setting).
   * Both are read from the model at every print, so moving the support, its
   * rods or the slab above updates the sheet. Returns the block's id.
   */
  placeAnchorPoints(ctx: ScriptContext, spec: PlaceAnchorPointsSpec): string {
    assertKnownOptions(spec, PLACE_ANCHOR_OPTIONS, "routes.placeAnchorPoints");
    const { sheetId, mark, hints } = onWorking(ctx, "routes.placeAnchorPoints", (m) => {
      const part = m.elements[spec.support];
      if (part?.kind !== "part" || !isPlaced(part)) throw new ScriptRunError(`routes.placeAnchorPoints: ${spec.support} is not a placed part. Name a support's id, such as one routes.anchorPoints lists.`);
      let viewHints: { viewId: string; supportIds: string[] } | null = null;
      if (spec.view !== undefined) {
        const view = m.elements[spec.view];
        if (view?.kind !== "view" || (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan")) {
          throw new ScriptRunError(`routes.placeAnchorPoints: ${spec.view} is not a floor or ceiling plan view. Rings draw on plans only.`);
        }
        const prior = (view.props as Readonly<Record<string, unknown>> | undefined)?.[ANCHOR_POINTS_HINTS_KEY] as { readonly supportIds?: readonly string[] } | undefined;
        // An empty setting follows all visible run supports, including future ones.
        if (prior && prior.supportIds === undefined) {
          if (part.supportedRunId === undefined) {
            throw new ScriptRunError(`routes.placeAnchorPoints: ${view.id} shows all run supports. Link ${part.id} to its run with routes.setSupport first, or omit view to add only the block.`);
          }
        } else {
          viewHints = { viewId: view.id, supportIds: [...new Set([...(prior?.supportIds ?? []), part.id])].sort() };
        }
      }
      return { sheetId: resolveSheetElement(ctx, m, spec.sheet).id, mark: part.mark || part.id, hints: viewHints };
    });
    const itemId = spec.id ?? ctx.id("anchor-points");
    ctx.edit({
      type: "add_field_block",
      itemId,
      sheetId,
      at: { x: measureIn(spec.at.x, "mm"), y: measureIn(spec.at.y, "mm") },
      ...(spec.textSize !== undefined ? { textSize: measureIn(spec.textSize, "mm") } : {}),
      block: {
        template: `{${anchorPointsFieldPath(zoneMm(spec.edgeZone, "edgeZone"), zoneMm(spec.beamZone, "beamZone"), zoneMm(spec.minSlabCover, "minSlabCover"))}}`,
        title: spec.title ?? `${mark.toUpperCase()} ANCHOR POINTS`,
        subjectId: spec.support,
      },
    });
    if (hints) ctx.edit({ type: "set_view_properties", viewId: hints.viewId, props: { [ANCHOR_POINTS_HINTS_KEY]: { supportIds: hints.supportIds } } });
    return itemId;
  },
  /** Read the declared run id, even when the target is outside this read. */
  supportedRun(ctx: ScriptContext, partId: string): string | null {
    const part = ctx.model.get(partId);
    if (part.kind !== "part") throw new ScriptRunError(`Expected a support part ID, got ${part.kind} ${partId}.`);
    return part.supportedRunId ?? null;
  },
  /** Replace a service link's physical segment list. An empty list clears the assignment. */
  assignServiceRuns(ctx: ScriptContext, linkId: string, segmentIds: readonly string[]): void {
    ctx.edit({ type: "edit_service_link", linkId, realizedBy: [...segmentIds] });
  },
  /** Read the current assignment, including this script's edits. A partial route may be assigned. */
  serviceRuns(ctx: ScriptContext, linkId: string): readonly string[] {
    return [...(serviceLink(ctx, linkId).realizedBy ?? [])];
  },
  /** Trace the physical centerline of an ordered series of runs including their radius elbows. */
  tracePath(ctx: ScriptContext, segmentIds: readonly string[]): PathTrace {
    return onWorking(ctx, "routes.tracePath", model => tracePath(ctx, model, segmentIds));
  },
  /** Compare service catalogue names with the same rules as the model. */
  catalogKey,
  /** Read only the active adapter's design, applying the kernel's legacy fallback. */
  serviceDesign(ctx: ScriptContext, linkId: string, adapter: string): unknown {
    const link = serviceLink(ctx, linkId);
    return linkAdapterId(link) === adapter ? linkDesign(link, adapter) : undefined;
  },
  /**
   * The straight 3D distance between two chosen run ends, its length in plan
   * and the height between them, each end at its own level's height, as the
   * editor's "Measure between run ends in 3D" shows it. For two straight runs,
   * also the angle between the directions from each end into its run. Reads
   * the saved model: after this script stages an edit it answers
   * `not_measured` (`script_has_edits`). Missing runs, levels and positions are
   * reasons too, never a guessed number. Edits nothing.
   */
  measureEnds(ctx: ScriptContext, spec: { readonly from: RunEndPick; readonly to: RunEndPick }): RunEndMeasure {
    assertKnownOptions(spec, RUN_END_MEASURE_OPTIONS, "routes.measureEnds");
    const picks = [spec.from, spec.to].map((pick, i) => {
      const where = `routes.measureEnds.${i === 0 ? "from" : "to"}`;
      if (!pick || typeof pick !== "object") throw new ScriptRunError(`${where} is { segment, end }.`);
      assertKnownOptions(pick, RUN_END_PICK_OPTIONS, where);
      if (typeof pick.segment !== "string" || pick.segment === "") throw new ScriptRunError(`${where}.segment is a run piece's id.`);
      if (pick.end !== "start" && pick.end !== "end") throw new ScriptRunError(`${where}.end is "start" or "end".`);
      return pick;
    });
    const [from, to] = picks as [RunEndPick, RunEndPick];
    const notMeasured = (reason: RunEndNotMeasuredReason): RunEndMeasure => ({ status: "not_measured", reason, message: RUN_END_NOT_MEASURED[reason] });
    return onUneditedInput(ctx, "routes.measureEnds", (model) => {
      if (!model) return notMeasured("script_has_edits");
      requireRunEndReads(ctx, picks);
      const r = measureRunEnds(model.elements, { elementId: from.segment, end: from.end }, { elementId: to.segment, end: to.end });
      if (r.kind === "unavailable") return notMeasured(r.reason);
      return {
        status: "measured",
        distance: { kind: "length", value: Number(r.distance) },
        planLength: { kind: "length", value: Number(r.inPlan) },
        heightDifference: { kind: "length", value: Number(r.elevationDifference) },
        ...(r.angleIntoRuns !== null ? { angle: { kind: "angle", value: Number(r.angleIntoRuns) } } : {}),
        ...(r.noAngle ? { noAngle: r.noAngle } : {}),
      };
    });
  },
  /** Review the selected graph and its system’s drawing and review disciplines without modifying it or assuming its open ends are faults. */
  reviewSelection(ctx: ScriptContext, input: RouteReviewInput) {
    return onWorking(ctx, "routes.reviewSelection", (model) => reviewRouteSelection(model, input, (id) => { ctx.model.get(id); }));
  },
  /**
   * Read-only catalogue basis review for a route's members (by `system`, explicit `members`, or both).
   * Reports the stock product row each member's size resolves to (material, schedule, nominal size,
   * outside and inside diameters, wall thickness, end types, fitting joint and insulation), or states
   * explicitly when no stock product or catalogue row backs it (open tray, busway envelope, generic duct,
   * or an unlisted size). Never guesses diameters or edits the model.
   */
  reviewBasis(ctx: ScriptContext, input: RouteBasisInput): RouteBasisReview {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new ScriptRunError("routes.reviewBasis needs { system }, { members }, or { system, members }.");
    }
    assertKnownOptions(input, ROUTE_BASIS_OPTIONS, "routes.reviewBasis");
    if (input.system === undefined && input.members === undefined) {
      throw new ScriptRunError("routes.reviewBasis needs { system }, { members }, or { system, members }.");
    }
    if (input.system !== undefined && (typeof input.system !== "string" || !input.system.trim())) {
      throw new ScriptRunError("routes.reviewBasis: system must be an existing system id.");
    }
    if (input.members !== undefined && (!Array.isArray(input.members) || input.members.some((id) => typeof id !== "string" || !id))) {
      throw new ScriptRunError("routes.reviewBasis: members must be a list of route segment or fitting ids.");
    }
    if (input.members === undefined) {
      const slice = sliceOf(ctx);
      if (slice) {
        const missing = (["mep_system", "run_segment", "run_fitting"] as const).filter((k) => !sliceHoldsAll(slice, k));
        if (missing.length > 0) {
          throw new ScriptReadError(`routes.reviewBasis by system inspects every piece on it: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
        }
      }
    }
    return onWorking(ctx, "routes.reviewBasis", (model) => reviewRouteBasis(model, input, (id) => { ctx.model.get(id); }));
  },
  /**
   * The fitting library routing places (the model's add-ons' families
   * included): each family's id, what it fits, its shapes and parameters, and
   * for pipe its services, joints and take-out. Use the id in `swap_fitting`
   * or a system's design.
   */
  fittingTypes(ctx: ScriptContext, filter: { readonly domain?: RunDomain; readonly service?: "water" | "drainage" | "vent" | "gas" } = {}): readonly FittingFamily[] {
    return onWorking(ctx, "routes.fittingTypes", () => fittingFamilies().filter((f) => (!filter.domain || f.domain === filter.domain) && (!filter.service || (f.pipe?.services ?? []).includes(filter.service))));
  },
  /**
   * The `fittings` slots a route of `domain` on a system of `systemKind` fills,
   * so a script names one the kernel will use (#1253): duct and conduit turns
   * fill `elbow_round` / `elbow_rect` / `elbow_oval`; pressure pipe
   * `pipe_elbow_90` / `pipe_elbow_45`; a gravity drain chooses each turn by
   * which way the flow changes direction (`drain_turn_vh` is a vertical drop
   * turning level, the turn under a floor outlet). `route_run` refuses a slot
   * not listed here; on a drain `pipe_elbow_90` and `pipe_elbow_45` still name
   * one family for every turn it is made for.
   */
  fittingSlots(ctx: ScriptContext, spec: { readonly domain: RunDomain; readonly systemKind: string }): readonly FittingSlot[] {
    return onWorking(ctx, "routes.fittingSlots", () => routeFittingSlotsFor(spec.domain, spec.systemKind as Parameters<typeof routeFittingSlotsFor>[1]));
  },
  /**
   * The fittings hosted on a straight piece (branch tees and wyes, valves,
   * cleanouts), in order along it from its start: each one's id, family,
   * label, station (mm from the piece's start) and openings with what each
   * is joined to. A double fitting (`double: true`: a double sanitary tee,
   * double fixture fitting, double wye or cross) has two openings,
   * `branch` and `branch_2`, on opposite sides at one station: `routes.branch`
   * makes one when a second branch arrives opposite the first at the same point.
   */
  hostedOn(ctx: ScriptContext, segmentId: string): readonly HostedFittingInfo[] {
    return onWorking(ctx, "routes.hostedOn", (model) => {
      const seg = model.elements[segmentId];
      if (seg?.kind !== "run_segment") throw new ScriptRunError(`routes.hostedOn: ${segmentId} is not a straight piece of a run`);
      const out: HostedFittingInfo[] = [];
      for (const id of seg.branches) {
        const f = model.elements[id];
        if (f?.kind !== "run_fitting" || !f.host) continue;
        out.push({
          id: f.id,
          family: f.family ?? null,
          label: f.label,
          stationMm: f.host.s,
          double: isDoubleBranch(f),
          openings: f.ports.map((p) => ({ port: p.id, joinedTo: p.link ? { elementId: p.link.elementId, port: p.link.port } : null })),
        });
      }
      return out.sort((a, b) => a.stationMm - b.stationMm || (a.id < b.id ? -1 : 1));
    });
  },
  /**
   * Which way a straight piece's cross-section lies, as every view draws it
   * (3D, plan, sections, clash checks, exports): its size and the unit
   * directions of its width and height. A level or sloped piece carries its
   * width level and square to travel. A plumb piece (a riser, a drop) lies the
   * way its record says when it keeps one (an imported duct keeps the file's);
   * else it takes its width from the run it continues or the elbow that turns
   * into it; where neither decides, from the rectangular opening of the part it
   * reaches (a drop straight out of a unit into the piece below lies on the
   * openings: `parts.connectorAt(...).widthAxis`); else north-south. Reads
   * `run_segment`, `run_fitting`, `part` and `part_type`, and sees the
   * script's own edits.
   */
  section(ctx: ScriptContext, segmentId: string): RunSectionRead {
    return onWorking(ctx, "routes.section", (model) => {
      const seg = model.elements[segmentId];
      if (seg?.kind !== "run_segment") throw new ScriptRunError(`routes.section: ${segmentId} is not a straight piece of a run`);
      const along = sub3(seg.end, seg.start);
      const length = Math.hypot(along.x, along.y, along.z);
      if (!(length > 0)) throw new ScriptRunError(`routes.section: ${segmentId} has no length, so its section faces no way`);
      const t = { x: along.x / length, y: along.y / length, z: along.z / length };
      const w = segmentWidthAxis(model.elements, seg);
      const tidy = (n: number) => Math.round(n * 1e6) / 1e6 + 0;
      const axis = (v: { x: number; y: number; z: number }) => ({ x: tidy(v.x), y: tidy(v.y), z: tidy(v.z) });
      return {
        segmentId: seg.id,
        size: seg.size,
        plumb: isPlumbLeg(along),
        widthAxis: axis(w),
        heightAxis: axis({ x: t.y * w.z - t.z * w.y, y: t.z * w.x - t.x * w.z, z: t.x * w.y - t.y * w.x }),
      };
    });
  },
  /** Sizes as the kernel stores them. */
  rect: (width: Measure, height: Measure): RunSize => ({ shape: "rect", width: mm(width, "Width"), height: mm(height, "Height") }),
  openRect: (width: Measure, height: Measure, wall: Measure): RunSize => ({
    shape: "rect", width: mm(width, "Width"), height: mm(height, "Height"), openWallMm: mm(wall, "Wall thickness"),
  }),
  round: (diameter: Measure): RunSize => ({ shape: "round", diameter: mm(diameter, "Diameter") }),
  oval: (width: Measure, height: Measure): RunSize => ({ shape: "oval", width: mm(width, "Width"), height: mm(height, "Height") }),
  reviewPipeBody: (size: RunSize, drawnDiameter: Measure) => reviewPipeBody(size, mm(drawnDiameter, "Drawn diameter")),
  pipe: (nominal: Measure, material: PipeMaterial): RunSize => ({ shape: "pipe", nominalMm: mm(nominal, "Nominal size"), material }),
  /** Conduit by trade size and type: `routes.conduit(units.in(0.75), "emt")`. The Electrical add-on refuses a size the type isn't listed in. */
  conduit: (tradeSize: Measure, type: ConduitType): RunSize => ({ shape: "conduit", tradeSizeMm: mm(tradeSize, "Trade size"), conduitType: type }),

  /** Route ends: `atConnector` targets a placed part's connector or an open port on an existing fitting (e.g. a transition or kept takeoff); `atRunEnd` targets an open end of a run segment or fitting. */
  atConnector: (partId: string, connectorId: string): Endpoint => ({ kind: "part", partId, connectorId }),
  atRunEnd: (elementId: string, port: "start" | "end" | string): Extract<Endpoint, { kind: "run_end" }> => ({ kind: "run_end", elementId, port }),

  /** A run through the points in order (the kernel puts elbows at the turns); `slope` makes a drain, a vent or a site drain fall along it. */
  along(ctx: ScriptContext, spec: RouteSpec): RouteHandle {
    assertKnownOptions(spec, ROUTE_OPTIONS, "routes.along");
    return send(ctx, command(ctx, spec));
  },

  /**
   * Several ways to run one service, side by side. Each is drawn on a copy by its own `draw`, read by the model's checks
   * and by your trade checks, and taken off again. What the service needs answered stays open until a check answers it.
   */
  reviewProposals(ctx: ScriptContext, spec: RouteReviewSpec): RouteProposalReview {
    return reviewRouteProposals(ctx, spec);
  },

  /** Draws the way a person picked, after reviewing it again. Refused, with nothing drawn, when it no longer reads the same. */
  useProposal(ctx: ScriptContext, spec: RouteReviewSpec, chosen: { readonly name: string; readonly basis: string }): RouteProposalResult {
    return useRouteProposal(ctx, spec, chosen);
  },

  /** Level, square routes for one conduit between two known ends, built on a copy and measured. Draws nothing: a person picks one for `routes.along`. */
  suggestConduit(ctx: ScriptContext, spec: ConduitRouteSuggestionSpec): ConduitRouteSuggestions {
    return suggestConduitRoutes(ctx, spec, (route) => command(ctx, route));
  },

  /** A few level pipe, duct (round, rectangular or oval) or profile (tray/busway) routes a person has in mind, each built on a copy with its real OD and insulation and measured against the walls and parts named. Draws nothing: pass the chosen one's `route` to `routes.along`. */
  comparePreview(ctx: ScriptContext, spec: RouteCompareSpec): RouteComparison {
    return compareRoutePreview(ctx, spec, (route) => command(ctx, route));
  },

  /**
   * The kernel places a tap, tee or wye where the branch leaves the trunk.
   * For a side branch on a level trunk, put the first point on the trunk in plan.
   * Off a vertical riser, a side branch that ends on `to` (a fixture's waste)
   * takes that connector's height when `height` is left out, and a drain's
   * fall slides its tee down the riser; with no `to`, give `height`.
   * The connector tolerance applies at the trunk's edges, or at its centreline
   * for single-line pipe. `face` top or bottom leaves a level trunk straight up
   * or down — pass `height` below/above the face plus horizontal waypoints to
   * drop/rise and turn with a 90° elbow, or omit `points` when dropping/rising
   * straight into a vertically aligned connector. Pass `offset` with `face` to
   * shift the tap across the trunk face from its centreline. On a pipe side
   * branch, `angleDeg` selects a 45° lateral or a square takeoff. A pipe branch
   * that leaves the opposite side of the trunk at the same point as an existing
   * single tee or wye (back-to-back fixtures on one stack) joins it: the one
   * fitting becomes its double (double sanitary tee, double wye, double
   * combination wye, cross), or the double named in `fittings` (e.g.
   * `{ drain_branch_hv: { family: "dwv.double_fixture_fitting" } }`; the add-on's
   * default for back-to-back water closets and pumped-discharge fixtures or
   * lifted runs). Pass `fittings`
   * (e.g. `{ branch_rect: { family: "duct.tee.rect_vanes" } }`, `"duct.tee.bullhead"`,
   * `"duct.wye.pants"`, `"duct.tee.rect"`) to pick a specific SMACNA takeoff family.
   * A branch is on its trunk's system unless an add-on lets the branch's service
   * leave the trunk's (`SERVICE_BRANCH_POINT`): a vent run may leave a sanitary, grease waste or
   * indirect waste pipe (an air admittance valve on its trap arm). A domestic
   * hot water return may tee off the hot supply. Each keeps its own system.
   * See the domestic-water-recirc-pressure-loss example.
   *
   * The trunk may be on another level: heights here are above `level`, and with
   * no `height` the branch takes the trunk's. The trunk keeps its place and its
   * level. See the cross-level-branch example.
   *
   * `face: "top"` on a vertical riser goes on up out of its top, straight into
   * `to` directly above it (no points): from an open top as `routes.along`
   * does; from a top elbow (the riser turning into a trap arm) by first making
   * that elbow the system's tee (`elbow_to_tee`, the riser running on just past
   * the branch), then rising straight up, through a reducer where the sizes
   * differ. The script reads `run_segment` and `run_fitting` to see the riser.
   */
  branch(
    ctx: ScriptContext,
    spec: Omit<RouteSpec, "points" | "turnAtStart"> & {
      readonly trunk: string;
      readonly face?: "top" | "bottom";
      readonly offset?: Measure;
      readonly angleDeg?: 45 | 90;
      readonly points?: readonly RoutePoint[];
    },
  ): RouteHandle {
    // A branch starts on its trunk, never on a run end, so turnAtStart never applies (a spread RouteSpec may still carry it).
    const { turnAtStart: _never, offset, angleDeg, ...rest } = spec as typeof spec & { readonly turnAtStart?: boolean };
    const t = offset !== undefined ? mm(offset, "Face offset") : undefined;
    const riserTop = spec.face === "top" ? topOfRiser(ctx, spec.trunk) : null;
    if (riserTop) {
      if (!spec.to) throw new Error(`${spec.trunk} runs straight up and down: going on up out of its top needs \`to\`, the connector or open end directly above it`);
      if ((spec.points?.length ?? 0) > 0 || t !== undefined || angleDeg !== undefined) throw new Error(`Out of the top of the vertical ${spec.trunk} the run rises straight into \`to\`: leave out points, offset and angleDeg`);
      const { height: _h, ...up } = rest;
      const cmd = command(ctx, { ...up, points: [] }, { from: { kind: "run_end", elementId: spec.trunk, port: riserTop.port } });
      if (riserTop.elbow) ctx.edit({ type: "elbow_to_tee", fittingId: riserTop.elbow.id, through: riserTop.elbow.port, idPrefix: `${cmd.idPrefix}-t`, runOn: "shortest" });
      return send(ctx, cmd);
    }
    return send(
      ctx,
      command(ctx, { ...rest, points: spec.points ?? [] }, {
        from: {
          kind: "run_branch",
          segmentId: spec.trunk,
          ...(spec.face ? { face: spec.face } : {}),
          ...(t !== undefined && Math.abs(t) >= 1 ? { t } : {}),
          ...(angleDeg !== undefined ? { angleDeg } : {}),
        },
      }),
    );
  },

  /**
   * Give straight pieces of a run a new size in one edit (`resize_stretch`): the
   * elbows between them follow and a transition is placed where a neighbour
   * keeps its size. When a hosted pipe fitting would end up too close to the
   * fitting beside it, the edit is refused and says which fitting to slide,
   * which way and how far; `slideHosted: true` slides it that distance, with
   * its branch following, and refuses when the branch runs straight to a fixture.
   * `retypeEnd: { part, type }` swaps the terminal at the run's end for a type
   * whose neck takes the new size, in the same edit, with no transition.
   */
  resize(ctx: ScriptContext, opts: ResizeRunsOptions): void {
    assertKnownOptions(opts, RESIZE_OPTIONS, "routes.resize");
    const retype = opts.retypeEnd;
    if (retype !== undefined && (typeof retype.part !== "string" || typeof retype.type !== "string")) {
      throw new ScriptRunError("routes.resize: retypeEnd takes { part, type }: the part's id and the type to change it to.");
    }
    ctx.edit({
      type: "resize_stretch",
      idPrefix: opts.id ?? ctx.id("resize"),
      segmentIds: [...opts.segments],
      size: opts.size,
      ...(opts.from !== undefined ? { fromMm: mm(opts.from, "Stretch start") } : {}),
      ...(opts.to !== undefined ? { toMm: mm(opts.to, "Stretch end") } : {}),
      ...(opts.transition !== undefined ? { transition: opts.transition } : {}),
      ...(opts.keepMaterial !== undefined ? { keepMaterial: opts.keepMaterial } : {}),
      ...(opts.slideHosted !== undefined ? { slideHosted: opts.slideHosted } : {}),
      ...(retype !== undefined ? { retypeEnd: { partId: retype.part, ...partTypeRef(ctx, retype.type, "routes.resize retypeEnd") } } : {}),
    });
  },

  /**
   * Trim or extend runs cleanly:
   * - `mode: "corner"` joins two segments at their exact 2D centerline intersection with a single elbow (or tee if one hits the interior of the other).
   * - `mode: "single" | "multiple"` trims/extends target segment open ends to meet `primaryId` (a run segment, wall, or grid line).
   * - `mode: "axis"` trims or extends `primaryId` along its own axis: the only trim a vertical run (riser, stack) takes.
   *   Give one of `toHeight`, `by` or `toFitting`. A direct cap moves with the end. Pass carryToCap to carry an inline part and its capped pieces with it.
   *   `toFitting` trims back to a takeoff hosted on the run, e.g. a capped dead leg below a vent's header tee:
   *   the leg and its cap go and the tee becomes an elbow. A smaller branch gets an elbow at the run's size
   *   and a reducer on the branch just past it (or one reducing elbow from the library), in the same undo step:
   *   always with `closeWith: "elbow"`, and with `auto` on drainage and vent systems. With `closeWith: "cap"`
   *   (or `auto` elsewhere, or when no elbow fits) the tee stays and the run is capped just past it: past the
   *   takeoff's body and, on duct and conduit, at the takeoff's end clearance.
   *   `cap: true` with `toHeight` or `by` caps the moved end when it is open (shorten a dead leg and close it).
   */
  trimExtend(ctx: ScriptContext, opts: TrimExtendRunsOptions): void {
    assertKnownOptions(opts, TRIM_EXTEND_OPTIONS, "routes.trimExtend");
    if (opts.mode === "axis") {
      if (opts.keepSide !== undefined) throw new ScriptRunError('routes.trimExtend: use end to select the moving end in axis mode. Omit keepSide.');
      if (opts.targetIds && opts.targetIds.length > 0) throw new ScriptRunError("routes.trimExtend mode \"axis\" moves primaryId alone; leave out targetIds.");
      ctx.edit({
        type: "trim_extend_runs",
        mode: "axis",
        primaryId: opts.primaryId,
        ...(opts.end !== undefined ? { end: opts.end } : {}),
        ...(opts.toHeight !== undefined ? { toHeightMm: mm(opts.toHeight, "toHeight") } : {}),
        ...(opts.by !== undefined ? { byMm: mm(opts.by, "by") } : {}),
        ...(opts.carryToCap !== undefined ? { carryToCapId: opts.carryToCap } : {}),
        ...(opts.toFitting !== undefined ? { toFittingId: opts.toFitting } : {}),
        ...(opts.closeWith !== undefined ? { closeWith: opts.closeWith } : {}),
        ...(opts.cap !== undefined ? { cap: opts.cap } : {}),
        idPrefix: opts.id ?? ctx.id("trim"),
      });
      return;
    }
    for (const key of ["end", "toHeight", "by", "toFitting", "carryToCap", "closeWith", "cap"] as const) {
      if (opts[key] !== undefined) throw new ScriptRunError(`routes.trimExtend: \`${key}\` applies only to mode "axis".`);
    }
    if (!opts.targetIds || opts.targetIds.length === 0) throw new ScriptRunError(`routes.trimExtend mode "${opts.mode}" needs targetIds.`);
    ctx.edit({
      type: "trim_extend_runs",
      mode: opts.mode,
      primaryId: opts.primaryId,
      targetIds: [...opts.targetIds],
      ...(opts.keepSide !== undefined ? { keepSide: opts.keepSide } : {}),
      idPrefix: opts.id ?? ctx.id("trim"),
    });
  },

  /**
   * Cap an open end of a straight piece already in the model, where it is: a duct or pipe riser's foot
   * left open after its branch was rerouted, say. The piece keeps its length and its takeoffs; the
   * system's cap fitting closes the end, so `checks.openEnds` stops listing it. One undo step.
   * `at` is `routes.atRunEnd(pieceId, "start" | "end" | "top" | "bottom")`. An end that is already
   * capped is left as it is; an end joined to a fitting or a part refuses (that end isn't open).
   * To shorten the dead leg as well, use `routes.trimExtend({ mode: "axis", …, toHeight, cap: true })`.
   */
  capEnd(ctx: ScriptContext, opts: CapEndOptions): void {
    assertKnownOptions(opts, CAP_END_OPTIONS, "routes.capEnd");
    const at = opts.at;
    if (at?.kind !== "run_end") throw new ScriptRunError('routes.capEnd caps the end of a straight piece: pass at: routes.atRunEnd(pieceId, "end").');
    if (!CAP_END_PORTS.has(at.port)) throw new ScriptRunError(`routes.capEnd: "${at.port}" isn't an end of a straight piece; say "start", "end", "top" or "bottom".`);
    ctx.edit({
      type: "trim_extend_runs",
      mode: "axis",
      primaryId: at.elementId,
      end: at.port as "start" | "end" | "top" | "bottom",
      byMm: 0,
      cap: true,
      idPrefix: opts.id ?? ctx.id("cap"),
    });
  },

  /**
   * Grade level pipe already drawn (`set_slope`, one per piece): a vent header drawn level, which has to
   * drain back to the drainage pipe by gravity (IPC 905.2), or a drain re-sloped. Each piece keeps one end
   * and the other rises or drops; what is connected beyond that end follows (level runs move with it,
   * plumb runs stretch, a fixed part refuses). A tee or double vent tee hosted partway along a piece keeps
   * its station on the graded centreline and carries its branch runs the same way. Pieces are graded in drain order, so a header of several
   * pieces falls continuously into what it drains to. A piece already at the slope is left alone.
   * Returns the ids it graded. Reads: `run_segment`. To see the invert at both ends first, call
   * `plumbing.previewPipeGrade` with the same options.
   *
   * Not `drag_run` with a `grip`: that moves one end of a piece together with everything joined at that
   * end, the way a rise is made taller, so a header held at both ends refuses it.
   */
  slope(ctx: ScriptContext, opts: SlopeRunOptions): readonly string[] {
    assertKnownOptions(opts, SLOPE_OPTIONS, "routes.slope");
    if (opts.segments.length === 0) throw new ScriptRunError("routes.slope needs at least one segment, the one that meets the stack or drain first.");
    const inPerFt = slopeInPerFt(opts.slope);
    const keep = opts.keep ?? "downstream";
    const piece = (id: string) => {
      const el = ctx.model.get(id);
      if (el.kind !== "run_segment") throw new ScriptRunError(`routes.slope: ${id} is a ${el.kind}; give the run's straight pieces (run_segment ids).`);
      return el;
    };
    const graded: string[] = [];
    for (const step of slopeOrder(opts.segments, piece, opts.toward, keep)) {
      const seg = piece(step.id);
      const command = onWorking(ctx, "routes.slope", (m) => slopeCommand(seg, step, inPerFt, keep, step.toward ?? pipeSlopeDownstream(m.elements, seg), m.settings.connectorToleranceMm));
      if (!command) continue;
      ctx.edit(command);
      graded.push(step.id);
    }
    return graded;
  },

  /** Align parallel run segments, parts, or walls to a reference element's centerline, X/Y coordinate, or elevation (`z`). */
  align(ctx: ScriptContext, opts: AlignElementsOptions): void {
    assertKnownOptions(opts, ALIGN_OPTIONS, "routes.align");
    ctx.edit({
      type: "align_elements",
      referenceId: opts.referenceId,
      elementIds: [...opts.elementIds],
      ...(opts.axis !== undefined ? { axis: opts.axis } : {}),
    });
  },

  /** Continue an existing open run end into the side of another run with a takeoff. */
  continueToSide(ctx: ScriptContext, spec: { readonly segment: string; readonly end: "start" | "end"; readonly trunk: string; readonly id?: string }): void {
    ctx.edit({ type: "stretch_to_side", from: { elementId: spec.segment, port: spec.end }, onto: spec.trunk, idPrefix: spec.id ?? ctx.id("takeoff") });
  },

  /**
   * Everything that belongs to a riser, from any one piece of it: the plumb
   * pieces on every level, fittings in line between them, the takeoffs hosted
   * on them and the stubs that hang on it alone. A read; nothing changes.
   * Reads: `run_segment`, `run_fitting` (and `part`, so a branch that ends on
   * a fixture is told from a stub).
   */
  riser(ctx: ScriptContext, riser: RiserRef): RiserCollection {
    return riserSeed(ctx, riser, "routes.riser");
  },

  /**
   * Moves a whole riser in plan with one `move_elements`: every plumb piece,
   * its takeoffs and its stubs go together, and the kernel re-fits what it is
   * joined to. A lateral from its foot to a sloped drain keeps its slope: its
   * takeoff slides along the drain and follows the drain's fall, and the plumb
   * piece at the foot takes up the change in height. Branches that go on to
   * fixtures follow by the move's usual rules, and the kernel refuses with the
   * reason when one cannot.
   */
  moveRiser(ctx: ScriptContext, spec: MoveRiserSpec): MovedRiser {
    assertKnownOptions(spec, MOVE_RISER_OPTIONS, "routes.moveRiser");
    if ((spec.to === undefined) === (spec.by === undefined)) throw new ScriptRunError("routes.moveRiser needs `to` (where the riser goes) or `by` (how far), one of the two.");
    const collected = riserSeed(ctx, spec.riser, "routes.moveRiser");
    const at = collected.position ?? { x: 0, y: 0 };
    const round = (v: number) => Math.round(v * 1000) / 1000;
    const { to, by } = spec;
    const delta = to
      ? { x: round(mm(to.x, "to.x") - at.x), y: round(mm(to.y, "to.y") - at.y) }
      : by ? { x: mm(by.x, "by.x"), y: mm(by.y, "by.y") } : null;
    if (!delta) throw new ScriptRunError("routes.moveRiser needs `to` (where the riser goes) or `by` (how far), one of the two.");
    if (Math.hypot(delta.x, delta.y) < 0.001) return { ...collected, movedIds: [], delta: { x: 0, y: 0 } };
    const extra: ElementId[] = [];
    if (spec.also !== undefined) {
      if (!Array.isArray(spec.also)) throw new ScriptRunError("routes.moveRiser `also` must be a list of element ids or placed parts.");
      const also: readonly (string | { readonly id: string })[] = spec.also;
      for (const item of also) {
        const id = typeof item === "string" ? item : item && typeof item === "object" && typeof item.id === "string" ? item.id : "";
        if (!id.trim()) throw new ScriptRunError("routes.moveRiser `also` entries must be non-empty element ids or placed parts.");
        extra.push(asElementId(id));
      }
    }
    const ids = extra.length > 0 ? [...new Set<ElementId>([...collected.elementIds, ...extra])] : [...collected.elementIds];
    ctx.edit({ type: "move_elements", ids, delta });
    return { ...collected, movedIds: ids, delta };
  },

  /**
   * Raise or lower a connected duct or pipe network together with its fittings, taps and terminal parts, in one
   * undo step (#1377): a supply tree dropped under a bulkhead, a copied floor set lower than the one above.
   * The named runs, the fittings in line at their ends, the taps hosted on them and every part whose connectors
   * all join something that moves (a register at a branch's end, a bullhead tee part between trunks) move by
   * `by`. A named plumb piece joined to something outside the set (a riser down to an air handler that stays)
   * stays and stretches, and so does any plumb piece the set meets outside itself; level runs it meets move
   * with it. The kernel refuses only when a plumb piece would shrink below its shortest straight piece, naming
   * that piece, or when the move would pull a fixed part or a tap on a level trunk outside the set.
   * One `move_elements` with `dzMm`, the same move the editor's Move makes. Reads: `run_segment`, `run_fitting`, `part`.
   */
  changeHeight(ctx: ScriptContext, spec: ChangeHeightSpec): ChangedHeight {
    assertKnownOptions(spec, CHANGE_HEIGHT_OPTIONS, "routes.changeHeight");
    const by = mm(spec.by, "routes.changeHeight by");
    const prefixes = (spec.prefixes ?? []).filter((p) => p.length > 0);
    const picked = prefixes.length === 0 ? [] : onWorking(ctx, "routes.changeHeight", (m) =>
      Object.values(m.elements).filter((el) => HEIGHT_KINDS.has(el.kind) && prefixes.some((p) => el.id.startsWith(p))).map((el) => el.id as string),
    );
    const ids = [...new Set([...(spec.ids ?? []), ...picked])];
    if (ids.length === 0) {
      throw new ScriptRunError(prefixes.length > 0
        ? `routes.changeHeight found nothing starting with ${prefixes.map((p) => `"${p}"`).join(", ")}. Read the kinds to move (reads.kinds: ["run_segment", "run_fitting", "part"]) or give ids.`
        : "routes.changeHeight needs ids or prefixes: the runs to raise or lower.");
    }
    const slice = sliceOf(ctx);
    if (spec.carrySupports === true && !slice?.complete && !slice?.reads.kinds?.includes("part")) {
      throw new ScriptReadError("routes.changeHeight with carrySupports needs part in reads.kinds to find the supports.");
    }
    const set = onWorking(ctx, "routes.changeHeight", (m) => collectHeightChange(m.elements, ids, spec));
    if (set.unmovableIds.length > 0) {
      throw new ScriptRunError(`routes.changeHeight moves run segments, run fittings and parts; ${set.unmovableIds.map((id) => `"${id}"`).join(", ")} ${set.unmovableIds.length === 1 ? "isn't one (or isn't in reads.kinds)" : "aren't (or aren't in reads.kinds)"}.`);
    }
    if (set.elementIds.length === 0) {
      throw new ScriptRunError(`routes.changeHeight: every piece named is a plumb piece joined to something that stays (${set.stretchIds.join(", ")}), so it stretches rather than moves. Name the level runs it meets.`);
    }
    if (set.elementIds.length > MAX_HEIGHT_CHANGE_IDS) {
      throw new ScriptRunError(`routes.changeHeight would move ${set.elementIds.length} pieces; one edit moves at most ${MAX_HEIGHT_CHANGE_IDS}. Change the height of one branch or floor at a time.`);
    }
    if (Math.abs(by) < 0.001) return { ...set, by: 0 };
    ctx.edit({ type: "move_elements", ids: [...set.elementIds], delta: { x: 0, y: 0 }, dzMm: by });
    return { ...set, by };
  },

  /**
   * Join a branch to a stack at a new height, or to another stack or a level collector, keeping the branch (#379).
   * It moves up or down as one, so its fall, its fittings and its own branches stay as they are, and only its
   * takeoff changes. A shared fitting stays with the opposite arm, and opens lists the freed port.
   * Its end is trimmed or extended along its own line
   * to the new stack. An upright piece at its far end stretches; a fixture there refuses the move. Nothing is sent
   * unless every step works. Reads: `{ all: true }`.
   */
  reconnectBranch(ctx: ScriptContext, spec: ReconnectBranchSpec): ReconnectedBranch {
    assertKnownOptions(spec, RECONNECT_BRANCH_OPTIONS, "routes.reconnectBranch");
    const heightMm = spec.height === undefined ? undefined : mm(spec.height, "routes.reconnectBranch height");
    const plan = onCompleteWorking(ctx, "routes.reconnectBranch", (model) => planBranchReconnect(model, {
      branch: spec.branch, into: spec.into, idPrefix: spec.id ?? ctx.id(`${spec.branch}-join`),
      ...(heightMm === undefined ? {} : { heightMm }), ...(spec.end ? { end: spec.end } : {}),
    }));
    if ("refusal" in plan) throw new ScriptRunError(`routes.reconnectBranch: ${plan.refusal}`);
    const { commands, byMm, ...rest } = plan;
    withWorkingEdits(ctx, "routes.reconnectBranch", () => {
      for (const command of commands) ctx.edit(command);
    });
    return { ...rest, by: byMm };
  },

  /**
   * Puts existing runs on another level (`set_run_level`): the upper part of a stack drawn from the ground, say,
   * onto the floor it passes. By default (`keep: "elevation"`) nothing moves: the runs stay where they are in the
   * building, keep their slope, fittings, branches and joints, and their heights are measured from the new level.
   * `keep: "offset"` keeps their height above the level instead, so they move by the difference, and is refused
   * where one joins something not named. To move joined runs up or down with a new level, change the level first and
   * then use `routes.changeHeight`. One edit, one undo step. Reads: `run_segment`, `run_fitting`.
   */
  changeLevel(ctx: ScriptContext, spec: ChangeRunLevelSpec): ChangedRunLevel {
    assertKnownOptions(spec, CHANGE_RUN_LEVEL_OPTIONS, "routes.changeLevel");
    if (spec.keep !== undefined && spec.keep !== "elevation" && spec.keep !== "offset") {
      throw new ScriptRunError(`routes.changeLevel keep is "elevation" (where it is in the building, the default) or "offset" (its height above the level), not "${String(spec.keep)}".`);
    }
    const prefixes = (spec.prefixes ?? []).filter((p) => p.length > 0);
    const picked = prefixes.length === 0 ? [] : onWorking(ctx, "routes.changeLevel", (m) =>
      Object.values(m.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && prefixes.some((p) => el.id.startsWith(p))).map((el) => el.id as string),
    );
    const ids = [...new Set([...(spec.ids ?? []), ...picked])];
    if (ids.length === 0) {
      throw new ScriptRunError(prefixes.length > 0
        ? `routes.changeLevel found no runs starting with ${prefixes.map((p) => `"${p}"`).join(", ")}. Read them (reads.kinds: ["run_segment", "run_fitting"]) or give ids.`
        : "routes.changeLevel needs ids or prefixes: the runs to put on another level.");
    }
    const levelId = levelOf(ctx, spec.level);
    const elementIds = onWorking(ctx, "routes.changeLevel", (m) => collectRunLevelChange(m.elements, ids));
    ctx.edit({ type: "set_run_level", ids, levelId, ...(spec.keep !== undefined ? { keep: spec.keep } : {}) });
    return { levelId, keep: spec.keep ?? "elevation", elementIds };
  },

  /**
   * Removes a branch cleanly — its segments, elbows/transitions/caps, and its
   * hosted trunk takeoff (`tap`, `tee`, or `wye`) — while keeping the trunk
   * whole and freeing any connected part connectors. With `keepTakeoff`, the
   * takeoff stays on the trunk with its branch port open, and `openPorts`
   * names that port to route the next branch from (`from: routes.atRunEnd(...)`).
   */
  removeBranch(
    ctx: ScriptContext,
    spec: {
      /** A branch segment id, fitting/takeoff id, `RouteHandle`, or `{ part, connector }`. */
      readonly from: string | RouteHandle | { readonly part: string | { readonly id: string }; readonly connector: string };
      /** Also remove nested sub-branches hosted on segments in this branch (default `true`). */
      readonly includeSubBranches?: boolean;
      /** Deletion policy for any remaining external links (default `"disconnect"`). */
      readonly policy?: "disconnect" | "cascade";
      /** An end the removal leaves open (a run end, or a part port the run fed): `"refuse"` stops the script and names each one (a part port marked with `parts.setConnectorDisposition` doesn't count), `"cap"` caps run ends, `"leave"` leaves them open on purpose. Absent: cascade caps, disconnect leaves open. List what stays open with `checks.openEnds`. */
      readonly openEnds?: "refuse" | "cap" | "leave";
      /** Keep the tee, wye or tap on the trunk for a new branch (default `false`: it goes and the trunk is plain there). Its port is an open end: `openEnds` caps, leaves or refuses it. */
      readonly keepTakeoff?: boolean;
    },
  ): BranchCollection & { readonly removedIds: readonly ElementId[]; readonly openPorts: readonly { readonly elementId: ElementId; readonly port: string }[] } {
    assertKnownOptions(spec, knownOptionKeys<typeof spec>({ from: true, includeSubBranches: true, policy: true, openEnds: true, keepTakeoff: true }), "routes.removeBranch");
    if (spec.keepTakeoff !== undefined && typeof spec.keepTakeoff !== "boolean") throw new ScriptRunError("routes.removeBranch: keepTakeoff must be true or false.");
    const includeSubBranches = branchSelection(spec.includeSubBranches, "routes.removeBranch");
    const seed =
      typeof spec.from === "string"
        ? asElementId(spec.from)
        : "segment" in spec.from
          ? asElementId(spec.from.segment(1))
          : { partId: asElementId(typeof spec.from.part === "string" ? spec.from.part : spec.from.part.id), connectorId: spec.from.connector };
    const collected = onWorking(ctx, "routes.removeBranch", (m) =>
      collectBranchElements(m.elements, seed, { includeSubBranches, keepTakeoffs: spec.keepTakeoff ?? false }),
    );
    if (collected.elementIds.length === 0) {
      throw new ScriptRunError(
        `routes.removeBranch found no run segments or fittings at ${typeof spec.from === "string" ? spec.from : "segment" in spec.from ? spec.from.prefix : `${typeof spec.from.part === "string" ? spec.from.part : spec.from.part.id}.${spec.from.connector}`}. Make sure \`run_segment\` and \`run_fitting\` are in \`reads.kinds\`.`,
      );
    }
    const kept = new Set<ElementId>(spec.keepTakeoff ? collected.takeoffIds : []);
    const removedIds = collected.elementIds.filter((id) => !kept.has(id));
    const going = new Set<string>(removedIds);
    const cutPorts = kept.size === 0 ? [] : onWorking(ctx, "routes.removeBranch", (m) =>
      [...kept].flatMap((elementId) => {
        const el = m.elements[elementId];
        return el?.kind === "run_fitting" ? el.ports.filter((p) => p.link && going.has(p.link.elementId)).map((p) => ({ elementId, port: p.id })) : [];
      }),
    );
    if (removedIds.length === 0) throw new ScriptRunError("routes.removeBranch found only the takeoff there, and `keepTakeoff` keeps it, so there is nothing to remove.");
    ctx.edit({ type: "delete_elements", ids: [...removedIds], policy: spec.policy ?? "disconnect", ...(spec.openEnds ? { openEnds: spec.openEnds } : {}), ...(spec.keepTakeoff ? { takeoffs: "keep" as const } : {}) });
    const openPorts = cutPorts.length === 0 ? [] : onWorking(ctx, "routes.removeBranch", (m) => cutPorts.filter((port) => runEndIsOpen(m.elements, port)));
    return { ...collected, elementIds: removedIds, fittingIds: collected.fittingIds.filter((id) => !kept.has(id)), removedIds, openPorts };
  },

  /**
   * Removes an entire routed run cleanly by id `prefix` (a run's id, e.g.
   * `"into-wc-1"` for `into-wc-1-s1`; a trailing hyphen is fine), `handle`,
   * connected `segment`, or explicit `ids`, stripping every segment, fitting,
   * and orphaned takeoff together. A fitting left with one side or none joined
   * goes too, so a kept piece's end is open again. To take a collector out and
   * keep the stacks and branches joined to it, set `includeSubBranches: false`;
   * read what goes and stays first with `routes.previewDelete`. To shorten a
   * run instead (a dead leg below a tee on a riser), use `routes.trimExtend`
   * with `mode: "axis"`.
   */
  deleteRun(ctx: ScriptContext, spec: DeleteRunSpec): RunCollection & { readonly removedIds: readonly ElementId[] } {
    const collected = collectForDelete(ctx, spec, "routes.deleteRun");
    ctx.edit(deleteRunCommand(spec, collected.elementIds));
    return { ...collected, removedIds: collected.elementIds };
  },

  /**
   * Puts everything past a takeoff on a system of its own (`set_branch_system`), still joined to its trunk: a hot
   * water return drawn as part of the supply becomes a return, with its own code, line style and sizing. Nothing
   * moves. Only a service that may leave the trunk's by a takeoff is taken (a return off hot water, a vent off a
   * drain); anything else, a branch that comes back to its trunk, or equipment at the far end that takes another
   * service is refused and changes nothing. Returns the pieces moved.
   * Reads: `run_segment`, `run_fitting`, `mep_system`, `part`, `part_type`.
   */
  setBranchSystem(ctx: ScriptContext, spec: SetBranchSystemSpec): { readonly systemId: string; readonly elementIds: readonly string[] } {
    assertKnownOptions(spec, SET_BRANCH_SYSTEM_OPTIONS, "routes.setBranchSystem");
    const { takeoffId, elementIds } = onWorking(ctx, "routes.setBranchSystem", (m) => {
      const named = typeof spec.takeoff === "string" ? spec.takeoff : spec.takeoff.segment(1);
      let el = m.elements[named];
      if (typeof spec.takeoff !== "string" && el?.kind === "run_segment") {
        el = [el.links.start, el.links.end].map((l) => (l ? m.elements[l.elementId] : undefined)).find((f) => f?.kind === "run_fitting" && f.host);
        if (!el) throw new ScriptRunError(`routes.setBranchSystem: ${named} doesn't leave a trunk by a takeoff. Draw the branch with routes.branch, or name its takeoff.`);
      }
      if (el?.kind !== "run_fitting") throw new ScriptRunError(`routes.setBranchSystem: "${named}" ${el ? "isn't a fitting" : "isn't in what the script reads"}. Name the fitting the branch leaves its trunk by, or pass what routes.branch returned.`);
      return { takeoffId: el.id, elementIds: collectBranch(m.elements, el).ids };
    });
    ctx.edit({ type: "set_branch_system", takeoffId, system: { id: spec.system.id, kind: spec.system.kind, ...(spec.system.name ? { name: spec.system.name } : {}) } });
    return { systemId: spec.system.id, elementIds };
  },

  /**
   * What `routes.deleteRun` would do with the same options, read from the same
   * command, with nothing changed: the pieces named, what goes with them, the
   * runs that stay and where each was cut loose, the ends it opens, the caps it
   * places, and the tags that go because their target does. `refused` gives the
   * reason when nothing would be deleted. Needs `reads: { all: true }`, so no
   * tag or dependent is missed.
   */
  previewDelete(ctx: ScriptContext, spec: DeleteRunSpec): RunDeletePreview {
    const collected = collectForDelete(ctx, spec, "routes.previewDelete");
    return onCompleteWorking(ctx, "routes.previewDelete", (m) => {
      const prefix = spec.prefix ?? spec.handle?.prefix;
      const named = new Set<string>([...(spec.ids ?? []), ...(spec.segment ? [spec.segment] : [])]);
      const selected = collected.elementIds.filter((id) => named.has(id) || (prefix !== undefined && runPrefixMatches(id, prefix)));
      return previewRunDelete(m, deleteRunCommand(spec, collected.elementIds), selected);
    }, "routes.previewDelete lists tags and other records that go too, so it needs reads: { all: true }.");
  },

  /**
   * Connects open ends (fixture connectors, run ends) into a run: `into` a
   * segment's id, on this level or another (true heights are compared, and
   * nothing moves or changes level), or "nearest" on the same level. The kernel picks the fittings from the
   * system's preferences and slopes drains by its rule. With `points`, one
   * end follows the path a drawing shows into the named run: through the
   * points in order, then square onto the run from the last one (or ending
   * on it); size, system and slope still come from the end and the run.
   */
  connectInto(
    ctx: ScriptContext,
    spec: {
      readonly from: readonly { readonly elementId: string; readonly port: string }[];
      readonly into: string;
      readonly id?: string;
      /** Pressurized / lifted connection on a gravity system (`flow.pumped: true`). Absent: auto-detected from pumped endpoints. */
      readonly pumped?: boolean;
      /** The drawn path from the end towards the run, in plan (one end, a named run). A `height` sets the run's height there. */
      readonly points?: readonly RoutePoint[];
    },
  ): string {
    const idPrefix = spec.id ?? ctx.id("into");
    ctx.edit({
      type: "connect_into",
      from: spec.from.map((f) => ({ elementId: f.elementId, port: f.port })),
      ...(spec.points ? { points: spec.points.map((p, i) => ({
        x: mm(p.x, `Point ${i + 1} x`),
        y: mm(p.y, `Point ${i + 1} y`),
        ...(p.height !== undefined ? { elevationMm: mm(p.height, `Point ${i + 1} height`) } : {}),
      })) } : {}),
      into: spec.into,
      idPrefix,
      ...(spec.pumped !== undefined ? { pumped: spec.pumped } : {}),
    });
    return idPrefix;
  },

  /**
   * A duct bank: `rows` x `columns` conduits of one size, `spacing` centre to
   * centre, routed side by side along the bank's centreline at `height` (below
   * the level for a buried bank). Each way is its own conduit run
   * (`<id>-r<row>c<col>`), so the kernel bends every way at each turn at its
   * own radius and refuses a bank that bends past 360° between pull points.
   * Route each way's stub-up from its end with `routes.along({ from: routes.atRunEnd(...) })`.
   */
  ductBank(ctx: ScriptContext, spec: DuctBankSpec): DuctBankHandle {
    const rows = Math.round(spec.rows);
    const columns = Math.round(spec.columns);
    if (rows < 1 || columns < 1 || rows * columns > 64) throw new ScriptRunError("A duct bank has 1 to 64 ways: give whole `rows` and `columns`.");
    if (spec.points.length < 2) throw new ScriptRunError("A duct bank needs at least two points.");
    const spacing = mm(spec.spacing, "Spacing");
    const od = conduitOdMm(ctx, spec.size);
    if (rows * columns > 1 && spacing < od + 0.5) {
      const units = onWorking(ctx, "routes.ductBank", (m) => unitSystemOf(m));
      throw new ScriptRunError(`Spacing ${lengthText(spacing, units)} is less than the conduit's ${lengthText(od, units)} outside diameter; the ways would touch.`);
    }
    const centre = spec.points.map((p, i) => ({ x: mm(p.x, `Point ${i + 1} x`), y: mm(p.y, `Point ${i + 1} y`) }));
    const height = mm(spec.height, "Height");
    const prefix = spec.id ?? ctx.id("bank");
    const ways: (RouteHandle & { row: number; column: number })[] = [];
    const len = (v: number): Measure => ({ kind: "length", value: v / 1000 });
    for (let r = 1; r <= rows; r++) {
      for (let c = 1; c <= columns; c++) {
        const across = ((columns + 1) / 2 - c) * spacing;
        const up = ((rows + 1) / 2 - r) * spacing;
        const line = offsetPolyline(centre, across);
        const cmd = command(ctx, {
          level: spec.level, domain: "conduit", size: spec.size, system: spec.system, height: len(height + up),
          points: line.map((p) => ({ x: len(p.x), y: len(p.y) })),
          ...(spec.capEnds ? { capEnd: true } : {}),
          ...(spec.zone ? { zone: spec.zone } : {}),
          ...(spec.fittings ? { fittings: spec.fittings } : {}),
          id: `${prefix}-r${r}c${c}`,
        });
        ways.push({ ...send(ctx, cmd), row: r, column: c });
      }
    }
    return { prefix, ways, width: len((columns - 1) * spacing + od), depth: len((rows - 1) * spacing + od) };
  },

  /**
   * The route, then straight down (or up) at its last point to `heightAbove`
   * the other level: the kernel cuts the riser where it passes each floor.
   * Needs the levels in the script's reads.
   */
  drop(ctx: ScriptContext, spec: RouteSpec & { readonly toLevel: string; readonly heightAbove: Measure }): RouteHandle {
    const last = spec.points[spec.points.length - 1];
    if (!last) throw new Error("A drop needs at least one point to drop from.");
    const shift = levelHeightMm(ctx, spec.toLevel) - levelHeightMm(ctx, spec.level);
    const bottom: Measure = { kind: "length", value: (shift + mm(spec.heightAbove, "Height above the level")) / 1000 };
    return send(ctx, command(ctx, { ...spec, points: [...spec.points.slice(0, -1), { ...last, height: bottom }] }));
  },

  /**
   * Returns the legal plan headings and discrete elbow turn angles for any
   * pipe, duct, or conduit run before routing so scripts never guess angles.
   */
  legalAngles(spec: RunAngleConstraintsInput): LegalRunAngles {
    return legalRunAngles(spec);
  },

  /**
   * The ways a pipe can join a trunk from a point: straight into a 45° wye or a
   * square takeoff, or with one elbow, fewest bends first, with points ready
   * for `routes.branch`. Only angles a branch fitting and an elbow are made at
   * are offered; `refused` says why each other takeoff has no route. It reads
   * the plan only. The fall, the fittings' lengths and clashes are checked when
   * the branch is routed.
   */
  branchOptions(ctx: ScriptContext, spec: BranchOptionsSpec): BranchOptions {
    return branchOptions(ctx, spec, mm);
  },

  /**
   * Computes a clean in-plane orthogonal route (1 straight leg, 2-leg L-bend,
   * or 3-leg Z-jog) between two plan points, optionally honoring connector
   * exit/entry directions. Returns waypoints after `from` as `Measure` pairs.
   */
  planLRoute(
    from: { readonly x: Measure; readonly y: Measure },
    to: { readonly x: Measure; readonly y: Measure },
    opts: {
      readonly startDir?: { readonly x: number; readonly y: number };
      readonly endDir?: { readonly x: number; readonly y: number };
      readonly workFrameDeg?: number;
      readonly minLeg?: Measure;
    } = {},
  ): readonly { readonly x: Measure; readonly y: Measure }[] | null {
    const pts = planOrthogonalLRoute({
      from: { x: mm(from.x, "Start x"), y: mm(from.y, "Start y") },
      to: { x: mm(to.x, "End x"), y: mm(to.y, "End y") },
      ...(opts.startDir ? { startDir: opts.startDir } : {}),
      ...(opts.endDir ? { endDir: opts.endDir } : {}),
      ...(opts.workFrameDeg !== undefined ? { workFrameDeg: opts.workFrameDeg } : {}),
      ...(opts.minLeg !== undefined ? { minLegMm: mm(opts.minLeg, "Min leg") } : {}),
    });
    if (!pts) return null;
    return pts.map((p) => ({
      x: { kind: "length", value: p.x / 1000 },
      y: { kind: "length", value: p.y / 1000 },
    }));
  },

  /**
   * Sets a system's look across 3D, plans and print: screen colour (`#rrggbb`),
   * line pattern (`solid`, `dashed`, `dash_dot`, `long_dash`…), line weight
   * (`thin`, `medium`, `wide`, `heavy`), and repeating inline line code (`"CW"`,
   * `"SAN"`, `"G"`, `""` to hide, `null` to reset to service default).
   */
  setSystemGraphics(
    ctx: ScriptContext,
    systemId: string,
    changes: { readonly colour?: string | null; readonly pattern?: SystemLinePattern | null; readonly weight?: SystemLineWeight | null; readonly lineCode?: string | null },
  ): void {
    ctx.edit({
      type: "set_system_graphics",
      systemId,
      ...(changes.colour !== undefined ? { colour: changes.colour } : {}),
      ...(changes.pattern !== undefined ? { pattern: changes.pattern } : {}),
      ...(changes.weight !== undefined ? { weight: changes.weight } : {}),
      ...(changes.lineCode !== undefined ? { lineCode: changes.lineCode } : {}),
    });
  },

  /**
   * Prints a line code of its own on chosen runs, such as `"CD"` on a
   * condensate leg drawn on a sanitary system. Only the label changes: the
   * runs stay on their system, with its slope, sizing and connections, and the
   * rest of the system prints as before. `null` goes back to the system's
   * code. Draw condensate on a condensate system where you can: it prints CD by
   * itself.
   */
  setLineCode(ctx: ScriptContext, spec: LineCodeSpec): readonly string[] {
    return setLineCode(ctx, spec);
  },

  /** What a straight piece prints, whether that is its own code, and the system it is on. */
  lineCode(ctx: ScriptContext, segmentId: string): LineCodeReadout {
    return readLineCode(ctx, segmentId);
  },
};

export interface DeleteRunSpec {
  readonly prefix?: string;
  readonly handle?: RouteHandle;
  readonly segment?: string;
  readonly ids?: readonly string[];
  /**
   * Also remove the branches and stacks that join the deleted segments (default `true`). `false` keeps them: only the
   * takeoffs and accessories on the deleted segments go, and each kept branch ends open there. A stack joined in line
   * at the run's end counts as the run with `segment`, so name the pieces by `prefix` or `ids` to keep it.
   */
  readonly includeSubBranches?: boolean;
  /** Deletion policy for any remaining external links (default `"disconnect"`). */
  readonly policy?: "disconnect" | "cascade";
  /** An end the removal leaves open (a run end, or a part port the run fed): `"refuse"` stops the script and names each one (a part port marked with `parts.setConnectorDisposition` doesn't count), `"cap"` caps run ends, `"leave"` leaves them open on purpose. Absent: cascade caps, disconnect leaves open. List what stays open with `checks.openEnds`. */
  readonly openEnds?: "refuse" | "cap" | "leave";
}

const DELETE_RUN_OPTIONS = knownOptionKeys<DeleteRunSpec>({ prefix: true, handle: true, segment: true, ids: true, includeSubBranches: true, policy: true, openEnds: true });

const deleteRunCommand = (spec: DeleteRunSpec, ids: readonly ElementId[]) =>
  ({ type: "delete_elements" as const, ids: [...ids], policy: spec.policy ?? "disconnect", ...(spec.openEnds ? { openEnds: spec.openEnds } : {}) });

function branchSelection(value: boolean | undefined, helper: string): boolean {
  if (value !== undefined && typeof value !== "boolean") throw new ScriptRunError(helper + ": includeSubBranches must be true or false.");
  return value ?? true;
}

/** The pieces `routes.deleteRun` and its preview take, found the same way. */
function collectForDelete(ctx: ScriptContext, spec: DeleteRunSpec, helper: string): RunCollection {
  assertKnownOptions(spec, DELETE_RUN_OPTIONS, helper);
  const includeSubBranches = branchSelection(spec.includeSubBranches, helper);
  const prefix = spec.prefix ?? spec.handle?.prefix;
  if (!prefix && !spec.segment && (!spec.ids || spec.ids.length === 0)) throw new ScriptRunError(`${helper} needs \`prefix\`, \`handle\`, \`segment\`, or \`ids\`.`);
  const collected = onWorking(ctx, helper, (m) =>
    collectRunElements(m.elements, {
      ...(prefix ? { prefix } : {}),
      ...(spec.segment ? { segmentId: asElementId(spec.segment) } : {}),
      ...(spec.ids ? { ids: spec.ids.map(asElementId) } : {}),
      includeSubBranches,
    }),
  );
  if (collected.elementIds.length > 0) return collected;
  const hint = prefix && !spec.handle ? onWorking(ctx, helper, (m) => runPrefixHint(m.elements, prefix)) : "";
  throw new ScriptRunError(
    `${helper} found no run segments or fittings matching ${prefix ?? spec.segment ?? spec.ids?.join(", ")}.${hint} Make sure \`run_segment\` and \`run_fitting\` are in \`reads.kinds\`.`,
  );
}

/**
 * What `routes.deleteRun` says when `prefix` matched nothing: `prefix` is a
 * run's id, and the runs whose pieces start with what was given.
 */
function runPrefixHint(elements: Readonly<Record<string, { readonly kind: string; readonly id: string }>>, prefix: string): string {
  const runs = new Set<string>();
  for (const el of Object.values(elements)) {
    if ((el.kind !== "run_segment" && el.kind !== "run_fitting") || !el.id.startsWith(prefix)) continue;
    runs.add(el.id.replace(/-(?:s|f)\d+(?:-.*)?$/, ""));
    if (runs.size >= 5) break;
  }
  const found = [...runs];
  const example = found[0] ?? "cd-1a-dis";
  return ` \`prefix\` matches a run's id, the part before -s1 and -f1: for the pieces ${example}-s1 and ${example}-f1, pass { prefix: "${example}" }.${found.length > 0 ? ` Runs whose pieces start with "${prefix}": ${found.join(", ")}.` : ""} To delete some pieces of a run, pass their \`ids\`.`;
}
