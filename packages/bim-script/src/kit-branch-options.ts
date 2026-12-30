import { branchRoutes, pipeTakeoffs, pipeTurnAngles, resolveSegmentFlowSign, runLabel, serviceById, type RunSize } from "@permitzip/bim-kernel";
import type { Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

export interface BranchOptionsSpec {
  /** The straight piece the branch joins (its id). */
  readonly trunk: string;
  /** Where the branch pipe starts, in plan. */
  readonly from: { readonly x: Measure; readonly y: Measure };
  readonly size: RunSize;
  /** The way the pipe already heads at `from`, degrees counter-clockwise from east. Leave it out when it may leave any way. */
  readonly headingDeg?: number;
  /** The piece before an elbow, and the shortest piece after it. 12" when left out. */
  readonly leg?: Measure;
}

export interface BranchOption {
  /** Pass this to `routes.branch`. */
  readonly angleDeg: 45 | 90;
  /** The branch fitting made at that angle. */
  readonly fitting: string;
  /** The elbow on the way, or null when the pipe runs straight in. */
  readonly turnDeg: number | null;
  readonly bends: number;
  /** From the trunk out to `from`: pass these to `routes.branch`. */
  readonly points: readonly { readonly x: Measure; readonly y: Measure }[];
  readonly length: Measure;
}

export interface BranchOptions {
  /** Fewest bends first, then shortest. */
  readonly options: readonly BranchOption[];
  /** Every takeoff angle with no route here, and why. */
  readonly refused: readonly { readonly angleDeg: number; readonly fitting: string; readonly reason: string }[];
}

const KEYS = knownOptionKeys<BranchOptionsSpec>({ trunk: true, from: true, size: true, headingDeg: true, leg: true });
const len = (mm: number): Measure => ({ kind: "length", value: mm / 1000 });
const DEFAULT_LEG_MM = 304.8;

export function branchOptions(ctx: ScriptContext, spec: BranchOptionsSpec, mm: (v: Measure, what: string) => number): BranchOptions {
  assertKnownOptions(spec, KEYS, "routes.branchOptions");
  const { size } = spec;
  if (size.shape !== "pipe") throw new Error("routes.branchOptions reads pipe takeoffs: give a size from routes.pipe.");
  if (spec.headingDeg !== undefined && !Number.isFinite(spec.headingDeg)) throw new Error("headingDeg is a number of degrees counter-clockwise from east.");
  const minLegMm = spec.leg === undefined ? DEFAULT_LEG_MM : mm(spec.leg, "Leg");
  if (!(minLegMm > 0)) throw new Error("Give a leg longer than zero.");
  return onWorking(ctx, "routes.branchOptions", (model) => {
    const trunk = ctx.model.get(spec.trunk);
    if (trunk.kind !== "run_segment" || trunk.domain !== "pipe") throw new Error(`${spec.trunk} isn't a straight piece of pipe.`);
    const system = model.elements[trunk.systemId];
    if (system?.kind !== "mep_system") throw new Error(`Read mep_system to see what ${runLabel(model.elements, trunk)} carries.`);
    if (!serviceById(system.systemKind)) throw new Error(`No add-on here knows ${system.systemKind}.`);
    const [upstream, downstream] = resolveSegmentFlowSign(model.elements, trunk) === 1 ? [trunk.start, trunk.end] : [trunk.end, trunk.start];
    // routes.branch takes a 45° or a square takeoff.
    const takeoffs = pipeTakeoffs(system.systemKind, size).filter((t) => t.angleDeg === 45 || t.angleDeg === 90);
    const found = branchRoutes({
      trunk: { upstream, downstream },
      from: { x: mm(spec.from.x, "From x"), y: mm(spec.from.y, "From y") },
      ...(spec.headingDeg !== undefined ? { headingDeg: spec.headingDeg } : {}),
      takeoffs,
      turnAnglesDeg: pipeTurnAngles(system.systemKind, size),
      minLegMm,
    });
    return {
      options: found.options.map((o) => ({
        angleDeg: o.takeoff.angleDeg === 45 ? 45 : 90,
        fitting: o.takeoff.family,
        turnDeg: o.turnDeg,
        bends: o.turnDeg === null ? 0 : 1,
        points: o.points.map((p) => ({ x: len(p.x), y: len(p.y) })),
        length: len(o.lengthMm),
      })),
      refused: found.refused.map((r) => ({ angleDeg: r.takeoff.angleDeg, fitting: r.takeoff.family, reason: r.reason })),
    };
  });
}
