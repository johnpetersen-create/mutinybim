// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CheckList, type CfsCheck } from "./cfs-check";

/**
 * A clip, hanger, strap, bridging connector, hold-down or anchor on cold-formed
 * steel, by the strength its own document gives. That strength holds only for
 * what the document covers: the steel it fastens to, its screws, their edges.
 * So each limit is compared with what is built, and past any of them the
 * strength is not used. No product and no strength is supplied here.
 */

const plus = z.number().finite().positive().max(1e6);
const words = z.string().trim().min(3).max(200);
export const CFS_CONNECTOR_KINDS = ["clip", "hanger", "strap", "bridging", "hold_down", "anchor"] as const;
export const CFS_SUBSTRATES = ["steel", "concrete", "masonry", "wood"] as const;
const screws = z.strictObject({ size: z.string().trim().min(1).max(40), count: z.number().int().positive().max(200) });

const DIRECTIONS = [["downLb", "Load down"], ["upLb", "Pull up"], ["alongLb", "Load along the support"], ["outLb", "Load square to the support"]] as const;
const strengths = { downLb: plus.optional(), upLb: plus.optional(), alongLb: plus.optional(), outLb: plus.optional() };

export const cfsConnectorProductSchema = z.strictObject({
  kind: z.enum(CFS_CONNECTOR_KINDS), name: words,
  /** Where the strengths are printed: document, edition, table and row. */
  document: words,
  /** published: its maker's current document. tested: a test report. calculated: the project's own calculation. unverified: none of these yet, and no strength is used. */
  evidence: z.enum(["published", "tested", "calculated", "unverified"]),
  method: z.enum(["ASD", "LRFD"]),
  /** Available strength each way, by that method. A way left out has none. */
  strengths: z.strictObject(strengths),
  /** What the document gives them for. Whatever is stated here is compared; "installation" is words to be read. */
  limits: z.strictObject({
    substrate: z.enum(CFS_SUBSTRATES),
    memberMils: plus.optional(), memberFuKsi: plus.optional(),
    /** A steel support's thickness and Fu, or a concrete or masonry one's strength. */
    supportMils: plus.optional(), supportFuKsi: plus.optional(), supportPsi: plus.optional(),
    memberScrews: screws.optional(), supportScrews: screws.optional(),
    edgeIn: plus.optional(), spacingIn: plus.optional(), embedmentIn: plus.optional(),
    /** The most the member may stand off its support. */
    gapIn: z.number().finite().nonnegative().max(12).optional(),
    installation: words.optional(),
  }),
  /** How loads two ways are added. Left out, in a straight line. */
  interaction: z.strictObject({ power: z.number().finite().min(1).max(2), source: words }).optional(),
});
export type CfsConnectorProduct = z.output<typeof cfsConnectorProductSchema>;
const nonneg = z.number().finite().nonnegative().max(1e6);
/** The calculation that covers what is behind a connector, by what that is. */
const BEHIND = { concrete: "struct.anchorage, by ACI 318 Chapter 17", masonry: "struct.masonry_anchor, by TMS 402", wood: "struct.wood_anchorage, by NDS" } as const;
/** What is built, for the same limits. */
export const cfsInstalledSchema = z.strictObject({
  substrate: z.enum(CFS_SUBSTRATES),
  memberMils: plus.optional(), memberFuKsi: plus.optional(), supportMils: plus.optional(), supportFuKsi: plus.optional(), supportPsi: plus.optional(),
  memberScrews: screws.optional(), supportScrews: screws.optional(), edgeIn: plus.optional(), spacingIn: plus.optional(), embedmentIn: plus.optional(), gapIn: nonneg.optional(), source: words,
});
export type CfsInstalled = z.output<typeof cfsInstalledSchema>;

export const cfsConnectorSchema = z.strictObject({
  product: cfsConnectorProductSchema, installed: cfsInstalledSchema,
  method: z.enum(["ASD", "LRFD"]), combination: words, loadSource: words,
  /** On one connector, at the same time. Down and up are never at the same time. */
  demand: z.strictObject({ downLb: nonneg.default(0), upLb: nonneg.default(0), alongLb: nonneg.default(0), outLb: nonneg.default(0) }),
  /** What the calculation of the concrete, masonry or wood behind it came to, under the same load and method. */
  substrateCheck: z.strictObject({ calc: z.enum(["struct.anchorage", "struct.masonry_anchor", "struct.wood_anchorage", "other"]), ratio: nonneg, source: words }).optional(),
});
export type CfsConnectorInput = z.input<typeof cfsConnectorSchema>;
export interface CfsConnectorResult { readonly checks: readonly CfsCheck[]; readonly passes: boolean; readonly complete: boolean; readonly worst: number | null; /** Whether the document's strengths apply to what is built. */ readonly applies: boolean; readonly external: readonly string[] }

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const NAMES = { memberMils: "Member thickness, mils", memberFuKsi: "Member's Fu, ksi", supportMils: "Support thickness, mils", supportFuKsi: "Support's Fu, ksi", supportPsi: "Support's strength, psi", edgeIn: "Edge distance", spacingIn: "Spacing", embedmentIn: "Embedment" } as const;

export function checkCfsConnector(i: z.output<typeof cfsConnectorSchema>): CfsConnectorResult | { readonly refused: string } {
  const { product: p, installed: x, demand: d } = i;
  if (!DIRECTIONS.some(([k]) => d[k] > 0)) return { refused: "There is no load on the connector. One with no stated load is not one that passes." };
  if (p.method !== i.method) return { refused: `The document's strengths are ${p.method} and the loads ${i.method}. Take both from one method.` };
  const list = new CheckList(i.method);
  const from = `${p.name}, ${p.document}`;
  /** Why the strengths can't be used, or null. */
  let no: string | null = p.evidence === "unverified" ? `No document, test or calculation stands behind ${p.name} yet.` : null;
  const past = (k: string, label: string, how: string) => { list.checks.push({ key: k, label, status: "over", demand: null, capacity: null, unit: "1", ratio: null, clause: "-", how }); no ??= `${label}: ${how}`; };
  const unsaid = (k: string, label: string, how: string) => { list.open(k, label, how, "-", null, "1"); no ??= `${label}: ${how}`; };

  if (x.substrate !== p.limits.substrate) past("substrate", "What it fastens to", `The document is for ${p.limits.substrate}, and this is on ${x.substrate}.`);
  for (const k of ["memberMils", "memberFuKsi", "supportMils", "supportFuKsi", "supportPsi", "edgeIn", "spacingIn", "embedmentIn"] as const) {
    const least = p.limits[k];
    if (least === undefined) continue;
    const have = x[k];
    const unit = k.endsWith("In") ? "in" as const : "1" as const;
    if (have === undefined) { unsaid(k, NAMES[k], `The document needs at least ${least}. State what is built.`); continue; }
    if (have < least - 1e-9) { list.checks.push({ key: k, label: NAMES[k], status: "over", demand: have, capacity: least, unit, ratio: least / have, clause: "-", how: `at least ${least} in ${p.document}` }); no ??= `${NAMES[k]} is ${have}, and the document needs ${least}.`; }
    else list.checks.push({ key: k, label: NAMES[k], status: "ok", demand: have, capacity: least, unit, ratio: least / have, clause: "-", how: `at least ${least} in ${p.document}` });
  }
  if (p.limits.gapIn !== undefined) {
    if (x.gapIn === undefined) unsaid("gap", "Gap to the support", `The document allows ${p.limits.gapIn} in. State the gap.`);
    else if (x.gapIn > p.limits.gapIn + 1e-9) past("gap", "Gap to the support", `${x.gapIn} in, and the document allows ${p.limits.gapIn} in.`);
    else list.checks.push({ key: "gap", label: "Gap to the support", status: "ok", demand: x.gapIn, capacity: p.limits.gapIn, unit: "in", ratio: p.limits.gapIn > 0 ? x.gapIn / p.limits.gapIn : 0, clause: "-", how: `at most ${p.limits.gapIn} in ${p.document}` });
  }
  for (const [k, label] of [["memberScrews", "Fasteners in the member"], ["supportScrews", "Fasteners in the support"]] as const) {
    const need = p.limits[k];
    if (!need) continue;
    const have = x[k];
    if (!have) unsaid(k, label, `The document needs ${need.count} ${need.size}. State what is installed.`);
    else if (key(have.size) !== key(need.size)) past(k, label, `${have.size} installed, and the document's strengths are with ${need.size}.`);
    else if (have.count < need.count) past(k, label, `${have.count} installed, and the document's strengths are with ${need.count}.`);
    else list.checks.push({ key: k, label, status: "ok", demand: have.count, capacity: need.count, unit: "1", ratio: need.count / have.count, clause: "-", how: `${need.count} ${need.size} in ${p.document}` });
  }

  const applies = no === null;
  const ratios: number[] = [];
  let whole = true;
  for (const [k, label] of DIRECTIONS) {
    if (!(d[k] > 0)) continue;
    const have = p.strengths[k];
    if (no !== null || have === undefined) { whole = false; list.open(k, label, no !== null ? `The document's strength is not used. ${no}` : `${p.document} gives no strength this way.`, "J", d[k], "lbf", no !== null ? "unsupported" : "not_checked"); continue; }
    list.sum(k, label, d[k], have, "J", `as given in ${from}`, "lbf");
    ratios.push(d[k] / have);
  }
  // Down and up never act together, so the larger of the two goes with the rest.
  const vertical = Math.max(...(["downLb", "upLb"] as const).map((k) => (d[k] > 0 && p.strengths[k] ? d[k] / (p.strengths[k] ?? 1) : 0)));
  const across = (["alongLb", "outLb"] as const).map((k) => (d[k] > 0 && p.strengths[k] ? d[k] / (p.strengths[k] ?? 1) : 0));
  const together = [vertical, ...across].filter((r) => r > 0);
  if (whole && together.length > 1) {
    const n = p.interaction?.power ?? 1;
    list.sum("together", "Loads two ways at once", together.reduce((sum, r) => sum + r ** n, 0), 1, "-", p.interaction ? `each ratio to the power ${n}, as in ${p.interaction.source}` : "the ratios added in a straight line, as the document gives no other rule");
  }
  const behind = i.substrateCheck;
  if (behind) {
    if (x.substrate === "steel") return { refused: "What is behind it is steel. Check that member on its own, and leave substrateCheck out." };
    const own = BEHIND[x.substrate].split(",")[0];
    if (behind.calc !== "other" && behind.calc !== own) return { refused: `${behind.calc} is not the calculation for ${x.substrate}. That is ${own}.` };
    list.sum("substrate_check", `The ${x.substrate} behind it`, behind.ratio, 1, "-", `from ${behind.calc === "other" ? behind.source : `${behind.calc}, ${behind.source}`}`);
  }
  const external = [
    `That ${p.document} is current and says what is typed in here.`,
    ...(p.limits.installation ? [`Installed as the document says: ${p.limits.installation}.`] : []),
    ...(behind ? [] : [x.substrate === "steel" ? "The member it fastens to: bending, crippling and twist under this load."
      : `The ${x.substrate} it is ${x.substrate === "wood" ? "fastened" : "anchored"} to: ${x.substrate === "wood" ? "fasteners, edges and splitting" : "breakout, pullout, edges and groups"}. Calculation ${BEHIND[x.substrate]} covers it, and its result can be given here (substrateCheck).`]),
  ];
  return { checks: list.checks, passes: list.passes, complete: list.complete, worst: list.worst, applies, external };
}
