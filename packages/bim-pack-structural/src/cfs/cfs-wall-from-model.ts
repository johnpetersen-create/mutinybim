// SPDX-License-Identifier: Apache-2.0
import { wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { inputDigest } from "../json-parts";
import { framingSetsByWall, otherWallMaterial } from "../wall-material";
import { framingMemberId, joinsOf, openingsOf } from "../wood-framing/wall-framing-from-model";
import { isComplete, type FramingFinding } from "../wood-framing/wall-framing-members";
import { canRoll, selectedProduct, twiceSelected, type CfsRolling } from "./cfs-catalog";
import { designationKey } from "./cfs-section";
import { designCfsWall, type CfsCoverage, type CfsDesignRow, type CfsOpenItem, type CfsWallDesignRead } from "./cfs-wall-design";
import type { CfsPanel } from "./cfs-wall-systems";
import { frameCfsWall, type CfsBox, type CfsServicePassage, type CfsWallMember } from "./cfs-wall-members";
import { cfsWallFramingIndex, drawnSection, isCfsWall, readCfsWallSettings, trialCfsWallSettings, type CfsWallSettings, type CfsWallSettingsInput } from "./cfs-wall-settings";

/** A steel wall framing set read against its model: members, checks and what is open. Every view goes through here. */

type Elements = Readonly<Record<string, BimElement>>;

export const CFS_S100_RULE = "struct.cfs_member";
export const CFS_IMPLEMENTED = [
  { family: "aisi_s100", edition: "2016", rule: CFS_S100_RULE },
  { family: "aisi_s240", edition: "2015", rule: CFS_S100_RULE },
  { family: "aisi_s400", edition: "2015", rule: CFS_S100_RULE },
] as const;

/** Both records a steel wall is designed under. The first that is missing or not implemented is the answer. */
export function cfsCodeRecord(elements: Readonly<Record<string, BimElement>>): CodeRecordRead {
  const s100 = codeRecordFor(elements, "aisi_s100", CFS_S100_RULE, CFS_IMPLEMENTED);
  const s240 = codeRecordFor(elements, "aisi_s240", CFS_S100_RULE, CFS_IMPLEMENTED);
  return s100.ok && !s240.ok ? s240 : s100;
}

/** Why seismic panels can't be checked: S400 needs a record of its own. Null where there is one, or none is needed. */
const seismicReasonOf = (elements: Elements, settings: CfsWallSettings): string | null => {
  if (!settings.systems?.panels.some((p) => p.basis === "seismic")) return null;
  const s400 = codeRecordFor(elements, "aisi_s400", CFS_S100_RULE, CFS_IMPLEMENTED);
  return s400.ok ? null : s400.reason;
};

export interface PlacedCfsMember extends CfsWallMember { readonly id: string }

export interface CfsWallRead {
  readonly id: string;
  readonly wallId: string | null;
  readonly settings: CfsWallSettings;
  readonly members: readonly PlacedCfsMember[];
  readonly findings: readonly FramingFinding[];
  /** The wall could be framed: nothing about its geometry was left out. Says nothing of strength. */
  readonly complete: boolean;
  readonly engineering: CfsWallDesignRead["engineering"];
  readonly items: readonly CfsOpenItem[];
  /** The bracing panels stated for it, in the wall's own frame. */
  readonly panels: readonly CfsPanel[];
  readonly coverage: readonly CfsCoverage[];
  /** What an acceptance would leave unsettled, in words. */
  readonly unresolved: readonly string[];
  readonly bracedMm: number;
  readonly studMm: number;
  readonly passages: readonly CfsServicePassage[];
  readonly code: CodeRecordRead;
  readonly design: readonly CfsDesignRow[];
  /** What the recorded acceptance says: none, still true, or out of date. */
  readonly choice: "none" | "current" | "stale";
  /** The reason given for accepting it with something open. */
  readonly despite: string | null;
  readonly digest: string;
  readonly rolling: readonly { readonly designation: string; readonly rolling: CfsRolling }[];
  readonly dependsOn: readonly string[];
  readonly baseMm: number;
  /** From the wall's own frame to plan. */
  readonly toPlan: (u: number, v: number) => Vec2;
}

const NOT_SHARED = "this copy shares the drawing only. Its loads, products and checks, if any, stay with the owner";
const memo = new WeakMap<BimElement, { elements: Elements; units: UnitSystem | undefined; read: CfsWallRead }>();

export function cfsWallOf(elements: Elements, el: BimElement, units?: UnitSystem): CfsWallRead | null {
  if (!isCfsWall(el)) return null;
  const hit = memo.get(el);
  if (hit && hit.elements === elements && hit.units === units) return hit.read;
  const read = compute(elements, el, units);
  memo.set(el, { elements, units, read });
  return read;
}

/** The same set with other settings, worked out and not stored: to compare options. */
export function cfsWallTrial(elements: Elements, el: BimElement, settings: CfsWallSettingsInput, units?: UnitSystem): CfsWallRead | { readonly refused: string } {
  const trial = trialCfsWallSettings(settings);
  return "refused" in trial ? trial : compute(elements, el, units, { settings: trial, problems: [] });
}

const designs = new WeakMap<BimElement, { readonly digest: string; readonly codeReason: string | null; readonly seismicReason: string | null; readonly designed: ReturnType<typeof designCfsWall> }>();
function compute(elements: Elements, el: BimElement, units: UnitSystem | undefined, trial?: ReturnType<typeof readCfsWallSettings>): CfsWallRead {
  const { settings, problems } = trial ?? readCfsWallSettings(el);
  const code = cfsCodeRecord(elements);
  const findings: FramingFinding[] = problems.map((p, i) => ({ code: "bad-setting", severity: "error", subject: String(i), message: `A stored steel framing setting can't be read: ${p}.` }));
  const base = {
    id: el.id, wallId: settings.wallId, settings, code, members: [], design: [], items: [], panels: [], coverage: [], unresolved: ["the wall is not framed"], engineering: "none" as const, choice: "none" as const, despite: null, digest: "", rolling: [], passages: [], bracedMm: 0, studMm: 0, baseMm: 0,
    toPlan: (u: number, v: number): Vec2 => ({ x: u, y: v }), dependsOn: [...(settings.wallId ? [settings.wallId] : []), ...codeRecordIds(elements, "aisi_s100"), ...codeRecordIds(elements, "aisi_s240"), ...codeRecordIds(elements, "aisi_s400")],
  };
  const fail = (why: string, message: string, more: readonly string[] = []): CfsWallRead => {
    const all: FramingFinding[] = [...findings, { code: why, severity: "error", message }];
    return { ...base, findings: all, complete: false, dependsOn: [...base.dependsOn, ...more] };
  };
  if (!settings.wallId) return fail("no-wall", "This steel framing names no wall.");
  const wall = elements[settings.wallId];
  if (wall?.kind !== "wall") return fail("wall-missing", `Wall ${settings.wallId} is not in the model. Delete this steel framing or point it at a wall.`);
  if (!settings.layout) return fail("no-layout", "State the steel framing's stud, track, spacing and bearing classification.");
  const twice = twiceSelected(settings.products);
  if (twice.length) return fail("product-twice", `Not framed: two selected products stand for ${twice.join(", ")}. Select one.`);
  const conflict = otherWallMaterial(elements, wall.id, "steel");
  if (conflict) return fail(`framed-in-${conflict.material}`, `Not framed: ${conflict.words}.`, conflict.setIds);
  const first = cfsWallFramingIndex(elements).get(wall.id)?.setIds[0];
  if (first && first !== el.id) return fail("duplicate-set", `Wall ${wall.id} is already framed by ${first}. This set frames nothing: delete it.`, [first]);
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0) || (wall.placement && wall.placement.kind !== "line")) return fail("unsupported-wall", `Wall ${wall.id} is not a straight wall: not framed.`);
  const profile = wallBodyProfile(wall);
  const p0 = profile?.[0];
  if (p0 && profile.some((p) => Math.abs(p.baseMm - p0.baseMm) > 0.5 || Math.abs(p.topMm - p0.topMm) > 0.5)) return fail("unsupported-profile", `Wall ${wall.id} has a sloped or stepped top or base: not framed.`);
  const heightMm = p0 ? p0.topMm - p0.baseMm : wall.height;
  const baseMm = p0?.baseMm ?? 0;

  const openings = openingsOf(elements, wall as Parameters<typeof openingsOf>[1]);
  const known = new Set(openings.map((o) => o.id));
  const named = [...Object.keys(settings.layout.openings), ...Object.keys(settings.design?.headerPlf ?? {}), ...Object.keys(settings.design?.headerServicePlf ?? {})];
  for (const id of new Set(named)) {
    if (id !== "*" && !known.has(id)) findings.push({ code: "orphan-override", severity: "warning", openingId: id, message: `The steel framing names opening ${id}, which is no longer in wall ${wall.id}.` });
  }
  const joins = joinsOf(elements, wall as Parameters<typeof joinsOf>[1]);
  // The tracks are wider than the studs, so the wall runs through or stops by half its neighbour over the tracks.
  const result = frameCfsWall({ lengthMm: length, heightMm, thicknessMm: wall.thickness, openings, start: joins.start, end: joins.end, tees: joins.tees, layout: settings.layout, section: (d) => drawnSection(settings, d), ...(units ? { unitSystem: units } : {}) });
  findings.push(...result.findings);
  const cos = dx / length;
  const sin = dy / length;
  const members = result.members.map((m) => ({ ...m, id: framingMemberId(el.id, m.key) }));

  // Everything the members, their loads and what they stand between are worked out from.
  const digest = inputDigest([settings.layout, { ...settings.design, acceptedFor: undefined, acceptedDespite: undefined }, settings.products, settings.fasteners, length, heightMm, baseMm, wall.thickness, openings, joins.start, joins.end, joins.tees, code.ok ? code.record.edition : code.state, ...(settings.systems ? [settings.systems] : []), ...(seismicReasonOf(elements, settings) ? ["no S400"] : [])]);
  // The design is most of the work. With the set and all of that unchanged it is the same design, whatever else in the model was edited.
  const codeReason = code.ok ? null : code.reason;
  const seismicReason = seismicReasonOf(elements, settings);
  const had = trial ? undefined : designs.get(el);
  const designed = had && had.digest === digest && had.codeReason === codeReason && had.seismicReason === seismicReason ? had.designed : designCfsWall(settings, result.members, openings, result.rowsMm, codeReason, seismicReason, { lengthMm: length, heightMm });
  if (!trial) designs.set(el, { digest, codeReason, seismicReason, designed });
  const design = designed.rows;
  for (const key of designed.orphans) findings.push({ code: "orphan-member", severity: "warning", subject: key, message: `The steel design names member ${key}, which this wall no longer has.` });
  const accepted = settings.design?.acceptedFor;
  const choice = !accepted ? "none" : accepted === digest ? "current" : "stale";
  if (choice === "stale") findings.push({ code: "choice-stale", severity: "warning", message: `The steel sizes of wall ${wall.id} were accepted for other loads or geometry. Check them again.` });
  const framed = isComplete(findings);
  for (const row of design) {
    if (row.status === "over") findings.push({ code: "design-over", severity: "error", subject: row.target, message: `${row.target} (${row.designation}) is over its strength: ${row.why}.` });
    else if (row.status === "not_checked") findings.push({ code: "design-open", severity: "warning", subject: row.target, message: `${row.target} (${row.designation}) is not fully checked: ${row.why}` });
  }
  const openItems = designed.items.filter((i) => i.status === "open");
  if (settings.design && openItems.length) findings.push({ code: "design-separate", severity: "warning", subject: "separately", message: `Not worked out here, and nobody says where it is: ${openItems.map((i) => i.label.toLowerCase()).join("; ")}.` });
  if (settings.design && !settings.design.bracing && result.rowsMm.length) findings.push({ code: "bridging-not-counted", severity: "info", message: "Bridging is drawn and braces nothing in the checks: its strength, stiffness and anchorage are not stated." });
  const unresolved = [
    ...(framed ? [] : [`framing incomplete: ${findings.find((f) => f.severity === "error" || f.incomplete)?.message ?? "see its findings"}`]),
    ...(settings.design ? [] : [settings.drawingOnly ? NOT_SHARED : "no loads are stated"]), ...design.filter((r) => r.status !== "ok").map((r) => `${r.target}: ${r.why}`), ...openItems.map((i) => `${i.label}: ${i.why}`),
    // A product nobody compared with its maker's document has a size and a strength nobody confirmed.
    ...settings.products.filter((x) => x.selected && x.status === "unverified" && members.some((m) => m.designation === designationKey(x.designation))).map((x) => `The selected product for ${x.designation} is not verified against its maker's document`),
  ];
  const despite = settings.design?.acceptedDespite ?? null;
  if (choice === "current" && unresolved.length) findings.push({ code: "accepted-open", severity: "warning", message: `Accepted with ${unresolved.length} items open. Reason given: ${despite ?? "none"}` });
  if (!settings.design) findings.push({ code: "no-loads", severity: "info", message: settings.drawingOnly ? `Steel framing of wall ${wall.id}: ${NOT_SHARED}.` : `No loads are stated for wall ${wall.id}'s steel framing, so its strength is not checked.` });

  const used = [...new Set(members.filter((m) => m.role !== "strap").map((m) => m.designation))].sort();
  const machine = settings.rollFormer;
  const rolling = machine ? used.map((d) => ({ designation: d, rolling: canRoll(d, settings.design?.fyKsi, machine, settings.products) })) : [];
  for (const d of new Set(settings.products.filter((x) => x.selected).map((x) => designationKey(x.designation)))) {
    if (selectedProduct(settings.products, d)?.status === "unverified") findings.push({ code: "product-unverified", severity: "info", subject: d, message: `The selected product for ${d} is not verified against its maker's document.` });
  }
  const generic = settings.products.length ? used.filter((d) => !selectedProduct(settings.products, d)) : [];
  if (generic.length) findings.push({ code: "generic-section", severity: "info", message: `No product is selected for ${generic.join(", ")}: the generic section is used.` });
  const maker = machine?.machine ?? "The roll former";
  for (const r of rolling) {
    if (r.rolling.answer === "cannot") findings.push({ code: "cannot-roll", severity: "warning", subject: r.designation, message: `${maker} can't make ${r.designation}: ${r.rolling.reasons.join(", ")}.` });
    else if (r.rolling.answer === "unverified") findings.push({ code: "rolling-unverified", severity: "info", subject: r.designation, message: `Whether ${maker} makes ${r.designation} is not verified.` });
  }
  const neighbours = joins.met.flatMap((id) => [id, ...(framingSetsByWall(elements).get(id) ?? []).map((s) => s.id), ...(cfsWallFramingIndex(elements).get(id)?.setIds ?? [])]);
  return {
    ...base, members, findings, complete: framed, design, items: designed.items, panels: designed.panels, coverage: designed.coverage, engineering: designed.engineering === "complete" && unresolved.length ? "open" : designed.engineering, unresolved, choice, despite, digest, rolling, passages: result.passages, bracedMm: result.bracedMm, studMm: result.studMm, baseMm,
    dependsOn: [...new Set([...base.dependsOn, ...openings.map((o) => o.id), ...neighbours])].filter((id) => id !== el.id),
    toPlan: (u, v) => ({ x: wall.start.x + cos * u - sin * v, y: wall.start.y + sin * u + cos * v }),
  };
}

export interface CfsStrapSolid { readonly outline: readonly Vec2[]; readonly z0: number; readonly z1: number; readonly tilt0: { readonly at: Vec2; readonly rise: Vec2 }; readonly tilt1: { readonly at: Vec2; readonly rise: Vec2 } }

/** Each diagonal strap to cut: its length between the corners of its bay, without what laps the gussets or chords. */
export function cfsStrapPieces(read: CfsWallRead): readonly { readonly designation: string; readonly lengthMm: number; readonly count: number; readonly weightLbPerFt: number }[] {
  const [bottom, top] = [read.members.find((m) => m.role === "bottom_track"), read.members.find((m) => m.role === "top_track")];
  if (!bottom || !top) return [];
  return read.settings.straps.filter((s) => s.toMm > s.fromMm).map((s) => ({ designation: `${s.widthIn} x ${s.thicknessIn} in strap`, lengthMm: Math.hypot(s.toMm - s.fromMm, top.z1 - bottom.z0), count: 2 * s.faces, weightLbPerFt: (s.widthIn * s.thicknessIn * 490) / 144 }));
}

/** The diagonal straps of each braced bay, one each way on each strapped face, from the bottom track to the top one. */
export function cfsStrapSolids(read: CfsWallRead): readonly CfsStrapSolid[] {
  const [bottom, top] = [read.members.find((m) => m.role === "bottom_track"), read.members.find((m) => m.role === "top_track")];
  if (!bottom || !top) return [];
  return read.settings.straps.flatMap((s) => {
    const [L, tall, t] = [s.toMm - s.fromMm, top.z1 - bottom.z0, s.thicknessIn * 25.4];
    if (!(L > 0) || !(tall > s.widthIn * 50.8)) return [];
    // Its whole width stays between the tracks' outer faces, so it runs a little flatter than the bay's corners.
    let H = tall;
    for (let turn = 0; turn < 20; turn++) H = tall - (s.widthIn * 25.4 * Math.hypot(L, H)) / L;
    if (!(H > 0)) return [];
    const half = (tall - H) / 2;
    const run = read.toPlan(1, 0);
    const from = read.toPlan(0, 0);
    const along = { x: run.x - from.x, y: run.y - from.y };
    // Each way sits in front of the other, so the two don't share space where they cross.
    return (s.faces === 2 ? [1, -1] : [1]).flatMap((side) => [1, -1].map((way, k): CfsStrapSolid => {
      const [v0, v1] = [side === 1 ? bottom.v1 + k * t : bottom.v0 - (k + 1) * t, side === 1 ? bottom.v1 + (k + 1) * t : bottom.v0 - k * t];
      const at = read.toPlan(way === 1 ? s.fromMm : s.toMm, 0);
      const rise = { x: (along.x * way * H) / L, y: (along.y * way * H) / L };
      const z = read.baseMm + bottom.z0 + half;
      return { outline: [read.toPlan(s.fromMm, v0), read.toPlan(s.toMm, v0), read.toPlan(s.toMm, v1), read.toPlan(s.fromMm, v1)], z0: z - half, z1: z + half, tilt0: { at, rise }, tilt1: { at, rise } };
    }));
  });
}

/** A member's boxes as plan outlines with heights over the wall's base. */
export function cfsSolids(read: CfsWallRead): { readonly outline: readonly Vec2[]; readonly z0: number; readonly z1: number; readonly key: string }[] {
  const at = (b: CfsBox) => [read.toPlan(b.u0, b.v0), read.toPlan(b.u1, b.v0), read.toPlan(b.u1, b.v1), read.toPlan(b.u0, b.v1)];
  return read.members.flatMap((m) => m.boxes.map((b) => ({ key: m.key, outline: at(b), z0: read.baseMm + b.z0, z1: read.baseMm + b.z1 })));
}
