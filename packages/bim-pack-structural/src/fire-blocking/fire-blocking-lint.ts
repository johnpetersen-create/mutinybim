// SPDX-License-Identifier: Apache-2.0
import { statedRating } from "../wood-framing/wall-contact";
import { areaConvexPieces, linkedServiceKind, planHostHoles, unitSystemOf, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { penetration, type Convex, type P3, type PairMeasure, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { fireBlockingOf } from "./fire-blocking-from-model";
import { chimneyClearance, fireplaceClearance, overlaps, ringOf, stripOutside } from "./concealed-spaces";
import { assemblyFor, assemblyProblems } from "./listed-assemblies";
import { flightOutline, stairShapeOf, undersideMm } from "./stair-shape";
import { FIRE_BLOCK_PART_KEYS, isFireBlocking } from "./fire-blocking-settings";

export const FIRE_BLOCKING_INPUTS_RULE_ID = "struct.fire_blocking_inputs";
export const FIRE_BLOCKING_REVIEW_RULE_ID = "struct.fire_blocking_review";
export const FIRE_BLOCKING_SERVICES_RULE_ID = "struct.fire_blocking_services";
const FT = 304.8;
const levelIdOf = (el: BimElement) => (el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "");
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => fireBlockingOf(model.elements, el)?.dependsOn ?? [];
/** The set a saved block stands for: it is a solid of its own then, and the set still speaks for it. */
const savedFrom = (elements: ModelState["elements"], el: BimElement): BimElement | undefined => {
  const id = el.kind === "part" ? el.values?.[FIRE_BLOCK_PART_KEYS.set] : undefined, set = typeof id === "string" ? elements[id] : undefined;
  return set && isFireBlocking(set) ? set : undefined;
};
const READS = ["wall", "opening", "slab", "ceiling", "architecture.roof", "architecture.stair", "component", "part", "determination", "level"] as const;

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (!isFireBlocking(el)) return;
  for (const f of fireBlockingOf(ctx.model.elements, el)?.findings ?? []) {
    if (f.severity !== severity) continue;
    ctx.emit({
      rule, severity, elementIds: [...new Set(f.ids.filter((id) => ctx.model.elements[id]))], subject: `${f.code}:${f.message}`,
      at: { level: levelIdOf(el), x_ft: (f.at?.x ?? 0) / FT, y_ft: (f.at?.y ?? 0) / FT, z_ft: (f.z ?? 0) / FT }, message: f.message.slice(0, 160),
      fix: { tool: "bim_run_script", hint: "Read it with structural.fireBlockingOf, and state the engineer's decision with structural.fireBlocking" },
    });
  }
};

function prism(outline: readonly Vec2[], z0: number, z1: number): { readonly piece: Convex; readonly aabb: { readonly min: P3; readonly max: P3 } } {
  const points: P3[] = [z0, z1].flatMap((z) => outline.map((p) => ({ ...p, z })));
  const edges = outline.map((a, i): P3 => { const b = outline[(i + 1) % outline.length] ?? a; const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: 0 }; });
  const up: P3 = { x: 0, y: 0, z: 1 };
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  return { piece: { points, normals: [...edges.map((e): P3 => ({ x: e.y, y: -e.x, z: 0 })), up], edges: [...edges, up] }, aabb: { min: { x: Math.min(...xs), y: Math.min(...ys), z: z0 }, max: { x: Math.max(...xs), y: Math.max(...ys), z: z1 } } };
}
const SERVICES = new Set(["mep", "equipment"]);

/** What the model says of a pipe, duct or conduit: its material and insulation, and its size less the wrap. A run with no insulation is bare. */
function penetrantOf(el: BimElement | undefined, acrossIn: number | null): { readonly sizeIn: number | null; readonly material?: string; readonly insulationIn?: number } {
  if (el?.kind !== "run_segment") return { sizeIn: acrossIn };
  const wrapIn = el.insulation?.kind === "wrap" ? el.insulation.thicknessMm / 25.4 : 0;
  const material = el.size.shape === "pipe" ? el.size.materialId ?? el.size.material : el.size.shape === "conduit" ? el.size.conduitType : undefined;
  return { sizeIn: acrossIn === null ? null : acrossIn - 2 * wrapIn, insulationIn: wrapIn, ...(material ? { material } : {}) };
}

/** Services through the plates, blocks and framed floors that close the concealed spaces: R302.11 item 4. */
function runServices(ctx: RuleContext, el: BimElement): void {
  if (!isFireBlocking(el)) return;
  const { elements } = ctx.model;
  const read = fireBlockingOf(elements, el);
  if (!read?.record.ok) return;
  const done = new Set(read.settings.decisions.flatMap((d) => (d.do === "noted" && d.at.startsWith("service:") ? [d.at.slice(8)] : [])));
  const reported = new Set<string>();
  /** `said`: another requirement than sealing an opening, and its own place. A note on the service alone is about sealing, so it doesn't answer this one. */
  const through = (key: string, what: string, hostId: string, outline: readonly Vec2[], z0: number, z1: number, said?: { readonly text: string; readonly place: string }) => {
    const { piece, aabb } = prism(outline, z0, z1);
    for (const near of ctx.obstaclesNear(aabb)) {
      // A linked file's pipe or duct stands in no list of ours: it is named by the link and its GlobalId, in a note too.
      const linked = near.linked && ctx.config.include_linked && linkedServiceKind(near.linked.ifcClass) ? near.linked : null;
      const id = linked ? `linked:${ctx.linked.find((m) => m.modelId === linked.modelId)?.linkId ?? linked.modelId}/${linked.globalId}` : near.elementId;
      const k = `${id}|${key}`;
      if (!id || (!linked && !SERVICES.has(near.kind)) || reported.has(k) || !ctx.coexists(el.id, id)) continue;
      if (!near.pieces().some((p) => penetration(piece, p) > 1)) continue;
      reported.add(k);
      const host = elements[hostId];
      const rating = !said && (host?.kind === "wall" || host?.kind === "slab") ? statedRating(elements, host) : null;
      const note = said ? `${id}@${said.place}` : id;
      // A note settles an ordinary opening. A rated wall takes a listed firestop that fits (R302.4), whatever a note says.
      let listed = "";
      if (rating !== null) {
        const a = assemblyFor(read.settings.assemblies, id, hostId);
        const { min, max } = near.box;
        const open = a ? assemblyProblems(a, { kind: "penetration", host: host?.kind === "slab" ? "floor" : "wall", rating, ...(host?.kind === "wall" ? { hostThicknessIn: host.thickness / 25.4 } : {}), ...penetrantOf(elements[id], near.straight ? Math.max(near.straight.widthMm, near.straight.heightMm) / 25.4 : near.plumb ? Math.max(max.x - min.x, max.y - min.y) / 25.4 : null), ...(read.settings.scope?.asOf ? { asOf: read.settings.scope.asOf } : {}) }) : null;
        if (open?.length === 0) continue;
        if (a && open) listed = `assembly ${a.id} doesn't settle it: ${open[0]}`;
      } else if (done.has(note)) continue;
      const name = linked ? `${linked.name || linked.ifcClass} (linked)` : ctx.name(id);
      // A linked body that isn't a straight run is known by the box round it, which can reach where its shape doesn't.
      const boxed = linked && !near.straight ? " (read by its box)" : "";
      const at = { x: (aabb.min.x + aabb.max.x) / 2, y: (aabb.min.y + aabb.max.y) / 2 };
      ctx.emit({
        rule: FIRE_BLOCKING_SERVICES_RULE_ID, severity: "warning", elementIds: [el.id, ...(linked ? [] : [id]), ...(host ? [hostId] : [])], ...(linked ? { linked: [linked] } : {}), subject: k, at: { level: levelIdOf(el), x_ft: at.x / FT, y_ft: at.y / FT, z_ft: z0 / FT },
        message: (rating !== null
          ? `${name}${boxed} passes through ${what}, rated ${rating}: ${listed || "it needs a listed penetration firestop, not fireblocking"}`
          : said ? `${name}${boxed} ${said.text}` : `${name}${boxed} passes through ${what}: seal the opening around it with an approved material (IRC R302.11 item 4)`).slice(0, 160),
        fix: { tool: "bim_run_script", hint: `State how it is ${said ? "handled" : "sealed"}: a decision at service:${note}`.slice(0, 160) },
      });
    }
  };
  for (const w of read.walls) for (const m of w.read.members) if (m.role === "bottom_plate" || m.role === "top_plate") through(`${w.set.id}/${m.role}`, `the ${m.role === "top_plate" ? "top" : "bottom"} plate of a stud wall`, w.read.wallId ?? "", m.outline, w.z + m.zBottom, w.z + m.zTop);
  for (const b of read.blocks) through(b.key, b.stairId ? "a fire block between stair stringers" : "a fire block in a stud wall", b.stairId ?? b.wallId, b.outline, b.z0, b.z1);
  // The gypsum board under a stair, on the walls and up the stringers: a service through it leaves the surface open (R302.7).
  for (const u of read.underStairs) {
    const stair = elements[u.stair];
    const shape = u.applies && stair ? stairShapeOf(elements, stair) : null;
    if (!shape) continue;
    const said = { text: "passes through the lining under a stair: keep its gypsum board whole round it (IRC R302.7)", place: `${u.stair}/lining` };
    for (const f of u.faces) {
      const l = Math.hypot(f.b.x - f.a.x, f.b.y - f.a.y) || 1;
      // Half an inch each way of the wall's face.
      const n = { x: (-(f.b.y - f.a.y) / l) * 12.7, y: ((f.b.x - f.a.x) / l) * 12.7 };
      through(`${u.stair}/lining/${f.wall}/${f.faces}`, "", f.wall, [{ x: f.a.x - n.x, y: f.a.y - n.y }, { x: f.b.x - n.x, y: f.b.y - n.y }, { x: f.b.x + n.x, y: f.b.y + n.y }, { x: f.a.x + n.x, y: f.a.y + n.y }], u.z, u.z + f.heightMm, said);
    }
    const strings = read.settings.spaces.find((x) => x.kind === "stringers" && x.stair === u.stair);
    const size = strings?.kind === "stringers" ? strings.size : null;
    const under = read.settings.spaces.find((x) => x.kind === "under_stair" && x.stair === u.stair);
    const within = under?.kind === "under_stair" && under.outline ? ringOf(under.outline) : null;
    const inIt = (o: readonly Vec2[]): boolean => !within || overlaps(o, within);
    // Tread by tread, the body between the steps and the underside.
    for (const [i, f] of shape.flights.entries()) for (let k = 0; k * f.treadMm < f.runMm - 1; k++) {
      const z1 = f.z0 + (k + 1) * f.riserMm;
      const tread = flightOutline(f, k * f.treadMm, (k + 1) * f.treadMm);
      if (inIt(tread)) through(`${u.stair}/lining/underside${i}`, "", u.stair, tread, Math.max(f.z0, undersideMm(f, k * f.treadMm, size)), z1, said);
    }
    for (const l of shape.landings) if (inIt(l.outline)) through(`${u.stair}/lining/landing`, "", u.stair, l.outline, l.zBot, l.zTop, said);
  }
  // What stands in a chimney's or a fireplace's clearance. Whether it burns isn't in the model, so it is asked (R1003.18, R1001.11, or the listing).
  for (const s of read.settings.spaces) {
    if (s.kind !== "chimney" && s.kind !== "fireplace") continue;
    const flat = s.kind === "chimney" ? chimneyClearance(s) : null;
    const need = s.kind === "fireplace" ? fireplaceClearance(s) : flat ? { section: flat.section, byEdgeMm: s.outline.map(() => flat.mm) } : null;
    const level = elements[s.level];
    if (!need || level?.kind !== "level") continue;
    const shape = ringOf(s.outline);
    for (const [i, mm] of need.byEdgeMm.entries()) if (mm > 0) through(`${s.kind}:${s.id}/clearance`, "", level.id, stripOutside(shape, i, mm), level.elevationMm, level.elevationMm + (s.topMm ?? 30 * FT), { text: `stands inside the clearance round ${s.kind} ${s.id} (${need.section}): move it, or state that it is noncombustible`, place: `${s.kind}:${s.id}/clearance` });
  }
  // A draftstop keeps its integrity (R302.12.1): what runs through one is sealed round.
  for (const [i, d] of read.draftstops.entries()) {
    const l = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) || 1;
    const n = { x: (-(d.b.y - d.a.y) / l) * 6.35, y: ((d.b.x - d.a.x) / l) * 6.35 };
    through(`${d.place}/${i}`, "", d.place.split("/")[0] ?? "", [{ x: d.a.x - n.x, y: d.a.y - n.y }, { x: d.b.x - n.x, y: d.b.y - n.y }, { x: d.b.x + n.x, y: d.b.y + n.y }, { x: d.a.x + n.x, y: d.a.y + n.y }], d.under, d.top, { text: "passes through a draftstop: keep it whole round it (IRC R302.12.1)", place: d.place });
  }
  for (const id of new Set(read.settings.scope?.framing ?? [])) {
    const set = elements[id];
    const slabId = set ? floorFramingOf(elements, set, unitSystemOf(ctx.model))?.floorId : null;
    const slab = slabId ? elements[slabId] : undefined;
    if (slab?.kind !== "slab") continue;
    const under = floorFramingOf(elements, set as BimElement, unitSystemOf(ctx.model))?.joistTopMm ?? 0;
    const holes = planHostHoles(ctx.model.elements, slab);
    for (const p of areaConvexPieces(slab.outline, holes) ?? []) through(slab.id, "a framed floor", slab.id, p, under, under + slab.thickness);
  }
}

/** A service through a block is this rule's to say (or it is noted as sealed), so the shared clash rules leave the pair. */
function settlesService(ctx: RuleContext, host: BimElement, service: BimElement, measure: PairMeasure): boolean {
  const el = savedFrom(ctx.model.elements, host) ?? host;
  const read = measure.kind === "overlap" && isFireBlocking(el) ? fireBlockingOf(ctx.model.elements, el) : null;
  const body = read?.record.ok ? ctx.body(service.id) : undefined;
  if (!body || !SERVICES.has(body.kind) || !ctx.coexists(el.id, service.id)) return false;
  const pieces = body.pieces();
  return pieces.length > 0 && (read?.blocks.some((b) => { const { piece } = prism(b.outline, b.z0, b.z1); return pieces.some((p) => penetration(piece, p) > 1); }) ?? false);
}

export const fireBlockingInputsRule = (pack: string): RuleDef => ({
  id: FIRE_BLOCKING_INPUTS_RULE_ID, version: 1, pack, severity: "error", title: "Fire blocking that can't be worked out: no confirmed IRC 2021 Code of Record, or framing it names that is missing or has no members",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds, limits: "IRC 2021 R302.11 and R302.12 only. Other editions are refused, not approximated.", run: run("error", FIRE_BLOCKING_INPUTS_RULE_ID),
});
export const fireBlockingReviewRule = (pack: string): RuleDef => ({
  id: FIRE_BLOCKING_REVIEW_RULE_ID, version: 1, pack, severity: "warning", title: "Fire blocking to decide: a dropped ceiling, parallel studs, stairs, the space under a stair, what closes it in and its lining, a soffit, a cornice, a chase or draftstopping the model can't settle, framing inside a chimney's or a fireplace's clearance, a listing out of date, or saved blocks out of date",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds, limits: "Listed framing sets only. A chimney, chase or soffit the model has no element for is checked only once it is stated. No fire-resistance rating is worked out: a listed assembly is compared with what was supplied for it.", run: run("warning", FIRE_BLOCKING_REVIEW_RULE_ID),
});
export const fireBlockingServicesRule = (pack: string): RuleDef => ({
  id: FIRE_BLOCKING_SERVICES_RULE_ID, version: 5, pack, coordinationGroup: "structure", pairsOnly: true, pairObstacles: { kinds: ["part", "component", "run_segment", "run_fitting", "riser_segment"], paddingMm: 0 }, severity: "warning",
  title: "A pipe, duct or conduit through a plate, fire block, framed floor, draftstop or the lining under a stair, or inside a chimney's or a fireplace's clearance, with no statement of how it is dealt with",
  scope: "element", kinds: ["component", "part"], dependencyIds: (model: ModelState, el: BimElement) => { const set = savedFrom(model.elements, el); return set ? [set.id] : dependencyIds(model, el); }, limits: "Plates and blocks of the listed walls, blocks between stated stringers, stated linings and chimneys, and the decks of the listed floors. It does not judge a sealant. Services in linked models are read only when the check includes linked models, those that aren't straight by the box round them. A listed firestop is compared only with the limits supplied for it: hours, host and its construction, size, material, gap, insulation, sleeve and last day. Nothing is moved.", run: runServices, settles: settlesService,
});
