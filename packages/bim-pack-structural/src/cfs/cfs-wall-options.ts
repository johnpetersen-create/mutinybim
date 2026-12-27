// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { canRoll, selectedProduct, type CfsProduct, type CfsRollFormer } from "./cfs-catalog";
import { cfsWallOf, cfsWallTrial } from "./cfs-wall-from-model";
import type { CfsWallSettingsInput } from "./cfs-wall-settings";
import { cfsTakeoff } from "./cfs-wall-views";

/**
 * The same wall tried with other sections, each framed and checked in full
 * from the wall's own openings and loads. A list to choose from: nothing is
 * stored, and the engineer still rewrites the wall and accepts it.
 */

export interface CfsWallOptionInput {
  readonly name: string;
  readonly stud?: string;
  readonly track?: string;
  readonly spacingMm?: number;
  readonly header?: string;
  readonly jacks?: number;
  readonly kings?: number;
  /** Products to use instead of the wall's own. */
  readonly products?: CfsWallSettingsInput["products"];
}

export interface CfsWallOption {
  readonly name: string;
  /** "fits": framed, and every member row passes. "open": framed, nothing over, something not checked. */
  readonly verdict: "fits" | "open" | "rejected";
  readonly reasons: readonly string[];
  readonly weightLb: number | null;
  readonly governs: { readonly target: string; readonly check: string; readonly ratio: number } | null;
}

type Elements = Readonly<Record<string, BimElement>>;

export function cfsWallOptions(
  elements: Elements, el: BimElement, options: readonly CfsWallOptionInput[], limits: { readonly verifiedOnly?: boolean; readonly rollFormer?: CfsRollFormer } = {}, units?: UnitSystem,
): CfsWallOption[] | { readonly refused: string } {
  const now = cfsWallOf(elements, el, units);
  const s = now?.settings;
  if (!s?.wallId || !s.layout) return { refused: `${el.id} states no wall and layout to try options on.` };
  const { wallId, layout, design } = s;
  const machine = limits.rollFormer ?? s.rollFormer ?? undefined;
  const rows = options.map((o): CfsWallOption => {
    const products = (o.products ?? s.products) as readonly CfsProduct[];
    // Openings with their own header, jacks or kings keep them unless the option names one.
    const openings = Object.fromEntries(Object.entries(layout.openings).map(([id, x]) => [id, { ...x, ...(o.header ? { header: o.header } : {}), ...(o.jacks ? { jacks: o.jacks } : {}), ...(o.kings ? { kings: o.kings } : {}) }]));
    const tried = cfsWallTrial(elements, el, {
      wallId, products, ...(design ? { design } : {}),
      layout: { ...layout, openings, stud: o.stud ?? layout.stud, track: o.track ?? layout.track, spacingMm: o.spacingMm ?? layout.spacingMm, ...(o.header ? { header: o.header } : {}), ...(o.jacks ? { jacks: o.jacks } : {}), kings: o.kings ?? layout.kings },
    }, units);
    const none = { name: o.name, weightLb: null, governs: null };
    if ("refused" in tried) return { ...none, verdict: "rejected", reasons: [tried.refused] };
    if (!tried.complete) return { ...none, verdict: "rejected", reasons: tried.findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message).slice(0, 5) };
    const used = [...new Set(tried.members.filter((m) => m.role !== "strap").map((m) => m.designation))].sort();
    const no: string[] = tried.design.filter((r) => r.status === "over").map((r) => `${r.target}: ${r.why}`);
    const open: string[] = [...tried.design.filter((r) => r.status === "not_checked").map((r) => `${r.target}: ${r.why}`), ...(design ? [] : ["No loads are stated."])];
    for (const d of used) {
      const product = selectedProduct(products as CfsProduct[], d);
      if (limits.verifiedOnly && product?.status !== "verified") no.push(`${d}: no verified product is selected for it`);
      if (!machine) continue;
      const r = canRoll(d, design?.fyKsi, machine, products as CfsProduct[]);
      if (r.answer === "cannot") no.push(`${machine.machine} can't make ${d}: ${r.reasons.join(", ")}`);
      else if (r.answer !== "can") (limits.verifiedOnly ? no : open).push(`Whether ${machine.machine} makes ${d} is ${r.answer}: ${r.reasons.join(", ")}`);
    }
    const worst = tried.design.flatMap((r) => r.checks.flatMap((c) => (c.ratio === null ? [] : [{ target: r.target, check: c.label, ratio: c.ratio }]))).sort((a, b) => b.ratio - a.ratio)[0] ?? null;
    const weightLb = cfsTakeoff(tried).reduce((n, r) => n + (r.weightLb ?? 0), 0);
    return { name: o.name, verdict: no.length ? "rejected" : open.length ? "open" : "fits", reasons: no.length ? no : open, weightLb, governs: worst };
  });
  const order = { fits: 0, open: 1, rejected: 2 } as const;
  return rows.sort((a, b) => order[a.verdict] - order[b.verdict] || (a.weightLb ?? Infinity) - (b.weightLb ?? Infinity) || a.name.localeCompare(b.name));
}
