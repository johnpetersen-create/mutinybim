import { commandSchema, executeCommand, pipeInvertMm, pipeSlopeDownstream, runHeightMm, withUpgradePolicy, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { slopeInPerFt, type SlopeRunOptions } from "./kit-routes";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { slopeCommand, slopeOrder } from "./slope-steps";
import { hasSliceFeature, onWorking, sliceOf } from "./working";

type End = "start" | "end";

/** One piece's heights at both ends, as model elevations (level elevation plus the stored height). */
export interface PipeGradeFrame {
  readonly centreline: Readonly<Record<End, Measure>>;
  /** Centreline less half the listed bore (the inset the plumbing diagram uses). Null when the bore isn't listed. */
  readonly invert: Readonly<Record<End, Measure>> | null;
  /** Signed fall toward the piece's downstream end: positive falls, negative rises. */
  readonly fall: Measure;
  /** Signed slope toward the downstream end, in in/ft. */
  readonly slope: Measure;
}

export interface PipeGradePiece {
  readonly segmentId: string;
  /** The piece's low (drainage) end after grading. */
  readonly downstream: End;
  /** The end its grading step held: the downstream end with `keep: "downstream"`, the other with `"upstream"`. */
  readonly held: End;
  /** False when the piece already had the slope (`routes.slope` leaves it alone; it can still move with a neighbour). */
  readonly graded: boolean;
  readonly before: PipeGradeFrame;
  readonly after: PipeGradeFrame;
}

/** One outer end of the chain, before and after. */
export interface PipeGradeChainEnd {
  readonly segmentId: string;
  readonly end: End;
  readonly centreline: { readonly before: Measure; readonly after: Measure };
  readonly invert: { readonly before: Measure; readonly after: Measure } | null;
}

export type PipeGradePreview =
  | { readonly status: "refused" | "not_checked"; readonly reason: string; readonly elementIds: readonly string[] }
  | {
      readonly status: "previewed";
      readonly keep: "downstream" | "upstream";
      readonly slope: Measure;
      readonly chain: {
        /** The end that holds its height: the drainage end with `keep: "downstream"`, the far end with `"upstream"`. */
        readonly fixed: PipeGradeChainEnd;
        readonly free: PipeGradeChainEnd;
        /** Signed fall from the chain's far (upstream) end to its drainage end. */
        readonly fall: { readonly before: Measure; readonly after: Measure };
      };
      /** Level pieces in the order given (plumb pieces are passed over, as `routes.slope` does). */
      readonly pieces: readonly PipeGradePiece[];
      /** What `routes.slope` with the same options returns. */
      readonly gradedIds: readonly string[];
      /** Every element the grade moves: the pieces, risers that stretch, fittings that ride along. */
      readonly changedIds: readonly string[];
      /** Says which pieces have no listed bore and so no invert. Absent when every invert is known. */
      readonly note?: string;
    };

const OPTIONS = knownOptionKeys<SlopeRunOptions>({ segments: true, slope: true, toward: true, keep: true });
const length = (mm: number) => measure("length", Math.round(mm * 1000) / 1000, "mm");
const mmOf = (m: Measure) => measureIn(m, "mm");
const opposite = (end: End): End => end === "start" ? "end" : "start";
const plan = (seg: RunSegment) => Math.hypot(seg.start.x - seg.end.x, seg.start.y - seg.end.y);
const stop = (status: "refused" | "not_checked", reason: string, elementIds: readonly string[] = []): PipeGradePreview => ({ status, reason, elementIds });

function heightMm(model: ModelState, seg: RunSegment, end: End): number {
  return runHeightMm(model.elements, seg.levelId, seg[end].z);
}

function frame(model: ModelState, seg: RunSegment, downstream: End): PipeGradeFrame {
  const invertStart = pipeInvertMm(model.elements, seg, "start");
  const invertEnd = pipeInvertMm(model.elements, seg, "end");
  const start = heightMm(model, seg, "start"), end = heightMm(model, seg, "end");
  const fall = heightMm(model, seg, opposite(downstream)) - heightMm(model, seg, downstream);
  return {
    centreline: { start: length(start), end: length(end) },
    invert: invertStart === null || invertEnd === null ? null : { start: length(invertStart), end: length(invertEnd) },
    fall: length(fall),
    slope: measure("slope", Math.round((fall / plan(seg)) * 12 * 1e4) / 1e4, "in/ft"),
  };
}

/** Whether two listed pieces meet through native links: directly, or through fittings and plumb pieces not in the list. */
function joined(model: ModelState, from: string, to: string, listed: ReadonlySet<string>): boolean {
  const neighbours = (id: string): string[] => {
    const el = model.elements[id];
    const ids: (string | undefined)[] = el?.kind === "run_segment" ? [el.links.start?.elementId, el.links.end?.elementId, ...el.branches]
      : el?.kind === "run_fitting" ? [...el.ports.map((p) => p.link?.elementId), el.host?.segmentId] : [];
    return ids.filter((x): x is string => !!x);
  };
  let frontier = [from];
  const seen = new Set(frontier);
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const n of neighbours(id)) {
        if (n === to) return true;
        if (seen.has(n) || listed.has(n)) continue;
        seen.add(n);
        const el = model.elements[n];
        const passable = el?.kind === "run_fitting" || (el?.kind === "run_segment" && plan(el) < 1);
        if (passable) next.push(n);
      }
    }
    frontier = next;
  }
  return false;
}

/**
 * Rehearse `routes.slope` with the same options on a copy of the working model and report the heights it leaves.
 * Changes nothing: to grade, call `routes.slope` with the same options.
 */
export function previewPipeGrade(ctx: ScriptContext, opts: SlopeRunOptions): PipeGradePreview {
  assertKnownOptions(opts, OPTIONS, "plumbing.previewPipeGrade");
  if (!Array.isArray(opts?.segments) || opts.segments.length === 0) {
    return stop("refused", "Give the pipe pieces in the order the run drains, the one at the stack or drain first.");
  }
  if (opts.keep !== undefined && opts.keep !== "downstream" && opts.keep !== "upstream") return stop("refused", "keep is \"downstream\" or \"upstream\".");
  if (opts.toward !== undefined && opts.toward !== "start" && opts.toward !== "end") return stop("refused", "toward is \"start\" or \"end\".");
  let inPerFt: number;
  try {
    inPerFt = slopeInPerFt(opts.slope);
  } catch (e) {
    return stop("refused", e instanceof Error ? e.message : String(e));
  }
  const keep = opts.keep ?? "downstream";
  const slice = sliceOf(ctx);
  if (slice && (slice.complete !== true || slice.areaOnly)) {
    return stop("not_checked", "A grade moves what is joined beyond each piece. Set reads: { all: true } so every element it moves is read.");
  }
  return onWorking(ctx, "plumbing.previewPipeGrade", (model): PipeGradePreview => {
    for (const id of opts.segments) {
      const el = model.elements[id];
      if (!el) return stop("not_checked", `${id} wasn't read. Give run_segment ids of the pipe to grade.`, [id]);
      if (el.kind !== "run_segment" || el.domain !== "pipe" || el.size.shape !== "pipe" || el.flex) {
        return stop("refused", `${id} isn't a straight pipe piece; give the run's straight pipe pieces.`, [id]);
      }
    }
    const read = (id: string) => model.elements[id] as RunSegment;
    let order;
    try {
      order = slopeOrder(opts.segments, read, opts.toward, keep);
    } catch (e) {
      if (e instanceof ScriptRunError) return stop("refused", e.message.replace(/^routes\.slope: /, ""), opts.segments);
      throw e;
    }
    // Drain order, plumb pieces dropped (slopeOrder reverses it for keep: "upstream").
    const level = keep === "downstream" ? order : [...order].reverse();
    const listed = new Set(level.map((s) => s.id));
    for (const [i, step] of level.entries()) {
      const prior = level[i - 1];
      if (!prior) continue;
      const a = prior.id, b = step.id;
      if (!joined(model, a, b, listed)) return stop("refused", `${b} isn't joined to ${a}. List pieces that meet end to end, through fittings or risers if any.`, [a, b]);
    }

    let candidate = model;
    const changed = new Set<string>();
    const gradedIds: string[] = [];
    const steps: { segmentId: string; downstream: End; graded: boolean }[] = [];
    for (const step of order) {
      const segment = candidate.elements[step.id] as RunSegment;
      const downstream = step.toward ?? pipeSlopeDownstream(candidate.elements, segment);
      const command = slopeCommand(segment, step, inPerFt, keep, downstream, candidate.settings.connectorToleranceMm);
      if (downstream === null) return stop("refused", `${step.id} could drain either way: what its two ends join doesn't agree. Give toward: "start" or "end".`, [step.id]);
      steps.push({ segmentId: step.id, downstream, graded: command !== null });
      if (!command) continue;
      const parsed = commandSchema.safeParse(command);
      if (!parsed.success) return stop("refused", parsed.error.issues.map((issue) => issue.message).join(" "), [step.id]);
      const result = withUpgradePolicy((feature) => hasSliceFeature(ctx, feature), () => executeCommand(candidate, parsed.data));
      if (!result.ok) return stop("refused", result.error.message, result.error.elementIds ?? [step.id]);
      for (const id of result.changedIds) changed.add(id);
      candidate = result.model;
      gradedIds.push(step.id);
    }

    if (keep === "upstream") steps.reverse();
    const pieces: PipeGradePiece[] = steps.map(({ segmentId, downstream, graded }) => ({
      segmentId, downstream, held: keep === "downstream" ? downstream : opposite(downstream), graded,
      before: frame(model, read(segmentId), downstream), after: frame(candidate, candidate.elements[segmentId] as RunSegment, downstream),
    }));

    const first = pieces[0], last = pieces[pieces.length - 1];
    if (!first || !last) return stop("refused", "Give at least one level pipe piece.", opts.segments);
    const outer = (piece: PipeGradePiece, end: End): PipeGradeChainEnd => {
      return { segmentId: piece.segmentId, end,
        centreline: { before: piece.before.centreline[end], after: piece.after.centreline[end] },
        invert: piece.before.invert && piece.after.invert ? { before: piece.before.invert[end], after: piece.after.invert[end] } : null };
    };
    const drain = outer(first, first.downstream);
    const far = outer(last, opposite(last.downstream));
    const fixed = keep === "downstream" ? drain : far;
    // The fixed end must stay open or on a fitting: holding it against another straight pipe would bend that pipe.
    const fixedLink = read(fixed.segmentId).links[fixed.end];
    const beyond = fixedLink ? model.elements[fixedLink.elementId] : undefined;
    if (beyond?.kind === "run_segment" && !listed.has(beyond.id) && plan(beyond) >= 1) {
      return stop("refused", `The fixed end of ${fixed.segmentId} joins pipe ${beyond.id} directly. Hold an end that is open or on a fitting, or include ${beyond.id} in the chain.`, [fixed.segmentId, beyond.id]);
    }
    if (Math.abs(measureIn(fixed.centreline.after, "mm") - measureIn(fixed.centreline.before, "mm")) > 0.01) {
      return stop("not_checked", `The grade moved the fixed end of ${fixed.segmentId}; it can't be reported as held.`, [fixed.segmentId]);
    }
    const unknown = pieces.filter((p) => p.before.invert === null).map((p) => p.segmentId);
    return {
      status: "previewed", keep, slope: measure("slope", inPerFt, "in/ft"),
      chain: {
        fixed, free: keep === "downstream" ? far : drain,
        fall: { before: length(mmOf(far.centreline.before) - mmOf(drain.centreline.before)), after: length(mmOf(far.centreline.after) - mmOf(drain.centreline.after)) },
      },
      pieces, gradedIds, changedIds: [...changed].sort(),
      ...(unknown.length ? { note: `No listed bore for ${unknown.join(", ")}, so ${unknown.length === 1 ? "its invert is" : "their inverts are"} not given (no wall thickness is assumed).` } : {}),
    };
  });
}
