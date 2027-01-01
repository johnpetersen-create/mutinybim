// SPDX-License-Identifier: Apache-2.0
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { livePlacements, planIn } from "./plan-annotations";
import { onWorking } from "./working";

/** Doors' and windows' own marks in one plan: where each prints and whether it does, never the door or its stored mark. */

export interface PlaceOpeningMarkSpec {
  /** The plan, by id or name. Other views stay as they are. */
  readonly view: string;
  /** The doors and windows whose marks these are (their ids). */
  readonly openings: string | readonly string[];
  /** Paper distance to the right of where the plan prints the mark by itself; negative is left. */
  readonly right?: Measure;
  /** Paper distance up; negative is down. */
  readonly up?: Measure;
  /** With several openings: each further one, in the order given, moves this much further up. */
  readonly stagger?: Measure;
  /** True leaves the marks off this plan, false prints them again. The doors and windows still draw. */
  readonly hidden?: boolean;
}

export interface ResetOpeningTagsSpec {
  readonly view: string;
  /** Absent: every mark moved or hidden in the view. */
  readonly openings?: string | readonly string[];
}

const PLACE_OPTIONS = knownOptionKeys<PlaceOpeningMarkSpec>({ view: true, openings: true, right: true, up: true, stagger: true, hidden: true });
const RESET_OPTIONS = knownOptionKeys<ResetOpeningTagsSpec>({ view: true, openings: true });

const idsOf = (openings: string | readonly string[]): readonly string[] => [...new Set(typeof openings === "string" ? [openings] : openings)];

export function placeOpeningMark(ctx: ScriptContext, spec: PlaceOpeningMarkSpec): void {
  const what = "documents.placeOpeningMark";
  assertKnownOptions(spec, PLACE_OPTIONS, what);
  const moves = spec.right !== undefined || spec.up !== undefined || spec.stagger !== undefined;
  if (!moves && spec.hidden === undefined) throw new ScriptRunError(`${what} needs \`right\`, \`up\` or \`stagger\` (how far to move the mark on paper), or \`hidden\`.`);
  const ids = idsOf(spec.openings);
  if (ids.length === 0) throw new ScriptRunError(`${what}: name at least one door or window in \`openings\`.`);
  const { viewId, marks } = onWorking(ctx, what, (model) => {
    const view = planIn(model, spec.view, what);
    for (const id of ids) {
      const el = model.elements[id];
      if (el?.kind !== "opening") throw new ScriptRunError(`${what}: "${id}" ${el ? "isn't a door or window in a wall, so it prints no such mark" : "isn't in what the script reads"}. Name the door or window whose mark it is.`);
    }
    return { viewId: view.id, marks: livePlacements(ctx, model, "opening", view.props?.openingMarks) };
  });
  const mm = (m: Measure | undefined): number => (m ? measureIn(m, "mm") : 0);
  ids.forEach((id, i) => {
    const was = marks[id];
    const move = moves ? { x: mm(spec.right), y: mm(spec.up) + i * mm(spec.stagger) } : was?.move;
    const hidden = spec.hidden ?? was?.hidden ?? false;
    // Shown again and never moved is how the plan prints it by itself.
    if (hidden || move) marks[id] = { ...(hidden ? { hidden: true as const } : {}), ...(move ? { move } : {}) };
    else delete marks[id];
  });
  ctx.edit({ type: "set_view_properties", viewId, props: { openingMarks: marks } });
}

export function resetOpeningTags(ctx: ScriptContext, spec: ResetOpeningTagsSpec): readonly string[] {
  const what = "documents.resetOpeningTags";
  assertKnownOptions(spec, RESET_OPTIONS, what);
  const { viewId, marks } = onWorking(ctx, what, (model) => {
    const view = planIn(model, spec.view, what);
    return { viewId: view.id, marks: livePlacements(ctx, model, "opening", view.props?.openingMarks) };
  });
  const put = spec.openings === undefined ? Object.keys(marks) : idsOf(spec.openings).filter((id) => Object.hasOwn(marks, id));
  if (put.length === 0) return [];
  for (const id of put) delete marks[id];
  ctx.edit({ type: "set_view_properties", viewId, props: { openingMarks: marks } });
  return put;
}
