// SPDX-License-Identifier: Apache-2.0
import { movedRunLabels, type MovedRunLabel } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { livePlacements, planIn } from "./plan-annotations";
import { onCompleteWorking, onWorking } from "./working";

/** A run's own labels in one plan: where they print, never where the run is. */

export interface MoveRunLabelSpec {
  /** The plan, by id or name. Other views, and the run, stay as they are. */
  readonly view: string;
  /** The straight run the label belongs to (its id). */
  readonly run: string;
  /** The code in the line ("CW"): this far on paper along the pipe, toward its end; negative toward its start. */
  readonly code?: Measure;
  /**
   * The code off the pipe: this far on paper square to it, positive toward the top of the letters as they read (above a
   * level pipe, left of one that runs up the page). The line is drawn whole. 0 puts the code back in its line.
   */
  readonly aside?: Measure;
  /** Which code, counting from the run's start (1 is the first). Absent: every one on this run. */
  readonly which?: number;
  /** The size label beside the line: this far on paper to the right and up from its usual first spot. */
  readonly size?: { readonly right?: Measure; readonly up?: Measure };
}

export interface ResetRunLabelSpec {
  readonly view: string;
  /** Absent: every moved run label in the view. */
  readonly run?: string;
}

const MOVE_OPTIONS = knownOptionKeys<MoveRunLabelSpec>({ view: true, run: true, code: true, aside: true, which: true, size: true });
const SIZE_OPTIONS = knownOptionKeys<NonNullable<MoveRunLabelSpec["size"]>>({ right: true, up: true });
const RESET_OPTIONS = knownOptionKeys<ResetRunLabelSpec>({ view: true, run: true });

export function moveRunLabel(ctx: ScriptContext, spec: MoveRunLabelSpec): void {
  const what = "documents.moveRunLabel";
  assertKnownOptions(spec, MOVE_OPTIONS, what);
  if (spec.size) assertKnownOptions(spec.size, SIZE_OPTIONS, `${what} size`);
  if (spec.code === undefined && spec.aside === undefined && spec.size === undefined) throw new ScriptRunError(`${what} needs \`code\` (the letters, along the pipe), \`aside\` (the letters, off the pipe) or \`size\` (the size beside it): how far to move it on paper.`);
  if (spec.which !== undefined && (!Number.isInteger(spec.which) || spec.which < 1)) throw new ScriptRunError(`${what}: \`which\` counts the codes from the run's start: 1, 2, 3.`);
  if (spec.which !== undefined && spec.code === undefined && spec.aside === undefined) throw new ScriptRunError(`${what}: \`which\` picks a code, so give \`code\` or \`aside\` too.`);
  const { viewId, moves } = onWorking(ctx, what, (model) => {
    const view = planIn(model, spec.view, what);
    if (model.elements[spec.run]?.kind !== "run_segment") throw new ScriptRunError(`${what}: "${spec.run}" ${model.elements[spec.run] ? "isn't a straight run" : "isn't in what the script reads"}. Name the run segment whose label it is.`);
    return { viewId: view.id, moves: livePlacements(ctx, model, "run_segment", view.props?.runLabelMoves) };
  });
  const was = moves[spec.run] ?? {};
  const moved = (by: Measure | undefined, old: Readonly<Record<string, number>> | undefined) => (by === undefined ? old : spec.which === undefined ? { all: measureIn(by, "mm") } : { ...old, [spec.which - 1]: measureIn(by, "mm") });
  const code = moved(spec.code, was.code);
  const aside = moved(spec.aside, was.aside);
  const size = spec.size === undefined ? was.size : { x: spec.size.right ? measureIn(spec.size.right, "mm") : 0, y: spec.size.up ? measureIn(spec.size.up, "mm") : 0 };
  ctx.edit({ type: "set_view_properties", viewId, props: { runLabelMoves: { ...moves, [spec.run]: { ...(code ? { code } : {}), ...(aside ? { aside } : {}), ...(size ? { size } : {}) } } } });
}

export function resetRunLabel(ctx: ScriptContext, spec: ResetRunLabelSpec): readonly string[] {
  const what = "documents.resetRunLabel";
  assertKnownOptions(spec, RESET_OPTIONS, what);
  const { viewId, moves } = onWorking(ctx, what, (model) => {
    const view = planIn(model, spec.view, what);
    return { viewId: view.id, moves: livePlacements(ctx, model, "run_segment", view.props?.runLabelMoves) };
  });
  const put = spec.run === undefined ? Object.keys(moves) : moves[spec.run] ? [spec.run] : [];
  if (put.length === 0) return [];
  ctx.edit({ type: "set_view_properties", viewId, props: { runLabelMoves: Object.fromEntries(Object.entries(moves).filter(([id]) => !put.includes(id))) } });
  return put;
}

/** The run labels a person moved in one plan, and whether each prints: `movedRunLabels` over what the script reads. */
export function runLabelMoves(ctx: ScriptContext, spec: { readonly view: string }): readonly MovedRunLabel[] {
  const what = "documents.runLabelMoves";
  assertKnownOptions(spec, knownOptionKeys<{ readonly view: string }>({ view: true }), what);
  return onCompleteWorking(ctx, what, (model) => movedRunLabels(model, planIn(model, spec.view, what)));
}
