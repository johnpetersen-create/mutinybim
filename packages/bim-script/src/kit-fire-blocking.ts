// SPDX-License-Identifier: Apache-2.0
import type { BimElement, Command } from "@permitzip/bim-kernel";
import { assemblyStale, FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, fireBlockCuts, fireBlockingOf, fireBlockingSets, fireBlockingValues, highestLevelOf, isFireBlocking, planFireBlockingSave, planFireBlockingUnsave, readFireBlockingSettings, type ConcealedSpace, type FireBlockingDecision, type FireBlockingFloor, type FireBlockingScope, type ListedAssembly } from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.fireBlocking / fireBlockingOf / saveFireBlocking /
 * unsaveFireBlocking: residential fireblocking coordination by IRC 2021
 * R302.11 and R302.12, from the wall and floor framing. It cuts a block only
 * where the framing leaves no doubt, asks for the engineer's decision
 * everywhere else, and states no fire-resistance rating.
 */
type SpacePoint = { readonly x: Measure; readonly y: Measure };
type Stated<K extends ConcealedSpace["kind"], Mm extends string> = Omit<Extract<ConcealedSpace, { kind: K }>, Mm>;
type StoredLining = NonNullable<Extract<ConcealedSpace, { kind: "under_stair" }>["linings"]>[number];
type StoredHole = NonNullable<StoredLining["holes"]>[number];
/** What lines the space under a stair: which surfaces, what of, on which side, how far up, the holes in it and how it is put up. */
export type UnderStairLining = Omit<StoredLining, "topMm" | "holes"> & {
  /** Its top over the floor, where it stops short of the stair's underside. */
  readonly top?: Measure;
  readonly holes?: readonly (Omit<StoredHole, "widthMm" | "heightMm"> & { readonly width: Measure; readonly height: Measure })[];
};
/** A concealed space the model doesn't draw. Heights are above the level's floor. */
export type FireBlockingSpace =
  | (Stated<"soffit", "outline" | "underMm" | "topMm"> & { readonly outline: readonly SpacePoint[]; readonly underside: Measure; readonly top?: Measure })
  | Stated<"stringers", never>
  /** The space under a stair, and what lines it (IRC 2021 R302.7). */
  | (Stated<"under_stair", "outline" | "linings"> & { readonly outline?: readonly SpacePoint[]; readonly linings?: readonly UnderStairLining[] })
  | (Stated<"chimney", "outline" | "topMm"> & { readonly outline: readonly SpacePoint[]; readonly top?: Measure })
  /** `back` is a point on its back face: 4 in. of clearance there and 2 in. at its front and sides (R1001.11). */
  | (Stated<"fireplace", "outline" | "topMm" | "back"> & { readonly outline: readonly SpacePoint[]; readonly back: SpacePoint; readonly top: Measure })
  | (Stated<"chase", "outline" | "topMm"> & { readonly outline: readonly SpacePoint[]; readonly top?: Measure })
  | (Stated<"unit_separation", "from" | "to"> & { readonly from: SpacePoint; readonly to: SpacePoint });
export interface FireBlockingSpec extends FireBlockingScope {
  /** At a place's key, or `service:<id>` for how a pipe's or duct's openings are sealed. In a chimney's clearance, a stair's lining or a draftstop: `service:<id>@<place>`, as the check's hint gives it. A linked file's service is `linked:<link>/<GlobalId>`, where the check includes linked models. */
  readonly decisions?: readonly FireBlockingDecision[];
  readonly floors?: readonly FireBlockingFloor[];
  /** Soffits, stringers, the space under a stair, chimneys, chases and the line between two dwelling units. */
  readonly spaces?: readonly FireBlockingSpace[];
  /** Tested or listed assemblies someone supplied, for a rated chase or a service through a rated wall. */
  readonly assemblies?: readonly ListedAssembly[];
  /** The level a new set stands on, whose plan draws its blocks and spaces. The highest of its framing's when left out. */
  readonly level?: string;
  /** Change this set; leave out to create one. */
  readonly id?: string;
}
export interface FireBlockingInfo {
  readonly id: string;
  readonly codeOfRecord: { readonly ok: boolean; readonly text: string };
  readonly complete: boolean;
  readonly places: readonly { readonly at: string; readonly kind: string; readonly closure: "fireblocking" | "draftstopping" | "noncombustible" | "rated" | "lining"; readonly section: string; readonly status: "met" | "blocked" | "input" | "noted"; readonly text: string; readonly spaces: number }[];
  readonly blocks: readonly { readonly id: string; readonly key: string; readonly place: string; readonly wall: string; /** The stair, for a block between its stringers. */ readonly stair?: string; readonly size: string; readonly length: Measure; readonly height: Measure }[];
  readonly cutList: readonly { readonly size: string; readonly length: Measure; readonly count: number }[];
  /** Each stated space under a stair: whether R302.7 applies, the wall faces that look into it, and what covers each surface. */
  readonly underStairs: readonly { readonly stair: string; readonly applies: boolean; readonly boardInches: number; readonly walls: readonly { readonly wall: string; readonly faces: string; readonly area: Measure; readonly access: readonly string[] }[]; readonly surfaces: readonly { readonly surface: string; readonly area: Measure | null; readonly coveredBy: string | null; readonly problem: string | null; /** What of it nothing suitable covers. */ readonly bare: readonly { readonly what: string; readonly area: Measure | null }[]; /** How the board is put up, as stated. R302.7 asks nothing of it. */ readonly attachment: string }[];
    /** Whether the model's walls close the space in, and each gap they leave over 1/2 in. */
    readonly enclosed: boolean; readonly closedBy: readonly string[]; readonly gaps: readonly { readonly kind: string; readonly side: string; readonly length: Measure; readonly missing: Measure; readonly area: Measure | null; readonly ids: readonly string[] }[];
    /** Doors and panels into it. R302.7 asks nothing of the door itself. */
    readonly doors: readonly { readonly id: string; readonly area: Measure }[] }[];
  /** Each listed assembly supplied, and why it is out of date: edited since it was compared, or past its last day. */
  readonly assemblies: readonly { readonly id: string; readonly design: string; readonly outOfDate: readonly string[] }[];
  /** The space round each chimney at a floor or ceiling, and the noncombustible material stated for it. */
  readonly chimneyRings: readonly { readonly place: string; readonly area: Measure; readonly material: string }[];
  /** Laid out beside the joists where the engineer decided "block" at a floor's draftstop place (R302.12). */
  readonly draftstops: readonly { readonly place: string; readonly length: Measure; readonly height: Measure }[];
  /** Face area of the fireblocking material over every place blocked. */
  readonly materialArea: Measure;
  readonly structuralBlocking: number;
  readonly saved: boolean;
  readonly stale: boolean;
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC = knownOptionKeys<FireBlockingSpec>({ framing: true, dwelling: true, material: true, amendments: true, asOf: true, decisions: true, floors: true, spaces: true, assemblies: true, level: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const m2 = (v: number) => measure("area", Math.round(v) / 1e6, "m2");
const mm = (v: number) => measure("length", Math.round(v * 10) / 10, "mm");
const toMm = (v: Measure, what: string): number => { try { return Math.round(measureIn(v, "mm") * 10) / 10; } catch (e) { return fail("structural.fireBlocking", `${what}: ${e instanceof Error ? e.message : String(e)}`); } };
const pair = (p: SpacePoint, what: string): [number, number] => [toMm(p.x, `${what} x`), toMm(p.y, `${what} y`)];
function storedLining({ top, holes, ...l }: UnderStairLining, what: string): StoredLining {
  return { ...l, ...(top ? { topMm: toMm(top, `${what}.top`) } : {}), ...(holes ? { holes: holes.map(({ width, height, ...h }, i) => ({ ...h, widthMm: toMm(width, `${what}.holes[${i}].width`), heightMm: toMm(height, `${what}.holes[${i}].height`) })) } : {}) };
}
function storedSpace(s: FireBlockingSpace, i: number): ConcealedSpace {
  const what = `spaces[${i}]`;
  if (s.kind === "stringers") return s;
  if (s.kind === "under_stair") { const { outline, linings, ...rest } = s; return { ...rest, ...(linings ? { linings: linings.map((l, k) => storedLining(l, `${what}.linings[${k}]`)) } : {}), ...(outline ? { outline: outline.map((p, k) => pair(p, `${what}.outline[${k}]`)) } : {}) }; }
  if (s.kind === "unit_separation") return { ...s, from: pair(s.from, `${what}.from`), to: pair(s.to, `${what}.to`) };
  if (s.kind === "fireplace") { const { outline, back, top, ...rest } = s; return { ...rest, outline: outline.map((p, k) => pair(p, `${what}.outline[${k}]`)), back: pair(back, `${what}.back`), topMm: toMm(top, `${what}.top`) }; }
  const { outline, top, ...rest } = s;
  const shared = { outline: outline.map((p, k) => pair(p, `${what}.outline[${k}]`)), ...(top ? { topMm: toMm(top, `${what}.top`) } : {}) };
  if (rest.kind !== "soffit") return { ...rest, ...shared };
  const { underside, ...soffit } = rest;
  return { ...soffit, ...shared, underMm: toMm(underside, `${what}.underside`) };
}
function setElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isFireBlocking(el) ? el : fail(call, `there is no fire blocking set ${id}. Read components in the script's reads.`);
}
function info(ctx: ScriptContext, el: BimElement): FireBlockingInfo {
  const r = fireBlockingOf(elementsOf(ctx), el) ?? fail("structural.fireBlockingOf", `${el.id} is not a fire blocking set.`);
  return {
    id: r.id, complete: r.complete, saved: r.saved, stale: r.stale, structuralBlocking: r.structuralBlocking,
    codeOfRecord: { ok: r.record.ok, text: r.record.ok ? `IRC ${r.record.record.edition} (${r.record.record.source})` : r.record.reason },
    places: r.places.map((p) => ({ at: p.key, kind: p.kind, closure: p.closure, section: p.section, status: p.status, text: p.text, spaces: p.spaces })),
    blocks: r.blocks.map((b) => ({ id: b.id, key: b.key, place: b.place, wall: b.wallId, ...(b.stairId ? { stair: b.stairId } : {}), size: b.size, length: mm(b.lengthMm), height: mm(b.z1 - b.z0) })),
    cutList: fireBlockCuts(r.blocks).map((c) => ({ size: c.size, length: mm(c.lengthMm), count: c.count })),
    underStairs: r.underStairs.map((u) => ({
      stair: u.stair, applies: u.applies, boardInches: u.requiredIn, walls: u.faces.map((f) => ({ wall: f.wall, faces: f.faces, area: m2(f.areaMm2), access: f.access })),
      surfaces: u.covers.map((c) => ({ surface: c.surface, area: c.areaMm2 === null ? null : m2(c.areaMm2), coveredBy: c.by, problem: c.problem, bare: c.bare.map((b) => ({ what: b.what, area: b.areaMm2 === null ? null : m2(b.areaMm2) })), attachment: c.attachment })),
      enclosed: u.regions.length > 0 && u.regions.every((x) => x.enclosed), closedBy: [...new Set(u.regions.flatMap((x) => x.walls))],
      gaps: u.regions.flatMap((x) => x.gaps).map((g) => ({ kind: g.kind, side: g.side, length: mm(g.lengthMm), missing: mm(g.missingMm), area: g.areaMm2 === null ? null : m2(g.areaMm2), ids: g.ids })),
      doors: u.doors.map((d) => ({ id: d.id, area: m2(d.areaMm2) })),
    })),
    assemblies: r.settings.assemblies.map((a) => ({ id: a.id, design: a.design, outOfDate: assemblyStale(a, r.settings.scope?.asOf) })),
    chimneyRings: r.chimneyRings.map((c) => ({ place: c.place, area: m2(c.areaMm2), material: c.material })),
    draftstops: r.draftstops.map((d) => ({ place: d.place, length: mm(d.lengthMm), height: mm(d.top - d.under) })),
    materialArea: m2(r.materialFaceMm2),
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
  };
}
const edits = (ctx: ScriptContext, commands: readonly Command[]) => { for (const c of commands) ctx.edit(c as Parameters<ScriptContext["edit"]>[0]); };

export const fireBlocking = {
  /** State a fire blocking set: the framing it coordinates, what the building is, the material, and what was decided where the model can't settle it. With the id of a set, rewrites it. Returns its id. */
  fireBlocking(ctx: ScriptContext, spec: FireBlockingSpec): string {
    const call = "structural.fireBlocking";
    assertKnownOptions(spec, SPEC, call);
    const { decisions, floors, spaces, assemblies, level, id: given, ...scope } = spec;
    const elements = elementsOf(ctx);
    const had = given === undefined ? undefined : elements[given];
    // A listing changed without being compared again keeps its old comparison, which then reads as out of date.
    const before = had && isFireBlocking(had) ? readFireBlockingSettings(had).settings.assemblies : [];
    const encoded = fireBlockingValues({ had: before, scope, ...(decisions ? { decisions } : {}), ...(floors ? { floors } : {}), ...(spaces ? { spaces: spaces.map(storedSpace) } : {}), ...(assemblies ? { assemblies } : {}) });
    if ("refused" in encoded) return fail(call, encoded.refused);
    if (had) {
      if (!isFireBlocking(had)) fail(call, `${had.id} is a ${had.kind}, not a fire blocking set.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const at = spec.framing.map((f) => elements[f]).find((e) => e?.kind === "component" && e.placement?.kind === "point");
    if (at?.kind !== "component" || at.placement?.kind !== "point") return fail(call, "framing names no wall, floor or roof framing set in the model. Frame it first, and read components.");
    const id = given ?? ctx.id("fire-blocking");
    ctx.edit({
      type: "create_element", elementId: id, levelId: level ?? highestLevelOf(elements, spec.framing) ?? at.placement.levelId, kind: "component", category: FIRE_BLOCKING_CATEGORY, classId: FIRE_BLOCKING_CLASS,
      placement: { kind: "point", position: at.placement.position, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read a set: each place and how it is met, the blocks and their cut list, what is left to decide, and findings. */
  fireBlockingOf(ctx: ScriptContext, id: string): FireBlockingInfo { return info(ctx, setElement(ctx, "structural.fireBlockingOf", id)); },
  /** Every fire blocking set in the model. */
  fireBlockingSets(ctx: ScriptContext): FireBlockingInfo[] { return fireBlockingSets(elementsOf(ctx)).map((el) => info(ctx, el)); },
  /** Save the blocks as parts a person owns. Saving again replaces the ones this set saved, and nothing else. Returns the parts' ids. */
  saveFireBlocking(ctx: ScriptContext, id: string): readonly string[] {
    const call = "structural.saveFireBlocking";
    const plan = planFireBlockingSave(elementsOf(ctx), setElement(ctx, call, id));
    if (!plan.ok) return fail(call, plan.reason);
    edits(ctx, plan.commands);
    return plan.placed;
  },
  /** Delete the parts a set saved, and work its blocks out from the framing again. */
  unsaveFireBlocking(ctx: ScriptContext, id: string): void { edits(ctx, planFireBlockingUnsave(elementsOf(ctx), setElement(ctx, "structural.unsaveFireBlocking", id))); },
};
