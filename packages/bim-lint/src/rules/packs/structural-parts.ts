import { elementIsEmbedded, isAnalyticalStandIn, lengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { castInHost, isCastInPair, pastHost } from "../../cast-in";
import { facetDepthMm, sharedCentre } from "../../geometry/convex";
import type { BodyRecord } from "../../index-state";
import { measureNeighborPair } from "../../measure-bodies";
import { measuredFinding, partBodyRole } from "../../shapes";
import { clip, feet } from "../format";
import { emitNotChecked } from "../not-checked";
import type { RuleContext, RuleDef } from "../registry";

/**
 * Reinforcing, tendons, tie rods and other pieces drawn one by one, against
 * each other and the frame round them.
 *
 * The clash rules start from services and equipment, and `struct.member_clash`
 * reads beams, columns and walls. A part classed as structure and a native
 * bar start no pair in either, so two of them could stand in one place
 * unseen. A person asks for this check: drawn hardware (a bolt through a
 * plate with no hole) can overlap on purpose, so it is not in the default one.
 *
 * Boxes only choose which pairs to measure; the solids decide. Being in one
 * group or assembly excuses nothing. A pair is left alone when the model says
 * so: a link between them, a cast-in host (`cast-in-host` reports what comes
 * out of it), or phases that never meet.
 */
export const STRUCTURAL_PART_RULE_ID = "structural-part-clash";

const MM_PER_IN = 25.4;
/** Overlap up to this is contact: 0.1 mm, as between two services. */
const CONTACT_IN = 0.004;

/** A post-tensioning tendon of the bridge add-on. Its body is drawn as a surface with no convex pieces, so no clash check can measure it. */
const TENDON_KIND: `${string}.${string}` = "bridge.tendon";

type Piece = "part" | "bar";

/** A structural part, or a native reinforcing bar: a component whose class says it is set inside other bodies. */
function pieceOf(model: ModelState, el: BimElement | undefined): Piece | null {
  if (el?.kind === "component") return elementIsEmbedded(model.elements, el) ? "bar" : null;
  if (el?.kind !== "part" || el.planned !== undefined || isAnalyticalStandIn(el)) return null;
  const type = model.elements[el.typeId];
  return type?.kind === "part_type" && partBodyRole(model.elements, el, type) === "structure" ? "part" : null;
}

/** A frame member, or a component such as a footing: what a structural part can run into. */
const isMember = (el: BimElement): boolean => (el.kind === "beam" || el.kind === "column" || el.kind === "component") && !isAnalyticalStandIn(el);

function at(ctx: RuleContext, el: BimElement, a: BodyRecord, b: BodyRecord) {
  const c = sharedCentre(a.box, b.box);
  return { level: ctx.levelNameOf(el), x_ft: feet(c.x), y_ft: feet(c.y), z_ft: feet(c.z) };
}

function check(ctx: RuleContext, el: BimElement): void {
  const { model } = ctx;
  const mine = pieceOf(model, el);
  if (!mine) return;
  const body = ctx.body(el.id);
  if (!body || body.pieces().length === 0) {
    emitNotChecked(ctx, STRUCTURAL_PART_RULE_ID, el.id, `${clip(ctx.name(el.id), 60)} not checked against other structure`, "it has no solid to measure");
    return;
  }
  const given = ctx.params["contact_in"];
  const contactMm = (typeof given === "number" ? given : CONTACT_IN) * MM_PER_IN;
  const units = unitSystemOf(model);
  for (const other of ctx.obstaclesNear(body.box)) {
    const next = other.elementId ? model.elements[other.elementId] : undefined;
    if (!next || next.id === el.id || (body.layer !== null && other.layer !== null && body.layer !== other.layer)) continue;
    const theirs = pieceOf(model, next);
    // A native bar can't name the concrete it is in, so a bar against a member is left unread and counted (`notChecked`).
    if (!theirs && (mine === "bar" || !isMember(next))) continue;
    // Both sides run. The first by id speaks for two pieces.
    if (theirs && next.id < el.id) continue;
    if (ctx.joined(el.id, next.id) || !ctx.coexists(el.id, next.id)) continue;
    // Cast into it: only what comes out is a clash, and `cast-in-host` says that while it runs.
    const cast = isCastInPair(el, next) ? (castInHost(el) === next.id ? { part: el, host: next, inner: body, outer: other } : { part: next, host: el, inner: other, outer: body }) : null;
    if (cast && !pastHost(cast.inner.pieces(), cast.outer.pieces(), ctx.config.tolerance_in * MM_PER_IN)) continue;
    const measure = measureNeighborPair(model, body, other, facetDepthMm(body.pieces()) + facetDepthMm(other.pieces()));
    if (measure.kind !== "overlap" || measure.depthMm <= contactMm) continue;
    if (cast && ctx.settled(cast.part, cast.host, measure)) continue;
    const [first, second] = el.id < next.id ? [el, next] : [next, el];
    const names = `${ctx.name(first.id)} and ${ctx.name(second.id)}`;
    const where = at(ctx, el, body, other);
    if (theirs && mine !== theirs) {
      const [bar, part] = mine === "bar" ? [body, other] : [other, body];
      if (bar.elementId && part.elementId && !pastHost(bar.pieces(), part.pieces(), contactMm)) {
        ctx.emit({
          rule: STRUCTURAL_PART_RULE_ID, severity: "info", elementIds: [first.id, second.id], at: where,
          message: clip(`${ctx.name(bar.elementId)} stands wholly inside ${ctx.name(part.elementId)}. Not judged: a native bar can't say what it is cast into`),
          fix: { tool: "bim_run_script", hint: clip("look at it in section; a bar drawn as a part can name its host (equipment.castIn)", 120) },
        });
        continue;
      }
    }
    const found = measuredFinding("error", `${names} overlap by ${lengthText(measure.depthMm, units, { round: "up" })}`, [
      ...(el.kind === "part" ? [body.pieces()] : []), ...(next.kind === "part" ? [other.pieces()] : []),
    ], body.assumed ?? other.assumed);
    ctx.emit({
      rule: STRUCTURAL_PART_RULE_ID, severity: found.severity, elementIds: [first.id, second.id], at: where, message: clip(found.message),
      fix: { tool: "bim_run_script", hint: clip("move one clear; or if one is cast into the other, name its host (equipment.castIn)", 120) },
    });
  }
}

export const STRUCTURAL_PART_RULE: RuleDef = {
  id: STRUCTURAL_PART_RULE_ID,
  version: 1,
  pack: "coordination",
  severity: "error",
  title: "Structural parts or reinforcing bars overlap each other, or a part overlaps a beam, column or footing",
  scope: "element",
  kinds: ["part", "component", TENDON_KIND],
  reads: ["part_type"],
  params: {
    contact_in: { type: "number", default: CONTACT_IN, unit: "in", min: 0, max: 2, description: "How far two pieces may overlap and still count as touching. Raise it for tied bars drawn slightly into each other." },
  },
  notChecked: {
    skips: (model, el) => el.kind === TENDON_KIND || pieceOf(model, el) === "bar",
    words: (n) => `${n} native reinforcing bar${n === 1 ? " or tendon" : "s or tendons"} not fully checked. A bar was checked against structural parts and other bars, but not against the footings, columns and beams round it: it can't say what it is cast into. A bridge tendon has no solid this check can read, so nothing was checked against it.`,
  },
  onUnreadBody: (ctx, el, err) => {
    if (pieceOf(ctx.model, el)) emitNotChecked(ctx, STRUCTURAL_PART_RULE_ID, el.id, `${clip(ctx.name(el.id), 60)} not checked against other structure`, err);
  },
  run: check,
};
