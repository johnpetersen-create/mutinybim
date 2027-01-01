// SPDX-License-Identifier: Apache-2.0
import type { CfsWallDemand } from "./cfs-takedown";
import type { FramingOpeningInput } from "../wood-framing/wall-framing-members";
import { sectionFor, selectedProduct } from "./cfs-catalog";
import { braceStiffness, uniformBraceForce, WALL_BRACE_SHARE } from "./cfs-bracing";
import { productSource } from "./cfs-product-check";
import { checkCfsMember, type CfsCheck, type CfsEnd, type CfsMemberParsed, type CfsMemberResult } from "./cfs-member";
import { framingEdition, underEdition, type CfsEditions } from "./cfs-edition";
import { cfsGross } from "./cfs-section";
import type { CfsWallMember, CfsWallRole } from "./cfs-wall-members";
import type { CfsWallDesign, CfsWallSettings } from "./cfs-wall-settings";
import { designCfsSystems, headerPoint, statedJackLb, type CfsAssembledHeader, type CfsPanel } from "./cfs-wall-systems";

/**
 * What of a steel wall is checked, and what isn't. Every member the wall frames
 * ends up somewhere: in a row whose strength is worked out, under a named item
 * that something else has to settle, or as steel that carries no stated load.
 * None is left out, so a wall of two end studs can't look finished because it
 * has no common stud.
 *
 * A stud's load is its own: the wall it holds, from halfway to one neighbour to
 * halfway to the other. Studs that share a use and a braced length share a row,
 * checked for the most loaded of them.
 *
 * Drawn bridging braces nothing until the engineer states its strength, its
 * stiffness and which pieces are anchored. A piece that ends at an opening has
 * its own key, so an opening cut into a braced wall takes the bracing away.
 */

const IN = 25.4;
const FT = 304.8;

export interface CfsDesignRow {
  readonly target: string;
  readonly designation: string;
  readonly members: readonly string[];
  readonly result: CfsMemberResult | null;
  readonly checks: readonly CfsCheck[];
  readonly status: "ok" | "over" | "not_checked";
  readonly why: string;
  /** The length counted between braces, mm, for an upright. */
  readonly unbracedMm: number | null;
}

export type CfsSeparateItem = "connections" | "anchorage" | "top_track" | "opening_track" | "header_ends" | "uplift" | "lateral";

/** Something this can't work out, where it is worked out instead, and the members it speaks for. */
export interface CfsOpenItem {
  readonly item: CfsSeparateItem;
  readonly label: string;
  /** `worked_out`: every check it needs was made here. `stated`: the engineer names where it is settled. */
  readonly status: "worked_out" | "stated" | "open";
  /** Which checks, the engineer's reference, or what is missing. */
  readonly why: string;
  readonly members: readonly string[];
}

export interface CfsCoverage { readonly key: string; readonly role: CfsWallRole; readonly by: "checked" | "item" | "not_structural"; readonly where: string }

export interface CfsWallDesignRead {
  readonly rows: readonly CfsDesignRow[];
  readonly items: readonly CfsOpenItem[];
  readonly coverage: readonly CfsCoverage[];
  /** Whether the strength work is finished. Apart from whether the wall could be framed. */
  readonly engineering: "none" | "open" | "over" | "complete";
  readonly orphans: readonly string[];
  readonly panels: readonly CfsPanel[];
  /** The headers checked as assembled. */
  readonly assembled: readonly CfsAssembledHeader[];
}

const ITEMS: Readonly<Record<CfsSeparateItem, readonly [label: string, open: string, roles: readonly CfsWallRole[]]>> = {
  connections: ["Stud-to-track screws and other connections", "a stud that passes says nothing about its screws", []],
  anchorage: ["Bottom track, its anchors and what they bear on", "the track's anchorage and the support under it are not worked out", ["bottom_track"]],
  top_track: ["Top track in bending, and load that lands between studs", "the top track's bending is not worked out", ["top_track"]],
  opening_track: ["Head and sill track across openings", "track bending across the wall is not worked out", ["head_track", "sill_track"]],
  header_ends: ["Header to king and jack connections, and twist in the header", "how each half of the header is tied to its jacks and kings is not worked out", []],
  uplift: ["Uplift and its path to the foundation", "state where uplift is worked out, or that there is none", []],
  lateral: ["The building's lateral system", "whether this wall is part of it, and its boundary members, are not worked out here", []],
};

const UPRIGHTS: readonly CfsWallRole[] = ["stud", "end_stud", "corner_stud", "tee_backing", "king_stud"];
const NAMES: Partial<Record<CfsWallRole, string>> = { stud: "Common studs", end_stud: "End studs", corner_stud: "Corner studs", tee_backing: "Tee backing studs" };

interface Loaded { readonly m: CfsWallMember; readonly u: number; readonly tributaryMm: number; readonly axialLb: number; readonly plf: number; /** The combination its axial load is the worst of, where a gravity path gives it. */ readonly by?: string }

/** The wall each full-height stud holds. Kings hold their half of the opening, shared between them. */
export function loadUprights(members: readonly CfsWallMember[], openings: readonly FramingOpeningInput[], d: CfsWallDesign, pitchMm: number, demand: CfsWallDemand | null): Loaded[] {
  const mid = (m: CfsWallMember) => (m.u0 + m.u1) / 2;
  const all = members.filter((m) => UPRIGHTS.includes(m.role)).sort((a, b) => mid(a) - mid(b));
  const lo = Math.min(...all.map((m) => m.u0));
  const hi = Math.max(...all.map((m) => m.u1));
  return all.map((m): Loaded => {
    const own = all.filter((x) => m.role === "king_stud" && x.role === "king_stud" && x.openingId === m.openingId && x.key.includes("-king-l") === m.key.includes("-king-l"));
    const group = own.length ? own : [m];
    const first = all.indexOf(group[0] ?? m);
    const last = all.indexOf(group[group.length - 1] ?? m);
    const before = all[first - 1];
    const after = all[last + 1];
    const u = mid(m);
    const o = m.role === "king_stud" ? openings.find((x) => x.id === m.openingId) : undefined;
    // Vertical load over the opening goes to the header and its jacks, so a king takes it only as far as a common stud would.
    const inward = o ? pitchMm / 2 : null;
    let left = before ? (mid(before) + mid(all[first] ?? m)) / 2 : lo;
    let right = after ? (mid(after) + mid(all[last] ?? m)) / 2 : hi;
    if (o && m.key.includes("-king-l")) right = o.centerMm;
    else if (o) left = o.centerMm;
    const tributaryMm = (right - left) / group.length;
    const outward = !o ? 0 : m.key.includes("-king-l") ? mid(all[first] ?? m) - left : right - mid(all[last] ?? m);
    const overheadMm = inward === null ? tributaryMm : inward + outward;
    const plf = (d.transversePsf * tributaryMm) / FT;
    // A path gives each stud its own. Loads stated for one member come on top of it.
    if (demand) { const own = demand.members[m.key]; return { m, u, tributaryMm, axialLb: own?.downLb ?? 0, plf, ...(own?.by ? { by: own.by } : {}) }; }
    // The stated axial load is a common stud's. One that holds more wall than that carries more.
    return { m, u, tributaryMm, axialLb: d.studAxialLb * Math.max(1, overheadMm / pitchMm), plf };
  });
}

interface BracePiece { readonly key: string; readonly z: number; readonly u0: number; readonly u1: number; readonly members: readonly string[] }

function bracePieces(members: readonly CfsWallMember[], rowsMm: readonly number[]): BracePiece[] {
  const out = new Map<string, BracePiece>();
  const faces = new Map<string, number>();
  for (const m of members) {
    if (m.role !== "bridging" && m.role !== "strap") continue;
    const key = m.role === "strap" ? m.key.replace(/-[ab]$/, "") : m.key;
    const z = rowsMm[Number(/^(?:bridge|strap)-(\d+)-/.exec(key)?.[1] ?? 0) - 1];
    if (z === undefined) continue;
    faces.set(key, (faces.get(key) ?? 0) + (m.role === "strap" ? 1 : 2));
    out.set(key, { key, z, u0: m.u0, u1: m.u1, members: [...(out.get(key)?.members ?? []), m.key] });
  }
  // Strap holds a stud only with a strap on each face.
  return [...out.values()].filter((p) => faces.get(p.key) === 2);
}

function longestGap(z0: number, z1: number, rows: readonly number[]): number {
  const at = [z0, ...rows.filter((z) => z > z0 && z < z1).sort((a, b) => a - b), z1];
  return at.reduce((worst, z, i) => Math.max(worst, z - (at[i - 1] ?? z)), 0);
}

/** Whether all of a path's load on the wall is in its checks, and passes the floor from a wall over it. */
function pathRow(d: CfsWallDesign, s: CfsWallSettings, demand: CfsWallDemand | null, unread: string | null): CfsDesignRow {
  const base = { target: `Loads from path ${d.takedown?.path ?? ""}`, designation: "-", members: [], result: null, unbracedMm: null };
  if (!demand) return { ...base, checks: [], status: "not_checked", why: unread ?? "" };
  // The same load stated by hand as well would be counted twice, or hide what the path brings.
  const twice = [
    ...(d.studAxialLb > 0 ? ["studAxialLb"] : []), ...(Object.keys(d.headerPlf).length ? ["headerPlf"] : []), ...(Object.keys(d.headerServicePlf).length ? ["headerServicePlf"] : []),
    ...(s.systems?.landing ? ["systems.landing"] : []), ...(s.systems?.uplift?.studLb ? ["systems.uplift.studLb"] : []), ...(s.systems?.uplift?.headerPlf ? ["systems.uplift.headerPlf"] : []),
  ];
  const checks: CfsCheck[] = [];
  const over = demand.throughFloor;
  const stated = d.takedown?.throughFloor;
  const add = (key: string, label: string, lb: number, capacity: number | undefined, missing: string) => checks.push(stated && capacity !== undefined
    ? { key, label, status: lb <= capacity ? "ok" : "over", demand: lb, capacity, unit: "lbf", ratio: lb / capacity, clause: "-", how: `as stated by ${stated.source}` }
    : { key, label, status: "not_checked", demand: lb, capacity: null, unit: "lbf", ratio: null, clause: "-", how: missing });
  if (over && over.downLb > 0) add("through_floor", "One stud's load through the floor from the wall over it", over.downLb, stated?.availableLb, `${Math.round(over.downLb).toLocaleString("en-US")} lb. State what blocking or stiffeners carry it through (takedown.throughFloor)`);
  if (over && over.upLb > 0) add("tie_floor", "One stud's uplift through the floor to the wall over it", over.upLb, stated?.upliftLb, `${Math.round(over.upLb).toLocaleString("en-US")} lb. State the tie (takedown.throughFloor.upliftLb)`);
  const failed = checks.filter((c) => c.status === "over");
  const open = [...(twice.length ? [`${twice.join(", ")} ${twice.length > 1 ? "are" : "is"} stated as well as taken from the path: leave ${twice.length > 1 ? "them" : "it"} out`] : []), ...demand.open, ...checks.filter((c) => c.status === "not_checked").map((c) => `${c.label}: ${c.how}`)];
  return { ...base, checks, status: failed.length ? "over" : open.length ? "not_checked" : "ok", why: failed.length ? failed.map((c) => `${c.label.toLowerCase()} at ${(c.ratio ?? 0).toFixed(2)}`).join(", ") : open.length ? open.join(". ") : `all of its load is in the checks: ${demand.said}. Dead load in it: this wall's own weight, once, what stands on it, and the floors and roofs as stated, taken to have their framing's weight in them${d.takedown?.leastDead ? `. Against uplift, ${Math.round(d.takedown.leastDead.fraction * 100)}% of the dead load over it and none of its own, as stated by ${d.takedown.leastDead.source}` : ""}` };
}

export function designCfsWall(
  s: CfsWallSettings, members: readonly CfsWallMember[], openings: readonly FramingOpeningInput[], rowsMm: readonly number[], codeReason: string | null, seismicReason: string | null, size: { readonly lengthMm: number; readonly heightMm: number; readonly editions: CfsEditions; /** What a gravity path brings it, where its design takes its loads from one. */ readonly demand?: CfsWallDemand | { readonly refused: string } | null },
): CfsWallDesignRead {
  const d = s.design;
  const l = s.layout;
  const listed = (item: CfsSeparateItem, keys: readonly string[]): CfsOpenItem => {
    const [label, open] = ITEMS[item];
    const where = d?.separately[item];
    return { item, label, status: where ? "stated" : "open", why: where ?? open, members: keys };
  };
  const keysOf = (roles: readonly CfsWallRole[]) => members.filter((m) => roles.includes(m.role)).map((m) => m.key);
  const applies = (Object.keys(ITEMS) as CfsSeparateItem[]).filter((item) =>
    item === "header_ends" ? members.some((m) => m.role === "header") : item === "opening_track" ? keysOf(ITEMS.opening_track[2]).length > 0 : item === "top_track" ? l?.bearing === "bearing" || (l?.slipGapMm ?? 0) === 0 : true);
  const items: CfsOpenItem[] = members.length ? applies.map((item) => listed(item, keysOf(ITEMS[item][2]))) : [];
  if (!d || !l || !members.length) {
    const coverage = members.map((m): CfsCoverage => { const i = items.find((x) => x.members.includes(m.key)); return { key: m.key, role: m.role, by: "item", where: i?.label ?? "no loads are stated" }; });
    return { rows: [], items, coverage, engineering: "none", orphans: [], panels: [], assembled: [] };
  }

  const s240 = framingEdition(size.editions);
  const path = d.takedown ? size.demand ?? { refused: "its gravity path was not read" } : null;
  const demand = path && !("refused" in path) ? path : null;
  const unread = path && "refused" in path ? path.refused : null;
  const strength = (designation: string) => { const p = selectedProduct(s.products, designation); return { fyKsi: p?.fyKsi ?? d.fyKsi, fuKsi: p?.fuKsi ?? d.fuKsi, ...(p?.dimensions ? { dimensions: { ...p.dimensions, source: p.source } } : {}), materialSource: p ? productSource(p) : d.materialSource }; };
  const rows: CfsDesignRow[] = [];
  const row = (target: string, designation: string, keys: readonly string[], unbracedMm: number | null, input: Omit<CfsMemberParsed, "designation" | "fyKsi" | "fuKsi" | "materialSource" | "dimensions"> | string): void => {
    const base = { target, designation, members: keys, unbracedMm };
    const open = (why: string) => void rows.push({ ...base, result: null, checks: [], status: "not_checked", why });
    if (codeReason) return open(codeReason);
    if (unread) return open(unread);
    if (typeof input === "string") return open(input);
    const r = checkCfsMember({ ...input, ...strength(designation), designation });
    if ("refused" in r) return open(r.refused);
    const over = r.checks.filter((c) => c.status === "over");
    if (over.length) return void rows.push({ ...base, result: r, checks: r.checks, status: "over", why: over.map((c) => `${c.label.toLowerCase()} at ${(c.ratio ?? 0).toFixed(2)}`).join(", ") });
    const left = r.checks.find((c) => c.status === "unsupported" || c.status === "not_checked");
    rows.push({ ...base, result: r, checks: r.checks, status: r.complete ? "ok" : "not_checked", why: r.complete ? `worst ratio ${(r.worst ?? 0).toFixed(2)}` : `${left?.label ?? "A check"}: ${left?.how ?? "not made"}` });
  };

  const track = sectionFor(s.products, l.track);
  const trackProduct = selectedProduct(s.products, l.track);
  const p = l.punchouts;
  const hole = p ? { depthIn: p.widthIn, lengthIn: p.lengthIn, spacingIn: p.spacingIn, endClearIn: Math.min(p.firstIn - p.lengthIn / 2, p.endClearIn) } : undefined;
  const holeIn = (m: CfsWallMember) => (hole && m.punchoutsMm?.length ? { hole } : {});
  const trackFy = trackProduct?.fyKsi ?? d.trackFyKsi;
  const seated = (place: "interior" | "opening_lips"): CfsEnd | undefined =>
    track.ok ? { kind: "track", thicknessIn: track.shape.thicknessIn, fuKsi: trackProduct?.fuKsi ?? d.trackFuKsi, place, flangeIn: track.shape.flangeIn, ...(trackFy === undefined ? {} : { fyKsi: trackFy }), ...(d.seat ? { seat: d.seat } : {}) } : undefined;
  const slip: CfsEnd | undefined = track.ok && l.slipGapMm > 0 && trackFy !== undefined
    ? { kind: "slip_track", thicknessIn: track.shape.thicknessIn, fyKsi: trackFy, legIn: track.shape.flangeIn, gapIn: l.slipGapMm / IN, studSpacingIn: l.spacingMm / IN } : undefined;
  /** Both ends of an upright. A slip track at the top is never taken for a fastened one: with no yield strength for it, `slipOpen` leaves the row open. */
  const ends = (place: "interior" | "opening_lips"): { end?: CfsEnd; top?: CfsEnd } => {
    const end = seated(place);
    if (!(l.slipGapMm > 0)) return end ? { end } : {};
    return { ...(end ? { end } : {}), ...(slip ? { top: slip } : {}) };
  };
  const slipOpen = l.slipGapMm > 0 && !slip ? "State the slip track's yield strength (trackFyKsi): its leg bends under the stud's reaction." : null;
  const common = { ...(s240 === "2020" ? { edition: s240 } : {}), ...(d.directStrength ? { directStrength: d.directStrength } : {}), method: d.method, combination: d.combination, loadSource: d.loadSource, flangeBraced: false, axialLb: 0, uniformPlf: 0, momentLbFt: 0, count: 1 as const };
  const service = (psf: number | undefined, tributaryMm: number) => (psf !== undefined && d.spanOver ? { service: { uniformPlf: (psf * tributaryMm) / FT, spanOver: d.spanOver, source: d.loadSource } } : {});

  // Bracing: what each counted piece must hold, against what the engineer states it can.
  const loaded = loadUprights(members, openings, d, l.spacingMm, demand);
  const stud = sectionFor(s.products, l.stud);
  const pieces = bracePieces(members, rowsMm);
  const held = new Map<string, number[]>();
  const bracing = d.bracing;
  const known = new Set([...members.map((m) => m.key), ...pieces.map((x) => x.key)]);
  if (bracing && stud.ok && pieces.length) {
    const g = cfsGross(stud.shape);
    const anchors = new Set(bracing.anchored);
    const counted = pieces.filter((x) => anchors.has("*") || anchors.has(x.key));
    const checks: CfsCheck[] = [];
    const worst = { stud: 0, anchor: 0, stiff: 0 };
    // A door can interrupt one row but leave the next continuous. Index only
    // the anchored pieces reaching each stud, in height order.
    const byStud = loaded.map((x) => ({
      x, pieces: counted.filter((p) => x.u >= p.u0 - 1 && x.u <= p.u1 + 1 && p.z > x.m.z0 && p.z < x.m.z1).sort((a, b) => a.z - b.z),
    }));
    // When a piece fails, its neighbours take more wall. Remove failed
    // pieces and check again until every remaining piece carries its load.
    const failed = new Set<BracePiece>();
    for (;;) {
      const demand = new Map<BracePiece, { forces: number[]; stiffness: number }>();
      held.clear();
      for (const { x, pieces: atStud } of byStud) {
        const active = atStud.filter((p) => !failed.has(p));
        const n = active.length;
        if (!n) continue;
        const heights = active.map((p) => p.z);
        held.set(x.m.key, heights);
        const lbIn = longestGap(x.m.z0, x.m.z1, heights) / IN;
        const load = d.members[x.m.key];
        const axial = Math.max(0, demand ? x.axialLb + (load?.axialLb ?? 0) : load?.axialLb ?? x.axialLb);
        const plf = load?.uniformPlf ?? x.plf;
        // S100 C2.3, the stiffness that makes a point a brace.
        const stiffness = braceStiffness(axial, n, lbIn, d.method);
        active.forEach((piece, i) => {
          const reachFt = ((heights[i + 1] ?? x.m.z1) - (heights[i - 1] ?? x.m.z0)) / 2 / FT;
          // S240-15 B3.4.1: 2% of the axial load. S100 C2.2.1: 1.5 m/d of the transverse load, at each flange.
          const entry = demand.get(piece) ?? { forces: [] as number[], stiffness: 0 };
          entry.forces.push(WALL_BRACE_SHARE * axial + uniformBraceForce(g.mIn, stud.shape.depthIn, plf, reachFt));
          entry.stiffness = Math.max(entry.stiffness, stiffness);
          demand.set(piece, entry);
        });
      }
      const before = failed.size;
      for (const [piece, { forces, stiffness }] of demand) {
        forces.sort((a, b) => b - a);
        const most = forces[0] ?? 0;
        const run = forces.slice(0, bracing.studsPerAnchor ?? forces.length).reduce((a, b) => a + b, 0);
        worst.stud = Math.max(worst.stud, most);
        worst.anchor = Math.max(worst.anchor, run);
        worst.stiff = Math.max(worst.stiff, stiffness);
        if (most > bracing.perStudLb || run > bracing.anchorLb || stiffness > bracing.stiffnessLbPerIn) failed.add(piece);
      }
      if (failed.size === before) break;
    }
    const add = (key: string, label: string, demand: number, capacity: number, unit: CfsCheck["unit"], basis: string, clause: string) =>
      checks.push({ key, label, status: demand <= capacity ? "ok" : "over", demand, capacity, unit, ratio: demand / capacity, clause, how: `${basis}, as stated by ${bracing.source}` });
    if (counted.length) {
      add("brace_stud", "Brace force at a stud, each flange", worst.stud, bracing.perStudLb, "lbf", "strength at a stud", "S240-15 B3.4.1, S100 C2.2.1");
      add("brace_anchor", "Brace force gathered at an anchorage", worst.anchor, bracing.anchorLb, "lbf", "strength at the anchorage", "S240-15 B3.4.1, S100 C2.2.1");
      add("brace_stiffness", "Brace stiffness, lb per in", worst.stiff, bracing.stiffnessLbPerIn, "lbf/in", "stiffness at a stud", "C2.3");
    }
    const over = checks.filter((c) => c.status === "over");
    const designation = members.find((m) => m.role === "bridging" || m.role === "strap")?.designation ?? "-";
    rows.push({
      target: "Bridging as bracing", designation, members: counted.flatMap((x) => x.members), result: null, checks: underEdition(checks, s240), unbracedMm: null,
      ...(codeReason ? { status: "not_checked" as const, why: codeReason } : over.length ? { status: "over" as const, why: `${over.map((c) => `${c.label.toLowerCase()} at ${(c.ratio ?? 0).toFixed(2)}`).join(", ")}. The studs are checked without the failed pieces` }
        : !counted.length ? { status: "not_checked" as const, why: `None of the pieces drawn is one stated as anchored: ${pieces.slice(0, 4).map((x) => x.key).join(", ")}.` }
        : { status: "ok" as const, why: `${counted.length} of ${pieces.length} pieces anchored, worst ratio ${Math.max(...checks.map((c) => c.ratio ?? 0)).toFixed(2)}` }),
    });
  }
  const unbraced = (m: CfsWallMember) => longestGap(m.z0, m.z1, held.get(m.key) ?? []);
  const source = (m: CfsWallMember) => (held.get(m.key)?.length ? `bridging: ${bracing?.source ?? ""}`.slice(0, 200) : "none counted: the whole member");
  const braces = (m: CfsWallMember) => ({ lyIn: unbraced(m) / IN, ltIn: unbraced(m) / IN, bracingSource: source(m) });

  const systems = designCfsSystems({ settings: s, design: d, members, openings, ...size, demand, uprights: loaded, unbracedMm: unbraced, codeReason, seismicReason });
  // Worked out here beats said to be elsewhere: the numbers are this wall's own.
  items.forEach((x, k) => { const where = systems.worked.get(x.item); if (where) items[k] = { ...x, status: "worked_out", why: where }; });

  // Members the engineer loads one by one.
  const alone = new Set<string>();
  for (const [key, load] of Object.entries(d.members)) {
    const m = members.find((x) => x.key === key);
    if (!m || !["stud", "end_stud", "corner_stud", "tee_backing", "king_stud", "jack_stud", "cripple"].includes(m.role)) continue;
    alone.add(key);
    row(`${key}, its own loads`, m.designation, [key], unbraced(m), slipOpen ?? {
      ...common, ...braces(m), lengthFt: m.lengthMm / FT, axialLb: load.axialLb + (demand?.members[key]?.downLb ?? 0), uniformPlf: load.uniformPlf, momentLbFt: load.momentLbFt ?? 0, loadSource: load.source, ...holeIn(m), ...ends(m.role === "king_stud" ? "opening_lips" : "interior"),
      ...(load.netAreaIn2 ? { netAreaIn2: load.netAreaIn2 } : {}), ...(load.servicePlf !== undefined && d.spanOver ? { service: { uniformPlf: load.servicePlf, spanOver: d.spanOver, source: load.source } } : {}),
    });
  }

  const said = (by: string | undefined) => (demand && by ? { combination: `${by}, with ${d.combination}`.slice(0, 200), loadSource: demand.said } : {});
  const unbeaten = (list: readonly Loaded[]): Loaded[] => {
    const out: Loaded[] = [];
    for (const x of [...list].sort((a, b) => b.axialLb - a.axialLb || b.tributaryMm - a.tributaryMm)) if (!out.some((y) => y.tributaryMm >= x.tributaryMm - 0.5)) out.push(x);
    return out;
  };
  /** Of the last rows, all of one group, leave the worst: one over its strength, then one not fully checked, then the highest ratio. */
  const keepWorst = (count: number) => {
    if (count < 2) return;
    const [rank, mine] = [{ over: 2, not_checked: 1, ok: 0 } as const, rows.splice(-count)];
    const ratio = (r: CfsDesignRow) => Math.max(0, ...r.checks.map((c) => c.ratio ?? 0));
    const [first] = mine.sort((a, b) => rank[b.status] - rank[a.status] || ratio(b) - ratio(a));
    if (first) rows.push(first);
  };
  const uprightRows = (target: string, group: readonly Loaded[], place: "interior" | "opening_lips") => {
    const byLength = new Map<number, Loaded[]>();
    for (const x of group) if (!alone.has(x.m.key)) { const k = Math.round(unbraced(x.m)); byLength.set(k, [...(byLength.get(k) ?? []), x]); }
    [...byLength].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]).forEach(([length, list], i) => {
      const [widest] = [...list].sort((a, b) => b.tributaryMm - a.tributaryMm);
      if (!widest) return;
      const punched = list.find((x) => x.m.punchoutsMm?.length)?.m ?? widest.m;
      // With each stud's own load, the one with the most load and the one with the most wall can differ. Any that no other beats in both is checked, and the row is the worst.
      const worst = demand ? unbeaten(list) : [widest];
      worst.forEach((x) => row(i ? `${target}, ${Math.round(length / IN)} in unbraced` : target, x.m.designation, list.map((y) => y.m.key), length, slipOpen ?? {
        ...common, ...said(x.by), ...braces(x.m), lengthFt: x.m.lengthMm / FT, axialLb: x.axialLb, uniformPlf: x.plf, ...holeIn(punched), ...ends(place), ...service(d.servicePsf, x.tributaryMm),
      }));
      keepWorst(worst.length);
    });
  };
  for (const role of ["stud", "end_stud", "corner_stud", "tee_backing"] as const) uprightRows(NAMES[role] ?? role, loaded.filter((x) => x.m.role === role), "interior");

  const heaviest = (list: readonly CfsWallMember[]) => list.reduce((big, m) => { const x = demand?.members[m.key]; return x && x.downLb > big.lb ? { lb: x.downLb, by: x.by } : big; }, { lb: 0, by: "" });
  for (const o of openings) {
    const mine = (role: CfsWallRole) => members.filter((m) => m.openingId === o.id && m.role === role);
    const [header] = mine("header");
    if (!header) continue;
    const name = o.mark || o.id;
    const brought = demand?.headers[o.id];
    const plf = demand ? brought?.plf ?? 0 : d.headerPlf[o.id] ?? d.headerPlf["*"];
    const served = demand ? brought?.servicePlf || undefined : d.headerServicePlf[o.id] ?? d.headerServicePlf["*"];
    const pressing = headerPoint(demand, o, header, mine("cripple"), plf, l.spacingMm, stud.ok ? stud.shape.flangeIn : null);
    const spanFt = header.lengthMm / FT;
    const none = demand ? "The gravity path brings it no load." : "State the load along the wall over this opening.";
    const cripples = mine("cripple").filter((m) => !alone.has(m.key));
    const [over, under] = [cripples.filter((m) => m.key.includes("-cripple-t")), cripples.filter((m) => m.key.includes("-cripple-b"))];
    if (!systems.headers.has(o.id)) row(`Header at ${name}`, header.designation, mine("header").map((m) => m.key), header.lengthMm, plf === undefined || (demand && !plf) ? none : {
      ...common, ...said(brought?.by), count: 2, lengthFt: spanFt, lyIn: header.lengthMm / IN, ltIn: header.lengthMm / IN, bracingSource: "none counted: each half on its own over the whole length", uniformPlf: plf,
      end: { kind: "bearing", lengthIn: (header.lengthMm - o.widthMm) / 2 / IN }, ...(pressing ? { concentrated: pressing } : {}),
      ...(served !== undefined && d.spanOver ? { service: { uniformPlf: served, spanOver: d.spanOver, source: d.loadSource } } : {}),
    });
    const all = mine("jack_stud");
    const jacks = all.filter((m) => !alone.has(m.key));
    if (jacks[0]) row(`Jacks at ${name}`, jacks[0].designation, jacks.map((m) => m.key), jacks[0].lengthMm, plf === undefined || (demand && !plf) ? none : {
      ...common, ...said(heaviest(jacks).by), ...braces(jacks[0]), lengthFt: jacks[0].lengthMm / FT, axialLb: demand ? heaviest(jacks).lb : statedJackLb(plf, header.lengthMm, all.length) ?? 0, ...holeIn(jacks[0]), ...(seated("interior") ? { end: seated("interior") } : {}),
    });
    uprightRows(`Kings at ${name}`, loaded.filter((x) => x.m.role === "king_stud" && x.m.openingId === o.id), "opening_lips");
    const short = (target: string, list: readonly CfsWallMember[], axialLb: number, top: boolean) => {
      const [m] = [...list].sort((a, b) => b.lengthMm - a.lengthMm);
      if (m) row(target, m.designation, list.map((x) => x.key), m.lengthMm, (top ? slipOpen : null) ?? {
        ...common, ...(axialLb > 0 ? said(heaviest(list).by) : {}), ...braces(m), lengthFt: m.lengthMm / FT, axialLb, uniformPlf: (d.transversePsf * l.spacingMm) / FT, ...holeIn(m), ...(top ? ends("interior") : seated("interior") ? { end: seated("interior") } : {}), ...service(d.servicePsf, l.spacingMm),
      });
    };
    short(`Cripples over ${name}`, over, demand ? heaviest(over).lb : d.studAxialLb, true);
    short(`Cripples under ${name}`, under, 0, false);
  }

  if (d.takedown && !codeReason) rows.push(pathRow(d, s, demand, unread));
  rows.push(...systems.rows.map((r): CfsDesignRow => ({ ...r, result: null, unbracedMm: null })));

  const inRow = new Map(rows.flatMap((r) => r.members.map((k): [string, string] => [k, r.target])));
  const coverage = members.map((m): CfsCoverage => {
    const target = inRow.get(m.key);
    if (target) return { key: m.key, role: m.role, by: "checked", where: target };
    const item = items.find((i) => i.members.includes(m.key));
    if (item) return { key: m.key, role: m.role, by: "item", where: item.label };
    if (m.role === "bridging" || m.role === "strap") return { key: m.key, role: m.role, by: "not_structural", where: "Drawn, and counted as bracing nothing" };
    return { key: m.key, role: m.role, by: "item", where: "Not checked" };
  });
  const missed = coverage.filter((c) => c.where === "Not checked");
  if (missed.length) rows.push({ target: "Members with no check", designation: "-", members: missed.map((c) => c.key), result: null, checks: [], status: "not_checked", why: missed.map((c) => c.key).slice(0, 6).join(", "), unbracedMm: null });
  const engineering = rows.some((r) => r.status === "over") ? "over" : !rows.length || rows.some((r) => r.status !== "ok") || items.some((i) => i.status === "open") ? "open" : "complete";
  const orphans = [...Object.keys(d.members), ...(bracing?.anchored ?? []).filter((k) => k !== "*")].filter((k) => !known.has(k));
  return { rows, items, coverage, engineering, orphans, panels: systems.panels, assembled: systems.assembled };
}
