// SPDX-License-Identifier: Apache-2.0
import type { ModelState, RunLabelMove, ViewElement } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/** A run's own labels in one plan: where they print, never where the run is. */

export interface MoveRunLabelSpec {
  /** The plan, by id or name. Other views, and the run, stay as they are. */
  readonly view: string;
  /** The straight run the label belongs to (its id). */
  readonly run: string;
  /** The code in the line ("CW"): this far on paper along the pipe, toward its end; negative toward its start. */
  readonly code?: Measure;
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

const MOVE_OPTIONS = knownOptionKeys<MoveRunLabelSpec>({ view: true, run: true, code: true, which: true, size: true });
const SIZE_OPTIONS = knownOptionKeys<NonNullable<MoveRunLabelSpec["size"]>>({ right: true, up: true });
const RESET_OPTIONS = knownOptionKeys<ResetRunLabelSpec>({ view: true, run: true });

function planIn(model: Pick<ModelState, "elements">, ref: string, what: string): ViewElement {
  const direct = model.elements[ref];
  const key = ref.trim().toLowerCase();
  const view = direct?.kind === "view" ? direct : Object.values(model.elements).find((e): e is ViewElement => e.kind === "view" && !e.deleted && e.name.trim().toLowerCase() === key);
  if (!view) throw new ScriptRunError(`${what}: no view "${ref}" in what the script reads. Give its id, or add "view" to reads.kinds.`);
  return view;
}

/** The view's moves less those of runs that are gone. */
function liveMoves(model: Pick<ModelState, "elements">, view: ViewElement): Record<string, RunLabelMove> {
  return Object.fromEntries(Object.entries(view.props?.runLabelMoves ?? {}).filter(([id]) => model.elements[id]?.kind === "run_segment"));
}

export function moveRunLabel(ctx: ScriptContext, spec: MoveRunLabelSpec): void {
  const what = "documents.moveRunLabel";
  assertKnownOptions(spec, MOVE_OPTIONS, what);
  if (spec.size) assertKnownOptions(spec.size, SIZE_OPTIONS, `${what} size`);
  if (spec.code === undefined && spec.size === undefined) throw new ScriptRunError(`${what} needs \`code\` (the letters in the line) or \`size\` (the size beside it): how far to move it on paper.`);
  if (spec.which !== undefined && (!Number.isInteger(spec.which) || spec.which < 1)) throw new ScriptRunError(`${what}: \`which\` counts the codes from the run's start: 1, 2, 3.`);
  if (spec.which !== undefined && spec.code === undefined) throw new ScriptRunError(`${what}: \`which\` picks a code, so give \`code\` too.`);
  const { viewId, moves } = onWorking(ctx, what, (model) => {
    const view = planIn(model, spec.view, what);
    if (model.elements[spec.run]?.kind !== "run_segment") throw new ScriptRunError(`${what}: "${spec.run}" ${model.elements[spec.run] ? "isn't a straight run" : "isn't in what the script reads"}. Name the run segment whose label it is.`);
    return { viewId: view.id, moves: liveMoves(model, view) };
  });
  const was = moves[spec.run] ?? {};
  const code = spec.code === undefined ? was.code : spec.which === undefined ? { all: measureIn(spec.code, "mm") } : { ...was.code, [spec.which - 1]: measureIn(spec.code, "mm") };
  const size = spec.size === undefined ? was.size : { x: spec.size.right ? measureIn(spec.size.right, "mm") : 0, y: spec.size.up ? measureIn(spec.size.up, "mm") : 0 };
  ctx.edit({ type: "set_view_properties", viewId, props: { runLabelMoves: { ...moves, [spec.run]: { ...(code ? { code } : {}), ...(size ? { size } : {}) } } } });
}

export function resetRunLabel(ctx: ScriptContext, spec: ResetRunLabelSpec): readonly string[] {
  const what = "documents.resetRunLabel";
  assertKnownOptions(spec, RESET_OPTIONS, what);
  const { viewId, moves } = onWorking(ctx, what, (model) => {
    const view = planIn(model, spec.view, what);
    return { viewId: view.id, moves: liveMoves(model, view) };
  });
  const put = spec.run === undefined ? Object.keys(moves) : moves[spec.run] ? [spec.run] : [];
  if (put.length === 0) return [];
  ctx.edit({ type: "set_view_properties", viewId, props: { runLabelMoves: Object.fromEntries(Object.entries(moves).filter(([id]) => !put.includes(id))) } });
  return put;
}
