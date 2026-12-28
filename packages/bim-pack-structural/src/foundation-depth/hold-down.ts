// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { checkMasonryAnchor, masonryAnchorSchema } from "../masonry/masonry-anchors";
import { plateBearing } from "../wood-design/sole-plate";
import { checkConcreteAnchor, concreteAnchorDesignSchema, type AnchorItem, type AnchorPlace } from "./sill-anchor";

/**
 * A hold-down followed from the wall to the footing: the device or strap, the
 * post it fastens to, the anchor under it and what the footing holds down.
 * Every link is named. One that isn't stated is not checked, and the whole is
 * then not resolved, however strong the rest is.
 *
 * Two load levels stay apart, as everywhere here: a link's strength is compared
 * at the level its source gives it, and a load is never turned into the other.
 */

const pos = z.number().finite().positive();
const non = z.number().finite().nonnegative();
const words = z.string().trim().min(3).max(200);
const id = z.string().trim().min(1).max(200);
/** What it can carry, at the level its source gives: factored loads (strength) or service loads (allowable). */
const capacity = { capacityLb: pos.max(1_000_000), level: z.enum(["strength", "service"]), source: words };

export const holdDownSchema = z.strictObject({
  id: z.string().trim().min(1).max(40),
  /** The wall whose end it holds, and how far in from that end of its bottom plate. */
  wall: id, end: z.enum(["start", "end"]), offsetIn: non.max(240),
  /** Tension read from a lateral system in the model, at the level that system is stated at. */
  lateral: z.strictObject({ system: id, segment: id }).optional(),
  /** Factored loads, for the concrete. `tensionLb` may be left to the lateral system. */
  strength: z.strictObject({ tensionLb: non.max(1_000_000).optional(), alongLb: non.max(1_000_000), acrossLb: non.max(1_000_000), sustainedLb: non.max(1_000_000).optional(), combination: words, source: words }).optional(),
  /** Service loads, for allowable strengths and the wood. `compressionLb`: what the same post presses down when the load reverses. */
  service: z.strictObject({ tensionLb: non.max(1_000_000).optional(), compressionLb: non.max(1_000_000).optional(), alongLb: non.max(1_000_000).optional(), acrossLb: non.max(1_000_000).optional(), combination: words, source: words }).optional(),
  device: z.strictObject({ product: words, ...capacity }).optional(),
  post: z.strictObject({
    size: words, ...capacity,
    /** Its bearing on the plate: along the plate and across it. */
    alongIn: pos.max(24).optional(), acrossIn: pos.max(24).optional(),
    /** The plate under it, in compression across its grain. */
    fcPerpPsi: pos.max(2000).optional(), plateSource: words.optional(),
  }).optional(),
  anchor: z.strictObject({
    diameterIn: pos.max(2), embedIn: pos.max(60),
    /** In concrete. */
    design: concreteAnchorDesignSchema.optional(),
    /** In a grouted block wall: the masonry's own bolt check, whose loads and spacing come from here. */
    masonry: masonryAnchorSchema.omit({ diameterIn: true, embedIn: true, tensionLb: true, alongLb: true, acrossLb: true, combination: true, loadSource: true, loads: true, spacingLeftIn: true, spacingRightIn: true }).strict().optional(),
  }).optional(),
  /** The footing's own weight, soil and gravity load against the uplift, as its design gives it. */
  footing: z.strictObject(capacity).optional(),
});
export type HoldDownSpec = z.output<typeof holdDownSchema>;

export type LinkKey = "device" | "post" | "post_bearing" | "anchor" | "footing";
export interface HoldDownLink { readonly key: LinkKey; readonly label: string; readonly name: string; readonly status: "met" | "over" | "not_checked"; readonly demandLb: number | null; readonly capacityLb: number | null; readonly ratio: number | null; readonly why: string }
export interface HoldDownForces { readonly strengthLb: number | null; readonly serviceLb: number | null; readonly compressionLb: number | null; readonly from: string }
/** Where its anchor stands: in concrete, in block, or in nothing. */
export type HoldDownBase = { readonly kind: "concrete"; readonly place: AnchorPlace } | { readonly kind: "masonry"; readonly spacingLeftIn: number; readonly spacingRightIn: number } | { readonly kind: "none"; readonly why: string };

const n0 = (v: number) => Math.round(v).toLocaleString("en-US");
/** The word for a path: "met" only with every link met. */
export const pathStatus = (links: readonly { readonly status: HoldDownLink["status"] }[]): HoldDownLink["status"] => (links.some((l) => l.status === "over") ? "over" : links.length > 0 && links.every((l) => l.status === "met") ? "met" : "not_checked");

export function checkHoldDown(h: HoldDownSpec, force: HoldDownForces, base: HoldDownBase): { readonly links: readonly HoldDownLink[]; readonly checks: readonly AnchorItem[] } {
  const links: HoldDownLink[] = [];
  const level = (l: "strength" | "service") => (l === "strength" ? force.strengthLb : force.serviceLb);
  const open = (key: LinkKey, label: string, name: string, why: string, demandLb: number | null = null) => { links.push({ key, label, name, status: "not_checked", demandLb, capacityLb: null, ratio: null, why }); };
  const compare = (key: LinkKey, label: string, name: string, c: { readonly capacityLb: number; readonly level: "strength" | "service"; readonly source: string }) => {
    const demand = level(c.level);
    if (demand === null) { open(key, label, name, `Its strength is for ${c.level === "strength" ? "factored" : "service"} loads, and no ${c.level === "strength" ? "factored" : "service"} tension is stated.`); return; }
    links.push({ key, label, name, status: demand <= c.capacityLb * (1 + 1e-9) ? "met" : "over", demandLb: demand, capacityLb: c.capacityLb, ratio: demand / c.capacityLb, why: `${n0(c.capacityLb)} lb, ${c.level === "strength" ? "factored" : "service"} loads (${c.source}).` });
  };
  if (h.device) compare("device", "Strap or hold-down", h.device.product, h.device); else open("device", "Strap or hold-down", "not named", "Name the device and its listed tension.");
  if (h.post) compare("post", "Post and its fasteners", h.post.size, h.post); else open("post", "Post and its fasteners", "not named", "Name the post and what it and its fasteners carry in tension.");
  // The same end presses down when the load turns round.
  const down = force.compressionLb;
  if (down !== null && down > 0) {
    const p = h.post;
    if (p?.alongIn === undefined || p.acrossIn === undefined || p.fcPerpPsi === undefined) open("post_bearing", "Post pressing on the plate", p?.size ?? "not named", "State the post's alongIn, acrossIn and the plate's fcPerpPsi.", down);
    else {
      // The post stands at the plate's end, so the short-bearing factor is left out.
      const b = plateBearing({ plateWidthIn: p.acrossIn, plateEndIn: 0, washer: undefined, fcPerpPsi: p.fcPerpPsi, cm: 1, ct: 1, source: p.plateSource ?? "stated", upliftLb: 0, downLb: down, post: { alongIn: p.alongIn, acrossIn: p.acrossIn, toPlateEndIn: 0 } })[0];
      if (b) links.push({ key: "post_bearing", label: "Post pressing on the plate", name: p.size, status: b.status, demandLb: down, capacityLb: b.capacity, ratio: b.ratio, why: `${b.why} For dry use at normal temperatures.` });
    }
  } else if (down === null) open("post_bearing", "Post pressing on the plate", h.post?.size ?? "not named", "State service.compressionLb, the load when it reverses, and 0 where there is none.");

  // The anchor.
  let checks: readonly AnchorItem[] = [];
  const a = h.anchor, S = h.strength, name = a ? `${a.diameterIn} in, ${a.embedIn} in deep` : "not named", label = "Anchor";
  if (!a) open("anchor", label, name, "State its anchor: diameter, embedment and design.");
  else if (base.kind === "none") open("anchor", label, name, base.why);
  else if (base.kind === "masonry") {
    const m = a.masonry;
    if (!m) open("anchor", label, name, "It stands in block. State anchor.masonry for the masonry bolt check.");
    else {
      const factored = m.method === "strength", tension = factored ? force.strengthLb : force.serviceLb;
      const along = factored ? S?.alongLb : h.service?.alongLb, across = factored ? S?.acrossLb : h.service?.acrossLb, said = factored ? S : h.service;
      if (tension === null || along === undefined || across === undefined || !said) open("anchor", label, name, `The masonry check is on ${factored ? "factored" : "service"} loads. State the tension and both shears at that level.`);
      else {
        const near = (v: number) => (Number.isFinite(v) ? v : undefined), left = near(base.spacingLeftIn), right = near(base.spacingRightIn);
        const r = checkMasonryAnchor({ ...m, loads: factored ? "factored" : "service", diameterIn: a.diameterIn, embedIn: a.embedIn, tensionLb: tension, alongLb: along, acrossLb: across, combination: said.combination, loadSource: said.source, ...(left === undefined ? {} : { spacingLeftIn: left }), ...(right === undefined ? {} : { spacingRightIn: right }) });
        if ("refused" in r) open("anchor", label, name, r.refused, tension);
        else {
          const over = r.checks.filter((c) => c.status === "over");
          links.push({ key: "anchor", label, name, status: over.length ? "over" : r.complete ? "met" : "not_checked", demandLb: tension, capacityLb: null, ratio: r.worst, why: over[0] ? `${over[0].label} doesn't pass, by the masonry bolt check.` : r.complete ? "Every item of the masonry bolt check is met." : "The masonry bolt check leaves items open." });
        }
      }
    }
  } else if (!a.design) open("anchor", label, name, "State anchor.design for the concrete check.");
  else if (!S || force.strengthLb === null) open("anchor", label, name, "The concrete is checked on factored loads. State strength: its tension and both shears.");
  else {
    checks = checkConcreteAnchor(a.design, { ...base.place, diameterIn: a.diameterIn, embedIn: a.embedIn }, { upliftLb: force.strengthLb, alongLb: S.alongLb, acrossLb: S.acrossLb, sustainedLb: S.sustainedLb, combination: S.combination });
    const over = checks.filter((c) => c.status === "over"), waits = checks.filter((c) => c.status === "not_checked"), worst = checks.reduce<AnchorItem | null>((m, c) => (c.ratio !== null && c.ratio > (m?.ratio ?? -1) ? c : m), null);
    links.push({ key: "anchor", label, name, status: over.length ? "over" : waits.length || !checks.length ? "not_checked" : "met", demandLb: force.strengthLb, capacityLb: null, ratio: worst?.ratio ?? null, why: over.length ? `Doesn't pass: ${over.map((c) => c.label).slice(0, 3).join(", ")} (${over[0]?.clause ?? ""}).` : waits.length ? `Not checked: ${waits.map((c) => c.label).slice(0, 3).join(", ")}.` : worst ? `Governed by ${worst.label} (${worst.clause}).` : "Nothing loads it." });
  }
  if (h.footing) compare("footing", "Footing held down", "as its design gives it", h.footing);
  else open("footing", "Footing held down", "not resolved", "Give this uplift to the foundation's own checks as a load that lifts, and state what they find in footing.", force.serviceLb ?? force.strengthLb);
  return { links, checks };
}
