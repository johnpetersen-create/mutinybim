// SPDX-License-Identifier: Apache-2.0
import { quantityText, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { RoofTrussFit } from "../wood-roof/roof-framing-from-model";
import type { TrussReactionCase, WoodTrussData } from "../wood-truss";
import { byCase, type CaseForces, type Target, type TransferCase, type TrussNode } from "./transfer-engine";

/**
 * A truss's reactions as its supplier states them, checked for what can be
 * checked without designing the truss, and turned into what the gravity path
 * carries. Nothing is worked out in the supplier's place: a truss whose
 * reactions aren't given case by case is refused.
 *
 * The checks: every bearing states every case any of them states; a case's
 * horizontal reactions balance unless it is wind; the cases, combined, don't
 * pass the largest reaction the drawing also states; and the cases add up to
 * the drawing's own design loads over the truss's length and spacing.
 */

export interface TrussFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string }

/** Rounding on a shop drawing, and the panel-point arithmetic behind it. */
const LOAD_MATCH = 0.1;
const RESULTANT_N = 20;

const caseName = (c: TransferCase) => c.replace("_", " ");

/** The drawing's own pressures as total vertical load, by case: over the truss's whole level length and one spacing. */
function fromDesignLoads(d: WoodTrussData): Partial<Record<TransferCase, number>> {
  const l = d.designLoads;
  if (!l || !d.spacingMm || d.plies > 1) return {};
  const xs = Object.values(d.points).map(([x]) => x);
  const top = Math.max(...xs) - Math.min(...xs);
  const out: Partial<Record<TransferCase, number>> = {};
  const n = (pa: number, length: number) => (pa * length * (d.spacingMm as number)) / 1e6;
  if (l.topDeadPa !== undefined && l.bottomDeadPa !== undefined) out.dead = n(l.topDeadPa, top) + n(l.bottomDeadPa, d.spanMm);
  if (l.topLivePa !== undefined) out.roof_live = n(l.topLivePa, top);
  if (l.topSnowPa !== undefined) out.snow = n(l.topSnowPa, top);
  if (l.bottomLivePa !== undefined) out.floor_live = n(l.bottomLivePa, d.spanMm);
  return out;
}

export function trussNodeOf(fit: RoofTrussFit, setId: string, targetOf: (wallId: string | null) => Target, units: UnitSystem): { readonly node: TrussNode | null; readonly findings: readonly TrussFinding[] } {
  const d = fit.data;
  const name = `Truss ${fit.partId} (${fit.mark})`;
  const f = (n: number) => quantityText(units, "force", n);
  const findings: TrussFinding[] = [];
  const all = new Set<TrussReactionCase>(d.bearings.flatMap((b) => (b.cases ?? []).map((c) => c.case)));
  if (all.size === 0) {
    const combined = d.bearings.some((b) => b.downN !== undefined || b.upliftN !== undefined);
    findings.push({ code: "truss-reactions-missing", severity: "error", message: `${name} states no reactions case by case${combined ? ", only the largest of its combinations, which can't be combined again with the rest of the house" : ""}: it carries nothing here. Enter the supplier's dead, live, snow and wind reactions at each bearing.` });
    return { node: null, findings };
  }
  if (!d.source) findings.push({ code: "truss-source", severity: "error", message: `${name} states reactions with no source: name the drawing they were read from.` });
  if (!d.supplier?.revision) findings.push({ code: "truss-revision", severity: "warning", message: `${name} doesn't say which revision of the supplier's drawing its reactions are from: a later one can't be told from it.` });
  if (!all.has("dead")) findings.push({ code: "truss-case-missing", severity: "error", message: `${name} states no dead load reaction.` });
  const bearings = d.bearings.map((b, i) => {
    const given = b.cases ?? [];
    const twice = given.filter((c, k) => given.findIndex((x) => x.case === c.case) !== k).map((c) => caseName(c.case));
    if (twice.length) findings.push({ code: "truss-case-twice", severity: "error", message: `${name} bearing ${b.id} states ${[...new Set(twice)].join(" and ")} twice: it would be counted twice.` });
    const missing = [...all].filter((c) => !given.some((x) => x.case === c));
    if (missing.length) findings.push({ code: "truss-case-missing", severity: "error", message: `${name} bearing ${b.id} states no ${missing.map(caseName).join(", ")} reaction, though another bearing does: state it, even as 0.` });
    const wrongSign = given.filter((c) => c.case === "wind_up" && c.verticalN > 0).map((c) => caseName(c.case));
    if (wrongSign.length) findings.push({ code: "truss-case-sign", severity: "error", message: `${name} bearing ${b.id}: wind up is a downward force here. An uplift reaction is negative.` });
    const of = (k: "verticalN" | "horizontalN"): CaseForces => byCase((c) => given.find((x) => x.case === c)?.[k] ?? 0);
    const load = of("verticalN");
    const at = fit.bearings[i];
    if (b.downN !== undefined) {
      const least = load.dead + Math.max(0, load.floor_live, load.roof_live, load.snow);
      if (least > b.downN * 1.02 + RESULTANT_N) findings.push({ code: "truss-reactions-disagree", severity: "warning", message: `${name} bearing ${b.id}: its cases add to ${f(least)} under dead plus one live load, more than the largest reaction it also states, ${f(b.downN)}. One of them is from another drawing or revision.` });
    }
    return { id: b.id, at: at?.at ?? ({ x: 0, y: 0 } as Vec2), z: at?.zMm ?? 0, target: targetOf(at?.on ?? null), load, horizontal: of("horizontalN") };
  });
  for (const c of all) {
    const h = bearings.reduce((s, b) => s + b.horizontal[c], 0);
    const size = bearings.reduce((s, b) => s + Math.abs(b.horizontal[c]), 0);
    if (c !== "wind_down" && c !== "wind_up" && Math.abs(h) > Math.max(RESULTANT_N, size * 0.02)) findings.push({ code: "truss-not-in-equilibrium", severity: "error", message: `${name}: its ${caseName(c)} horizontal reactions add to ${f(h)}, and gravity load has no horizontal part for them to balance.` });
    if (size > RESULTANT_N) findings.push({ code: "truss-horizontal", severity: "warning", message: `${name} pushes sideways on its bearings under ${caseName(c)} (${bearings.filter((b) => Math.abs(b.horizontal[c]) > 1).map((b) => `${f(b.horizontal[c])} at ${b.id}`).join(", ")}). The gravity path carries vertical load only: carry this through the bearing connections into the lateral system.` });
  }
  const expected = fromDesignLoads(d);
  for (const [c, n] of Object.entries(expected) as [TransferCase, number][]) {
    if (!all.has(c)) { if (n > RESULTANT_N) findings.push({ code: "truss-case-missing", severity: "error", message: `${name}'s design loads include ${caseName(c)}, and its reactions don't.` }); continue; }
    const sum = bearings.reduce((s, b) => s + b.load[c], 0);
    if (Math.abs(sum - n) > Math.max(RESULTANT_N, n * LOAD_MATCH)) findings.push({ code: "truss-not-in-equilibrium", severity: "warning", message: `${name}: its ${caseName(c)} reactions add to ${f(sum)}, and the drawing's own design loads over its length and spacing come to ${f(n)}. Check the spacing, the loads and the revision.` });
  }
  if (findings.some((x) => x.severity === "error")) return { node: null, findings };
  return { node: { kind: "truss", id: fit.partId, label: fit.mark, setId, topZ: Math.max(...bearings.map((b) => b.z)), concentrated: fit.plies > 1, bearings }, findings };
}

/** Every case any of a set's trusses states: one that leaves out a case the others state is short of load. */
export function trussCasesDiffer(nodes: readonly TrussNode[], fits: readonly RoofTrussFit[]): string | null {
  const cases = (id: string) => new Set((fits.find((x) => x.partId === id)?.data.bearings ?? []).flatMap((b) => (b.cases ?? []).map((c) => c.case)));
  const all = new Set(nodes.flatMap((n) => [...cases(n.id)]));
  const short = nodes.filter((n) => [...all].some((c) => !cases(n.id).has(c)));
  return short.length ? `${short.slice(0, 4).map((n) => n.label).join(", ")}${short.length > 4 ? ` and ${short.length - 4} more` : ""} state fewer load cases than the other trusses (${[...all].map(caseName).join(", ")})` : null;
}
