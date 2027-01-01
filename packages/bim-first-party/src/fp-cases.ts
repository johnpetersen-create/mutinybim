// SPDX-License-Identifier: Apache-2.0
import { asElementId, canonicalJson, elementsOfKind, isLiveElement, type ModelState } from "@permitzip/bim-kernel";
import { snapshotDigestOf, studyAt } from "./fp-schedule";
import { readFpDevices } from "./fp-devices";

type Report = ReturnType<typeof studyAt>;
type Solved = Pick<Report, "entryPsi" | "totalGpm" | "audit">;

const outletMinimums = (solved: Solved) => new Map(solved.audit.outlets.map(h => [h.id, h] as const));
const governing = (solved: Solved) => solved.audit.criticalPaths.map(p => p.headId).sort();

/** The tree solver stops at one part in 1e9, or 1e-9 psi or gpm. A smaller difference is its rounding, not a change. */
const moved = (from: number, to: number) => Math.abs(to - from) <= 1e-9 * Math.max(1, Math.abs(from), Math.abs(to)) ? 0 : to - from;

/** Differences between two solved cases of one supply. An unknown supply value stays unknown. */
export function caseDelta(before: Solved, after: Solved) {
  const a = before.audit.supplyCurve, b = after.audit.supplyCurve;
  const entryPsi = moved(before.entryPsi, after.entryPsi), totalGpm = moved(before.totalGpm, after.totalGpm);
  // Available pressure follows from the flow, and the margin from both.
  const change = (x: number | null | undefined, y: number | null | undefined, still: boolean) => x == null || y == null ? null : still ? 0 : y - x;
  return {
    entryPsi, totalGpm,
    availablePsi: change(a?.availablePsi, b?.availablePsi, !totalGpm),
    marginPsi: change(a?.marginPsi, b?.marginPsi, !totalGpm && !entryPsi),
    governingChanged: canonicalJson(governing(before)) !== canonicalJson(governing(after)),
  };
}

/** Live parts of a type anywhere in the model. Changing the type changes all of them. */
export const partsOfType = (model: ModelState, typeId: string) =>
  elementsOfKind(model.elements, "part").filter(p => isLiveElement(p) && p.typeId === typeId).length;

/** OUT_OF_RANGE: the step was too small for the solver to measure, or the change per psi too large for a number. */
export type Withheld = "NO_MINIMUM_CHANGED" | "SHARED_TYPE" | "SEVERAL_CHANGES" | "BASELINE_REFUSED" | "OUT_OF_RANGE";

/**
 * Change per psi between two cases that differ only in minimum pressures, when
 * the one that moved is a single sprinkler's own. It is the slope between two
 * solved points, not a derivative.
 */
export function caseSensitivity(model: ModelState, before: Solved, after: Solved) {
  const withhold = (withheld: Withheld) => ({ sensitivity: null, withheld });
  const old = outletMinimums(before);
  const raised = after.audit.outlets.filter(h => old.get(h.id)?.minimumPsi !== h.minimumPsi);
  const head = raised[0], from = head && old.get(head.id);
  if (!head || !from) return withhold("NO_MINIMUM_CHANGED");
  if (raised.some(h => h.typeId !== head.typeId)) return withhold("SEVERAL_CHANGES");
  if (partsOfType(model, head.typeId) !== 1) return withhold("SHARED_TYPE");
  const delta = caseDelta(before, after);
  // Adding 0 turns the -0 of an unchanged answer over a lowered minimum into 0.
  const perPsi = (change: number) => change / (head.minimumPsi - from.minimumPsi) + 0;
  const sensitivity = {
    headId: head.id, typeId: head.typeId, fromPsi: from.minimumPsi, toPsi: head.minimumPsi,
    entryPsiPerPsi: perPsi(delta.entryPsi),
    gpmPerPsi: perPsi(delta.totalGpm),
    marginPsiPerPsi: delta.marginPsi === null ? null : perPsi(delta.marginPsi),
  };
  // A sprinkler that only comes level with the governing one, or drops below a tie, changes nothing: 0 is the answer.
  // One that governed alone, or that governed and still does, always moves it: 0 there is a step too small to measure.
  const led = governing(before), leads = led.includes(head.id);
  const lost = leads && (led.length === 1 || governing(after).includes(head.id)) && (!delta.entryPsi || !delta.totalGpm);
  if (lost || ![sensitivity.entryPsiPerPsi, sensitivity.gpmPerPsi, sensitivity.marginPsiPerPsi ?? 0].every(Number.isFinite))
    return withhold("OUT_OF_RANGE");
  return { sensitivity, withheld: null };
}

export interface WetCase { readonly label: string; readonly minimums: readonly OutletMinimum[] }

export type WetCaseRow =
  | { readonly label: string; readonly refused: string }
  | { readonly label: string; readonly report: Report; readonly delta: ReturnType<typeof caseDelta> | null;
      readonly sensitivity: ReturnType<typeof caseSensitivity>["sensitivity"]; readonly withheld: Withheld | null };

const AS_MODELED = "As modeled";

/** A row's number in place of a label that can't be shown, and never a label another row has. */
function numbered(row: number, taken: ReadonlySet<string>) {
  let label = "Case " + row;
  for (let n = 2; taken.has(label.toUpperCase()); n++) label = "Case " + row + " (" + n + ")";
  return label;
}

/**
 * One wet system as modeled, then again on an unsaved copy for each case. A
 * case that can't be built or solved is its own refused row. If the model as it
 * is refuses, no case stands in for it. Each copy is digested once.
 */
export function compareWetCases(model: ModelState, systemId: string, cases: readonly WetCase[], expected?: string) {
  const snapshotDigest = snapshotDigestOf(model, expected);
  if (expected !== undefined && expected !== snapshotDigest) throw Error("STALE_SNAPSHOT Reconfirm the complete model");
  const attempt = (label: string, solve: () => WetCaseRow): WetCaseRow => {
    try {
      return solve();
    } catch (error) {
      return { label, refused: error instanceof Error ? error.message : "Invalid hydraulic case" };
    }
  };
  let baseline: Report | undefined;
  const labels = new Set([AS_MODELED.toUpperCase()]);
  const shown = new Set([...labels, ...cases.map(c => c.label.toUpperCase())]);
  const rows = [
    attempt(AS_MODELED, () => {
      baseline = studyAt(model, systemId, snapshotDigest);
      return { label: AS_MODELED, report: baseline, delta: null, sensitivity: null, withheld: null };
    }),
    ...cases.map(({ label, minimums }, index) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) ?
      { label: numbered(index + 1, shown), refused: "INVALID_LABEL Use one line of plain text" } :
      attempt(label, () => {
        if (labels.has(label.toUpperCase())) throw Error("DUPLICATE_CASE Use a different label for each case");
        labels.add(label.toUpperCase());
        const copy = withMinimums(model, systemId, minimums);
        const report = studyAt(copy, systemId, snapshotDigestOf(copy, expected));
        if (!baseline) return { label, report, delta: null, sensitivity: null, withheld: "BASELINE_REFUSED" };
        return { label, report, delta: caseDelta(baseline, report), ...caseSensitivity(model, baseline, report) };
      })),
  ];
  return { systemId, snapshotDigest, rows };
}

export interface OutletMinimum { readonly typeId: string; readonly minimumPsi: number }

/** An unsaved copy of the model with other minimum pressures on this system's sprinkler types. */
export function withMinimums(model: ModelState, systemId: string, minimums: readonly OutletMinimum[]): ModelState {
  const parts = new Set(readFpDevices(model, systemId).map(d => d.id));
  const types = new Set<string>(elementsOfKind(model.elements, "part").filter(p => parts.has(p.id)).map(p => p.typeId));
  const elements = { ...model.elements };
  const changed = new Set<string>();
  for (const { typeId, minimumPsi } of minimums) {
    const type = types.has(typeId) ? elements[typeId] : undefined;
    if (type?.kind !== "part_type" || !Object.hasOwn(type.definition.typeValues, "fp_min_psi"))
      throw Error("OUTLET_TYPE Expected a rated sprinkler type on this system: " + typeId);
    if (changed.has(typeId)) throw Error("OUTLET_TYPE Give each type one minimum: " + typeId);
    changed.add(typeId);
    elements[asElementId(typeId)] = { ...type, definition: { ...type.definition, typeValues: { ...type.definition.typeValues, fp_min_psi: minimumPsi } } };
  }
  return { ...model, elements };
}
