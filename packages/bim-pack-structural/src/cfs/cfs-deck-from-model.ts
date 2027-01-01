// SPDX-License-Identifier: Apache-2.0
import { derivedId, lengthText, levelOf, planHostHoles, slabTop, surfaceFaceRow, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { stockThickness } from "../calc-words";
import type { CodeRecordRead } from "../code-record";
import { otherHostMaterial } from "../host-material";
import { inputDigest } from "../json-parts";
import { Asked, KeptFraming, sameAnswer } from "./cfs-kept";
import { floorFrameAt, floorFramingOpenings, floorGirderSupportsOf, floorHoleBox, floorNotFramed, floorSupportsOf, fromFloorFrame, girderBearsOn, toFloorFrame, type FloorFrame } from "../wood-floor/floor-framing-from-model";
import { frameFloor, insidePolygon, type FloorGirderInput, type FloorMember, type FloorOpeningInput, type FloorStock, type FloorSupportInput } from "../wood-floor/floor-framing-members";
import { isComplete, type FramingFinding } from "../wood-framing/wall-framing-members";
import { readRoofHost, ROOF_BEARING_TOLERANCE_MM, roofSupportOf, type RoofHost, type RoofLoadedArea } from "../wood-roof/roof-framing-from-model";
import { frameRoof, planeZ, type RoofMember, type RoofOpeningInput, type RoofSupportInput } from "../wood-roof/roof-framing-members";
import { canRoll, selectedProduct, twiceSelected, type CfsRolling } from "./cfs-catalog";
import { productConflicts } from "./cfs-product-check";
import { designCfsDeck, type CfsDeckDesignRead } from "./cfs-deck-design";
import { layTrusses } from "./cfs-deck-trusses";
import type { RoofTrussFit } from "../truss-fit";
import { cfsPieces, cfsPostPieces, cfsPlatePieces, deckStrip, unit, webSide, type CfsDeckMember, type CfsDeckRole, type CfsDeckSupport, type CfsPiece, type CfsSkew, type CfsWebHoles } from "./cfs-deck-members";
import { cfsDeckIndex, cfsDeckKind, drawnDeckSection, readCfsDeckSettings, trialCfsDeckSettings, type CfsDeckKind, type CfsDeckSettings, type CfsFloorLayout, type CfsFloorSettingsInput, type CfsRoofSettingsInput } from "./cfs-deck-settings";
import { savedDeckStatus } from "./cfs-deck-parts";
import { studTrackMisfit, type CfsShape } from "./cfs-section";
import { holeLimit } from "./cfs-strength";
import { cautionFinding } from "./cfs-check";
import { cfsCodes, editionMarks, framingEdition, type CfsEditions } from "./cfs-edition";

/**
 * A steel floor or roof framing set read against its model. The outline,
 * openings, planes and supports are the host's own, laid out by the same
 * geometry the wood sets use with its steel rules on; the members are thin
 * steel, and their checks are the steel ones. Every view goes through here.
 */

type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;

export interface CfsDeckRead extends CfsDeckDesignRead {
  readonly id: string;
  readonly kind: CfsDeckKind;
  readonly hostId: string | null;
  readonly settings: CfsDeckSettings;
  readonly members: readonly CfsDeckMember[];
  /** Supplier trusses in place of members, each with what it bears on. */
  readonly trusses: readonly RoofTrussFit[];
  readonly findings: readonly FramingFinding[];
  /** The floor or roof could be framed: nothing about its geometry was left out. Says nothing of strength. */
  readonly complete: boolean;
  readonly duplicateOf: string | null;
  readonly code: CodeRecordRead;
  /** The recorded editions it was worked out under. A floor or roof has no seismic panels, so S400 is never one. */
  readonly editions: CfsEditions;
  readonly openings: readonly { readonly id: string; readonly headerPlies: number; readonly trimmerPlies: number }[];
  /** What an acceptance would leave unsettled, in words. */
  readonly unresolved: readonly string[];
  readonly choice: "none" | "current" | "stale";
  readonly despite: string | null;
  /** What the sizes were checked for: geometry, loads, products and code record. */
  readonly digest: string;
  /** What the members are laid from. */
  readonly signature: string;
  readonly saved: boolean;
  readonly stale: boolean;
  readonly rolling: readonly { readonly designation: string; readonly rolling: CfsRolling }[];
  readonly dependsOn: readonly string[];
}

export const NOT_SHARED = "this copy shares the drawing only. Its loads, products and checks, if any, stay with the owner";
const kept = new KeptFraming<CfsDeckRead, Laid>();

export function cfsDeckOf(elements: Elements, el: BimElement, units?: UnitSystem): CfsDeckRead | null {
  const kind = cfsDeckKind(el);
  if (!kind) return null;
  return kept.read(elements, el, units, (ask, laid) => compute(ask, el, kind, units, laid));
}
/**
 * The design is most of the work, and it comes from the set's own settings and what is laid from its floor or roof
 * and nothing else. So an edit that lays the framing again designs it again only when the set was edited, or what was
 * laid or the code of record came out otherwise.
 */
const designs = new WeakMap<BimElement, { readonly from: unknown; readonly design: CfsDeckDesignRead }>();
function designOf(el: BimElement, laid: Laid, settings: CfsDeckSettings, codeReason: string | null, editions: CfsEditions): CfsDeckDesignRead {
  const from = [laid.members, laid.area, codeReason, editions];
  const before = designs.get(el);
  if (before && sameAnswer(before.from, from)) return before.design;
  const design = designCfsDeck(settings, laid.members, laid.area, codeReason, framingEdition(editions));
  designs.set(el, { from, design });
  return design;
}
export const cfsDeckMemberId = (setId: string, key: string): string => derivedId(`${setId}~${key}`);
const levelMm = (elements: Elements, el: BimElement | undefined): number | undefined => (el ? levelOf(elements, el)?.elevationMm : undefined);
const isRoof = (el: BimElement | undefined): boolean => !!el && surfaceFaceRow(el.kind)?.role === "roof";
const error = (code: string, message: string, extra: Partial<FramingFinding> = {}): FramingFinding => ({ code, severity: "error", message, incomplete: true, ...extra });

interface Laid {
  readonly members: readonly CfsDeckMember[];
  readonly findings: readonly FramingFinding[];
  readonly openings: CfsDeckRead["openings"];
  readonly signature: string;
  readonly reads: readonly string[];
  readonly area: DeckArea | null;
  /** What the layout leaves to be framed by hand, for the list of what is open. */
  readonly byHand?: readonly string[];
  /** Each plane of a roof: which roof it belongs to, and the parts of it that carry load. */
  readonly planes?: readonly RoofLoadedArea[];
}

/** The plan the loads come from: its regions with their openings, for the width each member carries. */
export interface DeckArea {
  readonly regions: readonly { readonly id: string; readonly outline: readonly Vec2[]; readonly openings: readonly (readonly Vec2[])[]; /** Parts of a roof plane another roof is built over. */ readonly covered?: readonly (readonly Vec2[])[] }[];
  /** Beams it bears on, which move with it. */
  readonly beams?: readonly string[];
}

/** Keep a designer's stated brace spacing exact on the schedule and in the warning. */
export function braceSpacing(inches: number, units?: UnitSystem): string {
  return units === "metric" ? stockThickness(inches * IN, units) : `${inches} in`;
}

/** Draw the same layout without solving loads, connections and rolling checks
 * for an IFC export or a plan. Never use this partial read for engineering. */
export function cfsDeckDrawing(elements: Elements, el: BimElement): readonly CfsDeckMember[] {
  const kind = cfsDeckKind(el);
  // Saved as parts, the parts are the drawing. A set that frames nothing, and one of trusses, has no layout.
  if (!kind || readCfsDeckSettings(el).settings.saved) return [];
  return kept.layout(elements, el, (ask) => compute(ask, el, kind, undefined, undefined, "layout"))?.members ?? [];
}

/** The laid members and the plan they carry, without a design: what a load path is read from. Null where the set frames nothing, or is trusses: `cfsDeckOf` says why. */
export function cfsDeckLayout(elements: Elements, el: BimElement): { readonly members: readonly CfsDeckMember[]; readonly complete: boolean; readonly why: string | null; readonly reads: readonly string[]; readonly planes: readonly RoofLoadedArea[] } | null {
  const kind = cfsDeckKind(el);
  const laid = kind ? kept.layout(elements, el, (ask) => compute(ask, el, kind, undefined, undefined, "layout")) : undefined;
  if (!laid) return null;
  const complete = isComplete(laid.findings) && laid.members.length > 0;
  return { members: laid.members, complete, why: complete ? null : (laid.findings.find((f) => f.severity === "error" || f.incomplete)?.message ?? "it has no members"), reads: laid.reads, planes: laid.planes ?? [] };
}

/** The same set with other settings, worked out and not stored: to compare options. With "layout" it is laid out and not checked: never read that for strength. */
export function cfsDeckTrial(elements: Elements, el: BimElement, settings: CfsFloorSettingsInput | CfsRoofSettingsInput, units?: UnitSystem, scope?: "layout"): CfsDeckRead | { readonly refused: string } {
  const kind = cfsDeckKind(el);
  if (kind !== settings.kind) return { refused: `${el.id} is not a steel ${settings.kind} framing set.` };
  const trial = trialCfsDeckSettings(settings);
  if ("refused" in trial) return trial;
  return compute(new Asked(elements), el, kind, units, undefined, scope, trial).read ?? { refused: `${el.id} could not be read.` };
}

interface Worked { readonly read?: CfsDeckRead; readonly laid?: Laid }
/** Reads the model only by asking, so that all of what it depends on is kept with it. */
function compute(ask: Asked, el: BimElement, kind: CfsDeckKind, units: UnitSystem | undefined, had?: Laid, scope?: "layout", trial?: CfsDeckSettings): Worked {
  const { settings, problems } = trial ? { settings: trial, problems: [] } : readCfsDeckSettings(el);
  const { code, editions, records, unavailable } = ask.of((m) => cfsCodes(m, false));
  const findings: FramingFinding[] = problems.map((p, i) => error("bad-setting", `A stored steel framing setting can't be read: ${p}.`, { subject: String(i) }));
  const { hostId } = settings;
  const base = {
    id: el.id, kind, hostId, settings, code, editions, members: [], trusses: [], openings: [], rows: [], items: [], coverage: [], orphans: [], supportLoads: [], braceForces: [], engineering: "none" as const, unresolved: [`the ${kind} is not framed`],
    choice: "none" as const, despite: null, digest: "", rolling: [], duplicateOf: null, saved: settings.saved !== null,
  };
  const fail = (all: readonly FramingFinding[], more: readonly string[] = [], extra: Partial<CfsDeckRead> = {}): Worked => {
    const signature = inputDigest(all.map((f) => f.message));
    return { read: { ...base, findings: all, complete: false, signature, stale: settings.saved !== null && settings.saved.signature !== signature, dependsOn: [...new Set([...(hostId ? [hostId] : []), ...more, ...records])].filter((id) => id !== el.id), ...extra } };
  };
  if (!hostId) return fail([...findings, error("no-host", `This steel framing names no ${kind}.`)]);
  const host = ask.of((m) => m[hostId]);
  if (!host || (kind === "floor" ? host.kind !== "slab" : !isRoof(host))) return fail([...findings, error("host-missing", `${hostId} is not a ${kind} in the model. Delete this steel framing or point it at a ${kind}.`)]);
  const twins = ask.of((m) => cfsDeckIndex(m).get(hostId)) ?? [];
  const first = twins[0];
  if (first && first !== el.id) return fail([...findings, error("duplicate-set", `The ${kind} ${hostId} is already framed by ${first}. This set frames nothing: delete it.`)], [first], { duplicateOf: first });
  const onTrusses = (set: NonNullable<CfsDeckSettings["trusses"]>): Worked => {
    if (settings.floor ?? settings.roof) return fail([...findings, error("bad-setting", "This set states both a layout and trusses. State one.")], [...set.supports, ...set.parts]);
    if (settings.saved) return fail([...findings, error("saved-stale", `Members of an earlier layout are still saved as parts. Delete them with structural.unsaveSteel${kind === "floor" ? "Floor" : "Roof"}.`)], [...set.supports, ...set.parts]);
    if (findings.length) return fail(findings, [...set.supports, ...set.parts]);
    const deck = ask.read((m) => layTrusses(m, host, set, units));
    const all: FramingFinding[] = [...deck.findings, ...(twins.length > 1 ? [{ code: "framed-twice", severity: "warning" as const, message: `The ${kind} ${hostId} also has steel framing sets ${twins.slice(1).join(", ")}, which frame nothing. Delete them.` }] : [])];
    const complete = isComplete(all) && deck.fits.length > 0;
    for (const row of deck.design.rows) {
      if (row.status === "over") all.push({ code: "design-over", severity: "error", subject: row.target, message: `${row.target}: ${row.why}.` });
      else if (row.status === "not_checked") all.push({ code: "design-open", severity: "warning", subject: row.target, message: `${row.target} is not fully checked: ${row.why}` });
    }
    const open = deck.design.items.filter((i) => i.status === "open");
    if (open.length) all.push({ code: "design-separate", severity: "warning", subject: "separately", message: `Not settled, and nobody says where it is: ${open.map((i) => i.label.toLowerCase()).join("; ")}.` });
    return { read: {
      ...base, ...deck.design, trusses: deck.fits, findings: all, complete, signature: deck.signature, stale: false,
      unresolved: [...(complete ? [] : [`trusses do not fit: ${all.find((f) => f.severity === "error")?.message ?? "see its findings"}`]), ...deck.design.rows.filter((r) => r.status !== "ok").map((r) => `${r.target}: ${r.why}`), ...open.map((i) => `${i.label}: ${i.why}`)],
      dependsOn: [...new Set([hostId, ...deck.reads, ...twins, ...records])].filter((id) => id !== el.id),
    } };
  };
  const conflict = ask.of((m) => otherHostMaterial(m, hostId, "steel"));
  if (conflict) return fail([...findings, error("framed-in-wood", `Not framed: ${conflict.words}.`)], conflict.setIds);
  for (const id of settings.roof?.joined ?? []) {
    if (id === hostId || !ask.of((m) => isRoof(m[id]))) return fail([...findings, error("host-missing", `The joined roof ${id} is not another roof in the model.`)]);
    const by = ask.of((m) => cfsDeckIndex(m).get(id)?.[0]);
    if (by && by !== el.id) return fail([...findings, error("duplicate-set", `The joined roof ${id} is already framed by ${by}. Delete one of the two sets.`)], [id, by], { duplicateOf: by });
    const wood = ask.of((m) => otherHostMaterial(m, id, "steel"));
    if (wood) return fail([...findings, error("framed-in-wood", `Not framed: ${wood.words}.`)], [id, ...wood.setIds]);
  }
  if (settings.drawingOnly && settings.saved) return fail([{ code: "no-loads", severity: "info", message: `Steel framing of ${kind} ${hostId} is saved as parts: ${NOT_SHARED}.` }], [], { stale: false });
  if (settings.trusses) return onTrusses(settings.trusses);
  const layout = kind === "floor" ? settings.floor : settings.roof;
  const supports = layout?.supports ?? [];
  if (!layout || findings.length) return fail([...findings, ...(layout ? [] : [error("no-layout", kind === "floor" ? "State the steel floor's joists, rim track, spacing, direction and supports." : "State the steel roof's rafters, spacing and supports.")])], supports);
  const twice = twiceSelected(settings.products);
  if (twice.length) return fail([...findings, error("product-twice", `Not framed: two selected products stand for ${twice.join(", ")}. Select one.`)], supports);

  const lay = (): Laid => (kind === "floor" ? layFloor(ask, el.id, host as Extract<BimElement, { kind: "slab" }>, settings, units) : layRoof(ask, el.id, host, settings, units));
  // A dropped girder's support records include formatted offsets in the saved
  // signature even if no finding is shown. Keep the fresh signature for these units.
  const laid = !had ? lay() : had.findings.length || settings.floor?.girders.length ? { ...lay(), members: had.members, area: had.area } : had;
  findings.push(...laid.findings);
  if (twins.length > 1) findings.push({ code: "framed-twice", severity: "warning", message: `The ${kind} ${hostId} also has steel framing sets ${twins.slice(1).join(", ")}, which frame nothing. Delete them.` });
  const { members } = laid;

  if (scope === "layout") return trial ? { read: { ...base, members, findings, complete: isComplete(findings) && members.length > 0, signature: laid.signature, stale: false, dependsOn: [] } } : { laid };
  const parts = settings.saved ? ask.of((m) => savedDeckStatus(m, el, host, members), (x) => [x.changed, [...x.reads]]) : null;
  const stale = settings.saved !== null && (settings.saved.signature !== laid.signature || settings.saved.count !== members.length || !!parts?.changed);
  const mismatch = "Saved steel parts are missing or differ from the framing. Check the full model and framing inputs before saving again.";
  if (stale) findings.push({ code: "saved-stale", severity: "warning", message: mismatch });

  // What a trial comes to is never kept as the set's own.
  const designed = trial ? designCfsDeck(settings, laid.members, laid.area, code.ok ? null : code.reason, framingEdition(editions)) : designOf(el, laid, settings, code.ok ? null : code.reason, editions);
  for (const key of designed.orphans) findings.push({ code: "orphan-member", severity: "warning", subject: key, message: `The steel design names member ${key}, which this ${kind} no longer has.` });
  const d = settings.design;
  const digest = inputDigest([laid.signature, { ...d, acceptedFor: undefined, acceptedDespite: undefined }, settings.products, code.ok ? code.record.edition : code.state, ...editionMarks(editions), ...unavailable]);
  const choice = !d?.acceptedFor ? "none" : d.acceptedFor === digest ? "current" : "stale";
  if (choice === "stale") findings.push({ code: "choice-stale", severity: "warning", message: `The steel sizes of ${kind} ${hostId} were accepted for other loads, geometry or editions. Check them again.` });
  const complete = isComplete(findings) && members.length > 0;
  for (const row of designed.rows) {
    if (row.status === "over") findings.push({ code: "design-over", severity: "error", subject: row.target, message: `${row.target} (${row.designation}) is over its strength: ${row.why}.` });
    else if (row.status === "not_checked") findings.push({ code: "design-open", severity: "warning", subject: row.target, message: `${row.target} (${row.designation}) is not fully checked: ${row.why}` });
  }
  findings.push(...cautionFinding(designed.rows));
  const open = designed.items.filter((i) => i.status === "open");
  if (d && open.length) findings.push({ code: "design-separate", severity: "warning", subject: "separately", message: `Not worked out here, and nobody says where it is: ${open.map((i) => i.label.toLowerCase()).join("; ")}.` });
  if (d && !d.bracing && members.some((m) => m.role === "strap" || m.role === "blocking")) findings.push({ code: "bridging-not-counted", severity: "info", message: "Bridging and blocking are drawn and brace nothing in the checks: what they hold, and how they are anchored, is not stated." });
  for (const x of designed.braceForces) if (!x.checked) findings.push({ code: "brace-force", severity: "info", subject: x.at, message: `The braces every ${braceSpacing(x.spacingIn, units)} each have to hold ${Math.ceil(x.lb)} lb at each flange, the most at ${x.at}, and the forces add up along a line to where it is anchored. Whether they can is not stated (${x.of}.holds).` });
  const every = Math.min(...[d?.bracing?.topIn, d?.bracing?.bottomIn].filter((v) => typeof v === "number"));
  const long = members.filter((m) => m.role === "joist" || m.role === "tail_joist" || m.role === "rafter" || m.role === "jack_rafter");
  if (Number.isFinite(every) && long.length) {
    const rows = [...(layout.bridging?.rowsMm ?? []), ...("blockingRowsMm" in layout ? layout.blockingRowsMm : [])].sort((a, b) => a - b);
    // Rows are measured on plan from the low edge: of the floor along its joists, or of each roof plane. A member is held at its supports too.
    const along = (m: CfsDeckMember, p: Vec2) => { const u = unit(m.a, m.b); return p.x * u.x + p.y * u.y; };
    const low = new Map<string, number>();
    for (const m of long) low.set(m.facetId ?? "", Math.min(low.get(m.facetId ?? "") ?? Infinity, along(m, m.a)));
    const gap = Math.max(...long.map((m) => {
      const from = along(m, m.a) - (low.get(m.facetId ?? "") ?? 0);
      const plan = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y) || 1;
      const marks = [0, ...m.supports.map((x) => x.atMm), ...rows.map((r) => r - from).filter((r) => r > 0 && r < plan), plan].sort((p, q) => p - q);
      return Math.max(...marks.slice(1).map((v, i) => v - (marks[i] ?? 0))) * (m.lengthMm / plan);
    }));
    if (gap > every * IN + 150) findings.push({ code: "bracing-not-drawn", severity: "warning", message: `The checks count braces every ${braceSpacing(every, units)} along the ${kind === "floor" ? "joists" : "rafters"}. ${rows.length ? "The rows of bridging and blocking drawn leave" : "No rows are drawn between supports, which leaves"} up to ${units === "metric" ? lengthText(gap, units, { round: "up" }) : `${Math.round(gap / IN)} in`}.` });
  }
  const used = [...new Set(members.filter((m) => m.role !== "strap").map((m) => m.designation))].sort();
  const conflicts = productConflicts(settings.products, used);
  const unresolved = [
    ...(laid.byHand ?? []),
    ...(stale ? [mismatch] : []),
    ...(complete ? [] : [`framing incomplete: ${findings.find((f) => f.severity === "error" || f.incomplete)?.message ?? "see its findings"}`]),
    ...(d ? [] : [settings.drawingOnly ? NOT_SHARED : "no loads are stated"]),
    ...designed.rows.filter((r) => r.status !== "ok").map((r) => `${r.target}: ${r.why}`), ...open.map((i) => `${i.label}: ${i.why}`),
    ...used.filter((x) => selectedProduct(settings.products, x)?.status === "unverified").map((x) => `The selected product for ${x} is not verified against its maker's document`),
    ...conflicts.map((x) => x.message),
  ];
  const despite = d?.acceptedDespite ?? null;
  if (choice === "current" && unresolved.length) findings.push({ code: "accepted-open", severity: "warning", message: `Accepted with ${unresolved.length} items open. Reason given: ${despite ?? "none"}` });
  if (!d) findings.push({ code: "no-loads", severity: "info", message: settings.drawingOnly ? `Steel framing of ${kind} ${hostId}: ${NOT_SHARED}.` : `No loads are stated for the steel framing of ${kind} ${hostId}, so its strength is not checked.` });

  const machine = settings.rollFormer;
  const rolling = machine ? used.map((x) => ({ designation: x, rolling: canRoll(x, d?.fyKsi, machine, settings.products) })) : [];
  for (const x of used) if (selectedProduct(settings.products, x)?.status === "unverified") findings.push({ code: "product-unverified", severity: "info", subject: x, message: `The selected product for ${x} is not verified against its maker's document.` });
  for (const x of conflicts) findings.push({ code: "product-mismatch", severity: "warning", subject: x.designation, message: x.message });
  const generic = settings.products.length ? used.filter((x) => !selectedProduct(settings.products, x)) : [];
  if (generic.length) findings.push({ code: "generic-section", severity: "info", message: `No product is selected for ${generic.join(", ")}: the generic section is used.` });
  for (const r of rolling) {
    if (r.rolling.answer === "cannot") findings.push({ code: "cannot-roll", severity: "warning", subject: r.designation, message: `${machine?.machine} can't make ${r.designation}: ${r.rolling.reasons.join(", ")}.` });
    else if (r.rolling.answer === "unverified") findings.push({ code: "rolling-unverified", severity: "info", subject: r.designation, message: `Whether ${machine?.machine} makes ${r.designation} is not verified.` });
  }
  const read: CfsDeckRead = {
    ...base, ...designed, members, findings, complete, openings: laid.openings, signature: laid.signature, stale, digest, choice, despite, unresolved, rolling,
    engineering: designed.engineering === "complete" && unresolved.length ? "open" : designed.engineering,
    dependsOn: [...new Set([hostId, ...laid.reads, ...(parts?.reads ?? []), ...twins, ...records])].filter((id) => id !== el.id),
  };
  return { read, laid };
}

// ------------------------------------------------------------------ sections

/** The sections a layout names, each read once, with what is wrong said once. */
function sections(s: CfsDeckSettings, findings: FramingFinding[]) {
  const read = (what: string, designation: string, kind: "stud" | "track"): CfsShape | null => {
    const p = drawnDeckSection(s, designation);
    if (!p.ok) findings.push(error("bad-section", `${what}: ${p.reason}`, { subject: what }));
    else if (p.shape.kind !== kind) findings.push(error("bad-section", `${what}: ${p.shape.designation} is a ${p.shape.kind}. State a ${kind === "stud" ? "lipped C-section, such as 1000S162-54" : "track, such as 1000T125-54"}.`, { subject: what }));
    else return p.shape;
    return null;
  };
  /** A header or trimmer is hung web to web with the joists, so it has to be as deep. */
  const asDeep = (what: string, designation: string | undefined, as: CfsShape | null): CfsShape | null => {
    const shape = designation ? read(what, designation, "stud") : as;
    if (!shape || !as || Math.abs(shape.webIn - as.webIn) <= 1 / 32 + 1e-9) return shape;
    findings.push(error("size-mismatch", `${what} ${shape.designation} is ${+shape.webIn.toFixed(3)} in deep and the ${as.designation} it frames with is ${+as.webIn.toFixed(3)} in. Use one depth: a step between them is not framed here.`, { subject: what }));
    return null;
  };
  return { read, asDeep };
}
const stock = (shape: CfsShape, plies = 1): FloorStock => ({ label: shape.designation, widthMm: shape.flangeIn * IN, depthMm: shape.webIn * IN, plies, kind: "cfs" });
/** A bridging strap by its base steel: 1-1/2 in x 54 mil. */
const strapName = (b: { readonly widthIn: number; readonly mils: number }) => `${b.widthIn} x ${(b.mils / 1000).toFixed(3)} in strap`;
/** S100 designs with the least base steel over 0.95. */
export const strapThicknessIn = (mils: number): number => mils / 1000 / 0.95;

interface Raw { readonly key: string; readonly role: CfsDeckRole; readonly shape: CfsShape; readonly beam: string; readonly a: Vec2; readonly b: Vec2; readonly top: CfsDeckMember["top"]; readonly dropMm: number; readonly supports: readonly CfsDeckSupport[]; readonly web?: 1 | -1; readonly skew?: CfsSkew; readonly flat?: boolean; readonly holes?: CfsWebHoles; readonly ties?: CfsDeckMember["ties"]; readonly openingId?: string; readonly carrierId?: string; readonly facetId?: string }

/** Members from their centrelines: plies found by the member they belong to, webs turned the way the pair is made. */
function assemble(setId: string, raw: readonly Raw[], pair: "back_to_back" | "box"): CfsDeckMember[] {
  const groups = new Map<string, Raw[]>();
  for (const r of raw) groups.set(r.beam, [...(groups.get(r.beam) ?? []), r]);
  return raw.map((r) => {
    const d = unit(r.a, r.b);
    const across = (x: Raw) => -d.y * (x.a.x + x.b.x) / 2 + (d.x * (x.a.y + x.b.y)) / 2;
    const group = [...(groups.get(r.beam) ?? [r])].sort((x, y) => across(x) - across(y));
    const place = group.indexOf(r);
    const web = r.web ?? webSide(place, group.length, pair);
    const pieces = r.flat ? cfsPlatePieces(r.shape, r.a, r.b, r.top, r.dropMm) : cfsPieces(r.shape, r.a, r.b, r.top, r.dropMm, web, r.skew, r.holes);
    const plan = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    const slope = r.top.rise.x * d.x + r.top.rise.y * d.y;
    const w = ((r.flat ? r.shape.webIn : r.shape.flangeIn) * IN) / 2;
    const outline = deckStrip(r.a, r.b, -w, w, r.skew);
    // Ordered by its longest side to side, before its ends are cut at an angle.
    const longer = r.skew ? w * (Math.abs(r.skew[0]) + Math.abs(r.skew[1])) : 0;
    const zs = outline.map((p) => planeZ(r.top, p));
    const ends = r.supports;
    const [from, to] = [ends[0], ends[ends.length - 1]];
    return {
      key: r.key, id: cfsDeckMemberId(setId, r.key), role: r.role, designation: r.shape.designation, beam: r.beam, ply: place + 1, plies: group.length, ...(group.length > 1 ? { pair } : {}),
      ...(r.openingId ? { openingId: r.openingId } : {}), ...(r.carrierId ? { carrierId: r.carrierId } : {}), ...(r.facetId ? { facetId: r.facetId } : {}),
      a: r.a, b: r.b, lengthMm: Math.round((plan + longer) * Math.hypot(1, slope) * 10) / 10, slope, ...(r.skew ? { skew: r.skew } : {}), ...(r.ties ? { ties: r.ties } : {}), ...(r.holes?.atMm.length ? { punchoutsMm: r.holes.atMm } : {}), outline, zMin: Math.min(...zs) - r.dropMm, zMax: Math.max(...zs), pieces, supports: ends,
      spanMm: from && to && ends.length > 1 ? Math.round((to.atMm - from.atMm) * 10) / 10 : null, top: r.top, dropMm: r.dropMm, widthMm: 2 * w, web,
    };
  });
}

/** Where a joist's punchouts fall, less those too near an end or a bearing. */
function webHoles(p: NonNullable<CfsFloorLayout["punchouts"]>, a: Vec2, b: Vec2, supports: readonly CfsDeckSupport[], skew: CfsSkew | undefined, flangeMm: number): { readonly holes: CfsWebHoles; readonly leftOut: number } {
  const [half, long] = [(p.lengthIn * IN) / 2, Math.hypot(b.x - a.x, b.y - a.y)];
  // An end cut at an angle starts as late as its shorter side.
  const [from, to] = [(Math.abs(skew?.[0] ?? 0) * flangeMm) / 2, long - (Math.abs(skew?.[1] ?? 0) * flangeMm) / 2];
  const all: number[] = [];
  for (let x = p.firstIn * IN; x + half < to; x += p.spacingIn * IN) all.push(Math.round(x * 100) / 100);
  const atMm = all.filter((x) => x - half - from >= p.endClearIn * IN - 0.1 && to - x - half >= p.endClearIn * IN - 0.1 && supports.every((s) => Math.abs(x - s.atMm) - half - s.bearingMm / 2 >= p.bearingClearIn * IN - 0.1));
  return { holes: { atMm, widthMm: p.widthIn * IN, lengthMm: p.lengthIn * IN }, leftOut: all.length - atMm.length };
}

/** A post of one or two C-sections, its web along `along`, its width across it. */
function post(setId: string, key: string, shape: CfsShape, plies: 1 | 2, pair: "back_to_back" | "box", at: Vec2, along: Vec2, z0: number, z1: number, carrierId: string): CfsDeckMember[] {
  const w = shape.flangeIn * IN;
  const d = shape.depthIn * IN;
  const plan = (x: number, y: number): Vec2 => ({ x: at.x + along.y * x + along.x * y, y: at.y - along.x * x + along.y * y });
  return Array.from({ length: plies }, (_, i) => {
    const centre = plies === 2 ? (i - 0.5) * w : 0;
    const web = webSide(i, plies, pair);
    const c = plan(centre, 0);
    const own = plies === 2 ? `${key}-p${i + 1}` : key;
    return {
      key: own, id: cfsDeckMemberId(setId, own), role: "post" as const, designation: shape.designation, beam: key, ply: i + 1, plies, ...(plies === 2 ? { pair } : {}), carrierId,
      a: c, b: c, lengthMm: Math.round((z1 - z0) * 10) / 10, slope: 0, outline: [plan(centre - w / 2, -d / 2), plan(centre + w / 2, -d / 2), plan(centre + w / 2, d / 2), plan(centre - w / 2, d / 2)],
      zMin: z0, zMax: z1, pieces: cfsPostPieces(shape, plan, centre, z0, z1, web), supports: [], spanMm: null, top: { at: c, z: z1, rise: { x: 0, y: 0 } }, dropMm: z1 - z0, widthMm: w, web,
    };
  });
}

/** One flat strap over the top of a run of members and one under it. */
function straps(setId: string, key: string, b: { readonly widthIn: number; readonly mils: number }, from: Vec2, to: Vec2, top: CfsDeckMember["top"], dropMm: number, facetId?: string): CfsDeckMember[] {
  const k = Math.hypot(1, top.rise.x, top.rise.y);
  const t = strapThicknessIn(b.mils) * IN * k;
  const w = (b.widthIn * IN) / k;
  const d = unit(from, to);
  const n = { x: (-d.y * w) / 2, y: (d.x * w) / 2 };
  const outline = [{ x: from.x - n.x, y: from.y - n.y }, { x: to.x - n.x, y: to.y - n.y }, { x: to.x + n.x, y: to.y + n.y }, { x: from.x + n.x, y: from.y + n.y }];
  const tilt = Math.hypot(top.rise.x, top.rise.y) > 1e-9 ? { tilt: { at: top.at, rise: top.rise } } : {};
  return ([["top", top.z + t], ["bottom", top.z - dropMm]] as const).map(([side, z]) => {
    const piece: CfsPiece = { outline, z0: z - t, z1: z, ...tilt };
    const own = `${key}-${side}`;
    const zs = outline.map((p) => planeZ({ ...top, z }, p));
    return {
      key: own, id: cfsDeckMemberId(setId, own), role: "strap" as const, designation: strapName(b), beam: own, ply: 1, plies: 1, ...(facetId ? { facetId } : {}), a: from, b: to,
      lengthMm: Math.round(Math.hypot(to.x - from.x, to.y - from.y) * 10) / 10, slope: 0, outline, zMin: Math.min(...zs) - t, zMax: Math.max(...zs), pieces: [piece], supports: [], spanMm: null, top: { ...top, z }, dropMm: t, widthMm: w, web: -1 as const,
    };
  });
}

const openingNames = (setNames: readonly string[], prefix: string, count: number, host: string): FramingFinding[] => setNames
  .filter((n) => !new RegExp(`^${prefix}([1-9]\\d*)$`).test(n) || Number(n.slice(prefix.length)) > count)
  .map((n) => ({ code: "orphan-override", severity: "warning" as const, openingId: n, message: `The override for ${n} names an opening ${host} no longer has.` }));

// ------------------------------------------------------------------ floors

const FLOOR_ROLES: Partial<Record<FloorMember["role"], CfsDeckRole>> = { joist: "joist", tail_joist: "tail_joist", trimmer: "trimmer", header: "header", girder: "girder", rim_joist: "rim_track", band_joist: "band_track", blocking: "blocking" };
/** The member a ply belongs to: J3b is J3's second, hole1-trimmer-a2 the opening's a trimmer's. */
const floorBeam = (m: FloorMember): string =>
  m.role === "joist" || m.role === "tail_joist" ? m.key.replace(/^(J\d+)b:/, "$1:") : m.role === "trimmer" ? m.key.replace(/(-trimmer-[ab])\d+:/, "$1:") : m.role === "header" ? m.key.replace(/\d+$/, "") : m.role === "girder" ? m.key.replace(/-p\d+-(\d+)$/, "-$1") : m.key;

function layFloor(ask: Asked, setId: string, slab: Extract<BimElement, { kind: "slab" }>, s: CfsDeckSettings, units: UnitSystem | undefined): Laid {
  const l = s.floor;
  const findings: FramingFinding[] = [];
  const level = ask.of((m) => levelMm(m, slab)) ?? 0;
  const { holes, hosted, problem } = ask.read((m) => floorFramingOpenings(m, slab));
  const reads = [...hosted, ...(l?.supports ?? [])];
  const joistTop = level + slabTop(slab).topMm - slab.thickness;
  const nothing = (): Laid => ({ members: [], findings, openings: [], signature: inputDigest([slab.outline, holes, joistTop, l, findings.map((f) => f.message)]), reads, area: null });
  if (!l) return nothing();
  if (problem) { findings.push(error("openings-overlap", problem)); return nothing(); }
  const cant = floorNotFramed(slab, "steel");
  if (cant) { findings.push(error("unsupported-floor", cant)); return nothing(); }
  const { read, asDeep } = sections(s, findings);
  const joist = read("Joists", l.joist, "stud");
  const rim = read("Rim track", l.rim, "track");
  const misfit = joist && rim ? studTrackMisfit(joist, rim) : null;
  if (misfit) findings.push(error("size-mismatch", misfit));
  const header = holes.length ? asDeep("Headers", l.header, joist) : joist;
  const trimmer = holes.length ? asDeep("Trimmers", l.trimmer, joist) : joist;
  const frame = floorFrameAt(l.directionDeg);
  const openings: FloorOpeningInput[] = [];
  const byHand: string[] = [];
  const squared = new Set<string>();
  holes.forEach((ring, i) => {
    const id = `hole${i + 1}`;
    const own = l.openings[id];
    const [h, t] = [own?.headerPlies ?? l.headerPlies, own?.trimmerPlies ?? l.trimmerPlies];
    if (h === undefined || t === undefined) { findings.push(error("missing-settings", `Floor opening ${id} is not framed: state how many C-sections make its headers and its trimmers.`, { openingId: id })); return; }
    const { square, ...box } = floorHoleBox(ring, frame);
    if (!square) {
      squared.add(id);
      findings.push({ code: "opening-squared", severity: "warning", openingId: id, message: `Floor opening ${id} is not a rectangle square to the joists: its headers and trimmers frame the smallest one around it, ${lengthText(box.u1 - box.u0, units)} along the joists by ${lengthText(box.v1 - box.v0, units)} across, and are checked as if the deck ran over all of it. Framing in to the hole's own edges is by hand.` });
      byHand.push(`Floor opening ${id}: the framing from its rectangle in to its own edges is by hand`);
    }
    openings.push({ id, ...box, headerPlies: h, trimmerPlies: t });
  });
  findings.push(...openingNames(Object.keys(l.openings), "hole", holes.length, `floor ${slab.id}`));
  if (!joist || !rim || !header || !trimmer || misfit) return nothing();

  const underside = joistTop - joist.webIn * IN;
  const listed = [...new Set(l.supports)];
  const joistSupports: FloorSupportInput[] = [];
  for (const id of listed) {
    const r = ask.read((m) => floorSupportsOf(m, id, frame, underside, joistTop, units, true));
    if ("error" in r) findings.push(error("bad-support", `Steel floor framing: ${r.error}.`, { subject: r.error }));
    else joistSupports.push(...r);
  }
  const girders: FloorGirderInput[] = [];
  const posts = new Map<string, { shape: CfsShape; plies: 1 | 2 }>();
  const girderShapes = new Map<string, CfsShape>();
  const girderSupports: Record<string, readonly FloorSupportInput[]> = {};
  for (const g of l.girders) {
    if (girderShapes.has(g.id) || listed.includes(g.id)) { findings.push(error("bad-girder", `Two things here are named ${g.id}. Give girder ${g.id} its own name.`, { subject: g.id })); continue; }
    const shape = read(`Girder ${g.id}`, g.size, "stud");
    const own = g.post ? read(`Posts of girder ${g.id}`, g.post, "stud") : null;
    if (!shape || (g.post && !own)) continue;
    if (g.postsMm.length && (!own || g.postBaseMm === undefined)) { findings.push(error("bad-girder", `Girder ${g.id}: state its posts' section and the height they stand at.`, { subject: g.id })); continue; }
    girderShapes.set(g.id, shape);
    if (own) posts.set(g.id, { shape: own, plies: g.postPlies });
    girders.push({
      id: g.id, atU: toFloorFrame(frame, g).x, stock: stock(shape, g.plies), postsAt: g.postsMm,
      post: own ? { label: own.designation, widthMm: own.flangeIn * IN * g.postPlies, depthMm: own.webIn * IN, plies: 1, kind: "cfs" } : null, postBaseZ: (g.postBaseMm ?? underside - 1e6) - joistTop,
    });
    girderSupports[g.id] = listed.flatMap((id) => ask.read((m) => floorGirderSupportsOf(m, id, frame, underside - shape.webIn * IN, joistTop, units, true)));
  }

  const t = rim.thicknessIn * IN;
  const rimStock: FloorStock = { label: rim.designation, widthMm: rim.flangeIn * IN, depthMm: (rim.webIn + 2 * rim.thicknessIn) * IN, plies: 1, kind: "cfs" };
  const outline = slab.outline.map((p) => toFloorFrame(frame, p));
  const result = frameFloor({
    ...(units ? { unitSystem: units } : {}), outline, joist: stock(joist), rim: rimStock, header: stock(header), trimmer: stock(trimmer), spacingMm: l.spacingMm, layoutFrom: l.layoutFrom, supports: joistSupports, girders, girderSupports, openings,
    blockingAtSupports: l.blockingAtSupports, blockingRows: l.blockingRowsMm, bridgingRows: l.bridging?.rowsMm ?? [], overrides: l.joists, ...(l.cantilevers ? { cantilevers: l.cantilevers } : {}), steel: { rimWebMm: t, rimRiseMm: t, continuous: l.continuous },
  });
  for (const r of joistSupports) if (!r.bears && !girderBearsOn(result.members, r.id)) findings.push({ code: "support-not-bearing", severity: "warning", subject: r.id, message: `${r.why ?? `support ${r.id} does not bear`}: it carries nothing here.` });
  // The seat's lengths are the layout's own; the words for sawn stock are not steel's.
  findings.push(...result.findings);
  const joists = Object.keys(l.joists).filter((n) => !result.members.some((m) => m.key.startsWith(`J${n}:`) || m.key.startsWith(`J${n}b:`)) && !l.joists[n]?.skip);
  for (const n of joists) findings.push({ code: "orphan-override", severity: "warning", subject: n, message: `The override for joist ${n} changes nothing: this floor frames no joist ${n}.` });

  const shapeOf = (m: FloorMember): CfsShape => (m.role === "header" ? header : m.role === "trimmer" ? trimmer : m.role === "rim_joist" || m.role === "band_joist" ? rim : m.role === "girder" ? (girderShapes.get(m.girderId ?? "") ?? joist) : joist);
  // Over a wall or beam at an angle the web sits on more of it than its width. No more than the width is counted.
  const seats = new Map<string, number>();
  for (const r of joistSupports) {
    // The closing edge crosses the wall or beam. A step's length at joist height
    // says nothing about the width of the same wall under a girder.
    const [a, , , b] = r.footprint;
    if (a && b) seats.set(r.id, Math.hypot(b.x - a.x, b.y - a.y));
  }
  const seatOf = (id: string, mm: number) => Math.min(mm, seats.get(id) ?? Infinity);
  const raw: Raw[] = [];
  const members: CfsDeckMember[] = [];
  const asked = l.punchouts;
  const wrong = asked ? holeLimit(joist, { depthIn: asked.widthIn, lengthIn: asked.lengthIn, spacingIn: asked.spacingIn, endClearIn: asked.endClearIn }) : null;
  if (wrong) findings.push(error("bad-punchouts", `Punchouts: ${wrong} The standard's limit for a hole left as it is does not cover it, so none is drawn.`));
  const punched = wrong ? undefined : asked;
  let leftOut = 0;
  for (const m of result.members) {
    const role = FLOOR_ROLES[m.role];
    if (m.role === "post") {
      const p = posts.get(m.girderId ?? "");
      if (p) members.push(...post(setId, m.key, p.shape, p.plies, l.pairs, fromFloorFrame(frame, (m.u0 + m.u1) / 2, (m.v0 + m.v1) / 2), frame.n, joistTop + m.z0, joistTop + m.z1, m.girderId ?? ""));
      continue;
    }
    if (!role) continue;
    const alongU = role === "joist" || role === "tail_joist" || role === "trimmer" || role === "band_track";
    const [uc, vc] = [(m.u0 + m.u1) / 2, (m.v0 + m.v1) / 2];
    const ends = m.corners ? skewed(m.corners, alongU, m.role === "rim_joist") : null;
    const at2 = (p: Vec2) => fromFloorFrame(frame, p.x, p.y);
    const [a, b] = ends ? [at2(ends.a), at2(ends.b)] : alongU ? [fromFloorFrame(frame, m.u0, vc), fromFloorFrame(frame, m.u1, vc)] : [fromFloorFrame(frame, uc, m.v0), fromFloorFrame(frame, uc, m.v1)];
    // A track's web is on the floor's edge. Left of a joist is up v; left of a rim is down u.
    const outer = ends?.web ? ends.web : role === "rim_track" ? (insidePolygon(outline, { x: m.u0 - 1, y: vc }) ? -1 : 1) : role === "band_track" ? (insidePolygon(outline, { x: uc, y: m.v0 - 1 }) ? 1 : -1) : undefined;
    const supports = floorSupports(m, seatOf);
    const web = punched && (role === "joist" || role === "tail_joist") ? webHoles(punched, a, b, supports, ends?.skew, joist.flangeIn * IN) : null;
    leftOut += web?.leftOut ?? 0;
    raw.push({
      key: m.key, role, shape: shapeOf(m), beam: floorBeam(m), a, b, top: { at: a, z: joistTop + m.z1, rise: { x: 0, y: 0 } }, dropMm: m.z1 - m.z0, supports, ...(web ? { holes: web.holes } : {}), ...(outer ? { web: outer } : {}), ...(ends?.skew ? { skew: ends.skew } : {}),
      ...(m.openingId ? { openingId: m.openingId } : {}), ...(m.girderId ? { carrierId: m.girderId } : {}),
    });
  }
  members.unshift(...assemble(setId, raw, l.pairs));
  if (punched && leftOut) findings.push({ code: "punchouts-left-out", severity: "info", message: `${leftOut} punchouts are left out: they would be within ${punched.endClearIn} in of a joist's end or ${punched.bearingClearIn} in of a bearing. Order the joists that way.` });
  const cut = members.filter((m) => m.role !== "rim_track" && m.role !== "band_track" && m.skew);
  if (cut.length) {
    const most = Math.round((Math.atan(Math.max(...cut.flatMap((m) => (m.skew ?? []).map(Math.abs)))) * 180) / Math.PI);
    findings.push({ code: "skewed-ends", severity: "info", message: `${cut.length} joists have an end cut up to ${most} degrees off square, against an angled edge or beam. A square clip or hanger does not fit there: the strengths stated for these connections have to be for that angle.` });
  }
  if (l.bridging) for (const run of strapRuns(result.members, joist.flangeIn * IN)) {
    members.push(...straps(setId, run.key, l.bridging, fromFloorFrame(frame, run.u, run.v0), fromFloorFrame(frame, run.u, run.v1), { at: fromFloorFrame(frame, run.u, run.v0), z: joistTop, rise: { x: 0, y: 0 } }, joist.webIn * IN));
  }
  const drawn = [joist, rim, header, trimmer, ...girderShapes.values(), ...[...posts.values()].map((p) => p.shape)].map((x) => [x.designation, x.webIn, x.flangeIn, x.lipIn, x.thicknessIn]);
  const { coating: _coating, ...laidFrom } = l;
  return {
    members, findings, reads, openings: openings.map((o) => ({ id: o.id, headerPlies: o.headerPlies, trimmerPlies: o.trimmerPlies })),
    signature: inputDigest([slab.outline, holes, joistTop, joistSupports, girderSupports, laidFrom, drawn]),
    area: { beams: listed.filter((x) => ask.of((m) => m[x]?.kind) === "beam"), regions: [{ id: "floor", outline: slab.outline, openings: openings.filter((o) => !squared.has(o.id)).map((o) => box(frame, o)) }] },
    byHand,
  };
}
const box = (f: FloorFrame, o: { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number }): Vec2[] => [fromFloorFrame(f, o.u0, o.v0), fromFloorFrame(f, o.u1, o.v0), fromFloorFrame(f, o.u1, o.v1), fromFloorFrame(f, o.u0, o.v1)];

/**
 * A member with a mitred or angled end: its centreline, and how far each end's cut moves along it across its width. An
 * angled rim runs with the floor on its left, so its web is on its right.
 */
function skewed(c: readonly [Vec2, Vec2, Vec2, Vec2], alongU: boolean, rim: boolean): { readonly a: Vec2; readonly b: Vec2; readonly skew?: CfsSkew; readonly web?: 1 | -1 } {
  const square = Math.abs(c[0].x - c[3].x) < 0.01 && Math.abs(c[1].x - c[2].x) < 0.01;
  const angled = rim && !square;
  const left = (c[1].x - c[0].x) * (c[3].y - c[0].y) - (c[1].y - c[0].y) * (c[3].x - c[0].x) > 0;
  const [ra, rb, lb, la] = angled ? (left ? c : [c[1], c[0], c[3], c[2]] as const) : alongU ? c : [c[1], c[2], c[3], c[0]] as const;
  const d = unit(ra, rb);
  const w = d.x * (la.y - ra.y) - d.y * (la.x - ra.x) || 1;
  const off = (r: Vec2, l: Vec2) => ((l.x - r.x) * d.x + (l.y - r.y) * d.y) / w;
  const skew: CfsSkew = [off(ra, la), off(rb, lb)];
  const mid = (p: Vec2, q: Vec2) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  return { a: mid(ra, la), b: mid(rb, lb), ...(skew.some((k) => Math.abs(k) > 1e-6) ? { skew } : {}), ...(angled ? { web: -1 as const } : {}) };
}

function floorSupports(m: FloorMember, seatOf: (id: string, mm: number) => number): CfsDeckSupport[] {
  const [from, to] = m.bearsOn ?? [];
  const [e0, e1] = m.ends ?? [];
  const [n0, n1] = m.bearingMm ?? [0, 0];
  if (!from || !to || !e0 || !e1) return [];
  const [s0, s1] = m.bearAtMm ?? [0, m.lengthMm];
  // A framing post already has its full or shared seat. Only model supports use the width cap.
  const support = (id: string, end: 0 | 1, mm: number) => m.postEnds?.[end]
    ? { id: `${m.girderId}:post`, bearingMm: mm }
    : { id, bearingMm: seatOf(id, mm) };
  return [
    ...(e0 === "none" ? [] : [{ ...support(from, 0, n0), atMm: s0, end: e0 }]),
    ...(m.over ?? []).map((o) => ({ id: o.id, atMm: o.atMm, bearingMm: seatOf(o.id, o.bearingMm), end: "seat" as const })),
    ...(e1 === "none" ? [] : [{ ...support(to, 1, n1), atMm: s1, end: e1 }]),
  ];
}

/** A row of bridging laid bay by bay, joined into the straps that run over it. */
function strapRuns(members: readonly FloorMember[], flangeMm: number): { readonly key: string; readonly u: number; readonly v0: number; readonly v1: number }[] {
  const out: { key: string; row: string; u: number; v0: number; v1: number }[] = [];
  for (const m of members) {
    if (m.role !== "bridging") continue;
    const row = m.key.replace(/-\d+$/, "");
    const last = out[out.length - 1];
    if (last && last.row === row && m.v0 - last.v1 <= 2 * flangeMm + 1) last.v1 = m.v1;
    else out.push({ key: m.key, row, u: (m.u0 + m.u1) / 2, v0: m.v0, v1: m.v1 });
  }
  // Each end laps the member it stops at.
  return out.map((r) => ({ key: r.key, u: r.u, v0: r.v0 - flangeMm, v1: r.v1 + flangeMm }));
}

// ------------------------------------------------------------------ roofs

const ROOF_ROLES: Partial<Record<RoofMember["role"], CfsDeckRole>> = { rafter: "rafter", jack_rafter: "jack_rafter", tail_rafter: "tail_rafter", trimmer: "trimmer", header: "header", hip_rafter: "hip_rafter", valley_rafter: "valley_rafter", valley_plate: "valley_plate", ridge_beam: "ridge_beam", ridge_board: "ridge_board", rafter_tie: "rafter_tie", blocking: "blocking" };
const roofBeam = (m: RoofMember): string =>
  m.role === "trimmer" || m.role === "header" ? m.key.replace(/\d+$/, "") : m.role === "ridge_beam" ? m.key.replace(/p\d+$/, "") : m.key.replace(/^([RJT]\d+)\.\d+-/, "$1-");

function layRoof(ask: Asked, setId: string, roof: BimElement, s: CfsDeckSettings, units: UnitSystem | undefined): Laid {
  const l = s.roof;
  const findings: FramingFinding[] = [];
  const host: RoofHost | { readonly problem: string } = ask.read((m) => readRoofHost(m, [roof.id, ...(l?.joined ?? [])], l?.valley?.kind ?? null));
  const reads = [...(l?.supports ?? []), ...(l?.joined ?? []), ...("problem" in host ? [] : host.hosted)];
  const nothing = (): Laid => ({ members: [], findings, openings: [], signature: inputDigest(["problem" in host ? ask.read((m) => planHostHoles(m, roof)) : [host.footprint, host.facets, host.holes], l, findings.map((f) => f.message)]), reads, area: null });
  if (!l) return nothing();
  if ("problem" in host) { findings.push(error("unsupported-geometry", host.problem)); return nothing(); }
  if (host.openingsProblem) findings.push(error("openings-overlap", host.openingsProblem));
  const { read, asDeep } = sections(s, findings);
  const rafter = read("Rafters", l.rafter, "stud");
  const header = host.holes.length ? asDeep("Headers", l.header, rafter) : rafter;
  const trimmer = host.holes.length ? asDeep("Trimmers", l.trimmer, rafter) : rafter;
  if (host.needsHips && !l.hip) findings.push(error("no-hip", "State the hip members' section: this roof has hips."));
  if (host.needsRidge && !l.ridge) findings.push(error("no-ridge", "State the ridge: this roof's rafters meet at one, and it has to carry them. With ties across the building it carries nothing and only closes their ends, and still has a section."));
  if (host.needsValleys && !l.valley) findings.push(error("no-valley", "State how the valleys are framed: valley members, or the smaller roof built over the other (valley)."));
  if (l.joined && l.valley?.kind === "overbuilt" && l.joined.length > 1) findings.push(error("unsupported-geometry", "One roof at a time is built over another here. Frame the rest with valley members, or by hand."));
  if (l.ties) {
    if (!host.needsRidge || host.needsHips || host.needsValleys || l.joined) findings.push(error("unsupported-geometry", "Ties are framed on a plain gable alone: every rafter needs one across from it to lean on. Hips, valleys, joined roofs and sheds have rafters that don't."));
    if (host.holes.length) findings.push(error("unsupported-geometry", "Ties are not framed on a roof with an opening: the rafters cut there have none across from them, and how their push gets past the opening is not worked out."));
    if (l.ridge?.postsMm.length) findings.push(error("bad-ridge", "State ties or ridge posts, not both: a ridge on posts carries the rafters, and ties do so only where it carries nothing."));
  }
  const tie = l.ties ? read("Ties", l.ties.size, "stud") : null;
  const valley = host.needsValleys && l.valley ? read(l.valley.kind === "rafters" ? "Valleys" : "Valley plates", l.valley.size, l.valley.kind === "rafters" ? "stud" : "track") : null;
  const hip = host.needsHips && l.hip ? read("Hips", l.hip.size, "stud") : null;
  const ridge = host.needsRidge && l.ridge ? read("Ridge", l.ridge.size, "stud") : null;
  const own = host.needsRidge && l.ridge?.post ? read("Ridge posts", l.ridge.post, "stud") : null;
  if (ridge && l.ridge?.postsMm.length && (!own || l.ridge.postBaseMm === undefined)) findings.push(error("bad-ridge", "State the ridge posts' section and the height they stand at."));
  const openings: RoofOpeningInput[] = [];
  host.holes.forEach((ring, i) => {
    const id = `opening${i + 1}`;
    const over = l.openings[id];
    const [h, t] = [over?.headerPlies ?? l.headerPlies, over?.trimmerPlies ?? l.trimmerPlies];
    if (h === undefined || t === undefined) findings.push(error("missing-settings", `Roof opening ${id} is not framed: state how many C-sections make its headers and its trimmers.`, { openingId: id }));
    else openings.push({ id, outline: ring, ...(host.joined ? { facetIds: host.facetsOfHole(i) } : {}), headerPlies: h, trimmerPlies: t });
  });
  findings.push(...openingNames(Object.keys(l.openings), "opening", host.holes.length, `roof ${roof.id}`));
  const supports: RoofSupportInput[] = [];
  for (const id of new Set(l.supports)) {
    const sup = ask.of((m) => m[id]);
    if (sup?.kind === "beam" && sup.typeId) reads.push(sup.typeId);
    // Its top at a place comes from the wall or beam (and its type) and its level, and its corners from the walls there.
    const r = ask.of((m) => roofSupportOf(m, id, true), (x, m) => ("error" in x ? x : [x.footprint, x.met, m[id], m[id]?.kind === "beam" && m[id].typeId ? m[m[id].typeId] : null, levelMm(m, m[id])]));
    if ("error" in r) findings.push(error("bad-support", `Steel roof framing: ${r.error}.`, { subject: id }));
    else if (/^(H|V|VP|RB)\d+$/.test(id)) {
      const kind = sup?.kind === "beam" ? "beam" : "wall";
      findings.push(error("bad-support", `${kind === "beam" ? "Beam" : "Wall"} ${id} has the name of a member of this framing. Give the ${kind} another id.`, { subject: id }));
    } else supports.push(r);
  }
  if (l.ties && !tie) return nothing();
  if (!rafter || !header || !trimmer || findings.some((f) => f.severity === "error")) return nothing();
  const roofStock = (shape: CfsShape, plies = 1) => stock(shape, plies);
  const result = frameRoof({
    ...(units ? { unitSystem: units } : {}), facets: host.facets, rafter: roofStock(rafter), header: roofStock(header), trimmer: roofStock(trimmer), hip: hip && l.hip ? roofStock(hip, l.hip.plies) : null,
    ...(valley && l.valley ? { valley: { kind: l.valley.kind, stock: roofStock(valley, l.valley.kind === "rafters" ? l.valley.plies : 1) } } : {}),
    ...(tie ? { rafterTies: { stock: roofStock(tie), atMm: 0, every: 1 } } : {}),
    ridge: ridge && l.ridge ? { kind: l.ties ? "board" : "beam", stock: roofStock(ridge, l.ridge.plies), postsAt: l.ridge.postsMm, ...(l.ridge.postsBy ? { postsBy: l.ridge.postsBy } : {}), post: own ? { label: own.designation, widthMm: own.flangeIn * IN * l.ridge.postPlies, depthMm: own.webIn * IN, plies: 1, kind: "cfs" } : null, postBaseZ: l.ridge.postBaseMm ?? null } : null,
    spacingMm: l.spacingMm, layoutFrom: l.layoutFrom, supports, openings, blockingAtSupports: l.blockingAtSupports, overrides: l.rafters, toleranceMm: ROOF_BEARING_TOLERANCE_MM, steel: true,
  });
  for (const f of result.findings) {
    if (f.code === "ridge-board-thrust") continue;
    if (f.code === "ridge-overhang") findings.push({ ...f, severity: "error", incomplete: true });
    else if (f.code === "ridge-shallow" || f.code === "hip-shallow") findings.push({ ...f, message: `The plumb cut of the rafters is deeper than the ${f.code === "hip-shallow" ? `hips (${hip?.designation})` : `ridge (${ridge?.designation})`} they frame into. Their connection has to suit that, or use a deeper section.` });
    else findings.push(f);
  }
  for (const n of Object.keys(l.rafters)) if (!l.rafters[n]?.skip && !result.members.some((m) => new RegExp(`^[RJT]${n}[.-]`).test(m.key))) findings.push({ code: "orphan-override", severity: "warning", subject: n, message: `The override for rafter ${n} changes nothing: this roof frames no rafter ${n}.` });

  const shapeOf = (m: RoofMember): CfsShape => (m.role === "header" ? header : m.role === "trimmer" ? trimmer : m.role === "hip_rafter" ? (hip ?? rafter) : m.role === "valley_rafter" || m.role === "valley_plate" ? (valley ?? rafter) : m.role === "rafter_tie" ? (tie ?? rafter) : m.role === "ridge_beam" || m.role === "ridge_board" ? (ridge ?? rafter) : rafter);
  const raw: Raw[] = [];
  const members: CfsDeckMember[] = [];
  const byKey = new Map(result.members.map((m) => [m.key, m]));
  const half = ridge && l.ridge ? (ridge.flangeIn * IN * l.ridge.plies) / 2 : 0;
  const byHand: string[] = [];
  if (l.ties) {
    const tied = new Set(result.members.flatMap((m) => m.pair?.rafters ?? []));
    const loose = result.members.filter((m) => m.role === "rafter" && !tied.has(m.key));
    if (loose.length) findings.push(error("untied", `${loose.length} rafters (${loose.slice(0, 4).map((m) => m.key).join(", ")}) have no rafter and tie across from them, and would push the wall out.`, { incomplete: true }));
  }
  for (const m of result.members) {
    const ridgeLine = m.role === "post" ? result.members.find((x) => x.role === "ridge_beam" && x.key.startsWith(`${m.key.replace(/-post-\d+$/, "")}-`)) : undefined;
    if (m.role === "post") {
      if (own && l.ridge) members.push(...post(setId, m.key, own, l.ridge.postPlies, l.pairs, m.a, ridgeLine ? unit(ridgeLine.a, ridgeLine.b) : { x: 0, y: 1 }, m.zBottom ?? 0, m.zTop ?? 0, m.key.replace(/-post-\d+$/, "")));
      continue;
    }
    const role = ROOF_ROLES[m.role];
    if (!role) continue;
    const shape = shapeOf(m);
    const shared = { role, shape, beam: roofBeam(m), top: m.top, dropMm: m.dropMm, supports: m.role === "valley_plate" ? plateSupports(m, byKey) : roofSupports(m), ...(m.role === "valley_plate" ? { flat: true } : {}), ...(m.pair ? tieOf(m.pair, byKey, findings) : {}), ...(m.openingId ? { openingId: m.openingId } : {}), ...(m.facetId ? { facetId: m.facetId } : {}) };
    const plies = role === "ridge_board" ? (l.ridge?.plies ?? 1) : role === "hip_rafter" ? (l.hip?.plies ?? 1) : role === "valley_rafter" && l.valley?.kind === "rafters" ? l.valley.plies : 1;
    if (role === "ridge_beam" && m.bearsOn) {
      // A ridge that ends on another ridge stops at its face. One that ends on the plates runs into the roof under it.
      const u = unit(m.a, m.b);
      const ridgeName = m.key.replace(/-.*$/, "");
      const other = (id: string) => /^RB\d+$/.test(id) && !m.key.startsWith(`${id}-`);
      const [c0, c1] = m.bearsOn.map((id) => { const on = other(id) ? result.members.find((x) => x.key.startsWith(`${id}-`)) : undefined; const d = on ? unit(on.a, on.b) : null; return d ? half / Math.max(0.2, Math.abs(u.x * d.y - u.y * d.x)) : 0; });
      if (m.bearsOn.some((id) => /^VP\d+$/.test(id)) && !byHand.some((x) => x.startsWith(`Ridge ${ridgeName} `))) {
        byHand.push(`Ridge ${ridgeName} runs into the roof it is built over at its end there: tapering it, or stopping it short on a post down to that roof, is by hand`);
        findings.push({ code: "overbuilt-ridge", severity: "warning", subject: ridgeName, message: `${byHand[byHand.length - 1] ?? ""}.` });
      }
      raw.push({ ...shared, supports: shared.supports.map((x, i) => (i === 0 ? { ...x, atMm: c0 ? 0 : x.atMm } : { ...x, atMm: x.atMm - (c0 ?? 0) - (c1 ?? 0) })), key: m.key, a: { x: m.a.x + u.x * (c0 ?? 0), y: m.a.y + u.y * (c0 ?? 0) }, b: { x: m.b.x - u.x * (c1 ?? 0), y: m.b.y - u.y * (c1 ?? 0) } });
      continue;
    }
    if (plies === 1) { raw.push({ ...shared, key: m.key, a: m.a, b: m.b }); continue; }
    // The layout gives a hip or a valley its whole width: its two C-sections stand either side of the middle.
    const d = unit(m.a, m.b);
    for (const i of [0, 1]) {
      const off = (i - 0.5) * shape.flangeIn * IN;
      const move = (p: Vec2): Vec2 => ({ x: p.x - d.y * off, y: p.y + d.x * off });
      raw.push({ ...shared, key: `${m.key}p${i + 1}`, a: move(m.a), b: move(m.b) });
    }
  }
  members.unshift(...assemble(setId, raw, l.pairs));
  if (l.bridging) members.push(...roofStraps(setId, l.bridging, host, members, openings, l.spacingMm));
  const drawn = [rafter, header, trimmer, hip, ridge, own, valley, tie].map((x) => x && [x.designation, x.webIn, x.flangeIn, x.lipIn, x.thicknessIn]);
  const { coating: _coating, ...laidFrom } = l;
  return {
    members, findings, reads, openings: openings.map((o) => ({ id: o.id, headerPlies: o.headerPlies, trimmerPlies: o.trimmerPlies })),
    signature: inputDigest([host.footprint, host.facets, host.holes, supports.map((x) => [x.id, x.footprint, x.footprint.map((p) => x.topAt(p))]), laidFrom, drawn]),
    area: { regions: host.facets.map((f) => { const covered = host.areas.find((x) => x.facetId === f.id)?.covered ?? []; return { id: f.id, outline: f.outline, openings: openings.filter((o) => !o.facetIds || o.facetIds.includes(f.id)).map((o) => o.outline), ...(covered.length ? { covered } : {}) }; }) },
    byHand,
    planes: host.joined ? host.areas : host.facets.map((f) => ({ hostId: roof.id, facetId: f.id, loaded: [f.outline], covered: [] })),
  };
}

/** Where a tie's middle is from its rafters' at the walls, and how far they rise from there. The two walls must be level. */
function tieOf(p: NonNullable<RoofMember["pair"]>, byKey: ReadonlyMap<string, RoofMember>, findings: FramingFinding[]): Pick<CfsDeckMember, "ties"> {
  const feet = p.rafters.map((key, i) => { const m = byKey.get(key); const rise = m ? Math.hypot(m.top.rise.x, m.top.rise.y) * (p.runsMm[i] ?? 0) : 0; return { rise, at: p.ridgeAbovePlateMm - rise }; });
  const [f0, f1] = feet;
  if (!f0 || !f1) return {};
  if (Math.abs(f0.at - f1.at) > 25 && !findings.some((f) => f.code === "uneven-plates")) findings.push(error("uneven-plates", "The rafters across from each other bear at different heights. A level tie can't join both at the wall: frame this roof on a ridge that carries it.", { incomplete: true }));
  return { ties: { rafters: p.rafters, offMm: Math.max(...feet.map((f) => Math.abs(p.tieAbovePlateMm - f.at))), riseMm: Math.min(f0.rise, f1.rise) } };
}

function roofSupports(m: RoofMember): CfsDeckSupport[] {
  if (m.bearAt) return m.bearAt.map((b) => ({ id: b.id, atMm: b.atMm, bearingMm: 0, end: "hung" as const }));
  if (!m.bearsOn || m.spanMm === undefined) return [];
  const plan = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
  const [n0, n1] = m.bearingMm ?? [0, 0];
  const [from, to] = m.bearsOn;
  if (m.role === "header") return [{ id: from, atMm: 0, bearingMm: 0, end: "hung" }, { id: to, atMm: plan, bearingMm: 0, end: "hung" }];
  if (from === "nothing" || to === "nothing") return [];
  const hung = (id: string) => /^RB\d+$/.test(id);
  return [{ id: from, atMm: n0 / 2, bearingMm: n0, end: hung(from) ? "hung" : n0 > 0 ? "seat" : "unstated" }, { id: to, atMm: plan - n1 / 2, bearingMm: n1, end: hung(to) ? "hung" : n1 > 0 ? "seat" : "unstated" }];
}

/** Where a valley plate crosses each rafter it lies on, by the rafter it is and not its ply. */
function plateSupports(m: RoofMember, byKey: ReadonlyMap<string, RoofMember>): CfsDeckSupport[] {
  const u = unit(m.a, m.b);
  return [m.bearsOn?.[0], ...(m.between ?? []).map((x) => x.on), m.bearsOn?.[1]].flatMap((key): CfsDeckSupport[] => {
    const x = byKey.get(key ?? "");
    if (!x) return [];
    const e = { x: x.b.x - x.a.x, y: x.b.y - x.a.y };
    const k = u.x * e.y - u.y * e.x;
    return Math.abs(k) < 1e-6 ? [] : [{ id: roofBeam(x), atMm: ((x.a.x - m.a.x) * e.y - (x.a.y - m.a.y) * e.x) / k, bearingMm: x.widthMm, end: "seat" }];
  }).sort((p, q) => p.atMm - q.atMm);
}

/** Rows of strap along each plane, level, this far up the slope in plan from its eave, broken at openings. */
function roofStraps(setId: string, b: { readonly widthIn: number; readonly mils: number; readonly rowsMm: readonly number[] }, host: RoofHost, members: readonly CfsDeckMember[], openings: readonly RoofOpeningInput[], spacingMm: number): CfsDeckMember[] {
  const out: CfsDeckMember[] = [];
  for (const f of host.facets) {
    const l = Math.hypot(f.plane.rise.x, f.plane.rise.y) || 1;
    const d = { x: f.plane.rise.x / l, y: f.plane.rise.y / l };
    const c = { x: -d.y, y: d.x };
    const dot = (p: Vec2, v: Vec2) => p.x * v.x + p.y * v.y;
    const eave = Math.min(...f.outline.map((p) => dot(p, d)));
    const own = members.filter((m) => m.facetId === f.id && ["rafter", "jack_rafter", "tail_rafter", "trimmer"].includes(m.role));
    b.rowsMm.forEach((row, i) => {
      const u = eave + row;
      const at = own.filter((m) => dot(m.a, d) <= u && dot(m.b, d) >= u).sort((x, y) => dot(x.a, c) - dot(y.a, c));
      const point = (t: number): Vec2 => ({ x: c.x * t + d.x * u, y: c.y * t + d.y * u });
      let from: CfsDeckMember | null = null;
      let last: CfsDeckMember | null = null;
      let n = 0;
      const close = () => {
        if (from && last && from !== last) {
          const [t0, t1] = [dot(from.a, c) - from.widthMm / 2, dot(last.a, c) + last.widthMm / 2];
          out.push(...straps(setId, `X${f.id}-row${i + 1}-${++n}`, b, point(t0), point(t1), { at: f.plane.at, z: f.plane.z, rise: f.plane.rise }, last.dropMm, f.id));
        }
        from = null;
      };
      for (const m of at) {
        const gap = last ? dot(m.a, c) - dot((last as CfsDeckMember).a, c) : 0;
        const mid = last ? point((dot(m.a, c) + dot((last as CfsDeckMember).a, c)) / 2) : null;
        if (last && (gap > spacingMm + m.widthMm || (mid && openings.some((o) => insidePolygon(o.outline, mid))))) close();
        from ??= m;
        last = m;
      }
      close();
    });
  }
  return out;
}
