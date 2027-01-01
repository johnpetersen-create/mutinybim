// SPDX-License-Identifier: Apache-2.0
import { csvCells, elementsOfKind, fineLengthText, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { addMoney, currencyMinorDigits, moneyFromMajor, zeroMoney, type MoneyAmount } from "@permitzip/bim-units";
import { fireBlockingOf } from "../fire-blocking/fire-blocking-from-model";
import { isFireBlocking } from "../fire-blocking/fire-blocking-settings";
import { lumberOrderOf } from "../lumber-order/lumber-order-from-model";
import { lumberStockKey } from "../lumber-order/lumber-order-settings";
import { woodTakeoffOf } from "../wood-house/house-takeoff";
import { panelStockKey } from "../wood-panels/panel-settings";
import { woodPanelsFor, woodPanelsOf } from "../wood-panels/panels-from-model";
import { fasteningOf } from "./fastening";
import { isWoodPurchase, readWoodPurchase, woodPriceSchema, woodPurchases, type PriceUnit, type PurchasePrice, type WoodPrices, type WoodPurchaseSettings } from "./purchase-settings";

/**
 * One purchase list for a wood house: lumber from the lumber orders' own
 * cutting plans, panels from the layouts, connectors, anchors and trusses from
 * the takeoff, and every fastener once. Each line keeps what the model
 * measures apart from what is bought, and what is bought apart from its price.
 *
 * A price is a supplier's, matched by the line's key. A line with none is
 * listed as not priced, never as nothing; a quotation for another quantity or
 * past its last day is out of date and its amount is left out of the total.
 */
type Elements = Readonly<Record<string, BimElement>>;
export const PURCHASE_GROUPS = ["lumber", "engineered_wood", "trusses", "panels", "fasteners", "connectors", "anchors", "hardware", "fire_blocking"] as const;
export type PurchaseGroup = (typeof PURCHASE_GROUPS)[number];
export const PURCHASE_GROUP_LABELS: Readonly<Record<PurchaseGroup, string>> = {
  lumber: "Sawn lumber", engineered_wood: "Engineered wood", trusses: "Trusses", panels: "Panels", fasteners: "Fasteners", connectors: "Connectors", anchors: "Anchors", hardware: "With the hardware", fire_blocking: "Fire blocking and draftstopping",
};
export type PriceStatus = "priced" | "missing" | "stale" | "wrong_unit";
export interface PurchaseLine {
  /** The same for the same item in every read: what a price names. */
  readonly key: string;
  readonly group: PurchaseGroup;
  readonly item: string;
  /** What the model measures: net length or area, or a count. */
  readonly measured: { readonly quantity: number; readonly unit: "ft" | "sq ft" | "ea" };
  /** What to buy, the allowance in it, and in what. */
  readonly buy: number;
  readonly allowance: number;
  readonly unit: "ea" | "ft" | "sq ft";
  /** The same quantity in the other units it can be priced in. */
  readonly inUnits: Partial<Readonly<Record<Exclude<PriceUnit, "pack">, number>>>;
  readonly basis: string;
  readonly from: readonly string[];
  readonly price: { readonly status: PriceStatus; readonly row: PurchasePrice | null; readonly amount: MoneyAmount | null; readonly why: string | null };
}
export interface PurchaseFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string; readonly ids: readonly string[] }
export interface WoodPurchaseRead {
  readonly id: string;
  readonly settings: WoodPurchaseSettings | null;
  readonly prices: WoodPrices | null;
  readonly lines: readonly PurchaseLine[];
  /** What of each currency the priced lines come to, by kind of price. Not the cost of the house while a line has no price. */
  readonly totals: readonly { readonly currency: string; readonly kind: PurchasePrice["kind"]; readonly amount: MoneyAmount; readonly lines: number }[];
  readonly findings: readonly PurchaseFinding[];
  /** Every quantity is counted. Says nothing about prices. */
  readonly complete: boolean;
  /** Every line has a price that still stands. */
  readonly priced: boolean;
  readonly dependsOn: readonly string[];
}
export const WOOD_PURCHASE_NOT_COVERED = "Tax, delivery, labour, equipment, returns, material already on site, adhesives, shims, gaskets, flashing, underlayment and roofing. Nails that come fixed to a product, and the plates and nails of trusses. A quotation's own terms.";

const FT = 304.8, SQFT = 92903.04;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

const cache = new WeakMap<Elements, Map<string, WoodPurchaseRead>>();
export function woodPurchaseOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): WoodPurchaseRead | null {
  if (!isWoodPurchase(el)) return null;
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, WoodPurchaseRead>()));
  const key = `${el.id}|${units}`;
  const hit = by.get(key);
  if (hit) return hit;
  const read = compute(elements, el, units);
  by.set(key, read);
  return read;
}

type Bare = Omit<PurchaseLine, "price">;
function compute(elements: Elements, el: BimElement, units: UnitSystem): WoodPurchaseRead {
  const { settings: s, prices, problems } = readWoodPurchase(el);
  const findings: PurchaseFinding[] = [];
  const find = (code: string, severity: PurchaseFinding["severity"], ids: readonly string[], message: string) => findings.push({ code, severity, ids: [el.id, ...ids], message });
  const deps = new Set<string>();
  for (const p of problems) find("unreadable", "error", [], `${el.id}: ${p}. State it again.`);
  if (!s) {
    if (!problems.length) find("unstated", "error", [], `${el.id} states nothing to buy for.`);
    return { id: el.id, settings: null, prices, lines: [], totals: [], findings, complete: false, priced: false, dependsOn: [] };
  }
  const lines: Bare[] = [];
  const add = (l: Bare) => {
    const i = lines.findIndex((x) => x.key === l.key);
    const had = lines[i];
    if (!had) { lines.push(l); return; }
    const inUnits = Object.fromEntries(Object.entries(had.inUnits).map(([k, v]) => [k, v + (l.inUnits[k as keyof typeof l.inUnits] ?? 0)]));
    lines[i] = { ...had, measured: { ...had.measured, quantity: had.measured.quantity + l.measured.quantity }, buy: had.buy + l.buy, allowance: had.allowance + l.allowance, inUnits, basis: had.basis === l.basis ? had.basis : `${had.basis}; ${l.basis}`, from: [...new Set([...had.from, ...l.from])] };
  };

  // Lumber: the orders' own plans, a line for each length to buy.
  const covered = new Set<string>(), framing = new Set(s.framing);
  // Fire blocks of the framing listed are cut from its lumber, so an order that has them buys them here.
  const scope = new Set([...framing, ...elementsOfKind(elements, "component").filter((x) => isFireBlocking(x) && fireBlockingOf(elements, x)?.settings.scope?.framing.some((f) => framing.has(f))).map((x) => x.id)]);
  for (const id of [...new Set(s.lumberOrders ?? [])]) {
    deps.add(id);
    const order = elements[id];
    let r = order ? lumberOrderOf(elements, order, units) : null;
    if (!r) { find("order-lost", "error", [id], `${id} is not a lumber order in the model, so its lumber is not in the list.`); continue; }
    for (const d of r.dependsOn) deps.add(d);
    const all = r.settings?.sets ?? [], own = all.filter((x) => scope.has(x)), selected = new Set(own.filter((x) => !covered.has(x)));
    const again = own.filter((x) => covered.has(x)), beyond = all.filter((x) => !scope.has(x));
    if (again.length) find("bought-twice", "warning", [id, ...again], `${again.slice(0, 3).join(", ")} ${again.length === 1 ? "is" : "are"} in two of the lumber orders listed: bought once, from the first that lists ${again.length === 1 ? "it" : "them"}.`);
    if (beyond.length) find("order-shared", "info", [id, ...beyond], `Lumber order ${id} also cuts ${beyond.slice(0, 3).join(", ")}${beyond.length > 3 ? ` and ${beyond.length - 3} more` : ""}, not in this list. Only this list's framing is bought here, cut from its own lengths.`);
    if (order && selected.size < all.length) r = selected.size ? lumberOrderOf(elements, order, units, selected) : null;
    for (const x of selected) covered.add(x);
    if (!r) continue;
    if (!r.complete) find("order-incomplete", "error", [id], `Lumber order ${id} is incomplete: ${r.findings.find((f) => f.severity === "error")?.message ?? "pieces are left out"}`);
    for (const g of r.groups) for (const b of g.buy) {
      const ft = (b.stockMm * (b.count + b.spare)) / FT;
      // Net wood belongs to the group: shared among its lengths by what each is of the whole bought.
      const net = (g.netMm * ((b.stockMm * b.count) / g.boughtMm)) / FT;
      add({
        key: `lumber/${lumberStockKey(g.material, g.size)}/${b.stockMm}`, group: g.boardFeet === null ? "engineered_wood" : "lumber", item: [`${g.size} ${g.material.species}`, g.material.grade, g.material.treatment, units === "metric" ? fineLengthText(b.stockMm, units) : `${round(b.stockMm / FT, 3)} ft`].filter(Boolean).join(", "),
        measured: { quantity: net, unit: "ft" }, buy: b.count + b.spare, allowance: b.spare, unit: "ea",
        inUnits: { ea: b.count + b.spare, ft, ...(g.boardFeet !== null && g.orderedBoardFeet !== null && g.boughtMm > 0 ? { bd_ft: (g.boardFeet * (b.stockMm * (b.count + b.spare))) / g.boughtMm } : {}) },
        basis: `cutting plan of ${id}`, from: [id],
      });
    }
  }
  const uncovered = s.framing.filter((id) => !covered.has(id));
  if (uncovered.length) find("lumber-unordered", "error", uncovered, `${uncovered.slice(0, 3).join(", ")}${uncovered.length > 3 ? ` and ${uncovered.length - 3} more` : ""}: no lumber order listed buys for ${uncovered.length === 1 ? "it" : "them"}.`);

  // Panels: the layouts' own cutting plans, and their nails.
  const fasteners = new Map<string, { count: number; basis: string[]; from: Set<string> }>();
  const nail = (name: string, count: number, basis: string, from: readonly string[]) => {
    if (count <= 0) return;
    const f = fasteners.get(name) ?? { count: 0, basis: [], from: new Set<string>() };
    f.count += count; f.basis.push(`${count} ${basis}`); for (const x of from) f.from.add(x);
    fasteners.set(name, f);
  };
  if (!s.panels?.length) find("panels-unstated", "warning", [], "No panel layout is listed, so no sheathing, subfloor or roof deck is in the list.");
  const layouts: BimElement[] = [];
  for (const id of [...new Set(s.panels ?? [])]) {
    deps.add(id);
    const set = elements[id];
    if (!set || !woodPanelsOf(elements, set, units)) { find("panels-lost", "error", [id], `${id} is not a panel layout in the model, so its panels are not in the list.`); continue; }
    layouts.push(set);
  }
  for (const { id, r, repeats, others } of woodPanelsFor(elements, layouts, framing, units)) {
    if (repeats.length) find("panels-twice", "warning", [id, ...repeats], `Panel layout ${id} lays panels an earlier layout listed already lays on ${repeats.slice(0, 3).join(", ")}${repeats.length > 3 ? ` and ${repeats.length - 3} more` : ""}: bought once, from the first.`);
    if (others.length) find("panels-shared", "info", [id, ...others], `Panel layout ${id} also covers ${others.slice(0, 3).join(", ")}${others.length > 3 ? ` and ${others.length - 3} more` : ""}, not in this list. Only this list's framing is bought here, cut from its own panels.`);
    for (const d of r.dependsOn) deps.add(d);
    const bad = r.findings.find((f) => f.severity === "error" && f.code !== "joint-loose");
    if (bad) find("panels-incomplete", "error", [id], `Panel layout ${id} is incomplete: ${bad.message}`);
    for (const b of r.buy) {
      const p = b.panel, n = b.sheets + b.spare;
      add({
        key: panelStockKey(p), group: "panels", item: [p.name, p.grade, p.treatment, units === "metric" ? [p.thicknessIn, p.widthIn, p.lengthIn].map((v) => fineLengthText(v * 25.4, units)).join(" x ") : `${p.thicknessIn} in. x ${p.widthIn} in. x ${p.lengthIn} in.`].filter(Boolean).join(", "),
        measured: { quantity: b.netMm2 / SQFT, unit: "sq ft" }, buy: n, allowance: b.spare, unit: "ea", inUnits: { ea: n, sq_ft: (n * p.lengthIn * p.widthIn) / 144 },
        basis: `layout and cutting plan of ${id}: ${b.pieces} pieces`, from: [id],
      });
    }
    for (const n of r.nails) nail(n.fastener, n.edge + n.boundary + n.field, `in ${n.application}`, [id]);
  }

  // Nails between members.
  const f = fasteningOf(elements, s, units);
  for (const d of f.dependsOn) deps.add(d);
  if (f.incomplete.length) find("framing-incomplete", "error", f.incomplete, `${f.incomplete.slice(0, 3).join(", ")} ${f.incomplete.length === 1 ? "is" : "are"} not framed completely, so the list may be short.`);
  for (const c of f.counts) {
    if (c.count === 0) find("fastening-idle", "warning", [], `${c.row.id} (${c.row.joint}) counts nothing: no member listed is a ${c.row.roles.join(" or ")}${c.row.per === "seam" ? " of more than one ply" : c.row.per === "seat" ? " that bears on a support" : ""}.`);
    nail(c.row.fastener, c.count, `for ${c.row.joint}`, c.sets);
  }
  if (f.unstated.length) find("fastening-unstated", "error", [], `No fastening is stated for ${f.unstated.map((u) => `${u.members} ${u.role.replace(/_/g, " ")}`).join(", ")}: their nails are not in the list.`);

  // Connectors, anchors, trusses and fire blocking material: the takeoff has already told two sets on one joint apart.
  const t = woodTakeoffOf(elements, s.framing.filter((id) => elements[id]), units);
  for (const d of t.dependsOn) deps.add(d);
  for (const l of t.lines) {
    if (l.group === "connectors" || l.group === "anchors" || l.group === "trusses") add({ key: `${l.group === "trusses" ? "truss" : l.group === "anchors" ? "anchor" : "connector"}/${l.key ?? l.item}`, group: l.group, item: l.item, measured: { quantity: l.quantity, unit: "ea" }, buy: l.quantity, allowance: 0, unit: "ea", inUnits: { ea: l.quantity }, basis: l.basis, from: l.from });
    if (l.group === "fire_blocking" && l.unit === "mm2") { const q = l.quantity / SQFT; add({ key: `fire/${l.item}`, group: "fire_blocking", item: l.item, measured: { quantity: q, unit: "sq ft" }, buy: q, allowance: 0, unit: "sq ft", inUnits: { sq_ft: q }, basis: `${l.basis}: a face area, not panels`, from: l.from }); }
    if (l.group === "engineered_wood" && l.unit === "mm" && !l.ordered) { const q = l.quantity / FT; add({ key: `engineered/${l.item}`, group: "engineered_wood", item: l.item, measured: { quantity: q, unit: "ft" }, buy: q, allowance: 0, unit: "ft", inUnits: { ft: q }, basis: `${l.basis}: cut lengths, with no lengths sold stated in a lumber order`, from: l.from }); }
  }
  for (const h of t.connectorFasteners) nail(h.type, h.count, `in ${h.with}`, h.from);
  for (const m of t.missing) if (m.group === "connectors" || m.group === "anchors" || m.group === "fire_blocking") find("not-counted", "warning", [], m.why);
  for (const h of s.hardware ?? []) {
    const on = lines.filter((l) => l.key === h.with || l.item === h.with).reduce((n, l) => n + l.buy, 0);
    if (!on) { find("hardware-idle", "error", [], `${h.item} goes with ${h.with}, which is not in the list.`); continue; }
    add({ key: `hardware/${h.item}`, group: "hardware", item: h.item, measured: { quantity: on * h.count, unit: "ea" }, buy: on * h.count, allowance: 0, unit: "ea", inUnits: { ea: on * h.count }, basis: `${h.count} with each ${h.with}: ${h.source}`, from: [] });
  }
  const percent = s.fastenerAllowance?.percent ?? 0;
  for (const [name, x] of [...fasteners].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const more = Math.ceil((x.count * percent) / 100 - 1e-9);
    add({ key: `fastener/${name}`, group: "fasteners", item: name, measured: { quantity: x.count, unit: "ea" }, buy: x.count + more, allowance: more, unit: "ea", inUnits: { ea: x.count + more }, basis: x.basis.join("; "), from: [...x.from] });
  }
  for (const other of woodPurchases(elements)) {
    const twice = other.id === el.id ? [] : (readWoodPurchase(other).settings?.framing ?? []).filter((x) => s.framing.includes(x));
    if (twice.length) { deps.add(other.id); find("listed-twice", "warning", [other.id, ...twice], `${twice.slice(0, 3).join(", ")} ${twice.length === 1 ? "is" : "are"} also bought for in ${other.id}.`); }
  }

  const g = (x: { readonly group: PurchaseGroup }) => PURCHASE_GROUPS.indexOf(x.group);
  const out = lines.map((l, i) => ({ l, i })).sort((a, b) => g(a.l) - g(b.l) || a.i - b.i).map(({ l }): PurchaseLine => ({ ...l, price: priceOf(l, prices) }));
  const totals = new Map<string, { currency: string; kind: PurchasePrice["kind"]; amount: MoneyAmount; lines: number }>();
  for (const l of out) {
    const { row, amount, status } = l.price;
    if (!row || !amount || status !== "priced") continue;
    const k = `${row.currency}|${row.kind}`;
    const had = totals.get(k) ?? { currency: row.currency, kind: row.kind, amount: zeroMoney(row.currency), lines: 0 };
    totals.set(k, { ...had, amount: addMoney(had.amount, amount), lines: had.lines + 1 });
  }
  const names = new Set(out.map((l) => l.key));
  for (const p of prices?.rows ?? []) if (!names.has(p.item)) find("price-idle", "warning", [], `${p.supplier}'s price for ${p.item} is for nothing in the list now.`);
  const not = (k: PriceStatus) => out.filter((l) => l.price.status === k);
  if (prices && not("missing").length) find("price-missing", "warning", [], `${not("missing").length} of ${out.length} lines have no price: ${not("missing").slice(0, 4).map((l) => l.key).join("; ")}. The totals leave them out.`);
  for (const l of [...not("stale"), ...not("wrong_unit")]) find(l.price.status === "stale" ? "price-stale" : "price-unit", "warning", [], `${l.key}: ${l.price.why ?? "its price can't be used"} The totals leave it out.`);
  const rank = { error: 0, warning: 1, info: 2 };
  return {
    id: el.id, settings: s, prices, lines: out, totals: [...totals.values()].sort((a, b) => (`${a.currency}${a.kind}` < `${b.currency}${b.kind}` ? -1 : 1)), findings: findings.sort((a, b) => rank[a.severity] - rank[b.severity]),
    complete: !findings.some((x) => x.severity === "error" || x.code === "not-counted" || x.code === "panels-unstated"), priced: out.length > 0 && out.every((l) => l.price.status === "priced"),
    dependsOn: [...deps].filter((d) => d !== el.id && elements[d]).sort(),
  };
}

/** The price that stands for a line: the last one stated for its key that still holds, else the last one and why it doesn't. */
function priceOf(l: Bare, prices: WoodPrices | null): PurchaseLine["price"] {
  const rows = (prices?.rows ?? []).filter((p) => p.item === l.key);
  if (!prices || rows.length === 0) return { status: "missing", row: null, amount: null, why: null };
  const tried = rows.map((row): PurchaseLine["price"] => {
    const quantity = row.unit === "pack" ? (l.inUnits.ea === undefined ? undefined : Math.ceil(l.inUnits.ea / (row.perPack ?? 1) - 1e-9)) : l.inUnits[row.unit];
    if (quantity === undefined) return { status: "wrong_unit", row, amount: null, why: `it is priced by the ${row.unit.replace("_", " ")}, and the list has no such quantity for it.` };
    const amount = moneyFromMajor(row.price * quantity, row.currency);
    if (row.validUntil !== undefined && row.validUntil < prices.asOf) return { status: "stale", row, amount, why: `${row.supplier}'s price held until ${row.validUntil}.` };
    if (row.quoted !== undefined && Math.abs(row.quoted - l.buy) > 0.01) return { status: "stale", row, amount, why: `${row.supplier} quoted for ${row.quoted}, and the list needs ${round(l.buy)}.` };
    return { status: "priced", row, amount, why: null };
  });
  return [...tried].reverse().find((p) => p.status === "priced") ?? tried[tried.length - 1] ?? { status: "missing", row: null, amount: null, why: null };
}

/** A cell as text a spreadsheet reads and never runs. */
const cell = (v: string | number): string => { const t = typeof v === "number" ? String(v) : /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
export const PURCHASE_CSV_COLUMNS = ["key", "group", "item", "measured", "measured_unit", "buy", "allowance", "unit", "price_status", "supplier", "product_id", "price", "price_unit", "per_pack", "currency", "price_kind", "quoted", "price_date", "price_source", "price_revision", "valid_until", "availability", "amount", "basis", "from"] as const;
/** The list as a CSV, one row a line: for a supplier to fill, or for a budget kept elsewhere. */
export function woodPurchaseCsv(r: WoodPurchaseRead): string {
  const major = (m: MoneyAmount) => m.minor / 10 ** currencyMinorDigits(m.currency);
  const rows = r.lines.map((l) => { const p = l.price.row; return [l.key, l.group, l.item, round(l.measured.quantity), l.measured.unit, round(l.buy), l.allowance, l.unit, l.price.status, p?.supplier ?? "", p?.productId ?? "", p?.price ?? "", p?.unit ?? "", p?.perPack ?? "", p?.currency ?? "", p?.kind ?? "", p?.quoted ?? "", p?.date ?? "", p?.source ?? "", p?.revision ?? "", p?.validUntil ?? "", p?.availability ?? "", l.price.status === "priced" && l.price.amount ? major(l.price.amount) : "", l.basis, l.from.join(" ")]; });
  return [[...PURCHASE_CSV_COLUMNS], ...rows].map((x) => x.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** Prices from a CSV in the columns above, as a supplier filled them in. Only the price columns are read: the quantities are the model's. */
export function woodPricesFromCsv(text: string): { readonly rows: readonly PurchasePrice[]; readonly refused: readonly { readonly row: number; readonly why: string }[] } | { readonly refusedFile: string } {
  const table = csvCells(text);
  if (!Array.isArray(table)) return { refusedFile: `row ${table.row} ${table.why}.` };
  const head = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const unknown = head.filter((h) => !PURCHASE_CSV_COLUMNS.some((c) => c === h));
  if (unknown.length) return { refusedFile: `its header has ${unknown.map((u) => (u ? `"${u}"` : "a blank column")).join(", ")}, which this doesn't read. The columns are ${PURCHASE_CSV_COLUMNS.join(", ")}.` };
  if (new Set(head).size !== head.length) return { refusedFile: "its header names a column twice." };
  const lost = ["key", "supplier", "price", "price_unit", "currency", "price_kind", "price_date", "price_source"].filter((c) => !head.includes(c));
  if (lost.length) return { refusedFile: `its header has no ${lost.join(", ")} column.` };
  const rows: PurchasePrice[] = [];
  const refused: { row: number; why: string }[] = [];
  table.forEach((r, i) => {
    if (i === 0 || r.every((c) => !c.trim())) return;
    const at = Object.fromEntries(head.map((h, k) => [h, (r[k] ?? "").trim().replace(/^'(?=[=+\-@])/, "")]));
    // A line with no price filled in is a line not priced, not a mistake.
    if (!at.price) return;
    const number = (c: string) => { const v = at[c]; return v ? (/^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN) : undefined; };
    const text = (c: string) => at[c] || undefined;
    const value = { item: at.key, supplier: at.supplier, productId: text("product_id"), unit: at.price_unit, perPack: number("per_pack"), price: number("price"), currency: at.currency, kind: at.price_kind, quoted: number("quoted"), source: at.price_source, date: at.price_date, revision: text("price_revision"), validUntil: text("valid_until"), availability: text("availability") };
    const parsed = r.length > head.length ? null : woodPriceSchema.safeParse(Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)));
    if (parsed?.success) rows.push(parsed.data);
    else refused.push({ row: i + 1, why: parsed ? parsed.error.issues.slice(0, 2).map((x) => `${x.path.join(".") || "the row"} ${x.message}`).join("; ") : "has more cells than the header" });
  });
  return { rows, refused };
}
