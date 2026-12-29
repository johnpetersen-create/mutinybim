// SPDX-License-Identifier: Apache-2.0
import { levelOf, surfaceFaceRow, type BimElement } from "@permitzip/bim-kernel";
import {
  CFS_FLOOR_CATEGORY, CFS_FLOOR_CLASS, CFS_ROOF_CATEGORY, CFS_ROOF_CLASS, cfsDeckCutList, cfsDeckDesignValues, cfsDeckFasteners, cfsDeckIndex, cfsDeckKind, cfsDeckOf, cfsDeckTakeoff, cfsDeckValues, otherHostMaterial, planCfsDeckSave, planCfsDeckUnsave, readCfsDeckSettings, savedCfsDeckPartIds,
  type CfsCheck, type CfsDeckCutRow, type CfsDeckFastenerRow, type CfsDeckItem, type CfsDeckKind, type CfsDeckSupportLoad, type CfsFloorSettingsInput, type CfsRoofSettingsInput, type CfsTakeoffRow,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.steelFloor / steelFloorOf / steelFloors / acceptSteelFloor / saveSteelFloor / unsaveSteelFloor, and the
 * same six for steelRoof: cold-formed steel floor and roof framing.
 *
 * A set frames one floor or roof with the sections, spacing and supports the engineer states. Members and checks are
 * worked out on every read. Laying a floor out approves nothing: only acceptSteelFloor records that someone did.
 */

export interface SteelFloorSpec {
  /** The floor to frame. Its underside is the top of the joists. */
  readonly floor: string;
  readonly layout?: CfsFloorSettingsInput["layout"];
  /** In place of layout: steel trusses a supplier designed, already placed. They are checked for fit and against what their drawings state. */
  readonly trusses?: CfsFloorSettingsInput["trusses"];
  /** Loads, material, bracing and connection strengths, each with its source. Without it nothing is checked. */
  readonly design?: CfsFloorSettingsInput["design"];
  readonly products?: CfsFloorSettingsInput["products"];
  readonly rollFormer?: CfsFloorSettingsInput["rollFormer"];
  /** Screws to count for buying: how many at each kind of joint, and the waste. */
  readonly fasteners?: CfsFloorSettingsInput["fasteners"];
  /** Change this set; leave out to create one. */
  readonly id?: string;
}
export interface SteelRoofSpec {
  /** The roof to frame. The underside of its deck is the top of the rafters. */
  readonly roof: string;
  readonly layout?: CfsRoofSettingsInput["layout"];
  /** In place of layout: steel trusses a supplier designed, already placed. */
  readonly trusses?: CfsRoofSettingsInput["trusses"];
  readonly design?: CfsRoofSettingsInput["design"];
  readonly products?: CfsRoofSettingsInput["products"];
  readonly rollFormer?: CfsRoofSettingsInput["rollFormer"];
  readonly fasteners?: CfsRoofSettingsInput["fasteners"];
  readonly id?: string;
}

export interface SteelDeckMember {
  readonly key: string; readonly id: string; readonly role: string; readonly designation: string; readonly lengthMm: number; readonly slope: number;
  /** The member it is a ply of, which design.members loads by. */
  readonly beam: string; readonly plies: number; readonly openingId: string | null;
  readonly from: { readonly x: number; readonly y: number }; readonly to: { readonly x: number; readonly y: number }; readonly topMm: number; readonly bottomMm: number;
  /** What carries it, where along it, and how: on a seat of a known length, hung in a connection, or not stated. */
  readonly supports: readonly { readonly id: string; readonly atMm: number; readonly bearingMm: number; readonly end: "seat" | "hung" | "unstated" }[];
  /** Middles of the punchouts in its web, mm from "from". */
  readonly punchoutsMm: readonly number[];
  /** The check row or separate item that speaks for it. */
  readonly by: string;
}
export interface SteelDeckInfo {
  readonly id: string;
  readonly hostId: string | null;
  /** The framing could be laid out. Says nothing of its strength: read engineering for that. */
  readonly complete: boolean;
  /** The recorded editions it was worked out under. Null where none is usable, or none is needed. */
  readonly editions: { readonly s100: string | null; readonly s240: string | null; readonly s400: string | null };
  /** none: no loads stated. open: something is unchecked or unsettled. over: something fails. complete: every member, connection and item is settled. */
  readonly engineering: "none" | "open" | "over" | "complete";
  readonly members: readonly SteelDeckMember[];
  /** Supplier trusses in place of members: what each bearing sits on. */
  readonly trusses: readonly { readonly part: string; readonly mark: string; readonly spanMm: number; readonly plies: number; readonly supplier: string | null; readonly bearings: readonly { readonly id: string; readonly on: string | null }[] }[];
  readonly openings: readonly { readonly id: string; readonly headerPlies: number; readonly trimmerPlies: number }[];
  readonly cutList: readonly CfsDeckCutRow[];
  readonly takeoff: readonly CfsTakeoffRow[];
  /** Screws by joint, for buying. A joint nobody stated screws for has null counts. Empty with no fasteners stated. The deck's own are not in it. */
  readonly screws: readonly CfsDeckFastenerRow[];
  readonly code: string;
  readonly design: readonly { readonly target: string; readonly designation: string; readonly members: readonly string[]; readonly governs: string; readonly spansFt: readonly number[]; readonly status: "ok" | "over" | "not_checked"; readonly worst: number | null; readonly why: string; readonly checks: readonly CfsCheck[]; readonly reactions: readonly { readonly id: string; readonly mostLb: number; readonly leastLb: number; readonly upliftLb: number }[] }[];
  readonly separate: readonly CfsDeckItem[];
  /** What the framing brings to each wall, beam and post foot. */
  readonly supportLoads: readonly CfsDeckSupportLoad[];
  readonly unresolved: readonly string[];
  readonly acceptance: { readonly state: "current" | "stale"; readonly despite: string | null } | null;
  /** Saved as parts, and whether those still match. */
  readonly saved: boolean; readonly stale: boolean;
  readonly rolling: readonly { readonly designation: string; readonly answer: "can" | "cannot" | "unverified" | "unknown"; readonly reasons: readonly string[] }[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string }[];
}

const FLOOR_SPEC = knownOptionKeys<SteelFloorSpec>({ floor: true, layout: true, trusses: true, design: true, products: true, rollFormer: true, fasteners: true, id: true });
const ROOF_SPEC = knownOptionKeys<SteelRoofSpec>({ roof: true, layout: true, trusses: true, design: true, products: true, rollFormer: true, fasteners: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };

/** A set by its own id, or by the floor or roof it frames. */
function setOf(ctx: ScriptContext, call: string, kind: CfsDeckKind, id: string): BimElement {
  const elements = elementsOf(ctx);
  const el = elements[id];
  const own = cfsDeckKind(el) === kind ? el : elements[cfsDeckIndex(elements).get(id)?.[0] ?? ""];
  return own && cfsDeckKind(own) === kind ? own : fail(call, `there is no steel ${kind} framing set ${id}, and no ${kind} of that id framed in steel. Read components in the script's reads.`);
}

function info(ctx: ScriptContext, call: string, el: BimElement): SteelDeckInfo {
  const r = cfsDeckOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${el.id} is not a steel floor or roof framing set.`);
  const by = new Map(r.coverage.map((c) => [c.key, c.where]));
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const point = (p: { readonly x: number; readonly y: number }) => ({ x: round(p.x), y: round(p.y) });
  return {
    id: r.id, hostId: r.hostId, complete: r.complete, engineering: r.engineering, openings: r.openings,
    trusses: r.trusses.map((t) => ({ part: t.partId, mark: t.mark, spanMm: t.spanMm, plies: t.plies, supplier: t.supplier, bearings: t.bearings.map((b) => ({ id: b.id, on: b.on })) })),
    members: r.members.map((m) => ({ key: m.key, id: m.id, role: m.role, designation: m.designation, lengthMm: m.lengthMm, slope: m.slope, beam: m.beam, plies: m.plies, openingId: m.openingId ?? null, punchoutsMm: m.punchoutsMm ?? [], from: point(m.a), to: point(m.b), topMm: round(m.zMax), bottomMm: round(m.zMin), supports: m.supports, by: by.get(m.key) ?? "" })),
    cutList: cfsDeckCutList(r.members), takeoff: cfsDeckTakeoff(r), screws: cfsDeckFasteners(r), code: r.code.ok ? `AISI S100-${r.code.record.edition}` : r.code.reason, editions: r.editions,
    design: r.rows.map((d) => ({ target: d.target, designation: d.designation, members: d.members, governs: d.governs, spansFt: d.spansFt, status: d.status, worst: d.checks.reduce<number | null>((w, c) => (c.ratio === null ? w : Math.max(w ?? 0, c.ratio)), null), why: d.why, checks: d.checks, reactions: d.reactions })),
    separate: r.items, supportLoads: r.supportLoads, unresolved: r.unresolved, acceptance: r.choice === "none" ? null : { state: r.choice, despite: r.despite }, saved: r.saved, stale: r.stale,
    rolling: r.rolling.map((x) => ({ designation: x.designation, ...x.rolling })), findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message })),
  };
}

function frame(ctx: ScriptContext, call: string, hostId: string, id: string | undefined, input: CfsFloorSettingsInput | CfsRoofSettingsInput): string {
  const { kind } = input;
  const elements = elementsOf(ctx);
  const host = elements[hostId];
  if (!host || (kind === "floor" ? host.kind !== "slab" : surfaceFaceRow(host.kind)?.role !== "roof")) return fail(call, `${hostId} is not a ${kind}.`);
  const existing = cfsDeckIndex(elements).get(hostId)?.[0];
  const main = existing ? readCfsDeckSettings(elements[existing] as BimElement).settings.hostId : null;
  if (existing && main !== hostId) fail(call, `${kind} ${hostId} is framed as a joined roof by ${existing}. Change that set through its main roof ${main}, or delete it first.`);
  for (const joined of (input.kind === "roof" ? input.layout?.joined : undefined) ?? []) {
    if (joined === hostId || !elements[joined] || surfaceFaceRow(elements[joined].kind)?.role !== "roof") fail(call, `the joined roof ${joined} is not another roof in the model. Read roofs in the script's reads.`);
    const by = cfsDeckIndex(elements).get(joined)?.find((x) => x !== (id ?? existing));
    if (by) fail(call, `the joined roof ${joined} is already framed by ${by}. Delete that set first.`);
    const wood = otherHostMaterial(elements, joined, "steel");
    if (wood) fail(call, `${wood.words}.`);
  }
  if (existing && id !== undefined && id !== existing) fail(call, `${kind} ${hostId} is already framed by ${existing}. Change that set (leave id out), or delete it first.`);
  const other = otherHostMaterial(elements, hostId, "steel");
  if (other) fail(call, `${other.words}.`);
  const had = elements[id ?? existing ?? ""];
  if (had && cfsDeckKind(had) !== kind) fail(call, `${had.id} is a ${had.kind}, not a steel ${kind} framing set.`);
  if (had && input.trusses && readCfsDeckSettings(had).settings.saved) fail(call, `${had.id} has members saved as parts. Delete them with structural.unsaveSteel${kind === "floor" ? "Floor" : "Roof"} before framing with trusses.`);
  for (const t of input.trusses?.parts ?? []) if (elements[t]?.kind !== "part") fail(call, `truss ${t} is not a placed part. Read parts and part types in the script's reads, and place steel trusses with building.placeWoodTrusses.`);
  // An earlier acceptance stays with the set, so new loads or sizes make it stale instead of dropping it.
  const { acceptedFor, acceptedDespite } = (had ? readCfsDeckSettings(had).settings.design : null) ?? {};
  const encoded = cfsDeckValues((input.design ? { ...input, design: { ...input.design, acceptedFor, acceptedDespite } } : input) as CfsFloorSettingsInput | CfsRoofSettingsInput);
  if ("refused" in encoded) return fail(call, encoded.refused);
  if (had) { ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values }); return had.id; }
  const setId = id ?? ctx.id(kind === "floor" ? "steel-floor" : "steel-roof");
  const levelId = levelOf(elements, host)?.id ?? fail(call, `${kind} ${hostId} has no level.`);
  const ring = ("outline" in host && Array.isArray(host.outline) ? host.outline : "footprint" in host && Array.isArray(host.footprint) ? host.footprint : []) as { x: number; y: number }[];
  const position = ring.length ? { x: ring.reduce((sum, p) => sum + p.x, 0) / ring.length, y: ring.reduce((sum, p) => sum + p.y, 0) / ring.length } : { x: 0, y: 0 };
  ctx.edit({
    type: "create_element", elementId: setId, levelId, kind: "component", category: kind === "floor" ? CFS_FLOOR_CATEGORY : CFS_ROOF_CATEGORY, classId: kind === "floor" ? CFS_FLOOR_CLASS : CFS_ROOF_CLASS,
    placement: { kind: "point", position, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
  } as Parameters<ScriptContext["edit"]>[0]);
  return setId;
}

function accept(ctx: ScriptContext, call: string, kind: CfsDeckKind, id: string, options?: { readonly despite?: string }): void {
  if (options) assertKnownOptions(options, knownOptionKeys<NonNullable<typeof options>>({ despite: true }), call);
  const el = setOf(ctx, call, kind, id);
  const r = cfsDeckOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${id} can't be read.`);
  const { settings, problems } = readCfsDeckSettings(el);
  if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
  if (settings.trusses) return fail(call, `${id} is framed with trusses their supplier designs. Their acceptance is outside this model: record the reviewed drawing as its source.`);
  if (!settings.design) return fail(call, `${id} states no loads.`);
  if (!r.members.length) return fail(call, `${id} frames nothing: ${r.findings.find((f) => f.severity === "error")?.message ?? "see its findings"}`);
  const despite = options?.despite?.trim();
  if (r.unresolved.length && !(despite && despite.length > 9)) {
    const more = r.unresolved.length > 4 ? ` And ${r.unresolved.length - 4} more.` : "";
    fail(call, `${r.unresolved.length} open: ${r.unresolved.slice(0, 4).join(" | ")}.${more} Settle them (design.connections states what each connection is good for, design.separately where something is worked out instead), or give despite with the engineer's reason.`);
  }
  const encoded = cfsDeckDesignValues(kind, { ...settings.design, acceptedFor: r.digest, acceptedDespite: r.unresolved.length ? despite : undefined });
  if ("refused" in encoded) return fail(call, encoded.refused);
  ctx.edit({ type: "set_element_values", elementIds: [el.id], values: encoded.values });
}

function save(ctx: ScriptContext, call: string, kind: CfsDeckKind, id: string): { readonly parts: readonly string[]; readonly replaced: number } {
  const el = setOf(ctx, call, kind, id);
  const elements = elementsOf(ctx);
  const levelId = levelOf(elements, el)?.id ?? fail(call, `${el.id} has no level.`);
  const plan = planCfsDeckSave(elements, el, levelId, unitsOf(ctx));
  if (!plan.ok) return fail(call, plan.reason);
  for (const c of plan.commands) ctx.edit(c);
  return { parts: plan.placed, replaced: plan.replaced.length };
}

function unsave(ctx: ScriptContext, call: string, kind: CfsDeckKind, id: string): { readonly deleted: number } {
  const el = setOf(ctx, call, kind, id);
  const elements = elementsOf(ctx);
  const deleted = savedCfsDeckPartIds(elements, el.id).length;
  if (!deleted && !readCfsDeckSettings(el).settings.saved) return { deleted: 0 };
  for (const c of planCfsDeckUnsave(elements, el)) ctx.edit(c);
  return { deleted };
}
const every = (ctx: ScriptContext, call: string, kind: CfsDeckKind) => Object.values(elementsOf(ctx)).filter((el) => cfsDeckKind(el) === kind).sort((a, b) => (a.id < b.id ? -1 : 1)).map((el) => info(ctx, call, el));

export const steelDecks = {
  /** Frame a floor in cold-formed steel, or rewrite its set. Returns the set's id. */
  steelFloor(ctx: ScriptContext, spec: SteelFloorSpec): string {
    const call = "structural.steelFloor";
    assertKnownOptions(spec, FLOOR_SPEC, call);
    const { floor, id, ...rest } = spec;
    return frame(ctx, call, floor, id, { kind: "floor", hostId: floor, ...rest });
  },
  /** Read a steel floor as the model is now, by its set or its floor. */
  steelFloorOf(ctx: ScriptContext, idOrFloor: string): SteelDeckInfo { return info(ctx, "structural.steelFloorOf", setOf(ctx, "structural.steelFloorOf", "floor", idOrFloor)); },
  /** Every steel floor framing set in the model. */
  steelFloors(ctx: ScriptContext): SteelDeckInfo[] { return every(ctx, "structural.steelFloors", "floor"); },
  /** Record that the floor's sizes are accepted for the loads and geometry as they are now. Refused while anything is open, unless despite gives the reason. */
  acceptSteelFloor(ctx: ScriptContext, idOrFloor: string, options?: { readonly despite?: string }): void { accept(ctx, "structural.acceptSteelFloor", "floor", idOrFloor, options); },
  /** Save a complete steel floor as parts, each its own web, flanges and lips. Saving again replaces only this set's parts. */
  saveSteelFloor(ctx: ScriptContext, idOrFloor: string): { readonly parts: readonly string[]; readonly replaced: number } { return save(ctx, "structural.saveSteelFloor", "floor", idOrFloor); },
  /** Delete a steel floor's saved parts and go back to framing worked out from the floor. */
  unsaveSteelFloor(ctx: ScriptContext, idOrFloor: string): { readonly deleted: number } { return unsave(ctx, "structural.unsaveSteelFloor", "floor", idOrFloor); },

  /** Frame a roof in cold-formed steel, or rewrite its set. Returns the set's id. */
  steelRoof(ctx: ScriptContext, spec: SteelRoofSpec): string {
    const call = "structural.steelRoof";
    assertKnownOptions(spec, ROOF_SPEC, call);
    const { roof, id, ...rest } = spec;
    return frame(ctx, call, roof, id, { kind: "roof", hostId: roof, ...rest });
  },
  /** Read a steel roof as the model is now, by its set or its roof. */
  steelRoofOf(ctx: ScriptContext, idOrRoof: string): SteelDeckInfo { return info(ctx, "structural.steelRoofOf", setOf(ctx, "structural.steelRoofOf", "roof", idOrRoof)); },
  /** Every steel roof framing set in the model. */
  steelRoofs(ctx: ScriptContext): SteelDeckInfo[] { return every(ctx, "structural.steelRoofs", "roof"); },
  /** Record that the roof's sizes are accepted for the loads and geometry as they are now. Refused while anything is open, unless despite gives the reason. */
  acceptSteelRoof(ctx: ScriptContext, idOrRoof: string, options?: { readonly despite?: string }): void { accept(ctx, "structural.acceptSteelRoof", "roof", idOrRoof, options); },
  /** Save a complete steel roof as parts, each its own web, flanges and lips. Saving again replaces only this set's parts. */
  saveSteelRoof(ctx: ScriptContext, idOrRoof: string): { readonly parts: readonly string[]; readonly replaced: number } { return save(ctx, "structural.saveSteelRoof", "roof", idOrRoof); },
  /** Delete a steel roof's saved parts and go back to framing worked out from the roof. */
  unsaveSteelRoof(ctx: ScriptContext, idOrRoof: string): { readonly deleted: number } { return unsave(ctx, "structural.unsaveSteelRoof", "roof", idOrRoof); },
};
