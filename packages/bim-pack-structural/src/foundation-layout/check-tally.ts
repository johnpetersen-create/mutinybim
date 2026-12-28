// SPDX-License-Identifier: Apache-2.0
export interface FoundationCheckItem { readonly key: string; readonly label: string; readonly status: "ok" | "over" | "not_checked"; /** Demand over capacity. */ readonly ratio: number | null; /** The combination that governs. */ readonly combination: string | null; readonly words: string; readonly basis: string }

export const n0 = (v: number) => Math.round(v).toLocaleString("en-US");
export const n2 = (v: number) => v.toFixed(2);

interface Worst { ratio: number; combination: string; words: string }
/** The worst of each check over its combinations. */
export class Tally {
  readonly items = new Map<string, { label: string; basis: string; worst: Worst }>();
  readonly missing: FoundationCheckItem[] = [];
  put(key: string, label: string, basis: string, ratio: number, combination: string, words: string) {
    // A ratio that isn't a number is a check that wasn't made.
    if (Number.isNaN(ratio)) { this.skip(key, label, `${label} can't be worked out from these inputs`); return; }
    const had = this.items.get(key);
    if (!had || ratio > had.worst.ratio) this.items.set(key, { label, basis, worst: { ratio, combination, words } });
  }
  skip(key: string, label: string, words: string) { if (!this.missing.some((m) => m.key === key)) this.missing.push({ key, label, status: "not_checked", ratio: null, combination: null, words, basis: "" }); }
  list(): FoundationCheckItem[] {
    // A combination that couldn't be worked out stays open beside the ones that were, unless they already fail.
    return [...[...this.items].map(([key, v]): FoundationCheckItem => {
      const open = v.worst.ratio <= 1 + 1e-9 ? this.missing.find((m) => m.key === key) : undefined;
      return open ? { ...open, basis: v.basis } : { key, label: v.label, basis: v.basis, status: v.worst.ratio > 1 + 1e-9 ? "over" : "ok", ratio: v.worst.ratio, combination: v.worst.combination, words: v.worst.words };
    }), ...this.missing.filter((m) => !this.items.has(m.key))];
  }
}
