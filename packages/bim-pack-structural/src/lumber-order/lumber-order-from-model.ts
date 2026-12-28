// SPDX-License-Identifier: Apache-2.0
import { lengthText, planStock, splitStockLength, type StockPlan, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { fireBlockingOf } from "../fire-blocking/fire-blocking-from-model";
import { isFireBlocking } from "../fire-blocking/fire-blocking-settings";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { lumberOf } from "../wood-framing/wall-framing-members";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { stickLengths } from "../wood-fabrication/set-cuts";
import { isLumberOrder, lumberOrders, lumberStockKey, readLumberOrderSettings, type LumberOrderSettings } from "./lumber-order-settings";

/**
 * What to buy for the wood framing as it is now, and how to cut it.
 *
 * Pieces come from the framing sets' own members, one for each stick of a
 * built-up member. Each is pooled with the others of its size and the wood
 * the engineer specified, and cut from the lengths they say are sold. Wood of
 * another species, grade or treatment never shares a stick, and a piece no
 * stated length reaches is reported, not spliced. Every piece in the framing
 * is either in a cutting plan or in the list of those left out, with why.
 */

type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;
/** Cut lengths are taken to a sixteenth of an inch. */
const STEP = IN / 16;

export interface OrderPiece { readonly set: string; readonly member: string; readonly role: string; readonly size: string; readonly lengthMm: number; /** Which part of a joined member, "1 of 2". */ readonly part?: string }
export interface OrderPattern { readonly count: number; readonly stockMm: number; readonly cuts: readonly { readonly lengthMm: number; readonly count: number }[]; readonly kerfMm: number; readonly offcutMm: number; readonly pieces: readonly string[] }
export interface OrderGroup {
  readonly material: LumberOrderSettings["materials"][number];
  readonly size: string;
  readonly pieces: readonly OrderPiece[];
  /** spare: sticks over the plan's count, by the engineer's allowance. Everything else here is the plan alone. */
  readonly buy: readonly { readonly stockMm: number; readonly count: number; readonly spare: number }[];
  readonly patterns: readonly OrderPattern[];
  /** bought = net + saw cuts + offcuts. */
  readonly netMm: number;
  readonly boughtMm: number;
  readonly kerfMm: number;
  readonly offcutMm: number;
  /** No plan from these lengths buys less than this. */
  readonly boundMm: number;
  readonly least: boolean;
  /** Nominal, of the plan, and with the spare sticks. Null for engineered wood, which is not sold by the board foot. */
  readonly boardFeet: number | null;
  readonly orderedBoardFeet: number | null;
}
export interface LeftOut { readonly why: "no_material" | "too_long" | "not_sawn"; readonly piece: OrderPiece }
export interface OrderFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string; readonly ids: readonly string[] }
export interface LumberOrderRead {
  readonly id: string;
  readonly settings: LumberOrderSettings | null;
  readonly groups: readonly OrderGroup[];
  readonly leftOut: readonly LeftOut[];
  /** Members in the framing, members cut whole, members joined from parts, and members left out. The first is the sum of the others. */
  readonly count: { readonly framing: number; readonly whole: number; readonly joined: number; readonly leftOut: number };
  readonly findings: readonly OrderFinding[];
  readonly complete: boolean;
  readonly dependsOn: readonly string[];
}

export const LUMBER_ORDER_NOT_COVERED = "Prices, delivery, offcuts already on site, how many of a length the yard has, sheathing, trusses, steel studs and fasteners. Each piece is ordered at the square-ended length that holds its plumb and angled cuts: two bevelled ends are never nested. Lumber is taken as long as it is sold, with no trimming of its ends.";

const cache = new WeakMap<Elements, Map<string, LumberOrderRead>>();
export function lumberOrderOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial", only?: ReadonlySet<string>): LumberOrderRead | null {
  if (!isLumberOrder(el)) return null;
  // A partial takeoff has its own cuts and spares. Never replace the complete order in the cache.
  if (only) return readOrder(elements, el, units, only);
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, LumberOrderRead>()));
  const key = `${el.id}|${units}`;
  const hit = by.get(key);
  if (hit) return hit;
  const read = readOrder(elements, el, units);
  by.set(key, read);
  return read;
}

/** The search is the slow part, and most edits change no cut: the same list gives the same plan. */
const plans = new Map<string, StockPlan>();
function plan(pieces: readonly { readonly key: string; readonly lengthMm: number }[], stockMm: readonly number[], kerfMm: number): StockPlan {
  const key = JSON.stringify([stockMm, kerfMm, pieces.map((p) => [p.key, p.lengthMm])]);
  const hit = plans.get(key);
  if (hit) return hit;
  const made = planStock({ pieces: pieces.map((p) => ({ ...p, count: 1 })), stockMm, kerfMm });
  const oldest = plans.size >= 60 ? plans.keys().next().value : undefined;
  if (oldest !== undefined) plans.delete(oldest);
  plans.set(key, made);
  return made;
}

interface Source { readonly members: readonly OrderPiece[]; readonly dependsOn: readonly string[]; readonly errors: boolean; readonly duplicateOf: string | null; readonly stale: boolean; readonly trusses: number }
function sourceOf(elements: Elements, id: string, units: UnitSystem): Source | null {
  const el = elements[id];
  if (!el) return null;
  // A sloped or angled end takes more stick than the member's own length.
  const sticks = stickLengths(elements, id, units);
  const of = (r: { members: readonly { key: string; role: string; size: string; lengthMm: number }[]; dependsOn: readonly string[]; findings: readonly { severity: string }[]; duplicateOf: string | null; stale: boolean } | null, trusses = 0): Source | null =>
    r && { members: r.members.map((m) => ({ set: id, member: m.key, role: m.role, size: m.size, lengthMm: Math.round((sticks.get(m.key) ?? m.lengthMm) / STEP) * STEP })), dependsOn: r.dependsOn, errors: r.findings.some((f) => f.severity === "error"), duplicateOf: r.duplicateOf, stale: r.stale, trusses };
  if (isWallFraming(el)) return of(wallFramingOf(elements, el, units));
  if (isFloorFraming(el)) return of(floorFramingOf(elements, el, units));
  if (isRoofFraming(el)) { const r = roofFramingOf(elements, el, units); return of(r, r?.trusses.length); }
  if (isFireBlocking(el)) { const r = fireBlockingOf(elements, el); return of(r && { ...r, members: r.blocks.map((b) => ({ ...b, role: "fire_block" })), duplicateOf: null }); }
  return null;
}

function readOrder(elements: Elements, el: BimElement, units: UnitSystem, only?: ReadonlySet<string>): LumberOrderRead {
  const { settings, problems } = readLumberOrderSettings(el);
  const s = only && settings ? { ...settings, sets: settings.sets.filter((id) => only.has(id)) } : settings;
  const findings: OrderFinding[] = [];
  const find = (code: string, severity: OrderFinding["severity"], ids: readonly string[], message: string) => findings.push({ code, severity, ids: [el.id, ...ids], message });
  const deps = new Set<string>();
  const none = { groups: [], leftOut: [], count: { framing: 0, whole: 0, joined: 0, leftOut: 0 } };
  const done = (r: Pick<LumberOrderRead, "groups" | "leftOut" | "count">): LumberOrderRead => {
    const rank = (x: OrderFinding["severity"]) => (x === "error" ? 0 : x === "warning" ? 1 : 2);
    return { id: el.id, settings: s, ...r, findings: [...findings].sort((a, b) => rank(a.severity) - rank(b.severity)), complete: !findings.some((f) => f.severity === "error"), dependsOn: [...deps].filter((d) => d !== el.id && elements[d]).sort() };
  };
  for (const p of problems) find("unreadable", "error", [], `${el.id}: ${p}. State it again.`);
  if (!s) { if (!problems.length) find("unstated", "error", [], `${el.id} states no framing or lumber.`); return done(none); }

  const all: OrderPiece[] = [];
  for (const id of s.sets) {
    deps.add(id);
    const src = sourceOf(elements, id, units);
    if (!src) { find("set-lost", "error", [id], `${id} is not wood framing or fire blocking in the model: nothing is ordered for it.`); continue; }
    for (const d of src.dependsOn) deps.add(d);
    if (src.duplicateOf) find("set-duplicate", "warning", [id], `${id} frames what ${src.duplicateOf} already does, so it adds nothing.`);
    if (src.errors) find("set-incomplete", "error", [id], `${id} has framing errors, so its list may be short. Fix them before ordering.`);
    if (src.stale) find("set-stale", "warning", [id], `${id} was saved as parts and has changed since: this orders the framing as it is now, not the saved parts.`);
    if (src.trusses) find("trusses", "info", [id], `${id} has ${src.trusses} truss${src.trusses === 1 ? "" : "es"}: their supplier's, not in this order.`);
    all.push(...src.members);
  }
  for (const other of lumberOrders(elements)) {
    const twice = other.id === el.id ? [] : (readLumberOrderSettings(other).settings?.sets ?? []).filter((x) => s.sets.includes(x));
    if (twice.length) { deps.add(other.id); find("ordered-twice", "warning", [other.id, ...twice], `${twice.slice(0, 3).join(", ")} ${twice.length === 1 ? "is" : "are"} also in ${other.id}: it would be bought twice.`); }
  }

  const kerfMm = s.kerfIn * IN;
  const leftOut: LeftOut[] = [];
  const pools = new Map<string, { material: LumberOrderSettings["materials"][number]; size: string; pieces: OrderPiece[] }>();
  let whole = 0;
  let joined = 0;
  const used = new Set<string>();
  for (const p of all) {
    // Engineered wood is planned only where a material names its size: its maker sells the lengths, not a yard.
    if (!lumberOf(p.size) && !s.materials.some((m) => m.sizes.includes(p.size))) { leftOut.push({ why: "not_sawn", piece: p }); continue; }
    const material = s.materials.reduce<LumberOrderSettings["materials"][number] | null>((m, x) => (x.sizes.includes(p.size) && (!x.roles || x.roles.includes(p.role)) && (!x.sets || x.sets.includes(p.set)) ? x : m), null);
    if (!material) { leftOut.push({ why: "no_material", piece: p }); continue; }
    used.add(material.id);
    const longest = Math.max(...material.stockIn) * IN;
    const key = lumberStockKey(material, p.size);
    const pool = pools.get(key) ?? { material, size: p.size, pieces: [] };
    if (p.lengthMm <= longest + 1e-6) { pool.pieces.push(p); whole++; }
    else {
      const least = (s.joined?.minPieceIn ?? 0) * IN;
      const cut = s.joined?.roles.includes(p.role) ? splitStockLength(p.lengthMm, longest, least) : [];
      if (!cut.length) { leftOut.push({ why: "too_long", piece: p }); continue; }
      cut.forEach((lengthMm, i) => pool.pieces.push({ ...p, lengthMm, part: `${i + 1} of ${cut.length}` }));
      joined++;
    }
    pools.set(key, pool);
  }

  const groups = [...pools.values()].map(({ material, size, pieces }): OrderGroup => {
    const r = plan(pieces.map((p) => ({ key: `${p.set}/${p.member}${p.part ? ` (${p.part})` : ""}`, lengthMm: p.lengthMm })), material.stockIn.map((x) => x * IN), kerfMm);
    const patterns = new Map<string, OrderPattern>();
    for (const stick of r.sticks) {
      const cuts = new Map<number, number>();
      for (const q of stick.pieces) cuts.set(q.lengthMm, (cuts.get(q.lengthMm) ?? 0) + 1);
      const k = `${stick.stockMm}|${[...cuts].join(";")}`;
      const had = patterns.get(k);
      patterns.set(k, had ? { ...had, count: had.count + 1, pieces: [...had.pieces, ...stick.pieces.map((q) => q.key)] }
        : { count: 1, stockMm: stick.stockMm, cuts: [...cuts].map(([lengthMm, count]) => ({ lengthMm, count })), kerfMm: stick.kerfMm, offcutMm: stick.offcutMm, pieces: stick.pieces.map((q) => q.key) });
    }
    const buy = new Map<number, number>();
    for (const x of r.sticks) buy.set(x.stockMm, (buy.get(x.stockMm) ?? 0) + 1);
    const [w = 0, d = 0] = size.split("x").map(Number);
    const feet = (mm: number) => (lumberOf(size) ? (w * d * (mm / 304.8)) / 12 : null);
    // 5% of 40 is 2, not 3: the sum in binary can land a hair over a whole number.
    const list = [...buy].map(([stockMm, count]) => ({ stockMm, count, spare: Math.ceil((count * (material.spare?.percent ?? 0)) / 100 - 1e-9) })).sort((a, b) => a.stockMm - b.stockMm);
    return {
      material, size, pieces, patterns: [...patterns.values()], buy: list,
      netMm: r.netMm, boughtMm: r.boughtMm, kerfMm: r.kerfMm, offcutMm: r.offcutMm, boundMm: r.boundMm, least: r.least, boardFeet: feet(r.boughtMm), orderedBoardFeet: feet(list.reduce((n, b) => n + b.stockMm * (b.count + b.spare), 0)),
    };
  }).sort((a, b) => s.materials.indexOf(a.material) - s.materials.indexOf(b.material) || a.size.localeCompare(b.size, "en", { numeric: true }));

  const say = (why: LeftOut["why"]) => {
    const l = leftOut.filter((x) => x.why === why).map((x) => x.piece);
    return { n: l.length, sets: [...new Set(l.map((p) => p.set))], sizes: [...new Set(l.map((p) => `${p.size} ${p.role.replace(/_/g, " ")}`))].slice(0, 4).join(", "), longest: Math.max(0, ...l.map((p) => p.lengthMm)) };
  };
  const pieces = (n: number) => `${n} piece${n === 1 ? "" : "s"}`;
  const bare = say("no_material");
  if (bare.n) find("material-unstated", "error", bare.sets, `${pieces(bare.n)} (${bare.sizes}) have no species, grade and lengths stated: they are not in the order.`);
  const long = say("too_long");
  if (long.n) find("too-long", "error", long.sets, `${pieces(long.n)} (${long.sizes}), up to ${lengthText(long.longest, units)}, are longer than any length stated. State a longer one, or which members may be joined.`);
  const made = say("not_sawn");
  if (made.n) find("not-sawn", "warning", made.sets, `${pieces(made.n)} (${made.sizes}) are not sawn lumber: order them from their maker.`);
  if (joined) find("joined", "info", [], `${joined} member${joined === 1 ? " is" : "s are"} longer than any length sold and cut as parts to join end to end (${s.joined?.source}). Where the joints go, and how they are fastened, is not checked.`);
  const loose = groups.filter((g) => !g.least);
  if (loose.length) find("not-proved-least", "info", [], `${loose.map((g) => `${g.size} ${g.material.id}: within ${lengthText(g.boughtMm - g.boundMm, units)} of the least possible`).join("; ")}. It is the best plan found.`);
  const idle = s.materials.filter((m) => !used.has(m.id));
  if (idle.length) find("material-unused", "info", [], `${idle.map((m) => m.id).join(", ")}: no piece in these sets uses ${idle.length === 1 ? "it" : "them"}.`);
  return done({ groups, leftOut, count: { framing: all.length, whole, joined, leftOut: leftOut.length } });
}
