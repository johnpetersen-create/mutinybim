// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, elementsOfKind, levelOf, organizationOf, pathPieces, phaseCoversOverlap, PARAM_TEXT_DEFAULT_MAX, planOutlineContains, sha384Digest, wallBodyProfile, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { drawnFootingThicknessMm, footingPlanOutline, footingTopMm, pedestalOutline } from "../bodies";
import { frameSupportsOf } from "../frame";
import { masonryWallIndex } from "../masonry/masonry-wall-settings";
import { isStructuralWall, isWallFooting, WALL_FC_KEY, WALL_REINF_NOTES_KEY, WALL_SUPPORT_KEY } from "../stem-walls";
import { gravityTransferOf } from "../gravity-transfer";
import type { FoundationCheckItem } from "./check-tally";
import type { FoundationDesignRead } from "./foundation-checks";
import type { JunctionCheck } from "./junction-bars";
import { FOUNDATION_FOR_KEY, FOUNDATION_WITH_KEY, foundationPart, linkedIds } from "./footing-links";
import { FOUNDATION_ALSO_KEY, FOUNDATION_CHECK_KEY, FOUNDATION_GOVERNS_KEY, FOUNDATION_BAR_INPUTS_KEY, FOUNDATION_EARTH_INPUTS_KEY, FOUNDATION_FILL_INPUTS_KEY, FOUNDATION_INPUT_KEYS, FOUNDATION_JUNCTION_INPUTS_KEY, FOUNDATION_JUNCTION_KEY, FOUNDATION_LOAD_INPUTS_KEY, FOUNDATION_PARTS_KEY, FOUNDATION_SOIL_INPUTS_KEY, FOUNDATION_SOIL_KEY, FOUNDATION_STEM_BARS_KEY } from "./foundation-parameters";
import { arcPoint, sharedArea } from "./strip-shapes";
import type { FoundationColumn, FoundationFinding, FoundationPlan, FoundationWall } from "./foundation-plan";

/** What a foundation layout reads from the model: the walls and columns it was told to carry, and any footing already there. */

const storedCheckSchema: z.ZodType<StoredFoundationCheck> = z.looseObject({ status: z.string(), basis: z.string(), v: z.number().optional(), inputs: z.string().optional(), junction: z.string().optional(), step: z.boolean().optional(), transfer: z.looseObject({ id: z.string(), signature: z.string() }).optional() });

type Elements = Readonly<Record<string, BimElement>>;

export const foundationForOf = (el: BimElement | undefined): string | null => {
  const v = el && "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined)?.[FOUNDATION_FOR_KEY] : undefined;
  return typeof v === "string" && v !== "" ? v : null;
};

const nameOf = (el: BimElement): string => {
  const v = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const mark = v?.mark ?? v?.["struct.wall_mark"];
  const label = "label" in el ? el.label : undefined;
  return typeof mark === "string" && mark ? mark : typeof label === "string" && label ? label : el.id;
};

/** A named wall as the layout needs it, or why it can't be used. */
export function foundationWallOf(elements: Elements, id: string): FoundationWall | string {
  const w = elements[id];
  if (w?.kind !== "wall") return `${id} is not a wall`;
  const place = w.placement;
  const pieces = place?.kind === "path" && !place.profile ? pathPieces(place) : [];
  const arc = pieces.length === 1 && pieces[0]?.kind === "arc" ? pieces[0] : null;
  if (place && place.kind !== "line" && !arc) return `${nameOf(w)} is neither straight nor one arc. Split it where it turns`;
  if (place?.kind === "path" && place.lateral !== "center") return `${nameOf(w)} is curved about its face. Draw it on its center line`;
  const profile = wallBodyProfile(w);
  const base = profile?.[0]?.baseMm ?? 0;
  if (profile?.some((p) => Math.abs(p.baseMm - base) > 0.5)) return `${nameOf(w)} has a base that isn't level. Split it where the base changes`;
  const level = levelOf(elements, w);
  if (!level) return `${nameOf(w)} is not on a level`;
  return { id, label: nameOf(w), start: arc?.from ?? w.start, end: arc?.to ?? w.end, ...(arc ? { arc: { center: arc.center, radiusMm: arc.radiusMm, a0: arc.startAngle, sweep: arc.sweep } } : {}), thicknessMm: w.thickness, baseMm: level.elevationMm + base };
}

export function foundationColumnOf(model: Pick<ModelState, "elements">, id: string): FoundationColumn | string {
  const el = model.elements[id];
  if (el?.kind !== "column") return `${id} is not a column`;
  const c = frameSupportsOf(model).columnById.get(id);
  if (!c) return `${nameOf(el)} is not placed on a level`;
  return { id, label: nameOf(el), at: c.position, rotationDeg: (el.placement?.kind === "point" ? el.placement.rotationDeg : undefined) ?? 0, baseMm: c.baseZMm };
}

/** What stands on the strip where there is no stem wall: the strip calculation covers concrete and masonry only. */
export const wallKindOf = (elements: Elements) => (id: string): "concrete" | "masonry" | null => (isStructuralWall(elements[id]) ? "concrete" : masonryWallIndex(elements).get(id)?.length ? "masonry" : null);

/** Footings already drawn where the plan would put one. */
export function occupiedFindings(elements: Elements, plan: FoundationPlan, nameHost: (id: string) => string, replacing: ReadonlySet<string> = new Set()): FoundationFinding[] {
  const out: FoundationFinding[] = [];
  const planned = [...plan.strips, ...plan.legs, ...plan.pads];
  for (const el of elementsOfKind(elements, "component")) {
    if (!isWallFooting(el) || replacing.has(el.id)) continue;
    const outline = footingPlanOutline(el);
    const top = footingTopMm(elements, el);
    if (!outline || top === null) continue;
    const bottom = top - (drawnFootingThicknessMm(elements, el) ?? 0);
    for (const p of planned) {
      if (p.topMm < bottom - 1 || p.topMm - p.thicknessMm > top + 1 || sharedArea(outline, p.outline) < 100) continue;
      out.push({ severity: "error", code: "occupied", ids: [p.hostId, el.id], message: `${nameOf(el)} is already a footing where ${nameHost(p.hostId)} would get one. Leave that wall or column out, or delete the footing first.` });
    }
  }
  return out;
}

const idsOf = linkedIds;
const valueOf = (el: BimElement | undefined, key: string): unknown => (el && "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined)?.[key] : undefined);
/** Everything a laid footing or pedestal's place is judged from. */
export const foundationDependsOn = (el: BimElement, elements: Elements = {}): readonly string[] => {
  // A stem wall's check stands on its footing's, and so on the wall above.
  if (el.kind === "wall") {
    const on = valueOf(el, WALL_SUPPORT_KEY), footing = typeof on === "string" ? elements[on] : undefined;
    return typeof on === "string" ? [on, ...(footing?.kind === "component" ? foundationDependsOn(footing) : [])] : [];
  }
  const id = foundationForOf(el);
  return id ? [id, ...idsOf(el, FOUNDATION_ALSO_KEY), ...idsOf(el, FOUNDATION_WITH_KEY), ...idsOf(el, FOUNDATION_PARTS_KEY)] : [];
};

const outlineOf = (elements: Elements, el: BimElement | undefined): readonly Vec2[] | null => (el?.kind !== "component" ? null : el.classId === "struct.pedestal" ? pedestalOutline(elements, el) : footingPlanOutline(el));
const partOf = foundationPart;

/** Whether a laid-out footing or pedestal is still under its wall or column. Null when it is, or was never laid out. */
export function foundationMoved(model: Pick<ModelState, "elements">, el: BimElement): { readonly hostId: string; readonly why: string } | null {
  const first = foundationForOf(el);
  if (!first || el.kind !== "component") return null;
  const elements = model.elements, outline = outlineOf(elements, el);
  for (const hostId of [first, ...idsOf(el, FOUNDATION_ALSO_KEY)]) {
    const host = elements[hostId];
    if (!host) return { hostId, why: "the wall or column it was laid out under is gone" };
    if (!phaseCoversOverlap(organizationOf({ elements, connections: [] }), el, host)) return { hostId, why: "it and what it was laid out under are never there at the same time" };
    if (!outline) continue;
    const read = host.kind === "wall" ? foundationWallOf(elements, hostId) : foundationColumnOf(model, hostId);
    if (typeof read === "string") return { hostId, why: read };
    if (!("start" in read)) { if (!planOutlineContains(outline, read.at, 2)) return { hostId, why: `${read.label} no longer stands over it` }; continue; }
    const at = (u: number): Vec2 => (read.arc ? arcPoint(read.arc, u) : { x: read.start.x + (read.end.x - read.start.x) * u, y: read.start.y + (read.end.y - read.start.y) * u });
    if (partOf(el)) {
      // A step's concrete is only under one end of the wall: some of the wall has to cross it.
      if (!Array.from({ length: 201 }, (_, i) => at(i / 200)).some((p) => planOutlineContains(outline, p, 30))) return { hostId, why: `${read.label} no longer runs over this step` };
      continue;
    }
    const others = idsOf(el, FOUNDATION_WITH_KEY).flatMap((id) => { const o = outlineOf(elements, elements[id]); return o ? [o] : []; });
    const held = (p: Vec2) => [outline, ...others].some((o) => planOutlineContains(o, p, 2));
    if (!planOutlineContains(outline, at(0.5), 2) || !Array.from({ length: read.arc ? 17 : 5 }, (_, i, n = read.arc ? 16 : 4) => at(i / n)).every(held)) return { hostId, why: `${read.label} now runs past it or off it` };
  }
  return null;
}

/* ---------- a check kept with the footing it was made for ---------- */
export interface StoredFoundationCheck { readonly status: string; readonly basis: string; /** Left out on checks kept before stem walls, arcs and inputs were part of it. */ readonly v?: number; /** A digest of the inputs kept beside it. */ readonly inputs?: string; /** Its worst junction's status, and whether that one is a step. */ readonly junction?: string; readonly step?: boolean; readonly transfer?: { readonly id: string; readonly signature: string } }
const transferSignature = (elements: Elements, id: string): string | null => { const el = elements[id], read = el ? gravityTransferOf(elements, el) : null; return read ? `${read.signatures.geometry}.${read.signatures.loads}.${read.signatures.supports}` : null; };
const half = (n: number | null) => (n === null ? null : Math.round(n * 2) / 2 + 0);
/** A stem wall or pedestal as it stands, or null once it's gone. */
function partBasis(elements: Elements, id: string): unknown {
  const el = elements[id];
  if (el?.kind === "wall") { const read = foundationWallOf(elements, id); return typeof read === "string" ? read : [half(read.start.x), half(read.start.y), half(read.end.x), half(read.end.y), half(read.thicknessMm), half(read.baseMm), half(el.height), String(valueOf(el, WALL_FC_KEY) ?? ""), String(valueOf(el, WALL_REINF_NOTES_KEY) ?? "")]; }
  if (el?.kind === "component") return [(outlineOf(elements, el) ?? []).map((p) => [half(p.x), half(p.y)]), String(valueOf(el, "struct.pedestal_height_mm") ?? "")];
  return null;
}
/**
 * A digest of a footing as it stands and of what stands on it: its outline, depth and top, each wall or column's place, and
 * from the second version a wall's curve, the footings it meets, and its stem walls and pedestals. A stem wall's is its own
 * and its footing's. Checks kept by the first version are still read by it.
 */
export function foundationBasis(model: Pick<ModelState, "elements">, el: BimElement, version = 2, parts: readonly string[] = []): string {
  const { elements } = model, r = half;
  if (el.kind === "wall") { const on = valueOf(el, WALL_SUPPORT_KEY), footing = typeof on === "string" ? elements[on] : undefined; return sha384Digest(canonicalBytes({ v: 2, stem: partBasis(elements, el.id), footing: footing ? foundationBasis(model, footing) : null } as never)); }
  const hosts = [foundationForOf(el), ...idsOf(el, FOUNDATION_ALSO_KEY)].map((id) => {
    const host = id ? elements[id] : undefined;
    const read = !id || !host ? null : host.kind === "wall" ? foundationWallOf(elements, id) : foundationColumnOf(model, id);
    return !read || typeof read === "string" ? null : "start" in read ? [r(read.start.x), r(read.start.y), r(read.end.x), r(read.end.y), r(read.thicknessMm), r(read.baseMm), ...(version > 1 && read.arc ? [r(read.arc.center.x), r(read.arc.center.y), Math.sign(read.arc.sweep)] : [])] : [r(read.at.x), r(read.at.y), r(read.baseMm)];
  });
  return sha384Digest(canonicalBytes({ v: version, outline: (outlineOf(elements, el) ?? []).map((p) => [r(p.x), r(p.y)]), thickness: r(el.kind === "component" ? drawnFootingThicknessMm(elements, el) : null), top: r(el.kind === "component" ? footingTopMm(elements, el) : null), hosts, ...(version > 1 ? { meets: idsOf(el, FOUNDATION_WITH_KEY).map((id) => { const o = elements[id]; return o ? [(outlineOf(elements, o) ?? []).map((p) => [r(p.x), r(p.y)]), r(footingTopMm(elements, o))] : null; }), parts: parts.map((id) => partBasis(elements, id)) } : {}) } as never));
}
const digestOf = (v: unknown): string => sha384Digest(canonicalBytes(z.json().parse(v))).slice(-32);
/** A digest of a stated object as its kept text reads, where a value left out isn't there at all. */
const digestOfText = (text: string): string => { const read: unknown = JSON.parse(text); return digestOf(read); };
/** What a design states about one footing or stem wall, to keep with its check, by parameter: the soil, its bars, its own loads and its own fill. An element's value holds 400 characters; a longer one keeps its digest, which still shows when it changes. */
export type FoundationInputs = Readonly<Record<(typeof FOUNDATION_INPUT_KEYS)[number], string | null>>;
export function foundationInputs(design: FoundationDesignRead, hosts: readonly string[], kind: "strip" | "pad" | "combined" | "stem"): FoundationInputs {
  const { allowableBearingPsf, soilSource, soilDepthFt, bearingStrength, stability, subgrade, settlement, fcPsi, fyPsi, plain, dowels, junctions, loadSource, loading, loads, retained, stems } = design;
  const strip = kind === "strip" || kind === "stem", fill = strip ? hosts.flatMap((id) => { const s = stems?.[id]; return s ? [s] : []; })[0] : undefined;
  const keep = (v: object): string | null => { const text = JSON.stringify(v); return text === "{}" ? null : text.length <= PARAM_TEXT_DEFAULT_MAX ? text : JSON.stringify({ tooLongToKeep: digestOfText(text) }); };
  return {
    [FOUNDATION_SOIL_INPUTS_KEY]: keep(kind === "stem" ? {} : { allowableBearingPsf, soilSource, soilDepthFt, bearingStrength, stability, subgrade, settlement }),
    [FOUNDATION_BAR_INPUTS_KEY]: keep({ fcPsi, fyPsi, plain, ...(kind === "strip" ? { strip: design.strip } : kind === "combined" ? { combined: design.combined } : kind === "pad" ? { pad: design.pad } : {}), ...(strip ? {} : { dowels }) }),
    [FOUNDATION_JUNCTION_INPUTS_KEY]: keep(strip ? { ...junctions } : {}),
    // Elastic settlement adds every other footing's load.
    [FOUNDATION_LOAD_INPUTS_KEY]: keep({ loadSource, loading, loads: hosts.map((id) => loads[id] ?? null), ...(kind !== "stem" && settlement?.method === "elastic" ? { all: digestOfText(JSON.stringify(loads)) } : {}) }),
    [FOUNDATION_EARTH_INPUTS_KEY]: keep(fill ? { ...retained } : {}),
    [FOUNDATION_FILL_INPUTS_KEY]: keep(fill ? { side: fill.side, backfill: fill.backfill, support: fill.support, base: fill.base } : {}),
    [FOUNDATION_STEM_BARS_KEY]: keep(fill?.bars ? { ...fill.bars } : {}),
  };
}
/** A digest of kept inputs, however they are spaced or ordered. */
const inputsDigest = (read: (key: (typeof FOUNDATION_INPUT_KEYS)[number]) => unknown): string => { try { return digestOf(FOUNDATION_INPUT_KEYS.map((k) => { const v = read(k); if (typeof v !== "string" || !v) return null; const kept: unknown = JSON.parse(v); return kept; })); } catch { return "unreadable"; } };
/** As many of a list's ids as one value holds. */
const idsThatFit = (ids: readonly string[]): readonly string[] => { let n = 0; while (n < ids.length && JSON.stringify({ ids: ids.slice(0, n + 1) }).length <= PARAM_TEXT_DEFAULT_MAX) n++; return ids.slice(0, n); };
/** What to keep on a laid footing or stem wall: the result, and what it was found from. */
export function foundationCheckValues(model: Pick<ModelState, "elements">, el: BimElement, check: { readonly status: string; readonly items: readonly FoundationCheckItem[]; readonly bearingPsf?: number | null }, transferId: string | null, more: { readonly inputs?: FoundationInputs; readonly parts?: readonly string[]; readonly junction?: JunctionCheck | null } = {}): Readonly<Record<string, string | number | null>> {
  // The fixed minimums (thickness, least steel, spacing) are met or not; what governs is the load's own check.
  const worst = check.items.filter((i) => !/thickness|min_depth|steel|spacing|dowels|rigid|cover|into_footing|develop|lap/.test(i.key) || i.status === "over").reduce<FoundationCheckItem | null>((n, i) => (i.ratio !== null && i.ratio > (n?.ratio ?? -1) ? i : n), null);
  const signature = transferId ? transferSignature(model.elements, transferId) : null;
  const { inputs, junction } = more, stem = el.kind === "wall", parts = idsThatFit(more.parts ?? []);
  return {
    [FOUNDATION_CHECK_KEY]: JSON.stringify({ v: 2, status: check.status, basis: foundationBasis(model, el, 2, parts), ...(inputs ? { inputs: inputsDigest((k) => inputs[k]) } : {}), ...(junction && junction.status !== "none" ? { junction: junction.status, ...(/step/.test(junction.items.map((i) => i.key).join()) || junction.kind === "step" ? { step: true } : {}) } : {}), ...(transferId && signature ? { transfer: { id: transferId, signature } } : {}) }),
    ...inputs,
    ...(stem ? {} : { [FOUNDATION_PARTS_KEY]: parts.length ? JSON.stringify({ ids: parts }) : null, [FOUNDATION_SOIL_KEY]: check.bearingPsf ?? null }),
    ...(junction === undefined ? {} : { [FOUNDATION_JUNCTION_KEY]: junction && junction.status !== "none" ? junctionWords(junction) : null }),
    [FOUNDATION_GOVERNS_KEY]: worst ? `${worst.label}, ${worst.combination ?? ""}: ${Math.min(99, worst.ratio ?? 0).toFixed(2)}`.slice(0, 300) : null,
  };
}
export function storedFoundationCheck(el: BimElement): StoredFoundationCheck | "unreadable" | null {
  const v = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined)?.[FOUNDATION_CHECK_KEY] : undefined;
  if (v === undefined || v === null || v === "") return null;
  try { const read = storedCheckSchema.safeParse(JSON.parse(String(v))); return read.success ? read.data : "unreadable"; } catch { return "unreadable"; }
}
const KIND: Readonly<Record<JunctionCheck["kind"], string>> = { corner: "Corner", tee: "Tee", step: "Step", cross: "Crossing", in_line: "Run", pad: "At its pad", over: "Over" };
const junctionWords = (j: JunctionCheck): string => { const worst = j.items.reduce<FoundationCheckItem | null>((n, i) => (i.ratio !== null && i.ratio > (n?.ratio ?? -1) ? i : n), null); return `${j.kind === "in_line" && j.items.some((i) => i.key === "j:step") ? "Step" : KIND[j.kind]}: ${j.status === "not_checked" ? "bars not stated" : `${worst ? `${worst.label}, ${(worst.ratio ?? 0) >= 9.99 ? "not met" : (worst.ratio ?? 0).toFixed(2)}` : "met"}`}`.slice(0, 200); };
/** Why a kept check no longer speaks for the footing, or null while it does. `now`: the inputs a design states for it today. */
export function foundationCheckStale(model: Pick<ModelState, "elements">, el: BimElement, now?: FoundationInputs): string | null {
  const kept = storedFoundationCheck(el);
  if (!kept) return null;
  if (kept === "unreadable") return "its kept check can't be read";
  if (kept.basis !== foundationBasis(model, el, kept.v ?? 1, idsOf(el, FOUNDATION_PARTS_KEY))) return el.kind === "wall" ? "the wall, or the footing under it, has changed since" : "the footing, or what stands on it, has changed since";
  if (kept.inputs && (kept.inputs !== inputsDigest((k) => valueOf(el, k)) || (now && kept.inputs !== inputsDigest((k) => now[k])))) return "the soil, loads, bars or fill stated for it have changed since";
  if (kept.transfer && transferSignature(model.elements, kept.transfer.id) !== kept.transfer.signature) return model.elements[kept.transfer.id] ? "the gravity loads have changed since" : "the gravity transfer its loads came from is gone";
  return null;
}
