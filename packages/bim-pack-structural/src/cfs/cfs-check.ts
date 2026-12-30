// SPDX-License-Identifier: Apache-2.0
import type { CfsStrength } from "./cfs-strength";

/** One check of a steel member or wall, and how a list of them is kept. */

export type CfsCheckStatus = "ok" | "over" | "not_checked" | "unsupported";
export interface CfsCheck {
  key: string;
  label: string;
  status: CfsCheckStatus;
  demand: number | null;
  capacity: number | null;
  unit: "lbf" | "lbf.ft" | "lbf/in" | "in" | "psf" | "Hz" | "1";
  ratio: number | null;
  clause: string;
  how: string;
  /** What to compare before relying on the number. It changes no strength, ratio or status. */
  caution?: string;
}
export type CfsMethod = "ASD" | "LRFD";

/** Strength divided by its safety factor, or times its resistance factor. */
export function availableStrength(s: Extract<CfsStrength, { ok: true }>, method: CfsMethod): number {
  return method === "ASD" ? s.nominal / s.safety : s.nominal * s.phi;
}
export const factorText = (s: Extract<CfsStrength, { ok: true }>, method: CfsMethod): string =>
  method === "ASD" ? `omega ${s.safety.toFixed(2)}` : `phi ${s.phi.toFixed(2)}`;

/** A list of checks filled from strengths. Loads and strengths come in kips and inches, and are kept in lb and ft. */
export class CheckList {
  readonly checks: CfsCheck[] = [];
  constructor(readonly method: CfsMethod) {}
  /** Demand against a strength, per one of `count` members sharing it. Returns the available strength. */
  strength(key: string, label: string, unit: "lbf" | "lbf.ft", demand: number, s: CfsStrength, count = 1): number | null {
    const scale = (unit === "lbf" ? 1000 : 1000 / 12) * count;
    if (!s.ok) {
      this.checks.push({ key, label, status: s.open ? "not_checked" : "unsupported", demand: demand * scale, capacity: null, unit, ratio: null, clause: s.clause, how: s.reason });
      return null;
    }
    const capacity = availableStrength(s, this.method);
    this.sum(key, label, demand * scale, capacity * scale, s.clause, [`${s.mode}, ${factorText(s, this.method)}`, ...s.notes].join(". "), unit);
    return capacity;
  }
  sum(key: string, label: string, demand: number, capacity: number, clause: string, how: string, unit: CfsCheck["unit"] = "1"): void {
    const ratio = demand / capacity;
    this.checks.push({ key, label, status: ratio <= 1 ? "ok" : "over", demand, capacity, unit, ratio, clause, how });
  }
  open(key: string, label: string, how: string, clause: string, demand: number | null = null, unit: CfsCheck["unit"] = "lbf", status: "not_checked" | "unsupported" = "not_checked"): void {
    this.checks.push({ key, label, status, demand, capacity: null, unit, ratio: null, clause, how });
  }
  get complete(): boolean { return this.checks.length > 0 && this.checks.every((c) => c.status === "ok" || c.status === "over"); }
  get passes(): boolean { return this.complete && this.checks.every((c) => c.status === "ok"); }
  get worst(): number | null { const r = this.checks.flatMap((c) => (c.ratio === null ? [] : [c.ratio])); return r.length ? Math.max(...r) : null; }
}

/** One note naming every row whose checks ask for a comparison, with the first one's reason. It opens nothing and changes no result. */
export function cautionFinding(rows: readonly { readonly target: string; readonly checks: readonly CfsCheck[] }[]): { code: string; severity: "info"; message: string }[] {
  const told = rows.flatMap((r) => { const c = r.checks.find((x) => x.caution); return c ? [{ target: r.target, caution: c.caution }] : []; });
  const [first] = told;
  if (!first) return [];
  const names = told.slice(0, 6).map((t) => t.target).join(", ") + (told.length > 6 ? ` and ${told.length - 6} more` : "");
  return [{ code: "short-column", severity: "info", message: `Compression strength to compare: ${names}. ${told.length > 1 ? `${first.target}: ` : ""}${first.caution}` }];
}
