// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  isFireBlocking, isFloorFraming, isLumberOrder, isRoofFraming, isWallFraming, isWoodPanels, isWoodPurchase, WOOD_PANELS_CATEGORY, WOOD_PANELS_CLASS, WOOD_PURCHASE_CATEGORY, WOOD_PURCHASE_CLASS,
  woodPanelsOf, woodPanelsValues, woodPricesFromCsv, woodPricesValues, woodPurchaseCsv, woodPurchaseOf, woodPurchaseValues, type PriceStatus, type PurchasePrice, type WoodPanelsInput, type WoodPricesInput, type WoodPurchaseInput,
} from "@permitzip/bim-pack-structural";
import { currencyMinorDigits } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.woodPanels / woodPurchase: sheathing laid on the framing, every
 * fastener, and one list of what to buy with the prices suppliers gave. The
 * engineer states panels, nailing, allowances and prices; the kit measures,
 * lays, cuts and counts. It assumes none of them and changes no framing.
 */
export type WoodPanelsSpec = WoodPanelsInput & { readonly level?: string; readonly id?: string };
export type WoodPurchaseSpec = WoodPurchaseInput & { readonly level?: string; readonly id?: string };
export type WoodPricesSpec = WoodPricesInput;
interface Finding { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }
/** Inches, feet and square feet throughout. */
export interface WoodPanelsInfo {
  readonly id: string; readonly complete: boolean;
  readonly faces: readonly {
    readonly key: string; readonly application: string; readonly host: string; readonly side: string; readonly grossSqFt: number; readonly netSqFt: number; readonly openJointsIn: number; readonly openEdgesIn: number;
    readonly panels: readonly { readonly id: string; readonly lengthIn: number; readonly widthIn: number; readonly areaSqFt: number; readonly whole: boolean; readonly at: { readonly xFt: number; readonly yFt: number; readonly zFt: number }; readonly nails: { readonly edge: number; readonly boundary: number; readonly field: number } }[];
  }[];
  readonly buy: readonly {
    readonly panel: string; readonly thicknessIn: number; readonly lengthIn: number; readonly widthIn: number; readonly pieces: number; readonly whole: number; readonly netSqFt: number; readonly sheets: number; readonly spare: number; readonly leastSheets: number;
    readonly cuts: readonly { readonly pieces: readonly { readonly id: string; readonly lengthIn: number; readonly widthIn: number; readonly atIn: readonly [number, number] }[]; readonly offcutsIn: readonly (readonly [number, number])[] }[];
  }[];
  readonly fasteners: readonly { readonly application: string; readonly fastener: string; readonly edge: number; readonly boundary: number; readonly field: number; readonly source: string }[];
  readonly findings: readonly Finding[];
}
export interface WoodPurchaseInfo {
  readonly id: string; readonly complete: boolean; readonly priced: boolean;
  readonly lines: readonly {
    readonly key: string; readonly group: string; readonly item: string; readonly measured: { readonly quantity: number; readonly unit: "ft" | "sq ft" | "ea" }; readonly buy: number; readonly allowance: number; readonly unit: "ea" | "ft" | "sq ft"; readonly basis: string; readonly from: readonly string[];
    readonly price: { readonly status: PriceStatus; readonly supplier?: string; readonly kind?: PurchasePrice["kind"]; readonly amount?: number; readonly currency?: string; readonly why?: string };
  }[];
  readonly totals: readonly { readonly currency: string; readonly kind: PurchasePrice["kind"]; readonly amount: number; readonly lines: number }[];
  readonly findings: readonly Finding[];
  readonly csv: string;
}

const PANELS = knownOptionKeys<WoodPanelsSpec>({ applications: true, level: true, id: true });
const PURCHASE = knownOptionKeys<WoodPurchaseSpec>({ framing: true, lumberOrders: true, panels: true, fastening: true, fastenedElsewhere: true, hardware: true, fastenerAllowance: true, level: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const r2 = (n: number) => Math.round(n * 100) / 100;
const inch = (mm: number) => Math.round((mm / 25.4) * 1000) / 1000;
const sqft = (mm2: number) => r2(mm2 / 92903.04);
const major = (m: { readonly minor: number; readonly currency: string }) => m.minor / 10 ** currencyMinorDigits(m.currency);

/** Makes the component, or rewrites the one named. */
function put(ctx: ScriptContext, call: string, o: { readonly given: string | undefined; readonly level: string | undefined; readonly beside: string; readonly is: (el: BimElement | undefined) => boolean; readonly what: string; readonly name: string; readonly classId: string; readonly category: string; readonly offset: number; readonly values: Record<string, string | null> }): string {
  const elements = elementsOf(ctx);
  const had = o.given === undefined ? undefined : elements[o.given];
  if (had) {
    if (!o.is(had)) fail(call, `${had.id} is not a ${o.what}.`);
    ctx.edit({ type: "set_element_values", elementIds: [had.id], values: o.values });
    return had.id;
  }
  const first = elements[o.beside];
  if (first?.kind !== "component" || first.placement?.kind !== "point") return fail(call, `${o.beside} has no place on a level.`);
  if (o.level !== undefined && elements[o.level]?.kind !== "level") fail(call, `${o.level} is not a level.`);
  const id = o.given ?? ctx.id(o.name);
  ctx.edit({
    type: "create_element", elementId: id, levelId: o.level ?? first.placement.levelId, kind: "component", category: o.category, classId: o.classId,
    placement: { kind: "point", position: { x: first.placement.position.x - o.offset, y: first.placement.position.y }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
    values: Object.fromEntries(Object.entries(o.values).filter(([, v]) => v !== null)),
  } as Parameters<ScriptContext["edit"]>[0]);
  return id;
}
const framed = (el: BimElement | undefined): boolean => el !== undefined && (isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el));

export const woodPurchase = {
  /** Lay panels on wood framing as stated. With the id of a layout, rewrites it. The panels are worked out on every read. Returns its id. */
  woodPanels(ctx: ScriptContext, spec: WoodPanelsSpec): string {
    const call = "structural.woodPanels";
    assertKnownOptions(spec, PANELS, call);
    const { level, id, ...input } = spec;
    const encoded = woodPanelsValues(input);
    if ("refused" in encoded) return fail(call, encoded.refused);
    const sets = input.applications.flatMap((a) => a.sets);
    for (const s of sets) if (!framed(elementsOf(ctx)[s])) fail(call, `${s} is not a wood wall, floor or roof framing set.`);
    return put(ctx, call, { given: id, level, beside: sets[0] ?? "", is: isWoodPanels, what: "panel layout", name: "wood-panels", classId: WOOD_PANELS_CLASS, category: WOOD_PANELS_CATEGORY, offset: 1500, values: encoded.values });
  },
  /** Read a panel layout: each panel, its cuts and nails, what to buy and how to cut it, and what has no framing behind it. */
  woodPanelsOf(ctx: ScriptContext, id: string): WoodPanelsInfo {
    const el = elementsOf(ctx)[id];
    const r = (el && woodPanelsOf(elementsOf(ctx), el, unitsOf(ctx))) ?? fail("structural.woodPanelsOf", `there is no panel layout ${id}. Read components in the script's reads.`);
    return {
      id: r.id, complete: r.complete,
      faces: r.faces.map((f) => ({
        key: f.key, application: f.application.id, host: f.host, side: f.side, grossSqFt: sqft(f.layout.grossMm2), netSqFt: sqft(f.layout.netMm2), openJointsIn: inch(f.layout.looseJointMm), openEdgesIn: inch(f.layout.looseEdgeMm),
        panels: f.layout.panels.map((p) => {
          const at = f.place({ x: (p.min.x + p.max.x) / 2, y: (p.min.y + p.max.y) / 2 });
          return { id: `${f.key}/${p.key}`, lengthIn: inch(p.lengthMm), widthIn: inch(p.widthMm), areaSqFt: sqft(p.areaMm2), whole: p.whole, at: { xFt: r2(at.x / 304.8), yFt: r2(at.y / 304.8), zFt: r2(at.z / 304.8) }, nails: { edge: p.nails.edge.length, boundary: p.nails.boundary.length, field: p.nails.field.length } };
        }),
      })),
      buy: r.buy.map((b) => ({
        panel: b.panel.name, thicknessIn: b.panel.thicknessIn, lengthIn: b.panel.lengthIn, widthIn: b.panel.widthIn, pieces: b.pieces, whole: b.whole, netSqFt: sqft(b.netMm2), sheets: b.sheets, spare: b.spare, leastSheets: b.least,
        cuts: b.cut.map((c) => ({ pieces: c.pieces.map((p) => ({ id: p.key, lengthIn: inch(p.lengthMm), widthIn: inch(p.widthMm), atIn: [inch(p.atMm[0]), inch(p.atMm[1])] as const })), offcutsIn: c.offcuts.map((o) => [inch(o.lengthMm), inch(o.widthMm)] as const) })),
      })),
      fasteners: r.nails, findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
    };
  },
  /** State what a purchase list buys for, and the fastening between members. With the id of a list, rewrites it and keeps its prices. Returns its id. */
  woodPurchase(ctx: ScriptContext, spec: WoodPurchaseSpec): string {
    const call = "structural.woodPurchase";
    assertKnownOptions(spec, PURCHASE, call);
    const { level, id, ...input } = spec;
    const encoded = woodPurchaseValues(input);
    if ("refused" in encoded) return fail(call, encoded.refused);
    const elements = elementsOf(ctx);
    for (const s of input.framing) { const el = elements[s]; if (!framed(el) && !(el && isFireBlocking(el))) fail(call, `${s} is not a wood wall, floor or roof framing set or a fire blocking set.`); }
    for (const s of input.lumberOrders ?? []) if (!isLumberOrder(elements[s])) fail(call, `${s} is not a lumber order.`);
    for (const s of input.panels ?? []) if (!isWoodPanels(elements[s])) fail(call, `${s} is not a panel layout.`);
    return put(ctx, call, { given: id, level, beside: input.framing[0] ?? "", is: isWoodPurchase, what: "wood purchase list", name: "wood-purchase", classId: WOOD_PURCHASE_CLASS, category: WOOD_PURCHASE_CATEGORY, offset: 1800, values: encoded.values });
  },
  /** Store the prices suppliers gave on a purchase list, over any it had. */
  woodPrices(ctx: ScriptContext, id: string, prices: WoodPricesSpec): void {
    const call = "structural.woodPrices";
    if (!isWoodPurchase(elementsOf(ctx)[id])) fail(call, `${id} is not a wood purchase list.`);
    const encoded = woodPricesValues(prices);
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [id], values: encoded.values });
  },
  /** Prices from a CSV in the columns woodPurchaseOf's csv has. */
  woodPricesFromCsv(_ctx: ScriptContext, csv: string): { readonly rows: WoodPricesSpec["rows"]; readonly refused: readonly { readonly row: number; readonly why: string }[] } {
    const r = woodPricesFromCsv(csv);
    return "refusedFile" in r ? fail("structural.woodPricesFromCsv", r.refusedFile) : { rows: [...r.rows], refused: r.refused };
  },
  /** Read a purchase list: what the model measures, what to buy, its price or why it has none, totals, open items and the list as CSV. */
  woodPurchaseOf(ctx: ScriptContext, id: string): WoodPurchaseInfo {
    const el = elementsOf(ctx)[id];
    const r = (el && woodPurchaseOf(elementsOf(ctx), el, unitsOf(ctx))) ?? fail("structural.woodPurchaseOf", `there is no wood purchase list ${id}. Read components in the script's reads.`);
    return {
      id: r.id, complete: r.complete, priced: r.priced,
      lines: r.lines.map((l) => ({
        key: l.key, group: l.group, item: l.item, measured: { quantity: r2(l.measured.quantity), unit: l.measured.unit }, buy: r2(l.buy), allowance: l.allowance, unit: l.unit, basis: l.basis, from: l.from,
        price: { status: l.price.status, ...(l.price.row ? { supplier: l.price.row.supplier, kind: l.price.row.kind } : {}), ...(l.price.status === "priced" && l.price.amount ? { amount: major(l.price.amount), currency: l.price.amount.currency } : {}), ...(l.price.why ? { why: l.price.why } : {}) },
      })),
      totals: r.totals.map((t) => ({ currency: t.currency, kind: t.kind, amount: major(t.amount), lines: t.lines })),
      findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })), csv: woodPurchaseCsv(r),
    };
  },
};
