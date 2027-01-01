// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { structuralLoadingStandardOfRecord } from "../governing-loading-standard";
import type { CaseForces, PostNode, SpanNode, Target } from "../gravity-transfer/transfer-engine";
import { gravityTransferOf, type GravityTransferRead } from "../gravity-transfer/transfer-from-model";
import { inputDigest } from "../json-parts";
import { codeRecordIds } from "../code-record";
import { ndsCodeOfRecordIds } from "../wood-design/nds-edition";
import { lateralSystemOf, type LateralSystemRead } from "../lateral/lateral-from-model";
import { roofUpliftOf, type RoofUpliftRead, type UpliftJoint } from "../roof-uplift/roof-uplift-from-model";
import { chordUpliftOf, type ChordUplift } from "../roof-uplift/uplift-checks";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { connectorChecks, gravityCombinations, loadFactorOf, type ConnectionPoint, type ConnectorCheck, type ConnectorDemand } from "./connector-design";
import { adoptedProduct, catalogIssue, connectorCatalogs, isConnectorCatalog, readConnectorCatalog } from "./connector-catalog";
import { isConnectorSet, readConnectorSettings, type ConnectorConnection, type ConnectorProduct, type ConnectorSettings } from "./connector-settings";
import { copiedValuesIn } from "../wood-products/member-catalog";
import { anchorageOf, type AnchorageRead } from "./anchorage-side";
import { memberSideOf, type MemberSideRead } from "./member-side";

/**
 * A connector set read against the model: where each connection is, what the
 * framing makes of it (sizes, hung or seated, skew, slope), its demand from
 * the gravity transfer's reactions, the lateral system's chords and the roof uplift, the checks
 * against the chosen product, and what still has no connector. Worked out on
 * every read, so an edit to a support, a load, the framing or the library
 * shows at once; a product chosen for other conditions reads as stale. It
 * chooses nothing and changes nothing.
 */

type Elements = Readonly<Record<string, BimElement>>;
const LB_N = 4.4482216152605;
const IN = 25.4;

export interface PlacedPoint extends ConnectionPoint {
  readonly at: Vec2;
  readonly z: number;
  /** The framing set, wall or truss it is on. */
  readonly host: string;
  /** Plan direction of the carried member, for drawing. */
  readonly dir: Vec2;
}

export interface ConnectionRead {
  readonly id: string;
  readonly productId: string | null;
  readonly product: ConnectorProduct | null;
  readonly points: readonly PlacedPoint[];
  readonly checks: readonly (ConnectorCheck & { readonly point: string })[];
  /** Independent unresolved conditions at each point, even if another load exceeds capacity. */
  readonly openByPoint: Readonly<Record<string, readonly string[]>>;
  /** The product's side. ok: every demand compared and carried. */
  readonly status: "ok" | "over" | "incomplete" | "not_chosen";
  readonly worst: number | null;
  readonly choice: "none" | "unrecorded" | "current" | "stale";
  /** What the product would be chosen for now: `chosenFor` when it is. */
  readonly signature: string;
  /** The wood member's side, one for each direction of load stated. */
  readonly memberSides: readonly MemberSideRead[];
  /** The worse of the two sides. Never ok unless the wood member was checked too. */
  readonly overall: "ok" | "over" | "incomplete" | "not_chosen";
}
/** The product's side alone. */
type ProductSide = Omit<ConnectionRead, "memberSides" | "overall">;

export interface ConnectorFinding {
  readonly code: string;
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly ids: readonly string[];
  readonly at?: Vec2;
  readonly z?: number;
}

export interface ConnectorSetRead {
  readonly id: string;
  readonly settings: ConnectorSettings;
  readonly connections: readonly ConnectionRead[];
  /** The anchors worked out under its connections and sills. */
  readonly anchorages: readonly AnchorageRead[];
  /** Ends that hang and chords that lift, with no connection on them. */
  readonly unconnected: readonly string[];
  readonly findings: readonly ConnectorFinding[];
  readonly complete: boolean;
  readonly dependsOn: readonly string[];
}

const toLb = (f: CaseForces) => ({ dead: f.dead / LB_N, floor_live: f.floor_live / LB_N, roof_live: f.roof_live / LB_N, snow: f.snow / LB_N });
const unit = (v: Vec2): Vec2 => { const l = Math.hypot(v.x, v.y) || 1; return { x: v.x / l, y: v.y / l }; };

/** Everything a set's points are read from, once per read. */
interface Source {
  readonly elements: Elements;
  readonly units: UnitSystem;
  readonly settings: ConnectorSettings;
  readonly transfer: GravityTransferRead | null;
  readonly lateral: LateralSystemRead | null;
  readonly uplift: RoofUpliftRead | null;
  /** The uplift at each member end and post, by its point's id. */
  readonly up: ReadonlyMap<string, UpliftJoint>;
  /** Shear wall chords with the roof's uplift added, when the uplift set is paired with this lateral system. */
  readonly together: ReadonlyMap<string, ChordUplift> | null;
  readonly asce7: "2016" | "2022" | null;
  readonly byKey: ReadonlyMap<string, SpanNode | PostNode>;
}

/** Plan direction, width and kind of what an end lands on. */
function landing(src: Source, t: Target): { readonly to: ConnectionPoint["to"]; readonly dir: Vec2 | null } {
  if (t.kind === "missing") return { to: { kind: "missing", id: t.why, widthIn: null }, dir: null };
  if (t.kind === "node") {
    const n = src.transfer?.nodes.find((x) => x.id === t.id);
    if (n?.kind === "span") return { to: { kind: "member", id: n.label, widthIn: n.widthMm ? n.widthMm / IN : null }, dir: unit({ x: n.b.x - n.a.x, y: n.b.y - n.a.y }) };
    if (n) return { to: { kind: "post", id: n.label, widthIn: null }, dir: null };
    const w = src.elements[t.id];
    if (w?.kind === "wall") return { to: { kind: "wall", id: w.id, widthIn: null }, dir: unit({ x: w.end.x - w.start.x, y: w.end.y - w.start.y }) };
  }
  return { to: { kind: t.kind === "foundation" ? "foundation" : "member", id: t.id, widthIn: null }, dir: null };
}

function gravity(src: Source, r: CaseForces | undefined): { readonly demands: readonly ConnectorDemand[]; readonly none: string | null } {
  if (!r) return { demands: [], none: "the gravity transfer gives it no reaction" };
  const lb = toLb(r);
  if (lb.dead + lb.floor_live + lb.roof_live + lb.snow <= 0.5) return { demands: [], none: "the gravity transfer's stated loads put no reaction on it" };
  if (!src.asce7) return { demands: [], none: "the loads are combined only under a confirmed ASCE 7-16 or 7-22 Code of Record" };
  const d = src.settings.scope.duration;
  if (!d) return { demands: [], none: "the load duration factors are not stated" };
  return { demands: gravityCombinations(lb, src.asce7, d), none: null };
}

/** Uplift is wind: its load duration is the lateral one, and its time effect factor 1.0 (NDS Table N3). Each wind case is a combination. */
function upliftDemands(src: Source, j: UpliftJoint | undefined): ConnectorDemand[] {
  const u = src.uplift;
  if (!u || !j) return [];
  const asd = u.settings?.basis !== "strength";
  return j.forces.filter((f) => f.net > LB_N / 2).map((f): ConnectorDemand => {
    const name = `${f.case}: ${f.stated > 0 && f.wind > 0 ? "wind and truss uplift" : f.stated > 0 ? "truss uplift" : u.combination ?? "uplift"}`;
    return { name, direction: "up", lb: f.net / LB_N, basis: asd ? "asd" : "lrfd", duration: asd ? src.settings.scope.duration?.lateral ?? null : null, ...(asd ? {} : { timeEffect: 1 }), source: `roof uplift ${u.id}`, combination: name };
  });
}
/** Every case was read and none lifts it; an uplift set with errors can't say so. */
const held = (u: RoofUpliftRead, j: UpliftJoint): boolean => u.complete && j.worst.net <= LB_N / 2;
/** A stud line of a wall, or a truss on its wall. Only uplift is read there. */
function upliftPoint(src: Source, u: RoofUpliftRead, j: UpliftJoint): PlacedPoint {
  const demands = upliftDemands(src, j);
  const fit = j.kind === "truss" ? u.trusses.find((t) => t.partId === j.in) : undefined;
  const wall = src.elements[j.to.id];
  const across = wall?.kind === "wall" ? unit({ x: wall.end.x - wall.start.x, y: wall.end.y - wall.start.y }) : null;
  return {
    id: `${u.id}/${j.id}`, kind: j.kind === "truss" ? "member_end" : "wall_tie", label: j.kind === "truss" ? j.label : `${j.label} ${j.kind === "wall_top" ? "top" : "base"}`,
    widthIn: fit ? fit.widthMm / IN : null, depthIn: null, to: { kind: j.to.kind, id: j.to.id, widthIn: null }, hung: false,
    skewDeg: fit && across ? 90 - (Math.acos(Math.min(1, Math.abs(j.dir.x * across.x + j.dir.y * across.y))) * 180) / Math.PI : null, slopeDeg: fit ? 0 : null,
    demands, noDemand: demands.length ? null : "no case lifts it", ...(held(u, j) ? { heldDown: true } : {}), host: j.in, at: j.at, z: j.z, dir: j.dir,
  };
}

/** Where a member bears: an end, or `mid`, the count of a support it runs on over between them. */
function spanEnd(src: Source, n: SpanNode, end: 0 | 1, mid?: number): PlacedPoint {
  const own = unit({ x: n.b.x - n.a.x, y: n.b.y - n.a.y });
  const res = src.transfer?.heaviest.spans.find((s) => s.id === n.id);
  const over = mid === undefined ? undefined : res?.between[mid], t = over ? over.station / (Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y) || 1) : 0;
  const at = over ? { x: n.a.x + (n.b.x - n.a.x) * t, y: n.a.y + (n.b.y - n.a.y) * t } : end === 0 ? n.a : n.b;
  const { to, dir } = landing(src, over?.target ?? n.supports[end]);
  const g = over ? gravity(src, over.reaction) : n.allToA && end === 1 ? { demands: [], none: "a ridge board takes no reaction in this transfer" } : gravity(src, end === 0 ? res?.reactionA : res?.reactionB);
  // A rafter's section depth is square to it, so it comes from the framing, not from its top and bottom.
  const set = src.elements[n.setId];
  const m = set && isRoofFraming(set) ? roofFramingOf(src.elements, set, src.units)?.members.find((x) => x.id === n.id) : undefined;
  const depth = m ? m.depthMm : n.topZ - n.baseZ;
  const id = `${n.setId}/${n.keys?.[0] ?? n.id}/${mid !== undefined ? `m${mid + 1}` : end === 0 ? "a" : "b"}`;
  const lift = src.up.get(id);
  const up = upliftDemands(src, lift);
  return {
    id, kind: "member_end", label: mid !== undefined ? `${n.label} over support ${mid + 1}` : `${n.label} ${end === 0 ? "a" : "b"}`,
    widthIn: n.widthMm ? n.widthMm / IN : null, depthIn: depth / IN, to, hung: mid === undefined && n.vias[end] === "hung",
    skewDeg: dir ? 90 - (Math.acos(Math.min(1, Math.abs(own.x * dir.x + own.y * dir.y))) * 180) / Math.PI : to.kind === "post" ? 0 : null,
    slopeDeg: m ? (Math.atan(Math.abs(m.slope)) * 180) / Math.PI : 0,
    demands: [...g.demands, ...up], noDemand: up.length ? null : g.none, ...(src.uplift && lift && held(src.uplift, lift) ? { heldDown: true } : {}), host: n.setId, at, z: n.baseZ, dir: end === 0 ? own : { x: -own.x, y: -own.y },
  };
}

function postEnd(src: Source, n: PostNode, end: "top" | "base"): PlacedPoint {
  const g = gravity(src, src.transfer?.heaviest.posts.find((p) => p.id === n.id)?.load);
  const e = src.transfer?.edges.find((x) => x.from === n.id);
  const to = end === "top" ? { kind: "member", id: "the member it carries", widthIn: null } : { kind: e?.toKind === "foundation" ? "foundation" : e?.toKind ?? "missing", id: e?.to ?? "nothing", widthIn: null };
  const id = `${n.setId}/${n.label}/${end}`;
  const lift = src.up.get(id);
  const up = upliftDemands(src, lift);
  return { id, kind: end === "top" ? "post_top" : "post_base", label: `${n.label} ${end}`, widthIn: null, depthIn: null, to, hung: false, skewDeg: null, slopeDeg: null, demands: [...g.demands, ...up], noDemand: up.length ? null : g.none, ...(src.uplift && lift && held(src.uplift, lift) ? { heldDown: true } : {}), host: n.setId, at: n.at, z: end === "top" ? n.topZ : n.baseZ, dir: { x: 1, y: 0 } };
}

function chordPoint(src: Source, lateral: LateralSystemRead, chord: string): PlacedPoint | null {
  const own = lateral.chords.filter((c) => c.from === chord);
  const first = own[0];
  if (!first) return null;
  const basis = lateral.settings.basis?.basis;
  const duration = src.settings.scope.duration;
  // With the roof's uplift where the engineer paired the two; at the uplift set's level.
  const both = src.together?.get(chord), asd = src.uplift?.settings?.basis === "asd";
  const combined = both && (!asd || duration) ? both.forces.filter((f) => f.net > LB_N / 2 && f.kind === "wind").map((f): ConnectorDemand => ({ name: f.name, direction: "up", lb: f.net / LB_N, basis: asd ? "asd" : "lrfd", duration: asd ? duration?.lateral ?? null : null, ...(asd ? {} : { timeEffect: 1 }), source: `lateral system ${lateral.id} with roof uplift ${src.uplift?.id ?? ""}`, combination: f.name })) : null;
  const paired = new Set(both?.forces.filter((f) => f.kind === "wind").map((f) => f.name.replace(/^.* with /, "").replace(/ reversed$/, "")));
  const alone = own.filter((c) => !combined || !paired.has(c.caseId));
  // An earthquake's too where the set has it: with what the floors' depth adds.
  const pull = (c: { readonly caseId: string; readonly tension: number }) => both?.forces.find((f) => f.kind === "seismic" && f.name === c.caseId)?.net ?? c.tension;
  const demands = !lateral.codeOfRecord.ok || !basis || (basis === "asd" && !duration) ? [] : [...(combined ?? []), ...alone.filter((c) => pull(c) > LB_N / 2).map((c): ConnectorDemand => ({
    name: c.caseId, direction: "up", lb: pull(c) / LB_N, basis: basis === "asd" ? "asd" : "lrfd", duration: basis === "asd" ? duration?.lateral ?? null : null,
    // NDS Table N3: every strength combination with 1.0W or 1.0E has a time effect factor of 1.0.
    ...(basis === "asd" ? {} : { timeEffect: 1 }), source: `lateral system ${lateral.id}`, combination: c.caseId,
  }))];
  const seg = lateral.segments.find((s) => chord.startsWith(`${s.id}:`));
  const dir = seg ? unit(chord.endsWith(":end") ? { x: seg.a.x - seg.b.x, y: seg.a.y - seg.b.y } : { x: seg.b.x - seg.a.x, y: seg.b.y - seg.a.y }) : { x: 1, y: 0 };
  const why = !lateral.codeOfRecord.ok ? "the lateral system has no confirmed ASCE 7 Code of Record" : !basis ? "the lateral system states no force basis" : basis === "asd" && !duration ? "the load duration factors are not stated" : "no case lifts this chord";
  return {
    id: `${lateral.id}/${chord}`, kind: "chord", label: chord, widthIn: null, depthIn: null, hung: false, skewDeg: null, slopeDeg: null,
    to: first.to.kind === "missing" ? { kind: "missing", id: "nothing", widthIn: null } : { kind: first.to.kind === "foundation" ? "foundation" : "member", id: first.to.id, widthIn: null },
    demands, noDemand: demands.length ? null : why, host: seg?.wallId ?? lateral.id, at: first.at, z: first.z, dir,
  };
}

const cache = new WeakMap<Elements, Map<string, ConnectorSetRead | null>>();

export function connectorSetOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): ConnectorSetRead | null {
  if (!isConnectorSet(el)) return null;
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, ConnectorSetRead | null>()));
  const key = `${el.id}|${units}`;
  if (!by.has(key)) by.set(key, readSet(elements, el, units));
  return by.get(key) ?? null;
}

export const connectorSets = (elements: Elements): BimElement[] => elementsOfKind(elements, "component").filter(isConnectorSet).sort((a, b) => a.id.localeCompare(b.id));

function sourceOf(elements: Elements, settings: ConnectorSettings, units: UnitSystem, purpose: "design" | "placement" = "design"): Source {
  const t = settings.scope.gravityTransfer ? elements[settings.scope.gravityTransfer] : undefined;
  const l = settings.scope.lateralSystem ? elements[settings.scope.lateralSystem] : undefined;
  const transfer = t ? gravityTransferOf(elements, t, units) : null;
  const r = settings.scope.roofUplift ? elements[settings.scope.roofUplift] : undefined;
  const uplift = r ? roofUpliftOf(elements, r, units) : null;
  const std = structuralLoadingStandardOfRecord({ elements });
  const byKey = new Map<string, SpanNode | PostNode>();
  for (const n of transfer?.nodes ?? []) for (const k of n.kind === "span" ? n.keys ?? [] : [n.label]) byKey.set(`${n.setId}/${k}`, n);
  // Paired chord loads require the NDS design record but cannot move a connector.
  const chords = purpose === "design" && r && l ? chordUpliftOf(elements, r, l.id, units) : null;
  return { elements, units, settings, transfer, lateral: l ? lateralSystemOf(elements, l, units) : null, uplift, together: chords ? new Map(chords.map((c) => [c.chord, c])) : null, up: new Map((uplift?.joints ?? []).map((j) => [j.id, j])), asce7: std.status === "recorded" && (std.edition === "2016" || std.edition === "2022") ? std.edition : null, byKey };
}

function pointsOf(src: Source, c: Pick<ConnectorConnection, "at">): { readonly points: PlacedPoint[]; readonly lost: string[] } {
  const points = new Map<string, PlacedPoint>();
  const lost: string[] = [];
  if ("lateral" in c.at) {
    for (const chord of c.at.chords) {
      const p = src.lateral && src.lateral.id === c.at.lateral ? chordPoint(src, src.lateral, chord) : null;
      if (p) points.set(p.id, p); else lost.push(chord);
    }
    return { points: [...points.values()], lost };
  }
  if ("uplift" in c.at) {
    const place = c.at;
    const u = src.uplift && src.uplift.id === place.uplift ? src.uplift : null;
    if ("walls" in place) {
      for (const wall of place.walls) {
        const here = (u?.joints ?? []).filter((j) => j.in === wall && j.kind === (place.end === "top" ? "wall_top" : "wall_base") && (!place.where || j.jamb === (place.where === "jambs")));
        if (!here.length) lost.push(wall);
        for (const j of here) if (u) { const p = upliftPoint(src, u, j); points.set(p.id, p); }
      }
    } else {
      const seats = (u?.joints ?? []).filter((j) => j.kind === "truss");
      for (const part of place.trusses === "all" ? new Set(seats.map((j) => j.in)) : place.trusses) {
        const here = seats.filter((j) => j.in === part);
        if (!here.length) lost.push(part);
        for (const j of here) if (u) { const p = upliftPoint(src, u, j); points.set(p.id, p); }
      }
      if (!seats.length && place.trusses === "all") lost.push("every truss");
    }
    return { points: [...points.values()], lost };
  }
  const { framing, members, end } = c.at;
  for (const key of members) {
    const n = src.byKey.get(`${framing}/${key}`);
    const post = end === "top" || end === "base";
    if (!n || (n.kind === "post") !== post) { lost.push(key); continue; }
    const over = n.kind === "span" ? n.continuous?.between.length ?? 0 : 0;
    if (end === "between" && !over) { lost.push(key); continue; }
    const found = n.kind === "post" ? [postEnd(src, n, end as "top" | "base")] : end === "between" ? Array.from({ length: over }, (_, i) => spanEnd(src, n, 0, i)) : (end === "both" ? [0, 1] as const : [end === "a" ? 0 as const : 1 as const]).map((e) => spanEnd(src, n, e));
    for (const p of found) points.set(p.id, p);
  }
  return { points: [...points.values()], lost };
}

const stated = (c: Pick<ConnectorConnection, "id" | "demands">): ConnectorDemand[] => (c.demands ?? []).map((d, i) => ({ name: d.combination ?? `stated ${d.direction}`, direction: d.direction, lb: d.lb, basis: d.basis, duration: d.basis === "asd" ? d.duration ?? null : null, ...(d.basis === "lrfd" ? { timeEffect: d.timeEffect ?? null } : {}), source: d.source, combination: d.combination ?? `${c.id}:${i}` }));

/** Product dimensions and locations for the geometric readers. Leave connection,
 * member, and anchorage checks to the design reader. In particular the version
 * of a code determination is not an input to a clash solid. */
export function connectorPlacements(elements: Elements, el: BimElement): { product: ConnectorProduct; points: Pick<PlacedPoint, "id" | "kind" | "at" | "z" | "dir">[] }[] {
  if (!isConnectorSet(el)) return [];
  const { settings } = readConnectorSettings(el);
  const src = sourceOf(elements, settings, "imperial", "placement");
  return settings.connections.flatMap((c) => {
    const product = c.product ? settings.library[c.product] : undefined;
    return product ? [{ product, points: pointsOf(src, c).points }] : [];
  });
}

function signatureOf(c: ConnectorConnection, product: ConnectorProduct | null, points: readonly PlacedPoint[]): string {
  const r = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
  return inputDigest([product, c.service ?? null, c.fasteners ?? null, ...(c.sg ? [c.sg.value] : []), points.map((p) => [p.id, p.kind, r(p.widthIn), r(p.depthIn), p.to.kind, p.to.id, r(p.to.widthIn), p.hung, r(p.skewDeg), r(p.slopeDeg), p.demands.map((d) => [d.name, d.direction, Math.round(d.lb), d.basis, loadFactorOf(d.basis, d)])])]);
}

const anchoragesFor = (src: Source, connection: string, points: readonly PlacedPoint[]): AnchorageRead[] =>
  (src.settings.anchorages ?? []).filter((a) => "connection" in a.at && a.at.connection === connection).map((a) => anchorageOf(src.elements, a, points, src.lateral));

function readConnection(src: Source, c: ConnectorConnection, find: (f: ConnectorFinding) => void, setId: string): ProductSide {
  const { points: bare, lost } = pointsOf(src, c);
  const extra = stated(c);
  const points = bare.map((p) => (extra.length ? { ...p, demands: [...p.demands, ...extra] } : p));
  const placeId = "lateral" in c.at ? c.at.lateral : "uplift" in c.at ? c.at.uplift : c.at.framing;
  const ids = [setId, placeId];
  if (lost.length) find({ code: "connection-lost", severity: "error", ids, message: `Connection ${c.id}: ${lost.slice(0, 4).join(", ")}${lost.length > 4 ? ` and ${lost.length - 4} more` : ""} ${lost.length === 1 ? "is" : "are"} not on the ${"lateral" in c.at ? "lateral system" : "uplift" in c.at ? "uplift path" : "gravity path"} it names: the framing changed, or the key is wrong. Its load is not checked.` });
  const product = c.product ? src.settings.library[c.product] ?? null : null;
  // With a product, each check that can't be made says this itself.
  if (!product) for (const d of extra) if (loadFactorOf(d.basis, d) === null) find({ code: "demand-duration", severity: "error", ids, message: `Connection ${c.id}: the stated ${d.direction} demand is ${d.basis === "asd" ? "ASD and gives no load duration factor (NDS Table 2.3.2)" : "LRFD and gives no time effect factor (NDS Table N3)"}, so no published capacity can be matched to it.` });
  const signature = signatureOf(c, product, points);
  const open = new Map<string, string[]>();
  const base = { openByPoint: {}, id: c.id, productId: c.product ?? null, product, points, signature };
  if (!c.product) {
    find({ code: "not-chosen", severity: "warning", ids, message: `Connection ${c.id} has no product chosen: ${points.length} place${points.length === 1 ? "" : "s"}. Read the products that fit, and choose one.` });
    return { ...base, checks: [], status: "not_chosen", worst: null, choice: "none" };
  }
  if (!product) {
    find({ code: "product-lost", severity: "error", ids, message: `Connection ${c.id} uses ${c.product}, which is not in the library.` });
    return { ...base, checks: [], status: "incomplete", worst: null, choice: "none" };
  }
  // Anchors worked out for this connection stand for a stated anchorage while they pass. Their own findings say when they don't.
  const anchored = anchoragesFor(src, c.id, points).some((a) => a.status === "passes" && a.state === "current");
  const { restrictionsMet, ...own } = c;
  const asked = restrictionsMet?.product === c.product ? c : own;
  const checks: (ConnectorCheck & { point: string })[] = [];
  const grouped = new Map<string, { code: string; severity: ConnectorFinding["severity"]; message: string; at: PlacedPoint; labels: string[]; ratio: number }>();
  let bad = lost.length > 0 || !points.length;
  for (const p of points) {
    const r = connectorChecks(product, asked, p);
    checks.push(...r.checks.map((k) => ({ ...k, point: p.id })));
    if (r.checks.some((k) => k.status !== "ok")) bad = true;
    const ratio = Math.max(0, ...r.checks.map((k) => k.ratio ?? 0));
    for (const i of r.issues) {
      if (i.code === "anchorage-unverified" && anchored) continue;
      if (i.severity === "error" || i.code === "demand-missing" || i.code === "anchorage-unverified" || i.code === "restriction-open") {
        bad = true;
        // Directional readers already consume product ratios. Independent
        // failures at this point must survive an overload in another direction.
        if (i.overload !== "product") {
          const existing = open.get(p.id);
          if (existing) existing.push(i.message);
          else open.set(p.id, [i.message]);
        }
      }
      // One finding per connection and kind of problem, told at its worst place.
      const key = i.overload ? `${i.code}|${i.overload}` : `${i.code}|${i.message}`;
      const had = grouped.get(key);
      if (!had) grouped.set(key, { ...i, at: p, labels: [p.label], ratio });
      else { if (!had.labels.includes(p.label)) had.labels.push(p.label); if (ratio > had.ratio) Object.assign(had, { message: i.message, at: p, ratio }); }
    }
  }
  for (const g of grouped.values()) {
    find({ code: g.code, severity: g.severity, ids, at: g.at.at, z: g.at.z, message: `Connection ${c.id}, ${g.at.label}${g.labels.length > 1 ? ` and ${g.labels.length - 1} more` : ""}: ${product.model} ${g.message}.` });
  }
  const choice = !c.chosenFor ? "unrecorded" : c.chosenFor === signature ? "current" : "stale";
  if (choice === "stale") find({ code: "choice-stale", severity: "warning", ids, message: `Connection ${c.id}: ${product.model} was chosen for other loads, members or product values. Check it again and choose it, or another.` });
  const over = checks.some((k) => k.status === "over");
  return { ...base, openByPoint: Object.fromEntries(open), checks, status: over ? "over" : bad ? "incomplete" : "ok", worst: checks.reduce<number | null>((m, k) => (k.ratio === null ? m : Math.max(m ?? 0, k.ratio)), null), choice };
}

/** Adds the wood member's side and takes the worse. */
function withMember(elements: Elements, c: ProductSide, settings: ConnectorSettings, find: (f: ConnectorFinding) => void, setId: string): ConnectionRead {
  const memberSides = (settings.memberSides ?? []).filter((m) => m.connection === c.id).map((m) => memberSideOf(elements, c, m));
  const at = c.points[0] ? { at: c.points[0].at, z: c.points[0].z } : {};
  for (const m of memberSides) {
    const say = (code: string, severity: ConnectorFinding["severity"], message: string) => find({ code, severity, ids: [setId], ...at, message: `Connection ${c.id}, wood member under ${m.direction} load: ${message}` });
    for (const k of m.result?.checks ?? []) if (k.key !== "fasteners" && k.utilisation > 1 + 1e-9) say("member-over", "error", `${k.label.replace(/^Member: /, "")} is over, ${k.words}.`);
    if (m.open.length) say("member-incomplete", "warning", `not fully checked: ${m.open[0]}`);
    if (m.state === "stale") say("member-stale", "warning", "it was checked for other loads, capacity or member values. Check it again.");
  }
  // Every direction the connection is loaded in has to have its member checked.
  const loaded = new Set(c.points.flatMap((p) => p.demands.map((d) => d.direction)));
  const covered = [...loaded].every((d) => memberSides.some((m) => m.direction === d && m.status === "passes" && m.state !== "stale"));
  const over = c.status === "over" || memberSides.some((m) => m.status === "fails");
  return { ...c, memberSides, overall: c.status === "not_chosen" ? "not_chosen" : over ? "over" : c.status === "ok" && loaded.size > 0 && covered ? "ok" : "incomplete" };
}

function readSet(elements: Elements, el: BimElement, units: UnitSystem): ConnectorSetRead {
  const { settings, problems } = readConnectorSettings(el);
  const src = sourceOf(elements, settings, units);
  const findings: ConnectorFinding[] = [];
  const seen = new Set<string>();
  const find = (f: ConnectorFinding) => { const k = `${f.code}|${f.message}`; if (!seen.has(k)) { seen.add(k); findings.push(f); } };
  for (const p of problems) find({ code: "unreadable", severity: "error", ids: [el.id], message: `${el.id}: ${p}. Restate it.` });
  const { gravityTransfer, lateralSystem, roofUplift } = settings.scope;
  if (gravityTransfer && !src.transfer) find({ code: "scope-lost", severity: "error", ids: [el.id], message: `${gravityTransfer} is not a gravity load transfer in the model: connectors have no gravity demand to read.` });
  if (lateralSystem && !src.lateral) find({ code: "scope-lost", severity: "error", ids: [el.id], message: `${lateralSystem} is not a lateral system in the model: connectors have no hold-down demand to read.` });
  if (roofUplift && !src.uplift) find({ code: "scope-lost", severity: "error", ids: [el.id], message: `${roofUplift} is not a roof uplift set in the model: connectors have no uplift to read.` });
  if (src.uplift && !src.uplift.complete) find({ code: "uplift-incomplete", severity: "error", ids: [el.id, src.uplift.id], message: `Roof uplift ${src.uplift.id} has errors, so uplift may be missing at some of these connections. Fix it first.` });
  if (src.uplift && gravityTransfer && src.uplift.settings && src.uplift.settings.gravityTransfer !== gravityTransfer) find({ code: "uplift-other-path", severity: "error", ids: [el.id, src.uplift.id], message: `Roof uplift ${src.uplift.id} runs down ${src.uplift.settings.gravityTransfer}, and this set reads ${gravityTransfer}: their members are not the same.` });
  if (src.uplift && src.lateral && !src.together) {
    const both = [...new Set(src.lateral.segments.map((s) => s.wallId))].filter((w) => src.uplift?.joints.some((j) => j.in === w && j.worst.net > LB_N / 2));
    if (both.length) find({ code: "uplift-and-overturning", severity: "warning", ids: [el.id, ...both], message: `${both.slice(0, 3).join(", ")}: a shear wall that also carries roof uplift. Its hold-down force here is overturning alone. Pair the uplift with the lateral system (structural.roofUplift, lateral) so the two are added.` });
  }
  if (src.transfer && !src.asce7) find({ code: "no-loading-standard", severity: "error", ids: [el.id], message: "Gravity reactions are combined only under a confirmed ASCE 7-16 or ASCE 7-22 Code of Record, and the project has none. Connectors are not checked for them." });
  if ((src.transfer || (src.uplift && src.uplift.settings?.basis === "asd") || (src.lateral && src.lateral.settings.basis?.basis !== "strength")) && !settings.scope.duration) find({ code: "no-duration", severity: "error", ids: [el.id], message: "The load duration factors (NDS Table 2.3.2) are not stated, so no published ASD capacity can be matched to a load. State scope.duration with its source." });
  if (src.transfer && !src.transfer.complete) find({ code: "path-incomplete", severity: "warning", ids: [el.id, src.transfer.id], message: `Gravity transfer ${src.transfer.id} has errors: some reactions its connectors are checked for may be missing load.` });

  // A product nothing uses can't mislead a design, so only those on a connection are told of.
  for (const [name, p] of Object.entries(settings.library)) {
    const issue = settings.connections.some((c) => c.product === name) ? catalogIssue(elements, name, p) : null;
    if (issue) find({ ...issue, ids: [el.id, ...(p.from ? [p.from.catalog] : [])] });
  }
  const connections = settings.connections.map((c) => withMember(elements, readConnection(src, c, find, el.id), settings, find, el.id));
  for (const m of settings.memberSides ?? []) if (!connections.some((c) => c.id === m.connection)) find({ code: "member-side-lost", severity: "error", ids: [el.id], message: `A wood member is stated for connection ${m.connection}, which is not in the set.` });
  const anchorages = (settings.anchorages ?? []).map((a) => {
    const c = "connection" in a.at ? connections.find((x) => "connection" in a.at && x.id === a.at.connection) : undefined;
    const read = anchorageOf(elements, a, c?.points ?? [], src.lateral);
    const at = c?.points[0] ? { at: c.points[0].at, z: c.points[0].z } : {};
    const say = (code: string, severity: ConnectorFinding["severity"], message: string) => find({ code, severity, ids: [el.id], ...at, message: `Anchors ${a.id}: ${message}` });
    for (const k of read.result?.checks ?? []) if (k.utilisation > 1 + 1e-9) say("anchorage-over", "error", `${k.label} is over, ${k.words}.`);
    if (read.open.length) say("anchorage-incomplete", "warning", `not fully checked. ${read.open[0]}`);
    if (read.state === "stale") say("anchorage-stale", "warning", "they were checked for other loads, anchors or concrete. Check them again.");
    return read;
  });
  const unchecked = connections.filter((c) => c.product && !c.memberSides.length).map((c) => c.id);
  if (unchecked.length) find({ code: "member-side-unchecked", severity: "info", ids: [el.id], message: `The wood member is not checked at ${unchecked.length === 1 ? "connection" : "connections"} ${unchecked.slice(0, 6).join(", ")}${unchecked.length > 6 ? ` and ${unchecked.length - 6} more` : ""}: only the product is. Check it with structural.connectionMember.` });

  // What hangs or lifts and has nothing on it.
  const on = new Set(connections.flatMap((c) => c.points.map((p) => p.id)));
  const open: PlacedPoint[] = [];
  for (const n of src.transfer?.nodes ?? []) if (n.kind === "span") for (const e of [0, 1] as const) if (n.vias[e] === "hung") open.push(spanEnd(src, n, e));
  for (const chord of new Set(src.lateral?.chords.filter((c) => c.tension > LB_N / 2 || (src.together?.get(c.from)?.worst.net ?? 0) > LB_N / 2).map((c) => c.from) ?? [])) { const p = src.lateral ? chordPoint(src, src.lateral, chord) : null; if (p) open.push(p); }
  // A joint that both hangs and lifts is one joint.
  const lifts = (src.uplift?.joints ?? []).filter((j) => j.worst.net > LB_N / 2 && j.kind !== "post_top");
  for (const j of lifts) {
    const id = j.kind === "member_end" || j.kind === "post_base" ? j.id : `${src.uplift?.id}/${j.id}`;
    if (src.uplift && !open.some((p) => p.id === id)) open.push({ ...upliftPoint(src, src.uplift, j), id, kind: j.kind === "member_end" || j.kind === "truss" ? "member_end" : j.kind === "post_base" ? "post_base" : "wall_tie", hung: false });
  }
  const unconnected = open.filter((p) => !on.has(p.id));
  for (const [kind, what] of [["member_end", "member ends hang with no connector on them"], ["chord", "shear wall chords lift with no hold-down chosen"]] as const) {
    const some = unconnected.filter((p) => p.kind === kind && (kind === "chord" || p.hung));
    const first = some[0];
    if (first) find({ code: "unconnected", severity: "warning", ids: [el.id], at: first.at, z: first.z, message: `${some.length} ${some.length === 1 ? what.replace("ends hang", "end hangs").replace("chords lift", "chord lifts").replace("them", "it") : what}: ${some.slice(0, 2).map((p) => p.label).join(", ")}${some.length > 2 ? ` and ${some.length - 2} more` : ""}.` });
  }

  const loose = unconnected.filter((p) => !p.hung && p.kind !== "chord");
  const most = loose[0];
  if (most) find({ code: "uplift-unconnected", severity: "warning", ids: [el.id], at: most.at, z: most.z, message: `${loose.length} joint${loose.length === 1 ? "" : "s"} lift${loose.length === 1 ? "s" : ""} with no connector on ${loose.length === 1 ? "it" : "them"}: ${([["member_end", "roof member ends"], ["wall_tie", "stud lines"], ["post_base", "post bases"]] as const).flatMap(([k, w]) => { const n = loose.filter((p) => p.kind === k).length; return n ? [`${n} ${w}`] : []; }).join(", ")}, such as ${most.label}.` });

  const rank = (s: ConnectorFinding["severity"]) => (s === "error" ? 0 : s === "warning" ? 1 : 2);
  findings.sort((a, b) => rank(a.severity) - rank(b.severity));
  const std = structuralLoadingStandardOfRecord({ elements });
  const deps = new Set<string>([...(src.transfer ? [src.transfer.id, ...src.transfer.dependsOn] : []), ...(src.lateral ? [src.lateral.id, ...src.lateral.dependsOn] : []), ...(src.uplift ? [src.uplift.id, ...src.uplift.dependsOn] : []), ...elementsOfKind(elements, "determination").filter((d) => d.kind === "determination" && d.determination.key === std.determinationKey).map((d) => d.id),
    ...(settings.memberSides?.length ? [...ndsCodeOfRecordIds(elements), ...settings.memberSides.flatMap((m) => copiedValuesIn(m.member).flatMap((v) => (v.from ? [v.from.catalog] : [])))] : [])]);
  if (anchorages.length) for (const id of codeRecordIds(elements, "aci318")) deps.add(id);
  for (const p of Object.values(settings.library)) if (p.from) deps.add(p.from.catalog);
  return { id: el.id, settings, connections, anchorages, unconnected: unconnected.map((p) => p.id), findings, complete: !findings.some((f) => f.severity === "error") && connections.every((c) => c.status === "ok" && c.memberSides.every((m) => m.status === "passes" && m.state !== "stale")) && anchorages.every((a) => a.status === "passes" && a.state !== "stale"), dependsOn: [...deps].filter((id) => id !== el.id && elements[id]).sort() };
}

/** Every member end, post and lifting chord the set's gravity transfer and lateral system give: where a connector can go, and the load there. */
export function connectorPoints(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): PlacedPoint[] {
  const src = sourceOf(elements, readConnectorSettings(el).settings, units);
  const out: PlacedPoint[] = [];
  for (const n of src.transfer?.nodes ?? []) out.push(...(n.kind === "span" ? [spanEnd(src, n, 0), spanEnd(src, n, 1)] : [postEnd(src, n, "top"), postEnd(src, n, "base")]));
  const lateral = src.lateral;
  if (lateral) for (const chord of new Set(lateral.chords.map((c) => c.from))) { const p = chordPoint(src, lateral, chord); if (p) out.push(p); }
  for (const j of src.uplift?.joints ?? []) if (src.uplift && (j.kind === "truss" || j.kind === "wall_top" || j.kind === "wall_base")) out.push(upliftPoint(src, src.uplift, j));
  return out;
}

export interface ConnectorOption { readonly productId: string; readonly model: string; readonly fits: boolean; readonly worst: number | null; readonly why: readonly string[]; readonly signature: string }

/** One product tried on a connection as it stands, and why it doesn't pass. */
function tryOn(src: Source, c: ConnectorConnection, productId: string, setId: string): { readonly read: ProductSide; readonly why: readonly string[] } {
  const why: string[] = [];
  const { chosenFor: _chosenFor, ...rest } = c;
  const read = readConnection(src, { ...rest, product: productId }, (f) => { if (f.severity !== "info") why.push(f.message); }, setId);
  return { read, why };
}
const byFit = (a: { readonly fits: boolean; readonly worst: number | null }, b: { readonly fits: boolean; readonly worst: number | null }) => Number(b.fits) - Number(a.fits) || (b.worst ?? 0) - (a.worst ?? 0);

/** Every product of the library tried on a connection, those that pass first. It chooses none. */
export function connectorOptions(elements: Elements, el: BimElement, connectionId: string, units: UnitSystem = "imperial"): ConnectorOption[] | null {
  const read = connectorSetOf(elements, el, units);
  const c = read?.settings.connections.find((x) => x.id === connectionId);
  if (!read || !c) return null;
  const src = sourceOf(elements, read.settings, units);
  return Object.keys(read.settings.library).map((productId): ConnectorOption => {
    const { read: r, why } = tryOn(src, c, productId, el.id);
    return { productId, model: r.product?.model ?? productId, fits: r.status === "ok", worst: r.worst, why, signature: r.signature };
  }).sort((a, b) => byFit(a, b) || a.productId.localeCompare(b.productId));
}

export interface ConnectorComparisonRow {
  /** Its name in the set's library; null for a catalog's record that isn't in it. */
  readonly productId: string | null;
  /** The catalog it is in, or was copied from. */
  readonly catalog: string | null;
  readonly model: string;
  readonly product: ConnectorProduct;
  readonly fits: boolean;
  readonly worst: number | null;
  /** The check with the least room, or the first that can't be made. */
  readonly governing: (ConnectorCheck & { readonly point: string }) | null;
  readonly why: readonly string[];
}

/** The library's products and the catalogs' other records side by side on one connection. It adopts and chooses none. */
export function compareConnectors(elements: Elements, el: BimElement, connectionId: string, catalogs: readonly string[] = connectorCatalogs(elements).map((c) => c.id), units: UnitSystem = "imperial"): ConnectorComparisonRow[] | null {
  const read = connectorSetOf(elements, el, units);
  const c = read?.settings.connections.find((x) => x.id === connectionId);
  if (!read || !c) return null;
  const { library } = read.settings;
  const recordKey = (catalog: string, model: string) => JSON.stringify([catalog, model]);
  const copied = new Set(Object.values(library).flatMap((p) => (p.from ? [recordKey(p.from.catalog, p.from.model)] : [])));
  const tried: { readonly productId: string | null; readonly catalog: string | null; readonly product: ConnectorProduct }[] =
    Object.entries(library).map(([productId, product]) => ({ productId, catalog: product.from?.catalog ?? null, product }));
  for (const id of new Set(catalogs)) {
    const at = elements[id];
    const catalog = at && isConnectorCatalog(at) ? readConnectorCatalog(at).catalog : null;
    for (const name of Object.keys(catalog?.records ?? {})) {
      const product = catalog && !copied.has(recordKey(id, name)) ? adoptedProduct(id, catalog, name) : null;
      if (product) tried.push({ productId: null, catalog: id, product });
    }
  }
  const src = sourceOf(elements, read.settings, units);
  // A record that isn't in the library is tried alone, under a name of its own, and without the word given for the
  // chosen product: no name in the library can take its place or lend it a confirmation.
  const { restrictionsMet: _restrictionsMet, ...unconfirmed } = c;
  const TRIAL = "catalog record";
  const rank = (k: ConnectorCheck) => (k.status === "over" ? 0 : k.status === "ok" ? 2 : 1);
  return tried.map((t): ConnectorComparisonRow => {
    const { read: r, why } = t.productId === null
      ? tryOn({ ...src, settings: { ...src.settings, library: { [TRIAL]: t.product } } }, unconfirmed, TRIAL, el.id)
      : tryOn(src, c, t.productId, el.id);
    const governing = [...r.checks].sort((a, b) => rank(a) - rank(b) || (b.ratio ?? 0) - (a.ratio ?? 0))[0] ?? null;
    return { ...t, model: t.product.model, fits: r.status === "ok", worst: r.worst, governing, why };
  }).sort((a, b) => byFit(a, b) || a.model.localeCompare(b.model) || (a.catalog ?? "").localeCompare(b.catalog ?? ""));
}
