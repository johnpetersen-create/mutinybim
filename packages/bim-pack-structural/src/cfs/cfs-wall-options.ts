// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { cfsProductSchema, selectedProduct, type CfsProduct, type CfsRollFormer } from "./cfs-catalog";
import { carriedEvidence, cfsEvidence, type CfsDiffers } from "./cfs-evidence";
import { judgeWallOption } from "./cfs-optimize";
import { cfsStated, settingsFor, wallLayoutWith, type CfsChange, type CfsMade } from "./cfs-search";
import { cfsWallOf } from "./cfs-wall-from-model";
import type { CfsWallSettingsInput } from "./cfs-wall-settings";

/**
 * The same wall tried with other sections, each framed and checked in full
 * from the wall's own openings and loads (CFS-P5-09). A list to read: nothing
 * is stored. Loads, systems, evidence and the verdict come from the code that
 * structural.optimizeSteelFraming uses, so that an option fits here only where
 * it would pass there with nobody's word taken for anything. That search is
 * the one to choose by.
 */
const KEYS = ["stud", "track", "spacingMm", "header", "jacks", "kings"] as const;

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
  /** "fits": framed, every check passes and nothing is open. "open": nothing over, and something isn't checked, stated or shown to hold for it. */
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
  const require = { ...(limits.verifiedOnly ? { verifiedProducts: true } : {}), ...(machine ? { rollFormer: machine } : {}) };
  const rows = options.map((o): CfsWallOption => {
    const none = { name: o.name, weightLb: null, governs: null };
    const change: CfsChange = Object.fromEntries(KEYS.flatMap((k) => (o[k] === undefined ? [] : [[k, o[k]]])));
    // Read as the wall's own are, so that the same product is the same. One that can't be read is refused with the wall below.
    const products = (o.products ?? s.products).map((p) => { const read = cfsProductSchema.safeParse(p); return read.success ? read.data : (p as CfsProduct); });
    const own = { kind: "wall", wall: { ...s, products: [...products] } } as const;
    // The loads, systems and evidence of a wall with these sizes, worked out where the search works out its own.
    const next: CfsMade | { readonly refused: string } = design ? settingsFor(own, { closePercent: 0 }, change) : { unproven: ["No loads are stated"], carried: [], input: { kind: "wall", wall: { wallId, products: [...products], layout: wallLayoutWith(layout, change), ...(s.fasteners ? { fasteners: s.fasteners } : {}), ...(s.systems ? { systems: s.systems } : {}) } } };
    if ("refused" in next) return { ...none, verdict: "rejected", reasons: [next.refused] };
    // The same size from another product is other steel, or another shape.
    const was = { kind: "wall", wall: s } as const;
    const swapped = o.products ? (["stud", "track", "header"] as const).flatMap((key): CfsDiffers[] => {
      const size = o[key] ?? layout[key];
      // Another size is asked about already.
      if (!size || size !== layout[key] || JSON.stringify(selectedProduct(s.products, size)) === JSON.stringify(selectedProduct(products, size))) return [];
      return [{ key, name: `${key} product`, was: size, now: size, value: size }];
    }) : [];
    const unproven = [...next.unproven, ...(design && swapped.length ? carriedEvidence(cfsEvidence(was, (key) => cfsStated(was, key)), swapped, []).unproven : [])];
    const got = judgeWallOption(elements, el, own, { ...next, unproven }, change, require, units);
    if ("refused" in got) return { ...none, verdict: "rejected", reasons: [got.refused] };
    const { candidate: c, framed } = got;
    if (!framed) return { ...none, verdict: "rejected", reasons: c.reasons };
    // Only a machine known to make every section will do where records have to be verified.
    const unmade = limits.verifiedOnly && machine && c.standing !== "failed" ? c.sections.filter((x) => x.machine !== "can").map((x) => `Whether ${machine.machine} makes ${x.designation} is ${x.machine}`) : [];
    const verdict = c.standing === "failed" || unmade.length ? "rejected" : c.standing === "feasible" ? "fits" : "open";
    // The list takes nobody's word for anything: the search does, for what a stated source can settle.
    const why = c.standing === "incomplete" && design && (unproven.length || c.reasons.some((x) => x.includes("carries."))) ? ["To choose this one, use structural.optimizeSteelFraming. Its carries says what holds for it, and why"] : [];
    return { name: o.name, verdict, reasons: [...unmade, ...c.reasons, ...why], weightLb: c.amounts.weightLb, governs: c.governs && { target: c.governs.target, check: c.governs.check, ratio: c.governs.ratio } };
  });
  const order = { fits: 0, open: 1, rejected: 2 } as const;
  return rows.sort((a, b) => order[a.verdict] - order[b.verdict] || (a.weightLb ?? Infinity) - (b.weightLb ?? Infinity) || a.name.localeCompare(b.name));
}
