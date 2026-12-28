import { effectiveLintConfig, readLintConfig, resolveRuleParams } from "@permitzip/bim-lint";
import { FOOTING_STEP_RULE_ID, footingStepLimits, FOOTING_STEPS_KEY, planFootingStep, stepsText, type FootingStep } from "@permitzip/bim-pack-structural";
import { fineLengthText, unitSystemOf, type Command } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorkingIfAny } from "./working";

interface PlanPoint {
  readonly x: Measure;
  readonly y: Measure;
}

/** What `building.footingStep` takes from the footing it builds with. */
export interface FootingStepBuilders {
  readonly footing: (ctx: ScriptContext, spec: {
    readonly level: string;
    readonly at: PlanPoint;
    readonly width?: Measure;
    readonly depth?: Measure;
    readonly outline?: readonly PlanPoint[];
    readonly thickness: Measure;
    readonly rotationDeg: number;
    readonly baseOffset: Measure;
    readonly mark?: string;
    readonly classId?: string;
    readonly values?: Readonly<Record<string, number | string | boolean>>;
  }) => string;
}

/**
 * building.footingStep: a continuous footing whose top of footing steps, built the way the typical footing step is
 * drawn. The higher footing's bottom drops in stages toward the riser and meets the lower footing's bottom; the last
 * drop is kept back from the riser. Every dimension it needs comes from `rise` and the typical step's limits, and a
 * value that would break a limit is refused with the limit named, so a step made here always meets them.
 */
export interface FootingStepSpec {
  readonly level: string;
  /** The first riser: the middle of the strip, where the top of footing first steps down. */
  readonly at: PlanPoint;
  /** Which way the strip runs from the higher footing to the lower one, degrees counter-clockwise from the plan's +x. */
  readonly towardLowDeg: number;
  /** The strip's width across its run. */
  readonly width: Measure;
  /** The footing's thickness T, the same either side of the riser. */
  readonly thickness: Measure;
  /** Top of footing of the higher footing, as an offset from the level (negative below it). */
  readonly highTop: Measure;
  /** How much lower the other footing's top of footing is in all. It steps down in equal risers that are each a whole number of masonry courses (8 in.). */
  readonly rise: Measure;
  /** How many drops the higher footing's bottom takes. Default two, or more when the rise needs them. */
  readonly stages?: number;
  /** How far the last drop is back from the riser. Give a positive length. Defaults to the configured minimum, or 8 in. when the minimum is zero. */
  readonly riserOffset?: Measure;
  /** Length of the higher footing from the riser. Default: past the first drop by 24 in. */
  readonly highLength?: Measure;
  /** Length of the lower footing from the riser. Default 4 ft. */
  readonly lowLength?: Measure;
  readonly mark?: string;
  readonly lowMark?: string;
}

export interface FootingStepResult {
  readonly highId: string;
  /** The footings between the first riser and the last, higher first. Empty when the top steps once. */
  readonly midIds: readonly string[];
  readonly lowId: string;
  readonly riseMm: number;
  /** Each drop in the higher footing's bottom, from the far one toward the riser, mm. */
  readonly dropsMm: readonly number[];
  /** Distance of each drop from the first riser, mm. */
  readonly stationsMm: readonly number[];
}

const OPTIONS = knownOptionKeys<FootingStepSpec>({ level: true, at: true, towardLowDeg: true, width: true, thickness: true, highTop: true, rise: true, stages: true, riserOffset: true, highLength: true, lowLength: true, mark: true, lowMark: true });

/** The most text a component stores in one value (the kernel's own limit), which a stepped bottom is written in. */
const STORED_TEXT_MAX = 400;
const MM_PER_IN = 25.4;
const DEFAULT_LOW_MM = 4 * 304.8;
const PAST_FIRST_DROP_MM = 24 * MM_PER_IN;

export function footingStep(ctx: ScriptContext, spec: FootingStepSpec, build: FootingStepBuilders): FootingStepResult {
  const fail = (m: string): never => {
    throw new ScriptRunError(`building.footingStep: ${m}`);
  };
  assertKnownOptions(spec, OPTIONS, "footingStep");
  const length = (m: Measure | undefined, what: string): number => {
    if (m === undefined) return fail(`${what} is needed.`);
    if (m.kind !== "length") return fail(`${what} is a length; the value given is a ${m.kind}.`);
    return Math.round(measureIn(m, "mm") * 1000) / 1000;
  };
  const units = onWorkingIfAny(ctx, unitSystemOf);
  const text = (mm: number) => (units ? fineLengthText(mm, units) : `${Math.round((mm / MM_PER_IN) * 100) / 100} in.`);
  const widthMm = length(spec.width, "The strip width");
  const thicknessMm = length(spec.thickness, "The thickness");
  const riseMm = length(spec.rise, "The rise");
  const topMm = length(spec.highTop, "The top of footing");
  if (!(widthMm > 0)) fail("the strip width must be greater than zero.");
  if (!(thicknessMm > 0)) fail("the thickness must be greater than zero.");
  if (!Number.isFinite(spec.towardLowDeg)) fail("towardLowDeg is the direction the strip runs, in degrees.");
  const limits = onWorkingIfAny(ctx, (model) => footingStepLimits(resolveRuleParams(
    effectiveLintConfig(model, readLintConfig({ ruleset: "default" })), FOOTING_STEP_RULE_ID,
  )));
  const planned = planFootingStep({
    ...(limits ? { limits } : {}),
    riseMm,
    ...(spec.stages !== undefined ? { stages: spec.stages } : {}),
    ...(spec.riserOffset !== undefined ? { riserOffsetMm: length(spec.riserOffset, "The riser offset") } : {}),
  });
  if (!planned.ok) return fail(`${planned.reason}.`);
  const { plan } = planned;
  const first = plan.stationsMm[0] ?? 0;
  const highMm = spec.highLength === undefined ? first + PAST_FIRST_DROP_MM : length(spec.highLength, "The higher footing's length");
  const lowMm = spec.lowLength === undefined ? DEFAULT_LOW_MM : length(spec.lowLength, "The lower footing's length");
  if (!(highMm > first + 1)) fail(`the higher footing is ${text(highMm)} long, which does not reach past its first drop at ${text(first)} from the riser. Make it longer.`);
  if (!(lowMm > 0)) fail("the lower footing's length must be greater than zero.");
  const rad = (spec.towardLowDeg * Math.PI) / 180;
  const dir = { x: Math.cos(rad), y: Math.sin(rad) };
  const riser = { x: length(spec.at.x, "The riser x"), y: length(spec.at.y, "The riser y") };
  const mm = (v: number): Measure => measure("length", v, "mm");
  const at = (alongMm: number) => ({ x: mm(riser.x + dir.x * alongMm), y: mm(riser.y + dir.y * alongMm) });
  const strip = (fromMm: number, toMm: number, topOffsetMm: number, extra: { mark?: string; thicknessMm: number; outline?: readonly PlanPoint[]; values?: Readonly<Record<string, number | string | boolean>> }): string =>
    build.footing(ctx, {
      level: spec.level,
      at: at((fromMm + toMm) / 2),
      ...(extra.outline ? { outline: extra.outline } : { width: mm(toMm - fromMm), depth: mm(widthMm) }),
      thickness: mm(extra.thicknessMm),
      // A continuous footing: the class that holds a stepped bottom's description.
      classId: "struct.footing",
      rotationDeg: spec.towardLowDeg,
      baseOffset: mm(topOffsetMm),
      ...(extra.mark ? { mark: extra.mark } : {}),
      ...(extra.values ? { values: extra.values } : {}),
    });
  // The higher footing is one footing with a stepped bottom: the whole strip at the thickness, and a deeper piece from each
  // drop to the riser. Its corners are in the footing's own frame, x along the run from the riser end back.
  const half = highMm / 2;
  const hw = widthMm / 2;
  const corner = (x: number, y: number): PlanPoint => ({ x: mm(x), y: mm(y) });
  const rect = (fromX: number, toX: number) => [{ x: fromX, y: -hw }, { x: toX, y: -hw }, { x: toX, y: hw }, { x: fromX, y: hw }];
  const steps: FootingStep[] = [{ thicknessMm: thicknessMm, outlines: [rect(-half, half)] }];
  let depthMm = thicknessMm;
  for (const [i, station] of plan.stationsMm.entries()) {
    depthMm += plan.dropsMm[i] ?? 0;
    steps.push({ thicknessMm: depthMm, outlines: [rect(half - station, half)] });
  }
  const stepsStored = stepsText(steps);
  if (stepsStored.length > STORED_TEXT_MAX) {
    fail(`a step of ${text(riseMm)} in ${plan.dropsMm.length} drops can't be stored yet: the footing's stepped bottom is written as text, and a footing holds ${STORED_TEXT_MAX} characters of it (this needs ${stepsStored.length}). Use fewer stages, or build the step in two runs.`);
  }
  const highId = strip(-highMm, 0, topMm, {
    thicknessMm: depthMm,
    outline: rect(-half, half).map((q) => corner(q.x, q.y)),
    ...(spec.mark ? { mark: spec.mark } : {}),
  });
  // Written after the footing is made, as `joinFootings` writes it: creating a footing holds a value to 400 characters, and a stepped bottom can be longer.
  ctx.edit({ type: "set_element_values", elementIds: [highId], values: { [FOOTING_STEPS_KEY]: stepsStored } } as Command);
  // The top steps down in as many risers as the bottom has drops. Between two risers the footing's top is one drop lower than the
  // last and its bottom is already at the deepest drop, so it is thicker than T by the drops still to come; after the last it is T.
  const stages = plan.dropsMm.length;
  const drop = riseMm / stages;
  const midIds: string[] = [];
  let riserMm = 0;
  for (const [i, run] of plan.topRunsMm.entries()) {
    const k = i + 1;
    midIds.push(strip(riserMm, riserMm + run, topMm - k * drop, { thicknessMm: thicknessMm + (stages - k) * drop, ...(spec.mark ? { mark: `${spec.mark}-${k}` } : {}) }));
    riserMm += run;
  }
  // The last footing is the same thickness T with its top `rise` lower, so its bottom meets the deepest drop.
  const lowId = strip(riserMm, riserMm + lowMm, topMm - riseMm, { thicknessMm, ...(spec.lowMark ? { mark: spec.lowMark } : {}) });
  return { highId, midIds, lowId, riseMm, dropsMm: plan.dropsMm, stationsMm: plan.stationsMm };
}
