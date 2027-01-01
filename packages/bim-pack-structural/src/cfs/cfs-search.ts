// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { inputDigest, jsonParameters, partKeys, readJson, writeJson, type JsonField } from "../json-parts";
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { cfsRollFormerSchema, selectedProduct, type CfsProduct } from "./cfs-catalog";
import { CFS_FLOOR_CLASS, CFS_ROOF_CLASS, cfsDeckKind, readCfsDeckSettings, type CfsDeckDesign, type CfsDeckKind, type CfsDeckSettings, type CfsFloorSettingsInput, type CfsRoofSettingsInput } from "./cfs-deck-settings";
import { cfsSupplySchema } from "./cfs-supply";
import { carriedEvidence, cfsClaimsSchema, cfsEvidence, type CfsDiffers } from "./cfs-evidence";
import { cfsGenericSections, designationKey, parseCfsDesignation, type CfsKind } from "./cfs-section";
import { CFS_WALL_CLASS, isCfsWall, readCfsWallSettings, type CfsWallDesign, type CfsWallSettings, type CfsWallSettingsInput } from "./cfs-wall-settings";

/**
 * What may change when lighter framing is looked for, and the settings each
 * combination makes. A search lists the choices: sections, spacings, plies,
 * bracing, steel. Whatever it doesn't list stays as the framing states it.
 *
 * Nothing here lays out or checks anything. Every combination goes through
 * the engine that frames and checks the set itself (see cfs-optimize.ts).
 *
 * Some of what an engineer states is true of the framing as it is, and may not
 * be of another: a connection's strength, what a brace holds, a calculation
 * done elsewhere. cfs-evidence.ts lists all of it with the choices it depends
 * on, and `carries` is where the engineer says for which it holds. Without
 * that, a combination that leans on such a statement comes out incomplete.
 */

const code = z.string().trim().toUpperCase().min(6).max(20);
const mm = z.number().finite().positive().max(100_000);
const words = z.string().trim().min(3).max(200);
const ksi = z.number().finite().min(25).max(100);
const plies = z.union([z.literal(1), z.literal(2)]);
/** One of a set's own products by its maker and, where one maker has two of a designation, its id. */
const sectionChoice = z.union([code, z.strictObject({ designation: code, maker: words, productId: words.optional() })]);
export type CfsSectionChoice = z.output<typeof sectionChoice>;
const sections = z.union([
  z.array(sectionChoice).min(1).max(40),
  /** The trade's common sections, or the products listed on the set, narrowed. Left out, depth is what the framing has now. */
  z.strictObject({ from: z.enum(["generic", "products"]), depthsIn: z.array(z.number().positive().max(24)).min(1).max(12).optional(), flangesIn: z.array(z.number().positive().max(6)).min(1).max(8).optional(), mils: z.array(z.number().int().min(18).max(130)).min(1).max(10).optional() }),
]);
const steel = z.strictObject({ name: z.string().trim().min(1).max(40), fyKsi: ksi, fuKsi: ksi, trackFyKsi: ksi.optional(), trackFuKsi: ksi.optional(), source: words });
/** Bridging goes with what it is claimed to brace: `bracing` replaces design.bracing, null takes it away, and left out it stays. The engine reads both by its own schemas. */
const bridgings = z.array(z.strictObject({
  name: z.string().trim().min(1).max(40), bridging: z.record(z.string(), z.unknown()).nullable(), bracing: z.record(z.string(), z.unknown()).nullable().optional(),
  blockingAtSupports: z.boolean().optional(), blockingRowsMm: z.array(mm).max(12).optional(),
})).min(1).max(8);

const common = {
  spacingsMm: z.array(mm.min(100).max(1220)).min(1).max(12).optional(),
  steels: z.array(steel).min(1).max(6).optional(),
  bridgings: bridgings.optional(),
  /** What was stated for this framing and holds for others too, by the engineer's word. */
  carries: z.strictObject({
    /** Walls: the load on each stud is spread along the wall. It is taken up or down with the spacing either way, and without this the result stays open. */
    studLoad: words.optional(),
    /** Thin sections that can be had in steel over 33 ksi, one by one, each with its grade and where that is confirmed. */
    steel: cfsSupplySchema.optional(),
    /** Strengths, bracing and the like, each for the choices it holds for. */
    evidence: cfsClaimsSchema.optional(),
  }).optional(),
  require: z.strictObject({ /** Every section must be a selected product checked against its maker's document. */ verifiedProducts: z.boolean().optional(), /** This machine must make every section, in place of the set's own record. */ rollFormer: cfsRollFormerSchema.optional() }).optional(),
  /** Combinations made, and how many of them are checked in full, lightest first. */
  most: z.strictObject({ combinations: z.number().int().min(1).max(2000).default(500), checked: z.number().int().min(1).max(300).default(60) }).optional(),
  /** Others this much heavier than the lightest that passes are checked and shown too. */
  closePercent: z.number().finite().min(0).max(50).default(5),
  /** Lengths steel is bought in, to estimate what is cut off. */
  stockLengthsMm: z.array(mm).min(1).max(12).optional(),
};
const wallSearch = z.strictObject({
  ...common, studs: sections.optional(), tracks: sections.optional(), headers: sections.optional(), headerAssemblies: z.array(z.enum(["back_to_back", "box"])).min(1).max(2).optional(),
  jacks: z.array(z.number().int().min(1).max(4)).min(1).max(4).optional(), kings: z.array(z.number().int().min(1).max(4)).min(1).max(4).optional(),
});
const deckCommon = { ...common, headers: sections.optional(), trimmers: sections.optional(), headerPlies: z.array(plies).min(1).max(2).optional(), trimmerPlies: z.array(plies).min(1).max(2).optional() };
const carrier = z.strictObject({ sizes: sections.optional(), plies: z.array(plies).min(1).max(2).optional() });
const floorSearch = z.strictObject({
  ...deckCommon, joists: sections.optional(), rims: sections.optional(), girders: z.record(z.string().min(1).max(12), carrier).optional(), continuous: z.array(z.boolean()).min(1).max(2).optional(),
  /** Only the ways the engineer allows the joists to run. Left out, they run as they do now. */
  directionsDeg: z.array(z.number().finite().min(-360).max(360)).min(1).max(8).optional(),
});
const roofSearch = z.strictObject({ ...deckCommon, rafters: sections.optional(), ridge: carrier.optional(), hip: carrier.optional(), valley: carrier.optional(), ties: sections.optional() });

export interface CfsSearchInputs { readonly wall: z.input<typeof wallSearch>; readonly floor: z.input<typeof floorSearch>; readonly roof: z.input<typeof roofSearch> }
export type CfsWallSearch = CfsSearchInputs["wall"];
export type CfsFloorSearch = CfsSearchInputs["floor"];
export type CfsRoofSearch = CfsSearchInputs["roof"];
export type CfsSearchInput = CfsWallSearch | CfsFloorSearch | CfsRoofSearch;
export type CfsFramingKind = "wall" | CfsDeckKind;
type Read = z.output<typeof wallSearch> & z.output<typeof floorSearch> & z.output<typeof roofSearch>;
/** A search once checked: the choices of all three kinds, those that aren't this kind's left out. */
export type CfsSearch = { readonly [K in keyof Read]?: Read[K] } & { readonly closePercent: number };
const SCHEMAS = { wall: wallSearch, floor: floorSearch, roof: roofSearch } as const;

export function readCfsSearch(kind: CfsFramingKind, input: unknown): CfsSearch | { readonly refused: string } {
  const r = SCHEMAS[kind].safeParse(input);
  return r.success ? (r.data as CfsSearch) : { refused: r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "the search"} ${i.message}`).join("; ") };
}

export type CfsFramingSettings = { readonly kind: "wall"; readonly wall: CfsWallSettings } | { readonly kind: CfsDeckKind; readonly deck: CfsDeckSettings };
export type CfsFramingInput = { readonly kind: "wall"; readonly wall: CfsWallSettingsInput } | { readonly kind: CfsDeckKind; readonly deck: CfsFloorSettingsInput | CfsRoofSettingsInput };

export const cfsFramingKind = (el: BimElement | undefined): CfsFramingKind | null => (el && isCfsWall(el) ? "wall" : cfsDeckKind(el));
export function cfsFramingSettings(el: BimElement): { readonly settings: CfsFramingSettings; readonly problems: readonly string[] } | null {
  const kind = cfsFramingKind(el);
  if (!kind) return null;
  if (kind === "wall") { const r = readCfsWallSettings(el); return { settings: { kind, wall: r.settings }, problems: r.problems }; }
  const r = readCfsDeckSettings(el);
  return { settings: { kind, deck: r.settings }, problems: r.problems };
}

// ---------------------------------------------------------------- combinations

/** One combination: every choice the search lists, and what follows from them, by name. */
export type CfsChange = Readonly<Record<string, CfsSectionChoice | string | number | boolean>>;
export const choiceKey = (c: CfsChange[string]): string => (typeof c === "object" ? `${c.designation} by ${c.maker}${c.productId ? ` ${c.productId}` : ""}` : String(c));
const nameOf = (c: CfsChange[string] | undefined): string => (typeof c === "object" ? c.designation : String(c ?? ""));

/** What each choice is called, in the order they are listed and tried. */
export const CFS_CHOICES: Readonly<Record<string, string>> = {
  stud: "Studs", joist: "Joists", rafter: "Rafters", spacingMm: "Spacing", directionDeg: "Joist direction", track: "Track", rim: "Rim", steel: "Steel", header: "Headers", headerAssembly: "Header assembly", headerPlies: "Header plies", jacks: "Jacks each side", kings: "Kings each side",
  trimmer: "Trimmers", trimmerPlies: "Trimmer plies", continuous: "Joists continuous", ridge: "Ridge", ridgePlies: "Ridge plies", hip: "Hips", hipPlies: "Hip plies", valley: "Valleys", valleyPlies: "Valley plies", ties: "Ties", bridging: "Bridging",
};
/** In a sentence, with a girder's own name left as it is. */
export const lower = (name: string): string => name.charAt(0).toLowerCase() + name.slice(1);
export const choiceName = (key: string): string => CFS_CHOICES[key] ?? (key.startsWith("girderPlies:") ? `Girder ${key.slice(12)} plies` : key.startsWith("girder:") ? `Girder ${key.slice(7)}` : key);

const layoutOf = (s: CfsFramingSettings) => (s.kind === "wall" ? s.wall.layout : s.kind === "floor" ? s.deck.floor : s.deck.roof);
export const productsOf = (s: CfsFramingSettings): readonly CfsProduct[] => (s.kind === "wall" ? s.wall.products : s.deck.products);
export const designOfSet = (s: CfsFramingSettings): CfsWallDesign | CfsDeckDesign | null => (s.kind === "wall" ? s.wall.design : s.deck.design);

/** What the set states now for a choice, or undefined where it states none. */
export function cfsStated(s: CfsFramingSettings, key: string): CfsChange[string] | undefined {
  const girder = (id: string) => (s.kind === "floor" ? s.deck.floor?.girders.find((g) => g.id === id) : undefined);
  if (key.startsWith("girder:")) return girder(key.slice(7))?.size;
  if (key.startsWith("girderPlies:")) return girder(key.slice(12))?.plies;
  if (key === "steel" || key === "bridging") return AS_IT_IS;
  if (s.kind === "wall") {
    const l = s.wall.layout;
    return l ? { stud: l.stud, track: l.track, spacingMm: l.spacingMm, header: l.header, jacks: l.jacks ?? 1, kings: l.kings, headerAssembly: s.wall.systems?.header?.assembly }[key] : undefined;
  }
  const f = s.deck.floor;
  const r = s.deck.roof;
  const any = f ?? r;
  if (!any) return undefined;
  return {
    joist: f?.joist, rim: f?.rim, directionDeg: f?.directionDeg, continuous: f?.continuous, rafter: r?.rafter, ridge: r?.ridge?.size, ridgePlies: r?.ridge?.plies, hip: r?.hip?.size, hipPlies: r?.hip?.plies,
    valley: r?.valley?.size, valleyPlies: r?.valley?.kind === "rafters" ? r.valley.plies : undefined, ties: r?.ties?.size, spacingMm: any.spacingMm, header: any.header, trimmer: any.trimmer, headerPlies: any.headerPlies, trimmerPlies: any.trimmerPlies,
  }[key];
}
/** The steel or bridging a set has, where a search lists others by name. */
export const AS_IT_IS = "as stated";

const TRACKS = new Set(["track", "rim"]);
const MAIN: Readonly<Record<CfsFramingKind, string>> = { wall: "stud", floor: "joist", roof: "rafter" };
const near = (a: number, b: number) => Math.abs(a - b) <= 0.03;

function choicesFor(key: string, from: z.output<typeof sections>, s: CfsFramingSettings): readonly CfsSectionChoice[] {
  if (Array.isArray(from)) return from;
  const kind: CfsKind = TRACKS.has(key) ? "track" : "stud";
  const now = parseCfsDesignation(nameOf(cfsStated(s, key) ?? cfsStated(s, MAIN[s.kind])));
  const depths = from.depthsIn ?? (now.ok ? [now.shape.webIn] : []);
  const fits = (d: string, own: CfsProduct["dimensions"]) => {
    const p = parseCfsDesignation(d, own ?? {});
    return p.ok && p.shape.kind === kind && depths.some((x) => near(x, p.shape.webIn)) && (from.flangesIn?.some((x) => near(x, p.shape.flangeIn)) ?? true) && (from.mils?.includes(p.shape.mils) ?? true);
  };
  if (from.from === "generic") return cfsGenericSections().map((g) => g.shape.designation).filter((d) => fits(d, undefined));
  return productsOf(s).filter((p) => fits(p.designation, p.dimensions)).map((p) => ({ designation: designationKey(p.designation), maker: p.maker, ...(p.productId ? { productId: p.productId } : {}) }));
}

/** A track or header that matched its stud or joist goes on matching it: the same thickness if it had it, and always the same depth. */
function follow(track: string, was: string, now: string): string {
  const t = /^(\d+)T(\d+)-(\d+)$/.exec(designationKey(track));
  const a = /^(\d+)S\d+-(\d+)$/.exec(designationKey(was));
  const b = /^(\d+)S\d+-(\d+)$/.exec(designationKey(now));
  if (!t || !a || !b || (a[1] === b[1] && a[2] === b[2])) return track;
  return `${t[1] === a[1] ? b[1] : t[1]}T${t[2]}-${t[3] === a[2] ? b[2] : t[3]}`;
}

/** Each choice the search lists, with its values, in a fixed order. */
export function cfsAxes(s: CfsFramingSettings, q: CfsSearch): { readonly axes: readonly (readonly [key: string, values: readonly CfsChange[string][]])[] } | { readonly refused: string } {
  const axes: [string, readonly CfsChange[string][]][] = [];
  const add = (key: string, values: readonly CfsChange[string][] | undefined) => { if (values) axes.push([key, [...new Map(values.map((v) => [choiceKey(v), v])).values()]]); };
  const size = (key: string, from: z.output<typeof sections> | undefined) => { if (from) add(key, choicesFor(key, from, s)); };
  size("stud", q.studs); size("joist", q.joists); size("rafter", q.rafters);
  add("spacingMm", q.spacingsMm); add("directionDeg", q.directionsDeg);
  size("track", q.tracks); size("rim", q.rims);
  add("steel", q.steels?.map((x) => x.name));
  size("header", q.headers); add("headerAssembly", q.headerAssemblies); add("headerPlies", q.headerPlies); add("jacks", q.jacks); add("kings", q.kings);
  size("trimmer", q.trimmers); add("trimmerPlies", q.trimmerPlies); add("continuous", q.continuous);
  for (const [id, g] of Object.entries(q.girders ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))) { size(`girder:${id}`, g.sizes); add(`girderPlies:${id}`, g.plies); }
  for (const k of ["ridge", "hip", "valley"] as const) { size(k, q[k]?.sizes); add(`${k}Plies`, q[k]?.plies); }
  size("ties", q.ties);
  add("bridging", q.bridgings?.map((x) => x.name));
  if (!axes.length) return { refused: "The search lists nothing to choose from: give sections, spacings or another choice." };
  const none = axes.find(([, v]) => !v.length);
  if (none) return { refused: `No section matches what the search asks of ${lower(choiceName(none[0]))}.` };
  // A ridge, girder or tie the framing hasn't got can't be swapped for another: adding one is a change of layout.
  const missing = axes.find(([k]) => /^(girder|ridge|hip|valley|ties|headerAssembly)/.test(k) && cfsStated(s, k) === undefined);
  if (missing) return { refused: `The framing has no ${lower(choiceName(missing[0]))} to choose sizes for. State one in its layout first.` };
  const odd = (q.carries?.evidence ?? []).flatMap((c) => (c.for === "listed" ? [] : Object.keys(c.for))).find((k) => !(k in CFS_CHOICES) && !/^girder(Plies)?:/.test(k));
  if (odd) return { refused: `carries.evidence is for "${odd}", which is not a choice. Name one of ${Object.keys(CFS_CHOICES).join(", ")}, girder:G1 or girderPlies:G1.` };
  for (const [what, list] of [["steels", q.steels], ["bridgings", q.bridgings]] as const) if (list && (new Set(list.map((x) => x.name)).size !== list.length || list.some((x) => x.name === AS_IT_IS))) return { refused: `Give each of ${what} its own name, other than "${AS_IT_IS}".` };
  return { axes };
}

/** What follows from a combination's choices and isn't listed itself. */
export function resolved(s: CfsFramingSettings, change: CfsChange): CfsChange {
  const main = MAIN[s.kind];
  const [was, now] = [nameOf(cfsStated(s, main)), change[main]];
  if (now === undefined || nameOf(now) === was) return change;
  const out: Record<string, CfsChange[string]> = { ...change };
  for (const key of s.kind === "wall" ? ["track"] : s.kind === "floor" ? ["rim"] : []) {
    const t = cfsStated(s, key);
    if (out[key] === undefined && t !== undefined) out[key] = follow(nameOf(t), was, nameOf(now));
  }
  if (s.kind !== "wall") for (const key of ["header", "trimmer"]) {
    const t = cfsStated(s, key);
    if (out[key] === undefined && t !== undefined && nameOf(t) === was) out[key] = now;
  }
  return out;
}

/** The combinations, in a fixed order, up to `most`. */
export function* combinations(axes: readonly (readonly [string, readonly CfsChange[string][]])[], most: number): Generator<CfsChange> {
  const at = axes.map(() => 0);
  for (let n = 0; n < most; n++) {
    yield Object.fromEntries(axes.map(([k, v], i) => [k, v[at[i] ?? 0] as CfsChange[string]]));
    let i = axes.length - 1;
    for (; i >= 0; i--) { at[i] = (at[i] ?? 0) + 1; if ((at[i] ?? 0) < (axes[i]?.[1].length ?? 0)) break; at[i] = 0; }
    if (i < 0) return;
  }
}
export const candidateId = (change: CfsChange): string => `c${inputDigest(Object.entries(change).map(([k, v]) => [k, choiceKey(v)]).sort(([a], [b]) => ((a ?? "") < (b ?? "") ? -1 : 1)))}`;
/** What the set has now for every choice in `change`, as a combination of its own. */
export const asItStands = (s: CfsFramingSettings, keys: readonly string[]): CfsChange => Object.fromEntries(keys.flatMap((k) => { const v = cfsStated(s, k); return v === undefined ? [] : [[k, v]]; }));

// -------------------------------------------------------------------- settings

/** Which choices a combination really changes: another size, another of the set's products, or a size of its own that an opening gives up. */
export function changesOf(s: CfsFramingSettings, change: CfsChange, q?: CfsSearch): readonly CfsDiffers[] {
  const d = designOfSet(s);
  const openings = Object.values((layoutOf(s)?.openings ?? {}) as Readonly<Record<string, Readonly<Record<string, unknown>>>>);
  return Object.entries(change).flatMap(([key, value]) => {
    // A floor or roof with no header or trimmer of its own makes them of its joists or rafters.
    const was = cfsStated(s, key) ?? (s.kind !== "wall" && (key === "header" || key === "trimmer") ? cfsStated(s, MAIN[s.kind]) : undefined);
    const now = nameOf(value);
    // A steel or bridging listed by name can be the one the framing has.
    const steel = key === "steel" ? q?.steels?.find((x) => x.name === value) : undefined;
    if (steel && d && steel.fyKsi === d.fyKsi && steel.fuKsi === d.fuKsi && (!("trackFuKsi" in d) || ((steel.trackFuKsi ?? d.trackFuKsi) === d.trackFuKsi && (steel.trackFyKsi ?? d.trackFyKsi) === d.trackFyKsi))) return [];
    const braced = key === "bridging" ? q?.bridgings?.find((x) => x.name === value) : undefined;
    if (braced && JSON.stringify(braced.bridging) === JSON.stringify(layoutOf(s)?.bridging ?? null)) return [];
    const chosen = selectedProduct(productsOf(s), now);
    const same = was !== undefined && (typeof value === "number" && typeof was === "number" ? Math.abs(value - was) <= 1e-6
      : typeof value === "object" ? designationKey(now) === designationKey(nameOf(was)) && chosen?.maker === value.maker && (value.productId === undefined || chosen.productId === value.productId) : choiceKey(value) === choiceKey(was));
    const own = openings.map((o) => o[key]).find((v) => v !== undefined && v !== value && !(typeof v === "string" && designationKey(v) === designationKey(now)));
    return same && own === undefined ? [] : [{ key, name: lower(choiceName(key)), was: same ? String(own) : nameOf(was), now, value }];
  });
}

/** Up to the hundredth of a pound, never down. */
const up = (v: number) => Math.ceil(v * 100 - 1e-6) / 100;

export interface CfsMade {
  readonly input: CfsFramingInput;
  /** What the set states for its own framing only, and nobody says holds for this one. */
  readonly unproven: readonly string[];
  /** What was carried over on the engineer's word. */
  readonly carried: readonly string[];
}

/** A wall's layout with other sizes, spacing, jacks or kings. An opening with a header, jacks or kings of its own takes the ones being tried. */
export function wallLayoutWith(layout: NonNullable<CfsWallSettings["layout"]>, change: CfsChange): NonNullable<CfsWallSettings["layout"]> {
  const each = { ...(change.header === undefined ? {} : { header: nameOf(change.header) }), ...(change.jacks === undefined ? {} : { jacks: Number(change.jacks) }), ...(change.kings === undefined ? {} : { kings: Number(change.kings) }) };
  const openings = Object.fromEntries(Object.entries(layout.openings).map(([id, o]) => [id, { ...o, ...Object.fromEntries(Object.entries(each).filter(([k]) => o[k as keyof typeof o] !== undefined)) }]));
  return { ...layout, ...each, openings, ...(change.stud === undefined ? {} : { stud: nameOf(change.stud) }), ...(change.track === undefined ? {} : { track: nameOf(change.track) }), ...(change.spacingMm === undefined ? {} : { spacingMm: Number(change.spacingMm) }) };
}

/** The settings a combination makes, ready for the engine that frames and checks the set. */
export function settingsFor(s: CfsFramingSettings, q: CfsSearch, change: CfsChange): CfsMade | { readonly refused: string } {
  const l = layoutOf(s);
  const d = designOfSet(s);
  if (!l || !d) return { refused: "The framing states no layout or no loads." };
  const unproven: string[] = [];
  const carried: string[] = [];
  const has = (key: string) => change[key] !== undefined;
  const size = (key: string) => nameOf(change[key]);
  const changed = changesOf(s, change, q);

  // A named product is the one selected for its designation, in place of any other.
  const picks = Object.values(change).filter((v): v is Exclude<CfsSectionChoice, string> => typeof v === "object");
  let products: readonly CfsProduct[] = productsOf(s);
  for (const pick of picks) {
    const is = (p: CfsProduct) => designationKey(p.designation) === designationKey(pick.designation) && p.maker === pick.maker && (pick.productId === undefined || p.productId === pick.productId);
    const found = products.filter(is);
    if (found.length !== 1) return { refused: `${found.length ? "More than one product matches" : "No product listed on the framing is"} ${choiceKey(pick)}.` };
    products = products.map((p) => (designationKey(p.designation) === designationKey(pick.designation) ? { ...p, selected: is(p) } : p));
  }
  const steelNow = q.steels?.find((x) => x.name === change.steel);
  const braced = q.bridgings?.find((x) => x.name === change.bridging);
  if ((has("steel") && change.steel !== AS_IT_IS && !steelNow) || (has("bridging") && change.bridging !== AS_IT_IS && !braced)) return { refused: "The search no longer lists the steel or bridging this combination names." };
  const steelPart = steelNow ? { fyKsi: steelNow.fyKsi, fuKsi: steelNow.fuKsi, materialSource: steelNow.source } : {};
  const bracingPart = braced?.bracing === undefined ? {} : { bracing: braced.bracing ?? undefined };
  const spacing = has("spacingMm") ? Number(change.spacingMm) : l.spacingMm;
  const moved = Math.abs(spacing - l.spacingMm) > 1e-6 || (s.kind === "floor" && has("directionDeg") && change.directionDeg !== s.deck.floor?.directionDeg);

  // Loads named by a member's number belong to where that member stood.
  const named = [...Object.keys(d.members), ...("stiffeners" in d ? Object.keys(d.stiffeners ?? {}) : [])];
  if (moved && named.length) unproven.push(`Loads or stiffeners are stated for ${named.slice(0, 3).join(", ")} by name, and another spacing or direction puts other members there`);
  const evidence = carriedEvidence(cfsEvidence(s, (key) => cfsStated(s, key), braced?.bracing === null ? "gone" : braced?.bracing ? "braced" : "kept"), changed, q.carries?.evidence ?? []);
  unproven.push(...evidence.unproven);
  carried.push(...evidence.carried);

  if (s.kind === "wall") {
    const w = s.wall;
    const layout = w.layout;
    const design = w.design;
    if (!layout || !design || !w.wallId) return { refused: "The framing states no wall, layout or loads." };
    const ratio = spacing / layout.spacingMm;
    const lifted = w.systems?.uplift;
    let studAxialLb = design.studAxialLb;
    let loadSource = design.loadSource;
    let systems = w.systems;
    if (Math.abs(ratio - 1) > 1e-9 && (studAxialLb > 0 || lifted?.studLb)) {
      studAxialLb = up(studAxialLb * ratio);
      if (systems && lifted?.studLb) systems = { ...systems, uplift: { ...lifted, studLb: up(lifted.studLb * ratio) } };
      const why = q.carries?.studLoad;
      if (why) { carried.push(`The load on each stud goes with the spacing: ${why}`); loadSource = `${design.loadSource}${`; ${studAxialLb} lb a stud here, spread along the wall`}`.slice(0, 200); }
      else unproven.push("The load is stated on each stud at the spacing it has now. It is taken here as spread along the wall, so that the wall carries what it did. carries.studLoad says if that is so");
    }
    if (has("headerAssembly") && systems?.header) systems = { ...systems, header: { ...systems.header, assembly: change.headerAssembly as "box" | "back_to_back" } };
    return { unproven, carried, input: { kind: "wall", wall: {
      wallId: w.wallId, layout: { ...wallLayoutWith(layout, change), ...(braced ? { bridging: (braced.bridging ?? undefined) as typeof layout.bridging } : {}) },
      design: { ...design, ...steelPart, ...(steelNow?.trackFuKsi ? { trackFuKsi: steelNow.trackFuKsi } : {}), ...(steelNow?.trackFyKsi ? { trackFyKsi: steelNow.trackFyKsi } : {}), ...(bracingPart as Partial<CfsWallDesign>), studAxialLb, loadSource },
      products, ...(w.rollFormer ? { rollFormer: w.rollFormer } : {}), ...(w.fasteners ? { fasteners: w.fasteners } : {}), ...(systems ? { systems } : {}),
    } } };
  }

  const k = s.deck;
  if (!k.hostId || !k.design) return { refused: "The framing states no floor or roof, or no loads." };
  const both = {
    spacingMm: spacing, ...Object.fromEntries((["header", "trimmer"] as const).filter(has).map((x) => [x, size(x)])), ...Object.fromEntries((["headerPlies", "trimmerPlies"] as const).filter(has).map((x) => [x, change[x]])),
    ...(braced ? { bridging: braced.bridging ?? undefined, ...(braced.blockingAtSupports === undefined ? {} : { blockingAtSupports: braced.blockingAtSupports }) } : {}),
  };
  // An opening with plies of its own takes the ones being tried.
  const openings = Object.fromEntries(Object.entries(l.openings as Record<string, Record<string, unknown>>).map(([id, o]) => [id, { ...o, ...Object.fromEntries((["headerPlies", "trimmerPlies"] as const).filter((x) => has(x) && o[x] !== undefined).map((x) => [x, change[x]])) }]));
  const rest = { design: { ...k.design, ...steelPart, ...bracingPart }, products, ...(k.rollFormer ? { rollFormer: k.rollFormer } : {}), ...(k.fasteners ? { fasteners: k.fasteners } : {}) };
  if (k.floor) {
    const f = k.floor;
    const layout = {
      ...f, ...both, openings, ...(has("joist") ? { joist: size("joist") } : {}), ...(has("rim") ? { rim: size("rim") } : {}), ...(has("directionDeg") ? { directionDeg: change.directionDeg } : {}), ...(has("continuous") ? { continuous: change.continuous } : {}),
      ...(braced?.blockingRowsMm ? { blockingRowsMm: braced.blockingRowsMm } : {}), girders: f.girders.map((g) => ({ ...g, ...(has(`girder:${g.id}`) ? { size: size(`girder:${g.id}`) } : {}), ...(has(`girderPlies:${g.id}`) ? { plies: change[`girderPlies:${g.id}`] } : {}) })),
    };
    return { unproven, carried, input: { kind: "floor", deck: { kind: "floor", hostId: k.hostId, layout, ...rest } as CfsFloorSettingsInput } };
  }
  const r = k.roof;
  if (!r) return { refused: "The framing states no layout." };
  const part = <T extends object>(key: string, was: T | undefined) => (was ? { ...was, ...(has(key) ? { size: size(key) } : {}), ...(has(`${key}Plies`) ? { plies: change[`${key}Plies`] } : {}) } : undefined);
  const layout = Object.fromEntries(Object.entries({ ...r, ...both, openings, ...(has("rafter") ? { rafter: size("rafter") } : {}), ridge: part("ridge", r.ridge), hip: part("hip", r.hip), valley: part("valley", r.valley), ties: part("ties", r.ties) }).filter(([, v]) => v !== undefined));
  return { unproven, carried, input: { kind: "roof", deck: { kind: "roof", hostId: k.hostId, layout: layout as unknown, ...rest } as CfsRoofSettingsInput } };
}

// ---------------------------------------------------------------- kept on a set

/** As stored on a set. A building's own search keeps what each set had first the same way. */
export const cfsKeptSchema = z.strictObject({
  // Kept outside the search only if its original list is full or the name is taken.
  priorSteel: steel.optional(),
  priorBridging: bridgings.element.optional(),
  search: z.record(z.string(), z.unknown()), /** The combination the framing had before one was applied. */ first: z.record(z.string(), /** As written: a steel or bridging name isn't a size, and keeps its case. */ z.union([z.string(), sectionChoice, z.number(), z.boolean()])).optional() });
export type CfsKeptSearch = z.output<typeof cfsKeptSchema>;
const SEARCH: JsonField<CfsKeptSearch> = {
  key: "struct.cfs_search", max: 4000, label: "Steel framing choices", property: "FramingChoices", schema: cfsKeptSchema,
  description: "JSON: the sections, spacings and other choices compared for this framing, and what it had first. The comparison is worked out again each time it is read; nothing here changes the framing.",
};
export const cfsSearchParameters = (): PackParameterSet["parameters"] => jsonParameters([SEARCH as JsonField<unknown>], { classId: CFS_WALL_CLASS, group: "Steel framing choices", pset: "MutinyBIM_SteelFramingChoices" })
  .map((p) => ({ ...p, classes: [CFS_WALL_CLASS, CFS_FLOOR_CLASS, CFS_ROOF_CLASS] }));
export function cfsKeptSearch(el: BimElement): { readonly kept: CfsKeptSearch | null; readonly problems: readonly string[] } { const problems: string[] = []; return { kept: readJson(el, SEARCH, problems) ?? null, problems }; }
/** The values that keep a search on a set, or clear it. */
export function cfsSearchValues(k: CfsKeptSearch | null): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const values: Record<string, string | null> = Object.fromEntries(partKeys(SEARCH).map((x) => [x, null]));
  const refused = k ? writeJson(SEARCH, k, values) : null;
  return refused ? { refused } : { values };
}
