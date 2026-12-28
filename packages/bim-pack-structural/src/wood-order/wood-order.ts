// SPDX-License-Identifier: Apache-2.0
import { planStock, type BimElement } from "@permitzip/bim-kernel";
import { fireBlockingOf } from "../fire-blocking/fire-blocking-from-model";
import { isFireBlocking } from "../fire-blocking/fire-blocking-settings";
import { parseCfsDesignation } from "../cfs/cfs-section";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { stickLengths } from "../wood-fabrication/set-cuts";

/**
 * One lumber list for a house: every member of its wall, floor and roof
 * framing and its fire blocks, cut from stock lengths. The cuts are the
 * framing's own, so moving an opening or changing a joist changes the list.
 *
 * The boards come from the same kernel stock planner as the lumber order,
 * so the two never disagree on what to buy. This is the quick look at any
 * framing, on common lengths and one wood; structural.lumberOrder is the order,
 * with the species, treatment and lengths sold stated. A piece longer than the longest
 * stock is listed apart, to be spliced or ordered; engineered wood is listed
 * by length, since its maker cuts it to order. No allowance is added for
 * waste, defects or damage.
 */
type Elements = Readonly<Record<string, BimElement>>;
const FT = 304.8;
const SAWN = /^(?:\d+-)?(\d+)x(\d+)$/;
/** Even lengths a yard commonly stocks, feet. State your own to change them. */
export const STOCK_FEET: readonly number[] = [8, 10, 12, 14, 16, 18, 20, 24];
export const SAW_KERF_MM = 25.4 / 8;

export interface WoodPiece { readonly size: string; readonly lengthMm: number; readonly use: string; readonly source: string; readonly key: string }
export interface WoodCutRow { readonly size: string; readonly lengthMm: number; readonly count: number; readonly uses: readonly string[] }
export interface WoodStockRow { readonly size: string; readonly stockFt: number; readonly count: number; readonly boardFeet: number }
export interface WoodOrder {
  readonly pieces: readonly WoodPiece[];
  readonly cuts: readonly WoodCutRow[];
  readonly stock: readonly WoodStockRow[];
  /** Nominal board feet of the stock, and the share of its length that is left over. */
  readonly boardFeet: number;
  readonly leftOver: number;
  /** Sizes whose boards are a good plan, not proved the least length that could be bought. */
  readonly notLeast: readonly string[];
  /** Sawn pieces longer than any stock. */
  readonly tooLong: readonly WoodCutRow[];
  /** Engineered wood, cut to order by its maker. */
  readonly engineered: readonly WoodCutRow[];
  /** Sets with nothing to list, and why the list may be short. */
  readonly notes: readonly string[];
  readonly dependsOn: readonly string[];
}

/** The framing sets a subject stands for: itself, or the house a fire blocking set lists. */
export const framingSetsOf = (elements: Elements, el: BimElement): readonly string[] => isFireBlocking(el) ? [...(fireBlockingOf(elements, el)?.settings.scope?.framing ?? []), el.id] : [el.id];
export const isWoodOrderSubject = (el: BimElement | undefined): el is BimElement => el !== undefined && (isFireBlocking(el) || isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el));

/** Cuts are marked to 1/16 in. */
const sixteenth = (mm: number): number => Math.round(mm / (25.4 / 16)) * (25.4 / 16);

function rows(pieces: readonly WoodPiece[]): WoodCutRow[] {
  const by = new Map<string, { size: string; lengthMm: number; count: number; uses: Set<string> }>();
  for (const p of pieces) {
    const lengthMm = sixteenth(p.lengthMm);
    const k = `${p.size}|${lengthMm.toFixed(2)}`;
    const r = by.get(k) ?? { size: p.size, lengthMm, count: 0, uses: new Set<string>() };
    r.count += 1; r.uses.add(p.use); by.set(k, r);
  }
  return [...by.values()].map((r) => ({ ...r, uses: [...r.uses].sort() })).sort((a, b) => a.size.localeCompare(b.size, "en", { numeric: true }) || b.lengthMm - a.lengthMm);
}

/** Every piece in these sets, and what the list depends on. */
export function woodPiecesOf(elements: Elements, ids: readonly string[]): Pick<WoodOrder, "pieces" | "notes" | "dependsOn"> {
  const listed: WoodPiece[] = [];
  const notes: string[] = [];
  const deps = new Set<string>();
  const take = (id: string, read: { readonly members: readonly { readonly key: string; readonly role: string; readonly size: string; readonly lengthMm: number }[]; readonly complete: boolean; readonly duplicateOf: string | null; readonly dependsOn: readonly string[] } | null, what: string) => {
    for (const d of read?.dependsOn ?? []) deps.add(d);
    if (!read || read.duplicateOf || read.members.length === 0) { notes.push(`${what} framing ${id} has no members to list${read?.duplicateOf ? `: it repeats ${read.duplicateOf}` : ""}.`); return; }
    if (!read.complete) notes.push(`${what} framing ${id} is incomplete: pieces are missing from this list.`);
    const sticks = stickLengths(elements, id);
    for (const m of read.members) listed.push({ size: m.size, lengthMm: sticks.get(m.key) ?? m.lengthMm, use: m.role.replace(/_/g, " "), source: id, key: m.key });
  };
  for (const id of new Set(ids)) {
    deps.add(id);
    const el = elements[id];
    if (!el) { notes.push(`${id} is not in the model.`); continue; }
    if (isWallFraming(el)) take(id, wallFramingOf(elements, el), "Wall");
    else if (isFloorFraming(el)) take(id, floorFramingOf(elements, el), "Floor");
    else if (isRoofFraming(el)) {
      const read = roofFramingOf(elements, el);
      if (read?.system === "trusses") { for (const d of read.dependsOn) deps.add(d); notes.push(`Roof framing ${id} is ${read.trusses.length} trusses: their supplier lists and cuts them.`); } else take(id, read, "Roof");
    } else if (isFireBlocking(el)) {
      const read = fireBlockingOf(elements, el);
      for (const d of read?.dependsOn ?? []) deps.add(d);
      for (const b of read?.blocks ?? []) listed.push({ size: b.size, lengthMm: b.lengthMm, use: "fire block", source: id, key: b.key });
      if (read && !read.record.ok) notes.push("Fire blocks are not worked out: there is no confirmed IRC 2021 Code of Record.");
    } else notes.push(`${id} is not a wood wall, floor or roof framing set, or a fire blocking set.`);
  }
  const isSteel = (p: WoodPiece) => parseCfsDesignation(p.size).ok;
  const pieces = listed.filter((p) => !isSteel(p));
  const steel = listed.filter(isSteel);
  if (steel.length) notes.push(`${steel.length} cold-formed steel pieces (${[...new Set(steel.map((p) => p.size))].sort().join(", ")}) are not in this wood list.`);
  return { pieces, notes, dependsOn: [...deps].filter((id) => elements[id]).sort() };
}

export function woodOrderOf(elements: Elements, ids: readonly string[], options: { readonly stockFeet?: readonly number[]; readonly kerfMm?: number } = {}): WoodOrder {
  const { pieces, notes, dependsOn } = woodPiecesOf(elements, ids);
  const lengths = [...new Set(options.stockFeet ?? STOCK_FEET)].filter((v) => v > 0).sort((a, b) => a - b);
  const longest = (lengths[lengths.length - 1] ?? 0) * FT;
  const kerf = options.kerfMm ?? SAW_KERF_MM;
  const sawn = pieces.filter((p) => SAWN.test(p.size));
  const fits = sawn.filter((p) => sixteenth(p.lengthMm) <= longest);
  const stock = new Map<string, WoodStockRow>();
  const notLeast: string[] = [];
  let cut = 0, bought = 0;
  for (const size of [...new Set(fits.map((p) => p.size))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    const [, b = "0", d = "0"] = SAWN.exec(size) ?? [];
    const mine = fits.filter((x) => x.size === size);
    const plan = planStock({ pieces: mine.map((p) => ({ key: `${p.source}|${p.key}`, lengthMm: sixteenth(p.lengthMm), count: 1 })), stockMm: lengths.map((ft) => ft * FT), kerfMm: kerf });
    cut += plan.netMm;
    bought += plan.boughtMm;
    if (!plan.least) notLeast.push(size);
    for (const stick of plan.sticks) {
      const ft = Math.round((stick.stockMm / FT) * 1e6) / 1e6;
      const k = `${size}|${ft}`;
      const row = stock.get(k);
      const each = (Number(b) * Number(d) * ft) / 12;
      stock.set(k, { size, stockFt: ft, count: (row?.count ?? 0) + 1, boardFeet: (row?.boardFeet ?? 0) + each });
    }
  }
  const list = [...stock.values()].sort((a, b) => a.size.localeCompare(b.size, "en", { numeric: true }) || b.stockFt - a.stockFt);
  return {
    pieces, cuts: rows(sawn), stock: list, boardFeet: list.reduce((s, r) => s + r.boardFeet, 0), leftOver: bought ? 1 - cut / bought : 0,
    notLeast,
    tooLong: rows(sawn.filter((p) => sixteenth(p.lengthMm) > longest)), engineered: rows(pieces.filter((p) => !SAWN.test(p.size))), notes, dependsOn,
  };
}
