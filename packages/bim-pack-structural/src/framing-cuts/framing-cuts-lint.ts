// SPDX-License-Identifier: Apache-2.0
import { linkedServiceKind, unitSystemOf, type BimElement, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { aabbOfPoints, elementShape, penetration, type Aabb, type P3, type PairMeasure, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { shieldEdgeWords } from "./cutting-rules";
import { FLOOR_PART_KEYS } from "../wood-floor/floor-framing-settings";
import { FRAMING_PART_KEYS } from "../wood-framing/wall-framing-settings";
import { framingSetsOfWall } from "../wood-framing/wall-framing-from-model";
import { isRatedWall, standingFramingOf } from "../wood-framing/wall-contact";
import { ROOF_PART_KEYS } from "../wood-roof/roof-framing-settings";
import { boxSolid, cutBoxesOf, framingCutsOf, isWoodFramingSet, memberSolids, serviceBodyOf, type FramingCutsRead, type FramingService } from "./framing-cuts";
import { readHoleRules } from "./hole-rules";
import { linkedRun } from "./linked-services";
import { classOfCut, CONTACT_LABELS, trussContactsAsContacts, type ServiceContactClass } from "./service-contacts";
import { isWoodTruss, trussContactsOf } from "./truss-contacts";

/**
 * Services through wood framing and trusses: which members, how much of each,
 * whether the code or the maker allows it, and what the trade or the engineer
 * can do. A set's members are worked out on each read, or stand as saved
 * parts; either way these two rules speak for each service that meets one
 * (`settles`), so the shared clash rules don't list it again and a hole within
 * the limits is no finding at all. Read those with `structural.serviceContacts`.
 * A linked IFC file's straight runs are read the same way.
 *
 * A wall is often drawn as one solid with its framing standing in it. Its
 * studs and plates speak for it then, so the pair isn't listed a second time.
 *
 * What these can't read stays with the shared rules: a saved part someone has
 * moved, a set changed since it was saved, a truss whose solids were redrawn.
 */
export const FRAMING_CUTS_LIMIT_RULE_ID = "struct.framing_cut_limits";
export const FRAMING_CUTS_REVIEW_RULE_ID = "struct.framing_cut_review";
const FT = 304.8;
const LIMITS: ReadonlySet<ServiceContactClass> = new Set(["prohibited_cut", "physical_clash"]);
const REVIEW: ReadonlySet<ServiceContactClass> = new Set(["review", "insufficient"]);

/** One meeting to report or settle, whichever kind of framing it is in. */
interface Meeting { readonly serviceId: string; /** A linked file's service: named by its GlobalId, and never in the model. */ readonly linked?: LinkedRef; readonly class: ServiceContactClass; readonly shieldPlate: boolean; readonly member: string; readonly what: string; readonly why: string; readonly hint: string; readonly at: P3 }
interface Read { readonly meetings: readonly Meeting[]; readonly folded: ReadonlySet<string> }

const servicesNear = (ctx: RuleContext, box: Aabb): FramingService[] => [...new Set(ctx.obstaclesNear(box).flatMap((b) => (b.elementId ? [b.elementId] : [])))].sort()
  .flatMap((id) => { const e = ctx.model.elements[id]; return e?.kind === "run_segment" || e?.kind === "run_fitting" || e?.kind === "part" ? [e] : []; });

type LinkedRef = NonNullable<ReturnType<RuleContext["obstaclesNear"]>[number]["linked"]>;
/** A linked file's straight pipes, ducts and conduits near a box, each as a run to read. Those known only by their bounds are left to `structural.linkedServiceContacts`, which can say so. */
function linkedNear(ctx: RuleContext, box: Aabb): ReadonlyMap<string, { readonly ref: LinkedRef; readonly run: FramingService }> {
  const out = new Map<string, { ref: LinkedRef; run: FramingService }>();
  if (ctx.config.include_linked) for (const b of ctx.obstaclesNear(box)) {
    const run = b.linked && b.straight && linkedServiceKind(b.linked.ifcClass) ? linkedRun(b.key, b.straight, b.linked.ifcClass) : null;
    if (run && b.linked) out.set(run.id, { ref: b.linked, run });
  }
  return out;
}

function setMeetings(ctx: RuleContext, set: BimElement, units: UnitSystem): Read & { readonly cuts: FramingCutsRead | null } {
  const { boxes } = cutBoxesOf(ctx.model.elements, set, units);
  const points = boxes.flatMap((b) => boxSolid(b).points), rules = readHoleRules(set).rules;
  // A box or a fixture pushed in no deeper than the model's clash tolerance touches: the shared clearance rule has it, as any other touch.
  const touches = (serviceId: string, member: string): boolean => {
    const box = boxes.find((b) => b.key === member);
    const solids = box && memberSolids(box, rules);
    return solids !== undefined && !(ctx.body(serviceId)?.pieces().some((p) => solids.some((s) => penetration(p, s) > ctx.config.tolerance_in * 25.4)) ?? false);
  };
  const linked = points.length ? linkedNear(ctx, aabbOfPoints(points)) : new Map<string, never>();
  const services = points.length ? [...servicesNear(ctx, aabbOfPoints(points)), ...[...linked.values()].map((l) => l.run)] : [];
  const cuts = services.length ? framingCutsOf(ctx.model.elements, set, units, { services }) : null;
  const meetings = (cuts?.groups ?? []).flatMap((g) => g.cuts.filter((c) => c.shape !== "stands_in" || !touches(g.runId, c.member)).map((c): Meeting => {
    const kind = classOfCut(c);
    const plate = c.shieldPlate && !LIMITS.has(kind) && !REVIEW.has(kind);
    return {
      serviceId: g.runId, ...(linked.has(g.runId) ? { linked: linked.get(g.runId)?.ref } : {}), class: kind, shieldPlate: plate, member: c.member, at: c.at, what: `${c.role.replace(/_/g, " ")} ${c.member.split(":")[0]} (${c.size})`,
      why: plate ? `under ${shieldEdgeWords(units)} from its edge (IRC P2603.2.1): steel shield plate, unless cast iron or galvanized` : `${kind === "insufficient" ? `${CONTACT_LABELS.insufficient}: ` : ""}${c.why}${c.clause ? ` (IRC ${c.clause})` : ""}`,
      hint: g.options[0] ? `${g.options[0].text}. Nothing is moved or cut` : "read it with structural.serviceContacts",
    };
  }));
  return { meetings, folded: new Set(cuts?.folded ?? []), cuts };
}

const SAVED = [FRAMING_PART_KEYS, FLOOR_PART_KEYS, ROOF_PART_KEYS];
/** The set and member a saved framing part stands for. */
export function savedFramingMember(elements: ModelState["elements"], el: BimElement): { readonly set: BimElement; readonly key: string } | null {
  if (el.kind !== "part" || !el.values) return null;
  for (const k of SAVED) {
    const setId = el.values[k.set], key = el.values[k.member];
    const set = typeof setId === "string" ? elements[setId] : undefined;
    if (set && typeof key === "string" && isWoodFramingSet(set)) return { set, key };
  }
  return null;
}
/** True when the part still stands where its set puts the member. */
function standsAsRead(elements: ModelState["elements"], part: BimElement, set: BimElement, key: string, units: UnitSystem): boolean {
  const box = cutBoxesOf(elements, set, units).boxes.find((b) => b.key === key);
  const shape = elementShape(elements, part, () => null);
  if (!box || !shape) return false;
  const own = aabbOfPoints(boxSolid(box).points);
  return (["min", "max"] as const).every((e) => (["x", "y", "z"] as const).every((k) => Math.abs(own[e][k] - shape.box[e][k]) <= 3));
}

const NONE: Read = { meetings: [], folded: new Set() };
/** The meetings this element answers for: a live set its own, a saved part its member's, a truss its own. */
function readOf(ctx: RuleContext, el: BimElement): Read {
  const { elements } = ctx.model;
  return ctx.once(`struct.service_contacts:${el.id}`, () => {
    const units = unitSystemOf(ctx.model);
    const ofSet = (set: BimElement) => ctx.once(`struct.framing_cuts:${set.id}`, () => setMeetings(ctx, set, units));
    if (isWoodFramingSet(el)) { const read = ofSet(el); return read.cuts?.saved ? NONE : read; }
    if (isWoodTruss(elements, el)) {
      const shape = elementShape(elements, el, () => null);
      const linked = shape ? linkedNear(ctx, shape.box) : new Map<string, never>();
      const read = shape ? trussContactsOf(elements, el, [...servicesNear(ctx, shape.box), ...[...linked.values()].map((l) => l.run)]) : null;
      if (!read || "problem" in read) return NONE;
      const meetings = trussContactsAsContacts(read, units).filter((c) => c.class === "prohibited_cut").map((c): Meeting => ({
        serviceId: c.serviceId, ...(linked.has(c.serviceId) ? { linked: linked.get(c.serviceId)?.ref } : {}), class: c.class, shieldPlate: false, member: c.member, at: c.at, what: `truss ${read.mark}`, why: c.why, hint: "route it through the open web or clear of the truss. Nothing is moved or cut",
      }));
      return { meetings, folded: new Set<string>() };
    }
    const member = savedFramingMember(elements, el);
    if (!member) return NONE;
    const read = ofSet(member.set);
    if (!read.cuts?.saved || read.cuts.stale || !standsAsRead(elements, el, member.set, member.key, units)) return NONE;
    return { meetings: read.meetings.filter((m) => m.member === member.key), folded: read.folded };
  });
}
const mineOf = (severity: "error" | "warning", m: Meeting) => (severity === "error" ? LIMITS.has(m.class) : REVIEW.has(m.class) || m.shieldPlate);
const run = (rule: string, severity: "error" | "warning") => (ctx: RuleContext, el: BimElement): void => {
  if (el.kind === "wall") return;
  const by = new Map<string, Meeting[]>();
  for (const m of readOf(ctx, el).meetings) if (mineOf(severity, m)) by.set(m.serviceId, [...(by.get(m.serviceId) ?? []), m]);
  const placed = el.kind === "part" ? el.levelId : el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "";
  for (const [serviceId, mine] of by) {
    const [first] = mine;
    if (!first) continue;
    ctx.emit({
      rule, severity, elementIds: [el.id, ...(first.linked ? [] : [serviceId])], ...(first.linked ? { linked: [first.linked] } : {}), subject: `${serviceId}|${severity}`, at: { level: placed, x_ft: first.at.x / FT, y_ft: first.at.y / FT, z_ft: first.at.z / FT },
      message: `${first.linked ? `${first.linked.name || first.linked.ifcClass} (linked)` : ctx.name(serviceId)} ${ctx.model.elements[serviceId]?.kind === "part" ? "in" : "through"} ${first.what}${mine.length > 1 ? ` and ${mine.length - 1} more` : ""}: ${first.why}`.slice(0, 160),
      fix: { tool: "bim_run_script", hint: first.hint.slice(0, 120) },
    });
  }
};
/**
 * True when a service meets a wall drawn as one solid, and the studs and plates
 * that stand in that wall are what it really meets: it lies within their depth,
 * or goes right through. A wall that states a fire rating keeps its own finding,
 * as does a service sunk in one face.
 */
function framingSpeaksForWall(ctx: RuleContext, wall: BimElement, service: BimElement): boolean {
  if (wall.kind !== "wall" || (service.kind !== "run_segment" && service.kind !== "run_fitting" && service.kind !== "part") || isRatedWall(ctx.model.elements, wall)) return false;
  const depth = ctx.once(`struct.framed_wall:${wall.id}`, () => {
    const set = standingFramingOf(ctx.model.elements, wall.id);
    const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    if (!set || length < 1) return null;
    const across = (p: { readonly x: number; readonly y: number }) => ((p.y - wall.start.y) * (wall.end.x - wall.start.x) - (p.x - wall.start.x) * (wall.end.y - wall.start.y)) / length;
    const at = cutBoxesOf(ctx.model.elements, set, unitSystemOf(ctx.model)).boxes.flatMap((b) => boxSolid(b).points.map(across));
    return at.length ? { across, from: Math.min(...at), to: Math.max(...at) } : null;
  });
  const body = depth && serviceBodyOf(ctx.model.elements, service);
  if (!depth || !body) return false;
  const at = body.pieces().flatMap((p) => p.points.map(depth.across)), slack = Math.max(1, ctx.config.tolerance_in * 25.4);
  const [low, high] = [Math.min(...at) < depth.from - slack, Math.max(...at) > depth.to + slack];
  return low === high;
}
/** The limits rule speaks for what it reports and for what is allowed; the review rule only where nothing worse is there to hide. */
const settles = (severity: "error" | "warning") => (ctx: RuleContext, host: BimElement, service: BimElement, measure: PairMeasure): boolean => {
  if (host.kind === "wall") return severity === "error" && framingSpeaksForWall(ctx, host, service);
  if (measure.kind !== "overlap") return false;
  const read = readOf(ctx, host);
  const mine = read.meetings.filter((m) => m.serviceId === service.id);
  if (mine.length === 0) return severity === "error" && read.folded.has(service.id);
  const bad = mine.some((m) => LIMITS.has(m.class));
  const ask = mine.some((m) => REVIEW.has(m.class));
  return severity === "error" ? bad || !ask : ask && !bad;
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => {
  if (el.kind === "wall") return framingSetsOfWall(model.elements, el.id).map((s) => s.id);
  const set = isWoodFramingSet(el) ? el : savedFramingMember(model.elements, el)?.set;
  return set ? [...(set.id === el.id ? [] : [set.id]), ...cutBoxesOf(model.elements, set).dependsOn] : [];
};
const shared = { version: 3, coordinationGroup: "structure", hardClash: true, pairsOnly: true, pairObstacles: { kinds: ["run_segment", "run_fitting", "part"], paddingMm: 0 }, scope: "element", kinds: ["component", "part", "wall"], dependencyIds } as const;
export const framingCutLimitsRule = (pack: string): RuleDef => ({
  ...shared, id: FRAMING_CUTS_LIMIT_RULE_ID, pack, severity: "error",
  title: "A service cutting a stud, plate, joist, beam or rafter past the 2021 IRC's limits or its maker's, right through it or lengthwise, standing in one, or touching a wood truss's chord, web or plate",
  limits: "Wall, floor and roof framing sets, their saved parts, and wood trusses, by the service's outside size. The IRC's limits are judged only under a confirmed IRC 2021 Code of Record. The strength of a member with a hole in it isn't worked out. Nothing is moved or cut.",
  run: run(FRAMING_CUTS_LIMIT_RULE_ID, "error"), settles: settles("error"),
});
export const framingCutReviewRule = (pack: string): RuleDef => ({
  ...shared, id: FRAMING_CUTS_REVIEW_RULE_ID, pack, severity: "warning",
  title: "A service through wood framing that is allowed only with a tie, doubled studs, a shield plate or a wall stated as interior and nonbearing, or that can't be judged until the code, or the maker's hole rule, is stated",
  limits: "It can't see ties or plates, so accept the finding once one is in place.",
  run: run(FRAMING_CUTS_REVIEW_RULE_ID, "warning"), settles: settles("warning"),
});
