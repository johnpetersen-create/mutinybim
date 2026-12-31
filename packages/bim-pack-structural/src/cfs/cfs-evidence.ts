// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { designationKey, parseCfsDesignation } from "./cfs-section";
import { CFS_CONNECTIONS, CFS_DECK_ITEMS, type CfsConnectionKind } from "./cfs-deck-settings";
import type { CfsChange, CfsFramingSettings } from "./cfs-search";

/**
 * What an engineer stated for one framing that may not be true of another, and
 * what says that it is.
 *
 * Loads are the building's. The ones that depend on the framing's geometry,
 * such as a joist's share of a floor, are worked out again for every choice.
 * This is about the rest: a connection's strength, a brace's, a share of load
 * between two webs, a calculation done elsewhere. Each was stated for the steel
 * and the layout there was. Each is listed here with the choices it depends on.
 * Change one of those, and it holds only where a claim says so, for the values
 * the claim names. Otherwise the framing is incomplete.
 *
 * Heavier steel is no exception. A strength for one section isn't one for
 * another only because the other is thicker: its flange, its depth, the hanger
 * that fits it and the calculation behind it are not the same.
 */

const WALL_EVIDENCE = {
  bracing: "What the bridging holds", opening_bracing: "What braces the tracks at openings", member_net_area: "Net areas of single members",
  header_detail: "The header's detail", header_fasteners: "The header's fasteners", web_share: "The header's load split between its webs", header_ends: "Header ends", opening_track_ends: "Opening track ends",
  hold_downs: "Hold-downs at studs", opening_ties: "Ties at openings", anchors: "Bottom track anchors", anchor_offset: "How far studs stand from anchors", panels: "Strapped or sheathed bays",
} as const;
const DECK_EVIDENCE = { carrier_bracing: "What braces the beams", pair_ties: "Ties between pairs", stiffeners: "Web stiffeners", load_share: "One joist's share of a point load", tie_net_area: "The ties' net area" } as const;
const WALL_ITEMS = ["connections", "anchorage", "top_track", "opening_track", "header_ends", "uplift", "lateral"] as const;
const elsewhere = [...new Set<string>([...WALL_ITEMS, ...CFS_DECK_ITEMS])].map((x) => `separately.${x}`);
/** Every name a claim can use. */
export const CFS_EVIDENCE: ReadonlySet<string> = new Set([...Object.keys(WALL_EVIDENCE), ...Object.keys(DECK_EVIDENCE), ...CFS_CONNECTIONS, ...elsewhere]);

const words = z.string().trim().min(3).max(200);
const value = z.union([z.string().trim().min(1).max(200), z.number().finite(), z.boolean()]);
/** Values by name, or the section there is now in steel from one thickness to another. */
const covered = z.union([z.array(value).min(1).max(40).readonly(), z.strictObject({ leastMils: z.number().int().min(18).max(130), mostMils: z.number().int().min(18).max(130).optional() })]);
const claim = z.strictObject({
  of: z.array(z.string().refine((x) => CFS_EVIDENCE.has(x), { error: (i) => `has no "${String(i.input)}". Use the names a comparison gives, such as bracing, joist_beam or separately.supports` })).min(1).max(60).readonly(),
  /** "listed": every choice the search lists. Otherwise the values it holds for, by the name of the choice: { joist: ["1000S162-54"], spacingMm: [610] }. */
  for: z.union([z.literal("listed"), z.record(z.string().min(1).max(40), covered).refine((x) => Object.keys(x).length > 0, "names no choice")]),
  why: words,
});
export const cfsClaimsSchema = z.array(claim).min(1).max(20).readonly();
export type CfsClaim = z.output<typeof claim>;

export interface CfsEvidence {
  readonly name: string;
  readonly label: string;
  /** The choices it depends on, or "any". A name ending in ":" is every girder's. */
  readonly on: readonly string[] | "any";
  /** Changes its own document already covers. */
  readonly covers?: (key: string, was: string, now: string) => boolean;
}

const MAIN = { wall: "stud", floor: "joist", roof: "rafter" } as const;
const GIRDERS = ["girder:", "girderPlies:"];
/** A trimmer bears and hangs as the joist or rafter beside it does. */
const MEMBERS = ["main", "trimmer", "trimmerPlies"];
const BEAMS = ["header", "headerPlies", "trimmer", "trimmerPlies", ...GIRDERS, "ridge", "ridgePlies", "hip", "hipPlies", "valley", "valleyPlies"];
/** What each connection joins, as connectionOf in cfs-deck-design.ts has it: the member it holds, what that lands on, and the part without which there is none. */
const JOINS: Readonly<Record<CfsConnectionKind, readonly [member: readonly string[], support: readonly string[], needs?: string]>> = {
  seat: [MEMBERS, ["rim", "continuous", "directionDeg"]], joist_beam: [MEMBERS, [...GIRDERS, "continuous", "directionDeg"]],
  tail_header: [MEMBERS, ["header", "headerPlies"]], header_trimmer: [["header", "headerPlies"], ["trimmer", "trimmerPlies"]], girder_seat: [[...GIRDERS, "ridge", "ridgePlies"], []],
  rafter_wall: [MEMBERS, []], rafter_ridge: [MEMBERS, ["ridge", "ridgePlies"], "ridge"], rafter_hip: [MEMBERS, ["hip", "hipPlies"], "hip"], hip_wall: [["hip", "hipPlies"], [], "hip"], hip_ridge: [["hip", "hipPlies"], ["ridge", "ridgePlies"], "hip"],
  rafter_valley: [MEMBERS, ["valley", "valleyPlies"], "valley"], valley_wall: [["valley", "valleyPlies"], [], "valley"], valley_ridge: [["valley", "valleyPlies"], ["ridge", "ridgePlies"], "valley"], valley_plate: [["valley"], ["main"], "valley"],
  ridge_ridge: [["ridge", "ridgePlies"], [], "ridge"], tie_rafter: [["ties"], ["main"], "ties"], post_ends: [[], [...GIRDERS, "ridge", "ridgePlies"]],
};

const shape = (designation: string) => { const p = parseCfsDesignation(designation); return p.ok ? p.shape : null; };
const ONLY_FLOORS: readonly CfsConnectionKind[] = ["seat", "joist_beam"];
const ONLY_ROOFS = /^(rafter|hip|valley|ridge|tie)_/;
/** The same section but for its thickness. */
const onlyThickness = (a: string, b: string): boolean => {
  const [x, y] = [shape(a), shape(b)];
  return !!x && !!y && x.kind === y.kind && Math.abs(x.webIn - y.webIn) < 0.03 && Math.abs(x.flangeIn - y.flangeIn) < 0.03;
};

/** What a set states that depends on its own framing. `braced`: the choice of bridging says for itself what it holds; `gone`: it has none. */
export function cfsEvidence(s: CfsFramingSettings, stated: (key: string) => unknown, bridging: "kept" | "braced" | "gone" = "kept"): readonly CfsEvidence[] {
  const out: CfsEvidence[] = [];
  const main = MAIN[s.kind];
  // A floor or roof that states no header or trimmer makes them of its joists or rafters, so they change with those.
  const keys = (on: readonly string[]) => on.flatMap((k) => (k === "main" ? [main] : s.kind !== "wall" && (k === "header" || k === "trimmer") && stated(k) === undefined ? [k, main] : [k]));
  const add = (name: string, label: string, on: readonly string[], covers?: CfsEvidence["covers"]) => void out.push({ name, label, on: keys(on), ...(covers ? { covers } : {}) });
  const withBridging = bridging === "kept" ? ["bridging"] : [];
  if (s.kind === "wall") {
    const { design: d, layout: l, systems: y } = s.wall;
    const say = (k: keyof typeof WALL_EVIDENCE, on: readonly string[]) => add(k, WALL_EVIDENCE[k], on);
    if (d?.bracing && l?.bridging && bridging !== "gone") say("bracing", ["stud", "spacingMm", "steel", ...withBridging]);
    if (y?.openings) { say("opening_bracing", ["stud", "track", "spacingMm"]); say("opening_track_ends", ["stud", "track", "kings", "steel"]); }
    if (y?.header) {
      const made = ["header", "headerAssembly"];
      say("header_detail", ["headerAssembly", ...(y.header.topTrackFlanges ? ["track"] : [])]);
      say("header_ends", [...made, "stud", "jacks", "kings", "steel"]);
      if (y.header.fasteners) say("header_fasteners", [...made, "steel"]);
      if (y.header.webShare) say("web_share", [...made, "track"]);
    }
    if (y?.uplift?.holdDown) say("hold_downs", ["stud", "track", "spacingMm", "steel"]);
    if (y?.uplift?.offAnchorIn !== undefined) say("anchor_offset", ["spacingMm"]);
    if (y?.uplift?.opening) say("opening_ties", ["header", "headerAssembly", "stud", "jacks", "kings", "steel"]);
    if (y?.anchors) say("anchors", ["stud", "track", "steel"]);
    if (y?.panels.length) say("panels", ["stud", "track", "spacingMm", "steel"]);
    if (Object.values(d?.members ?? {}).some((m) => m.netAreaIn2 !== undefined)) say("member_net_area", ["stud", "track", "header"]);
  } else {
    const d = s.deck.design;
    const say = (k: keyof typeof DECK_EVIDENCE, on: readonly string[]) => add(k, DECK_EVIDENCE[k], on);
    if (d?.bracing && bridging !== "gone") add("bracing", "What braces the members", ["main", "trimmer", "trimmerPlies", "spacingMm", "directionDeg", ...(d.bracing.holds ? ["steel"] : []), ...withBridging]);
    if (d?.carrierBracing) say("carrier_bracing", [...BEAMS, "main", "spacingMm", "directionDeg", "continuous", ...(d.carrierBracing.holds ? ["steel"] : [])]);
    if (d?.pairTies) say("pair_ties", [...BEAMS, "main", "steel"]);
    if (Object.keys(d?.stiffeners ?? {}).length) say("stiffeners", [...BEAMS, "main", "rim", "steel"]);
    if (d?.vibration?.deflection && d.vibration.deflection.share < 1) say("load_share", ["main", "spacingMm", "directionDeg", "continuous"]);
    if (s.deck.roof?.ties?.netAreaIn2 !== undefined) say("tie_net_area", ["ties"]);
    for (const kind of CFS_CONNECTIONS) {
      const c = d?.connections[kind];
      const [member, support, needs] = JOINS[kind];
      if (!c || (s.kind === "floor" ? ONLY_ROOFS.test(kind) : ONLY_FLOORS.includes(kind)) || (needs && stated(needs) === undefined)) continue;
      const label = `Connection ${kind.replace(/_/g, " ")}`;
      if (!("product" in c)) { add(kind, label, [...member, ...support, "steel"]); continue; }
      // A product's document gives the least steel it is for, and the member's own is checked against that. It says nothing of another depth or flange, and nothing of a support that `installed` describes as it was.
      const { limits } = c.product;
      const under = new Set(keys(support));
      const holds = new Set(keys(member).filter((k) => !under.has(k)));
      add(kind, label, [...member, ...support, "steel", ...(c.installed.spacingIn !== undefined ? ["spacingMm"] : [])], (key, was, now) =>
        holds.has(key) ? limits.memberMils !== undefined && onlyThickness(was, now) : key === "steel" && limits.memberFuKsi !== undefined && support.length === 0);
    }
  }
  const items = Object.keys((s.kind === "wall" ? s.wall.design : s.deck.design)?.separately ?? {});
  for (const k of items) out.push({ name: `separately.${k}`, label: `${k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}, settled elsewhere`, on: "any" });
  return out;
}

const depends = (e: CfsEvidence, key: string) => e.on === "any" || e.on.some((k) => (k.endsWith(":") ? key.startsWith(k) : k === key));

export interface CfsDiffers { readonly key: string; readonly name: string; readonly was: string; readonly now: string; readonly value: CfsChange[string] }

function covers(c: CfsClaim, x: CfsDiffers): boolean {
  if (c.for === "listed") return true;
  const to = c.for[x.key];
  if (to === undefined) return false;
  if ("leastMils" in to) {
    const now = shape(x.now);
    return !!now && onlyThickness(x.was, x.now) && now.mils >= to.leastMils && now.mils <= (to.mostMils ?? Infinity);
  }
  return to.some((v) => (typeof x.value === "number" ? typeof v === "number" && Math.abs(v - x.value) <= 0.5 : typeof x.value === "boolean" ? v === x.value : designationKey(String(v)) === designationKey(x.now)));
}

/** What still has to be said before each piece of evidence holds for a choice, and what is said. */
export function carriedEvidence(evidence: readonly CfsEvidence[], changed: readonly CfsDiffers[], claims: readonly CfsClaim[]): { readonly unproven: readonly string[]; readonly carried: readonly string[] } {
  const open = new Map<string, { labels: string[]; names: string[] }>();
  const held = new Map<string, string[]>();
  for (const e of evidence) {
    const moved = changed.filter((x) => depends(e, x.key) && !e.covers?.(x.key, x.was, x.now));
    if (!moved.length) continue;
    // One claim has to answer for the choice as a whole: two that each cover half of it say nothing of both together.
    const by = claims.find((c) => c.of.includes(e.name) && moved.every((x) => covers(c, x)));
    if (by) { held.set(by.why, [...(held.get(by.why) ?? []), e.label]); continue; }
    const what = moved.map((x) => x.name).join(", ");
    const at = open.get(what) ?? { labels: [], names: [] };
    at.labels.push(e.label); at.names.push(e.name);
    open.set(what, at);
  }
  return {
    unproven: [...open].map(([what, { labels, names }]) => `Stated for the framing as it is, with nothing to show it holds here (${what}): ${labels.join("; ")}. A claim in carries.evidence, of ${names.join(", ")}, says for which choices it does, and why`),
    carried: [...held].map(([why, labels]) => `${labels.join("; ")}: holds here too: ${why}`),
  };
}
