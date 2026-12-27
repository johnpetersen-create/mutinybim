// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { recordsOfKinds, type ModelState } from "@permitzip/bim-kernel";
import { aabbOverlap, elementShape } from "@permitzip/bim-lint";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { BARRIER_READS } from "./rules";
import { barriersOf, mayPassThrough, PASSING_KINDS, penetrationFindings, type BarrierFinding } from "./solve";

/** What `barriers.review` returns: the answer the checks report from, as plain numbers in millimetres. */

const input = z.looseObject({ pieces: z.array(z.string()).optional() }).optional();

function penetrations(model: ModelState): BarrierFinding[] {
  const solution = barriersOf(model);
  const levels = new Map(recordsOfKinds(model.elements, ["level"]).flatMap((l) => (l.kind === "level" ? [[l.name, l.elevationMm] as const] : [])));
  return recordsOfKinds(model.elements, PASSING_KINDS).flatMap((el) => {
    const near = solution.pieces.filter((p) => p.panels.length > 0 && mayPassThrough(solution, p, el));
    const shape = near.length > 0 ? elementShape(model.elements, el, (name) => levels.get(name) ?? null) : null;
    return shape ? near.flatMap((p) => (p.panels.some((panel) => aabbOverlap(panel.box, shape.box)) ? penetrationFindings(model, solution, p, el, shape.pieces()) : [])) : [];
  });
}

export const BARRIER_READ: PackReadDef = {
  id: "architecture.barriers",
  label: "Barrier pieces, laps, install order and quantities",
  run: (model, raw, scope) => {
    const missing = BARRIER_READS.filter((k) => scope !== undefined && !scope.holdsAll(k));
    if (missing.length > 0) return { refused: `include ${missing.map((k) => `"${k}"`).join(", ")} in reads.kinds, or set reads.all to true, so a piece the script left out isn't read as a gap` };
    const parsed = input.safeParse(raw);
    if (!parsed.success) return { refused: "pieces is a list of barrier piece ids" };
    const solution = barriersOf(model);
    const asked = parsed.data?.pieces;
    const unknown = asked?.find((id) => !solution.byId.has(id));
    if (unknown !== undefined) return { refused: `${unknown} is not a barrier piece in this model` };
    const wanted = asked ? new Set(asked) : null;
    const has = (...ids: readonly string[]) => wanted === null || ids.some((id) => wanted.has(id));
    const laps = solution.laps.filter((l) => has(l.over.piece.id, l.under.piece.id));
    const records = new Set([...solution.pieces.map((p) => p.piece.id), ...laps.map((l) => l.record.id), ...solution.ends.filter((e) => has(e.piece)).map((e) => e.id)].filter((id) => !solution.byId.has(id) || has(id)));
    // Only what was asked to be loaded: a pipe the script left out is not a wall with no pipe through it.
    const unread = PASSING_KINDS.filter((k) => scope !== undefined && !scope.holdsAll(k));
    const through = unread.length > 0 ? [] : penetrations(model);
    return {
      pieces: solution.pieces.filter((p) => has(p.piece.id)).map((p) => ({
        id: p.piece.id, name: p.label, elementId: p.piece.elementId, ...(p.piece.layer === undefined ? {} : { layer: p.piece.layer }), bodies: [...p.piece.bodies],
        controls: [...p.piece.controls], material: p.material, thicknessMm: p.thicknessMm, areaMm2: p.panels.reduce((sum, panel) => sum + panel.areaMm2, 0),
        measured: p.problem === undefined, ...(p.problem === undefined ? {} : { problem: p.problem }),
      })),
      laps: laps.map(({ record: r, ...l }) => ({
        id: r.id, over: r.over, under: r.under, lapMm: l.lapMm, requiredMm: r.requiredMm, basis: r.basis, bond: r.bond, foldedBack: r.foldedBack,
        compatible: r.compatible, compatibleBasis: r.compatibleBasis, lies: l.lies, runMm: l.runMm, areaMm2: l.areaMm2,
      })),
      edges: solution.edges.filter((e) => has(e.piece)).map((e) => ({ ...e, ends: { ...e.ends } })),
      // Counted over the pieces asked for, so a part of a building's order still starts at 1.
      order: solution.order.filter((s) => has(s.pieceId)).map((s, i) => ({ ...s, step: i + 1 })),
      findings: [...solution.findings, ...through].filter((f) => wanted === null || records.has(f.recordId)).map((f) => ({
        rule: f.rule, severity: f.severity, recordId: f.recordId, elementIds: [...f.elementIds], at: { x: f.at.x, y: f.at.y, z: f.at.z }, message: f.message, fix: f.hint,
      })),
      notChecked: [
        ...solution.notChecked.filter((n) => wanted === null || records.has(n.recordId)).map((n) => ({ ...n })),
        ...(unread.length > 0 ? [{ what: "penetrations", recordId: "", message: `What passes through was not checked: include ${unread.join(", ")} in reads.kinds, or set reads.all to true` }] : []),
      ],
    };
  },
};
