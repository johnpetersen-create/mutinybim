// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { clip, feet, growAabb, type LintElementKind, type RuleContext, type RuleDef } from "@permitzip/bim-lint";
import { BARRIER_KINDS, BARRIER_LAP_KIND, BARRIER_PIECE_KIND, readBarrierLap } from "./records";
import { barriersOf, CONTACT_MM, mayPassThrough, PASSING_KINDS, penetrationFindings, type BarrierFinding, type BarrierRule } from "./solve";

/**
 * Checks on what keeps water and air out. They report what `solve.ts`
 * measured, on the record it is about, so a finding and `barriers.review`
 * can't disagree. A model with no barrier records runs none of them.
 */

/** Everything a piece's shape is read from. */
export const BARRIER_READS = [...BARRIER_KINDS, "part", "part_type", "wall", "slab", "opening", "level", "element_type", "service_catalog", "architecture.roof", "architecture.sweep"] as const satisfies readonly LintElementKind[];

const partialModelReadIssue: RuleDef["partialModelReadIssue"] = (_model, scope) => {
  const missing = BARRIER_READS.filter((kind) => !scope.holdsAll(kind));
  return missing.length > 0 ? `To check water and air barriers, include ${missing.join(", ")} in reads.kinds or set reads.all to true.` : null;
};

const placeOf = (ctx: RuleContext, elementId: string | undefined, at: { readonly x: number; readonly y: number; readonly z: number }) => {
  const el = elementId === undefined ? undefined : ctx.model.elements[elementId];
  return { level: el ? ctx.levelNameOf(el) : "", x_ft: feet(at.x, 2), y_ft: feet(at.y, 2), z_ft: feet(at.z, 2) };
};

const report = (ctx: RuleContext, f: BarrierFinding): void =>
  ctx.emit({ rule: f.rule, severity: f.severity, elementIds: [f.recordId, ...f.elementIds], ...(f.subject === undefined ? {} : { subject: f.subject }), at: placeOf(ctx, f.elementIds[0], f.at), message: clip(f.message, 240), fix: { tool: "bim_run_script", hint: f.hint } });

const shared = { version: 1, pack: "coordination", scope: "element", reads: BARRIER_READS, partialModelReadIssue } as const;

function barrierRule(id: BarrierRule, severity: RuleDef["severity"], title: string, more: Partial<RuleDef> = {}): RuleDef {
  return {
    ...shared, id, severity, title, kinds: BARRIER_KINDS, ...more,
    run: (ctx, el) => {
      for (const f of ctx.once("barriers.by_record", () => Map.groupBy(barriersOf(ctx.model).findings, (x) => x.recordId)).get(el.id) ?? []) {
        if (f.rule === id) report(ctx, f);
      }
    },
  };
}

const lapSays = (kinds: readonly LintElementKind[], silent: (el: BimElement) => boolean, words: (count: number) => string): Partial<RuleDef> => ({
  kinds, notChecked: { skips: (_model, el) => silent(el), words },
});

const GAP = barrierRule("barrier-gap", "error", "A gap in a water, air or vapor barrier");

export const BARRIER_RULES: readonly RuleDef[] = [
  barrierRule("barrier-reversed-lap", "error", "A lap that leads water behind the piece below"),
  barrierRule("barrier-short-lap", "error", "A lap shorter than the length stated for it", lapSays([BARRIER_LAP_KIND], (el) => readBarrierLap(el)?.requiredMm === null,
    (n) => `${n} barrier lap${n === 1 ? " has" : "s have"} no required length, so ${n === 1 ? "its length wasn't" : "their lengths weren't"} checked. State it, and who requires it, with barriers.lap`)),
  {
    ...GAP,
    // What passes through is found from the spatial index, so only bodies near a piece are read.
    reads: [...BARRIER_READS, ...PASSING_KINDS.filter((k) => k !== "part")],
    run: (ctx, el) => {
      GAP.run(ctx, el);
      if (el.kind !== (BARRIER_PIECE_KIND as string)) return;
      const solution = barriersOf(ctx.model);
      const piece = solution.byId.get(el.id);
      if (!piece?.element || piece.panels.length === 0) return;
      const seen = new Set<string>();
      for (const panel of piece.panels) {
        for (const body of ctx.bodiesNear(growAabb(panel.box, CONTACT_MM))) {
          const other = body.elementId ? ctx.model.elements[body.elementId] : undefined;
          if (!other || seen.has(other.id) || !mayPassThrough(solution, piece, other) || !ctx.coexists(piece.element.id, other.id)) continue;
          seen.add(other.id);
          for (const f of penetrationFindings(ctx.model, solution, piece, other, body.pieces())) report(ctx, f);
        }
      }
    },
  },
  barrierRule("barrier-edge-no-end", "warning", "A barrier edge with no lap and no stated end"),
  barrierRule("barrier-open-edge-uphill", "error", "An open barrier edge that faces uphill"),
  barrierRule("barrier-lap-not-sealed", "warning", "A lap that has to seal and doesn't", lapSays([BARRIER_LAP_KIND], (el) => readBarrierLap(el)?.bond === "",
    (n) => `${n} barrier lap${n === 1 ? " doesn't say how it is" : "s don't say how they are"} held, so whether ${n === 1 ? "it seals wasn't" : "they seal wasn't"} checked. Set bond with barriers.lap`)),
  barrierRule("barrier-drawn-other-way", "warning", "A lap modelled the other way round from how it is stated"),
  barrierRule("barrier-not-compatible", "error", "Two barrier materials stated not to touch", lapSays([BARRIER_LAP_KIND], (el) => readBarrierLap(el)?.compatible === null,
    (n) => `Nobody states whether the materials of ${n} barrier lap${n === 1 ? "" : "s"} may touch, so that wasn't checked`)),
  barrierRule("barrier-install-loop", "warning", "Barrier laps that can't be built in any order"),
  barrierRule("barrier-piece-missing", "error", "A barrier record about something that is gone"),
];
