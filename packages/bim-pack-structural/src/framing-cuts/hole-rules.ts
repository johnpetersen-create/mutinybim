// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";
import { FLOOR_FRAMING_CLASS } from "../wood-floor/floor-framing-settings";
import { WALL_FRAMING_CLASS } from "../wood-framing/wall-framing-settings";
import { ROOF_FRAMING_CLASS } from "../wood-roof/roof-framing-settings";
import { cutClearanceIn, type MemberCut } from "./cutting-rules";

/**
 * Holes in engineered wood (I-joists, LVL, PSL, LSL, glulam), by the rows the
 * engineer copies out of the maker's own hole chart. R502.8.2 of the 2021 IRC
 * leaves these members to their maker, so no limit is built in: with no row
 * stated, the answer is which document is missing.
 *
 * A product catalog that carries hole rules should hand them over as these
 * same rows (`FramingCutOptions.holeRules`); nothing else here would change.
 */
const finite = z.number().finite();
const share = finite.min(0).max(1);
// Strict: a misspelt limit that was silently dropped would allow a hole the maker doesn't.
const ROW = z.strictObject({
  /** The member labels the row covers, as the framing set states them. */
  members: z.array(z.string().min(1).max(60)).min(1).max(12),
  shape: z.enum(["round", "rectangular"]),
  /** Diameter, or a rectangular hole's height. */
  max_mm: finite.positive().max(1200),
  /** A rectangular hole's length along the member. */
  max_length_mm: finite.positive().max(3000).optional(),
  /** From the face of the nearer support to the hole's edge. */
  from_support_mm: finite.nonnegative().max(20000),
  /** Clear wood to any other hole. */
  spacing_mm: finite.nonnegative().max(20000),
  /** An I-joist's flange, each edge: never cut. */
  flange_mm: finite.positive().max(150).optional(),
  /** An I-joist's web thickness. With the flange depth it gives the joist's real outline, so a run in the recess beside the web is clear of it. */
  web_mm: finite.positive().max(100).optional(),
  /** Where the whole hole must lie: shares of the depth from the bottom, and of the length from either end. */
  zone: z.strictObject({ depth_from: share.optional(), depth_to: share.optional(), span_from: share.optional(), span_to: share.optional() }).optional(),
  source: z.string().trim().min(1).max(160),
  revision: z.string().trim().min(1).max(40),
});
export type HoleRule = z.infer<typeof ROW>;
export const holeRulesSchema: z.ZodType<readonly HoleRule[]> = z.array(ROW).max(12);

const CLASSES = [WALL_FRAMING_CLASS, FLOOR_FRAMING_CLASS, ROOF_FRAMING_CLASS];
export const HOLE_RULES: JsonField<readonly HoleRule[]> = {
  key: "struct.framing_hole_rules", max: 2400, label: "Engineered wood hole rules", property: "HoleRules", schema: holeRulesSchema,
  description: "Holes the maker allows in the engineered members of this framing, as JSON rows from its hole chart: members, shape, max_mm, max_length_mm, from_support_mm, spacing_mm, flange_mm, web_mm, zone, source, revision.",
};
export const holeRuleParameters = (): PackParameterSet["parameters"] => jsonParameters([HOLE_RULES], { classId: FLOOR_FRAMING_CLASS, group: "Holes in engineered wood", pset: "MutinyBIM_FramingHoles" }).map((p) => ({ ...p, classes: CLASSES }));

export function readHoleRules(el: BimElement): { readonly rules: readonly HoleRule[]; readonly problems: readonly string[] } {
  const problems: string[] = [];
  return { rules: readJson(el, HOLE_RULES, problems) ?? [], problems };
}
/** The rows as stored values (an empty list clears them), or why they can't be stored. */
export function holeRuleValues(rules: readonly HoleRule[]): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const values: Record<string, string | null> = {};
  if (rules.length === 0) { for (const p of holeRuleParameters()) values[p.key] = null; return { values }; }
  const refused = writeJson(HOLE_RULES, rules, values);
  return refused ? { refused } : { values };
}

/** Guest drawing values only, never an engineering rule or an editable parameter. */
export const DRAWN_JOIST = "?";
export const DRAWN_FLANGE = "struct.floor_drawn_flange_mm";
export const DRAWN_WEB = "struct.floor_drawn_web_mm";

export function drawnIJoistOutline(label: string, el: BimElement): ReturnType<typeof iJoistOutline> {
  const cut = iJoistOutline(label, readHoleRules(el).rules);
  if (cut || el.kind !== "component" || label !== DRAWN_JOIST) return cut;
  const flange = ROW.shape.flange_mm.unwrap().safeParse(el.values?.[DRAWN_FLANGE]);
  const web = ROW.shape.web_mm.unwrap().safeParse(el.values?.[DRAWN_WEB]);
  return flange.success && web.success ? { flangeMm: flange.data, webMm: web.data } : null;
}

/** An I-joist's flange depth and web thickness, where the rows for that label state both. */
export function iJoistOutline(label: string, rules: readonly HoleRule[]): { readonly flangeMm: number; readonly webMm: number } | null {
  const mine = rules.filter((r) => r.members.includes(label));
  const flangeMm = mine.find((r) => r.flange_mm !== undefined)?.flange_mm, webMm = mine.find((r) => r.web_mm !== undefined)?.web_mm;
  return flangeMm === undefined || webMm === undefined ? null : { flangeMm, webMm };
}

export interface EngineeredMember {
  readonly label: string;
  /** i_joist, lvl, …; null when the framing gives only a label. */
  readonly product: string | null;
  /** Its maker and series, as the framing states them. */
  readonly maker: string | null;
  readonly depthMm: number;
  readonly lengthMm: number;
  /** How far each end sits on its support, 0 at a hanger; null where the framing doesn't say what carries it. */
  readonly bearingMm: readonly [number, number] | null;
  /** It reaches past a support, or runs over one between its ends. A hole's distance from that support isn't worked out here. */
  readonly pastSupport?: boolean;
}
export interface HoleVerdict {
  readonly status: "ok" | "over" | "insufficient";
  readonly why: string;
  /** What has to be stated before it can be judged. */
  readonly missing?: string;
  readonly source?: string;
}
const IN = 25.4;
const EPS = 1e-6; // Numerical noise in mm, not an allowance on a manufacturer limit.

/** One cut in an engineered member against the maker's stated rows. `others`: the member's other cuts. */
export function judgeEngineered(m: EngineeredMember, c: MemberCut, others: readonly MemberCut[], rules: readonly HoleRule[], words: (mm: number) => string, problems: readonly string[] = []): HoleVerdict {
  const joist = m.product === "i_joist";
  const chart = `${m.maker ?? `the maker of ${m.label}`}: hole chart for ${m.label}, with its revision`;
  if (c.shape === "severed") return { status: "over", why: "it cuts the member right through" };
  if (joist && c.shape === "notch") return { status: "over", why: `it cuts the I-joist's ${c.edge ?? ""} flange, which is never cut`.replace("  ", " ") };
  if (c.shape === "notch") return { status: "insufficient", why: "a notch in engineered wood: only its maker or its design can allow one, and hole rows don't cover it", missing: `${m.maker ?? `the maker of ${m.label}`}: notching rule for ${m.label}` };
  if (problems.length) return { status: "insufficient", why: `its hole rules can't be read: ${problems.join("; ")}`, missing: chart };
  const mine = rules.filter((r) => r.members.includes(m.label));
  if (mine.length === 0) return { status: "insufficient", why: `no hole rule is stated for ${m.label}`, missing: chart };
  const from = c.from * IN, to = c.to * IN, a = c.alongFrom * IN, b = c.alongTo * IN;
  const flange = mine.find((r) => r.flange_mm !== undefined)?.flange_mm;
  if (joist && flange === undefined) return { status: "insufficient", why: `the flange depth of ${m.label} isn't stated, so a hole in its web can't be told from one in its flange`, missing: `${chart} and flange depth` };
  if (joist && flange !== undefined && (from < flange - EPS || to > m.depthMm - flange + EPS)) return { status: "over", why: `it cuts into the I-joist's flange (${words(flange)} deep), which is never cut` };
  if (c.bore && c.bore.faceSpanIn > c.bore.diameterIn) {
    return { status: "insufficient", why: `a skew crossing leaves an elliptical opening ${words(c.bore.faceSpanIn * IN)} across the face. A round hole row cannot authorize it`, missing: `${chart} for a skew crossing` };
  }
  const shape = c.round ? "round" : "rectangular";
  const rows = mine.filter((r) => r.shape === shape);
  if (rows.length === 0) return { status: "insufficient", why: `the rules stated for ${m.label} have no ${shape} hole`, missing: chart };
  if (m.pastSupport) return { status: "insufficient", why: "it reaches past a support, or runs over one between its ends, and a hole's distance from that one isn't worked out here", missing: `${m.maker ?? `the maker of ${m.label}`}: its rule for a hole in a continuous or cantilevered ${m.label}` };
  const size = to - from;
  const fromSupport = m.bearingMm === null ? null : Math.min(a - m.bearingMm[0], m.lengthMm - m.bearingMm[1] - b);
  const gap = others.reduce((least, o) => Math.min(least, cutClearanceIn(c, o) * IN), Infinity);
  const fails = (r: HoleRule): string[] => {
    const zone = r.zone;
    const within = (lo: number | undefined, hi: number | undefined, p: number, q: number, whole: number) => p >= (lo ?? 0) * whole - EPS && q <= (hi ?? 1) * whole + EPS;
    return [
      ...(size > r.max_mm + EPS ? [`${words(size)} ${shape === "round" ? "across" : "high"}, over ${words(r.max_mm)}`] : []),
      ...(shape === "rectangular" && r.max_length_mm === undefined ? ["the row gives no length for a rectangular hole"] : []),
      ...(shape === "rectangular" && r.max_length_mm !== undefined && b - a > r.max_length_mm + EPS ? [`${words(b - a)} long, over ${words(r.max_length_mm)}`] : []),
      ...(fromSupport !== null && fromSupport < r.from_support_mm - EPS ? [`${words(Math.max(0, fromSupport))} from a support: ${words(r.from_support_mm)} is the least`] : []),
      ...(gap < r.spacing_mm - EPS ? [`${words(Math.max(0, gap))} from another hole: ${words(r.spacing_mm)} is the least`] : []),
      ...(within(zone?.depth_from, zone?.depth_to, from, to, m.depthMm) ? [] : ["outside the part of the depth the maker allows"]),
      ...(within(zone?.span_from, zone?.span_to, a, b, m.lengthMm) ? [] : ["outside the part of the span the maker allows"]),
    ];
  };
  const tried = rows.map((r) => ({ r, why: fails(r) })).sort((x, y) => x.why.length - y.why.length);
  // A row waiving the setback cannot waive it for a larger hole on another row.
  // Prefer an independently demonstrable pass, regardless of table order.
  const supported = (r: HoleRule) => fromSupport !== null || r.from_support_mm === 0;
  const best = tried.find(({ r, why }) => supported(r) && !why.length) ?? tried[0];
  if (best && !best.why.length && !supported(best.r)) return { status: "insufficient", why: "the framing doesn't say what carries this member, so its distance from a support isn't known", missing: "the member's supports" };
  if (!best) return { status: "insufficient", why: `no hole rule is stated for ${m.label}`, missing: chart };
  const source = `${best.r.source}, ${best.r.revision}`;
  return best.why.length ? { status: "over", why: `outside the maker's stated rule: ${best.why.join("; ")}`, source } : { status: "ok", why: `${words(size)} ${shape} hole within the maker's stated rule (${source})`, source };
}
