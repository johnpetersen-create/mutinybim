// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  checkMasonryAnchor, checkMasonryFootingDowels, checkMasonryJunction, checkMasonryLintel, checkMasonryLintelAllowable, checkMasonryPlainWall, checkMasonryShearWall, checkMasonryShearWallAllowable, checkMasonryWall, checkMasonryWallAllowable, isMasonryWall, lintelTagPlaces, MASONRY_LINTEL_STYLE_NAME, MASONRY_LINTEL_TAG_STYLE,
  masonryAnchorSchema, masonryFootingDowelSchema, masonryJunctionSchema, masonryLintelAllowableSchema, masonryPlainWallSchema, masonryShearWallAllowableSchema, masonryWallAllowableSchema, MASONRY_WALL_CATEGORY, MASONRY_WALL_CLASS, masonryLintelSchema, masonryModule, masonryShearWallSchema, masonryWallIndex, masonryWallOf, masonryWallSchema, masonryWallValues, otherWallMaterial, readMasonryWallSettings, storedMasonryLayout,
  type MasonryAnchorInput, type MasonryFootingDowelInput, type MasonryJunctionInput, type MasonryLintelAllowableInput, type MasonryPlainWallInput, type MasonryShearWallAllowableInput, type MasonryWallAllowableInput,
  type MasonryCheck, type MasonryJunction, type VeneerQuantities, type MasonryLintelInput, type MasonryOpenItem, type MasonryQuantities, type MasonryResult, type MasonryShearWallInput, type MasonrySupport, type MasonryWallInput, type MasonryWallSettingsInput,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.masonryWall / masonryWallOf / masonryWalls / acceptMasonryWall /
 * masonryCheck: reinforced concrete masonry.
 *
 * A set builds one wall in the units, bars and lintels the engineer states.
 * Its blocks, quantities and checks are worked out on every read. Nothing
 * picks a bar or records an acceptance except the script that says so.
 */

export interface MasonryWallSpec extends MasonryWallSettingsInput {
  /** Change this set; leave out to create one. */
  readonly id?: string;
}

export interface MasonryWallInfo {
  readonly id: string;
  readonly wallId: string | null;
  /** The wall could be laid. Says nothing of its strength: read engineering for that. */
  readonly complete: boolean;
  /** How far the strength work is settled. */
  readonly engineering: "none" | "open" | "over" | "complete";
  /** What isn't worked out here, and where the engineer says it is. */
  readonly separate: readonly MasonryOpenItem[];
  /** Everything an acceptance has to answer for. */
  readonly unresolved: readonly string[];
  /** Why it was accepted with something open. */
  readonly despite: string | null;
  readonly courses: number;
  readonly units: readonly { readonly key: string; readonly kind: string; readonly course: number; readonly fromMm: number; readonly lengthMm: number }[];
  readonly bars: readonly { readonly key: string; readonly role: string; readonly size: number | null; readonly lengthMm: number; readonly openingId: string | null }[];
  readonly lintels: readonly { readonly openingId: string; /** As stated: L1. Null when the lintel has none. */ readonly mark: string | null; readonly clearMm: number; readonly depthMm: number; readonly bearingMm: readonly [number, number]; readonly type: "masonry" | "precast"; readonly inBondBeam: boolean }[];
  readonly bondBeams: readonly { readonly course: number; readonly continuous: boolean; readonly runs: number }[];
  /** Movement joints: their middles from the wall's first face. */
  readonly joints: readonly { readonly key: string; readonly kind: string; readonly atMm: number; readonly widthMm: number }[];
  /** The veneer on its side: its own quantities, never in the wall's. Null without one. */
  readonly veneer: VeneerQuantities | null;
  /** Where a published guide would have movement joints, beside the ones laid. Advice: it lays and settles nothing. Null where nothing is laid. */
  readonly jointAdvice: { readonly mostMm: number; readonly longestMm: number; readonly over: readonly { readonly fromMm: number; readonly toMm: number }[]; readonly stepsAtMm: readonly number[]; readonly horizontalSteelIn2PerFt: number; readonly source: string } | null;
  /** Whether the masonry over each lintel could arch, by published conditions of geometry. Advice: the thrust is never worked out and no lintel's load is reduced. */
  readonly arching: readonly { readonly openingId: string; readonly state: "not_possible" | "thrust_open"; readonly why: readonly string[]; readonly spanMm: number; readonly needOverMm: number; readonly overMm: number; readonly besideMm: readonly [number, number]; readonly triangleLb: number | null; readonly source: string }[];
  /** How it is joined to each wall it meets. `laid` false: only described, so no bar or joint is there. */
  readonly junctions: readonly MasonryJunction[];
  readonly quantities: MasonryQuantities;
  readonly support: MasonrySupport;
  readonly code: string;
  readonly design: readonly { readonly target: string; readonly status: "ok" | "over" | "not_checked"; readonly worst: number | null; readonly why: string; readonly checks: readonly MasonryCheck[] }[];
  readonly choice: "none" | "current" | "stale";
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string }[];
}

const SPEC = knownOptionKeys<MasonryWallSpec>({ wallId: true, layout: true, design: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };

function setElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isMasonryWall(el) ? el : fail(call, `there is no masonry wall ${id}. Read components in the script's reads.`);
}

function info(ctx: ScriptContext, call: string, el: BimElement): MasonryWallInfo {
  const r = masonryWallOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${el.id} is not a masonry wall.`);
  return {
    id: r.id, wallId: r.wallId, complete: r.complete, courses: r.courses, quantities: r.quantities, support: r.support, choice: r.choice, engineering: r.engineering, separate: r.items, unresolved: r.unresolved, despite: r.despite,
    units: r.units.map((u) => ({ key: u.key, kind: u.kind, course: u.course, fromMm: u.u0, lengthMm: u.u1 - u.u0 })),
    bars: r.bars.map((b) => ({ key: b.key, role: b.role, size: b.size, lengthMm: b.lengthIn * 25.4, openingId: b.openingId ?? null })),
    lintels: r.lintels.map((p) => ({ openingId: p.openingId, mark: p.lintelMark ?? null, clearMm: p.clearIn * 25.4, depthMm: p.depthIn * 25.4, bearingMm: [p.bearingIn[0] * 25.4, p.bearingIn[1] * 25.4], type: p.made.type ?? "masonry", inBondBeam: p.inBondBeam })),
    bondBeams: r.bondBeams.map((b) => ({ course: b.course, continuous: b.continuous, runs: b.runs.length })),
    joints: r.joints.map((j) => ({ key: j.key, kind: j.kind, atMm: (j.u0 + j.u1) / 2 - r.startMm, widthMm: j.u1 - j.u0 })),
    junctions: r.junctions,
    veneer: r.veneer?.quantities ?? null,
    jointAdvice: r.jointAdvice && { mostMm: r.jointAdvice.mostIn * 25.4, longestMm: r.jointAdvice.longestIn * 25.4, over: r.jointAdvice.over.map(([a, b]) => ({ fromMm: a * 25.4, toMm: b * 25.4 })), stepsAtMm: r.jointAdvice.stepsAt.map((x) => x * 25.4), horizontalSteelIn2PerFt: r.jointAdvice.steelIn2PerFt, source: r.jointAdvice.source },
    arching: r.arching.map((a) => ({ openingId: a.openingId, state: a.state, why: a.why, spanMm: a.spanIn * 25.4, needOverMm: a.needOverIn * 25.4, overMm: a.overIn * 25.4, besideMm: [a.besideIn[0] * 25.4, a.besideIn[1] * 25.4] as const, triangleLb: a.triangleLb, source: a.source })),
    code: r.code.ok ? `TMS 402-${r.code.record.edition}` : r.code.reason,
    design: r.design.map((d) => ({ target: d.target, status: d.status, worst: d.result?.worst ?? null, why: d.why, checks: d.result?.checks ?? [] })),
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message })),
  };
}

function parsed<T>(call: string, r: { success: true; data: T } | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } }): T {
  if (r.success) return r.data;
  const i = r.error.issues[0];
  return fail(call, i ? `${i.path.map(String).join(".") || "input"}: ${i.message}` : "the input can't be read.");
}

export type MasonryCheckInput = { readonly wall: MasonryWallInput } | { readonly shearWall: MasonryShearWallInput } | { readonly lintel: MasonryLintelInput }
  /** Allowable stress design: service loads. */
  | { readonly wallAllowable: MasonryWallAllowableInput } | { readonly shearWallAllowable: MasonryShearWallAllowableInput } | { readonly lintelAllowable: MasonryLintelAllowableInput }
  /** Unreinforced, by either method. */
  | { readonly plainWall: MasonryPlainWallInput }
  | { readonly anchor: MasonryAnchorInput } | { readonly footingDowels: MasonryFootingDowelInput } | { readonly junction: MasonryJunctionInput };

export const masonry = {
  /** Build a straight wall in concrete masonry, or rewrite a set by its id. Returns the set's id. */
  masonryWall(ctx: ScriptContext, spec: MasonryWallSpec): string {
    const call = "structural.masonryWall";
    assertKnownOptions(spec, SPEC, call);
    const elements = elementsOf(ctx);
    const wall = elements[spec.wallId];
    if (wall?.kind !== "wall") return fail(call, `${spec.wallId} is not a wall.`);
    const existing = masonryWallIndex(elements).get(wall.id)?.[0]?.id;
    if (existing && spec.id !== undefined && spec.id !== existing) fail(call, `wall ${wall.id} is already built by ${existing}. Change that set (leave id out), or delete it first.`);
    const conflict = otherWallMaterial(elements, wall.id, "masonry");
    if (conflict) fail(call, `${conflict.words}. To mix them, draw the framed part as its own wall on top.`);
    const had = elements[spec.id ?? existing ?? ""];
    if (had && !isMasonryWall(had)) fail(call, `${had.id} is a ${had.kind}, not a masonry wall set.`);
    // An earlier acceptance stays with the set, so new loads or bars make it stale instead of dropping it.
    const was = had ? readMasonryWallSettings(had).settings.design : null;
    const kept = was?.acceptedFor ? { acceptedFor: was.acceptedFor, ...(was.acceptedDespite ? { acceptedDespite: was.acceptedDespite } : {}) } : null;
    const encoded = masonryWallValues({ wallId: spec.wallId, layout: spec.layout, ...(spec.design ? { design: kept && spec.design.acceptedFor === undefined ? { ...spec.design, ...kept } : spec.design } : {}) });
    if ("refused" in encoded) return fail(call, encoded.refused);
    if (had) {
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const id = spec.id ?? ctx.id("masonry-wall");
    const levelId = wall.placement?.kind === "line" ? wall.placement.levelId : (wall as { readonly levelId?: string }).levelId;
    if (!levelId) return fail(call, `wall ${wall.id} has no level.`);
    ctx.edit({
      type: "create_element", elementId: id, levelId, kind: "component", category: MASONRY_WALL_CATEGORY, classId: MASONRY_WALL_CLASS,
      placement: { kind: "point", position: { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** Read a masonry wall as the model is now: units, bars, lintels, quantities, support, checks and findings. */
  masonryWallOf(ctx: ScriptContext, id: string): MasonryWallInfo {
    const call = "structural.masonryWallOf";
    return info(ctx, call, setElement(ctx, call, id));
  },

  /** Every masonry wall set in the model. */
  masonryWalls(ctx: ScriptContext): MasonryWallInfo[] {
    return Object.values(elementsOf(ctx)).filter(isMasonryWall).sort((a, b) => (a.id < b.id ? -1 : 1)).map((el) => info(ctx, "structural.masonryWalls", el));
  },

  /**
   * Record that a masonry wall is accepted for its loads and geometry, and what is under and over it, as they are now.
   * Refused while anything in `unresolved` is open, unless despite gives the engineer's reason. The reason is kept with
   * the wall and what was open is still reported.
   */
  acceptMasonryWall(ctx: ScriptContext, id: string, options?: { readonly despite?: string }): void {
    const call = "structural.acceptMasonryWall";
    if (options) assertKnownOptions(options, knownOptionKeys<NonNullable<typeof options>>({ despite: true }), call);
    const el = setElement(ctx, call, id);
    const r = masonryWallOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${id} can't be read.`);
    const { settings, problems } = readMasonryWallSettings(el);
    if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
    if (!settings.wallId || !settings.layout || !settings.design) return fail(call, `${id} states no loads.`);
    const despite = options?.despite?.trim();
    if (r.unresolved.length && !(despite && despite.length > 9)) {
      const more = r.unresolved.length > 4 ? ` And ${r.unresolved.length - 4} more.` : "";
      fail(call, `${r.unresolved.length} open: ${r.unresolved.slice(0, 4).join(" | ")}.${more} Settle them (design.separately names where something is worked out), or give despite with the engineer's reason.`);
    }
    const encoded = masonryWallValues({ wallId: settings.wallId, layout: storedMasonryLayout(settings.layout), design: { ...settings.design, acceptedFor: r.digest, acceptedDespite: r.unresolved.length ? despite : undefined } });
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: encoded.values });
  },

  /**
   * Tag the lintels of one masonry wall in a section or elevation: mark, size, bearing, reinforcement and the sheet the
   * lintel schedule is on, read from the lintel as laid. A lintel the view already tags is left alone. `styleId` is a tag
   * style of the project; left out, the "Masonry lintel" preset is added once and used. Returns the new tags' ids.
   */
  tagMasonryLintels(ctx: ScriptContext, id: string, options: { readonly view: string; readonly styleId?: string }): string[] {
    const call = "structural.tagMasonryLintels";
    assertKnownOptions(options, knownOptionKeys<typeof options>({ view: true, styleId: true }), call);
    const el = setElement(ctx, call, id);
    const elements = elementsOf(ctx);
    const places = lintelTagPlaces(elements, el.id, options.view) ?? fail(call, `${options.view} is not a section or elevation.`);
    const tagged = new Set(Object.values(elements).flatMap((x) => (x.kind === "drawing_item" && !x.deleted && x.ownerId === options.view && x.tag ? [x.tag.elementId] : [])));
    const open = places.filter((p) => !tagged.has(p.openingId));
    if (!open.length) return [];
    const styleId = options.styleId ?? documents.tagStyles(ctx).find((s) => s.name === MASONRY_LINTEL_STYLE_NAME)?.id ?? documents.tagStyle(ctx, { preset: MASONRY_LINTEL_TAG_STYLE, mask: true });
    const mm = (p: { readonly x: number; readonly y: number }) => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") });
    return open.map((p) => documents.tag(ctx, { view: options.view, element: p.openingId, at: mm(p.at), anchorPoint: mm(p.anchorPoint), leader: true, styleId }));
  },

  /** The nearest sizes on the 8 in masonry module, at or under and at or over the one asked for: a wall height, a length face to face, or an opening. */
  masonryModule(kind: "height" | "length" | "opening", size: Measure, jointIn = 0.375): { readonly under: Measure | null; readonly over: Measure; readonly modules: number; readonly onModule: boolean } {
    const sizeIn = measureIn(size, "in");
    if (!(Number.isFinite(sizeIn) && sizeIn > 0)) return fail("structural.masonryModule", "the size has to be a positive length.");
    const m = masonryModule(kind, sizeIn, jointIn);
    return { under: m.underIn === null ? null : measure("length", m.underIn, "in"), over: measure("length", m.overIn, "in"), modules: m.modules, onModule: m.onModule };
  },

  /** Check one part to TMS 402 as the struct.masonry calcs do: a wall strip, a shear wall segment or a lintel by either method, an unreinforced wall, an anchor bolt, dowels in a footing, or two walls that meet. `edition` is 2016 when left out. */
  masonryCheck(input: MasonryCheckInput): MasonryResult {
    const call = "structural.masonryCheck";
    const r = "wall" in input ? checkMasonryWall(parsed(call, masonryWallSchema.safeParse(input.wall)))
      : "shearWall" in input ? checkMasonryShearWall(parsed(call, masonryShearWallSchema.safeParse(input.shearWall)))
        : "lintel" in input ? checkMasonryLintel(parsed(call, masonryLintelSchema.safeParse(input.lintel)))
          : "wallAllowable" in input ? checkMasonryWallAllowable(parsed(call, masonryWallAllowableSchema.safeParse(input.wallAllowable)))
            : "shearWallAllowable" in input ? checkMasonryShearWallAllowable(parsed(call, masonryShearWallAllowableSchema.safeParse(input.shearWallAllowable)))
              : "lintelAllowable" in input ? checkMasonryLintelAllowable(parsed(call, masonryLintelAllowableSchema.safeParse(input.lintelAllowable)))
                : "plainWall" in input ? checkMasonryPlainWall(parsed(call, masonryPlainWallSchema.safeParse(input.plainWall)))
                  : "anchor" in input ? checkMasonryAnchor(parsed(call, masonryAnchorSchema.safeParse(input.anchor)))
                    : "footingDowels" in input ? checkMasonryFootingDowels(parsed(call, masonryFootingDowelSchema.safeParse(input.footingDowels)))
                      : "junction" in input ? checkMasonryJunction(parsed(call, masonryJunctionSchema.safeParse(input.junction)))
                        : fail(call, "give wall, shearWall, lintel, wallAllowable, shearWallAllowable, lintelAllowable, plainWall, anchor, footingDowels or junction.");
    return "refused" in r ? fail(call, r.refused) : r;
  },
};
