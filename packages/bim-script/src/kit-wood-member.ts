// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  asce7EditionOf, chooseStudPack, floorLiveReduction, FRAMING_KEYS, framingSetsByWall, gravityTransferOf, isGravityTransfer, isRefused, loadCombinations, ndsBasisOf, ndsCodeOfRecord,
  pathMemberGeometry, pathMemberKeys, readFramingSettings, roofLiveReduction, runWoodBeamColumn, runWoodMember, structuralLoadingStandardOfRecord, studPackValue, runWoodSlopedMember, slopedDesignInput, slopedMemberGeometryOf,
  type DesignMethod, type LoadCombination, type StudPack, type WoodLoadCase as LoadCase,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, framingElement, unitsOf } from "./kit-wall-framing";
import { roofFramingElement } from "./kit-roof-framing";

/**
 * structural.checkWoodMember / checkWoodColumn / designPathMember / proposeStudPacks / setStudPacks /
 * loadCombinations / liveLoadReduction: members designed for more than one span, more than one load
 * case, or axial load with bending.
 *
 * designPathMember takes a member's size, length and supports from the framing and its loads from the
 * gravity path, case by case, so a saved design goes stale when either changes. The engineer states
 * the design values, end conditions, bracing, side pressure and limits. The NDS edition and the ASCE 7
 * edition are the project's confirmed Codes of Record; with either missing, the design is incomplete
 * and says why.
 */

export interface WoodMemberCheckInfo {
  readonly status: "passes" | "fails" | "incomplete" | "refused";
  readonly size: string | null;
  readonly governing: string | null;
  /** Null unless the design ran: a design with something missing has no utilisation. */
  readonly maxUtilisation: number | null;
  readonly checks: readonly { readonly key: string; readonly label: string; readonly utilisation: number; readonly words: string }[];
  /** What is missing, refused or left open, in words. */
  readonly problems: readonly string[];
  readonly steps: readonly { readonly label: string; readonly words: string }[];
  readonly input: Readonly<Record<string, unknown>>;
}

export interface PathMemberDesignInfo extends WoodMemberCheckInfo {
  readonly framing: string;
  readonly memberKey: string;
  readonly path: true;
  readonly missing: readonly string[];
  readonly notes: readonly string[];
}

/** The engineer's own inputs for a member on the path: everything the calc takes except what the framing, the path and the Codes of Record give. */
export type PathMemberDesignSpec = PathDesignInputs & {
  readonly transfer: string;
  /** "pack:<wall>/<pack>", "jack:<wall>/<opening>/start", "king:<wall>/<opening>/end", "stud:<wall>", "post:<id>" or "beam:<id>"; structural.pathMembers lists them. */
  readonly member: string;
};
/** A sloped member, or a rafter pair by its tie, checked with its axial force. */
export interface SlopedMemberDesignInfo extends WoodMemberCheckInfo {
  readonly framing: string;
  readonly memberKey: string;
  readonly sloped: true;
  readonly missing: readonly string[];
  readonly notes: readonly string[];
}
/** The engineer's inputs: struct.wood_sloped_member's own, less what the framing and the Codes of Record give. */
export type SlopedMemberDesignSpec = {
  /** The roof framing set, or its roof. */
  readonly framing: string;
  /** A rafter, jack, hip or valley, or the rafter tie of a pair (structural.roofFraming's keys). */
  readonly member: string;
  readonly method: "ASD" | "LRFD";
  /** The rafter's design values and how it is held; its size comes from the framing. */
  readonly rafter: Readonly<Record<string, unknown>>;
  readonly loads: readonly Readonly<Record<string, unknown>>[];
  readonly load_source: string;
  /** For a pair: the tie's values, how it is held and its connection. */
  readonly tie?: Readonly<Record<string, unknown>>;
  /** For a pair with collar ties: the collar's connection. */
  readonly collar?: Readonly<Record<string, unknown>>;
  /** For one member on a ridge beam: which end takes sideways force. */
  readonly sideways_held_at?: "wall" | "peak";
  /** For a hip, valley or jack that leans on a ridge board: the push at its top, by case. */
  readonly push?: readonly { readonly case: string; readonly lb: number }[];
  readonly push_source?: string;
  readonly overhang_relief?: "not_counted" | "counted";
  readonly mark?: string;
};
/** The same inputs for every pack: counts are the plies to try. */
export type StudPackDesignSpec = PathDesignInputs & { readonly counts?: readonly number[] };
export type PathDesignInputs = {
  /** Columns in a wall: pressure square to the wall, by case, spread over the width the framing gives the member. */
  readonly side_pressure?: readonly { readonly case: LoadCase; readonly psf: number }[];
  /** Beams: the bearing length at every support, or one per support in order. */
  readonly bearing_length_in?: number | readonly number[];
} & Readonly<Record<string, unknown>>;

export interface StudPackProposal {
  readonly wall: string;
  readonly framing: string | null;
  readonly id: string;
  readonly at: Measure;
  /** What puts the load there. */
  readonly from: readonly string[];
  /** Pounds by case. */
  readonly load: readonly { readonly case: LoadCase; readonly lb: number }[];
  /** The fewest plies that pass; null when none does, or an input is missing. */
  readonly plies: number | null;
  readonly tried: readonly { readonly plies: number; readonly status: string; readonly utilisation: number | null }[];
  readonly problems: readonly string[];
}

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The two Codes of Record every one of these designs runs under, or why there aren't two. */
function codesOf(ctx: ScriptContext): { readonly nds: Record<string, unknown>; readonly asce7: Record<string, unknown> } | { readonly missing: readonly string[] } {
  const elements = elementsOf(ctx);
  const nds = ndsCodeOfRecord(elements);
  const std = structuralLoadingStandardOfRecord({ elements });
  const edition = std.status === "recorded" ? asce7EditionOf(std.edition) : null;
  const missing = [
    ...(nds.ok ? [] : [`nds: ${nds.reason}`]),
    ...(edition ? [] : [`asce7: ${std.status === "recorded" ? `the project's ASCE 7 edition is ${std.edition ?? "not stated"}; these designs combine loads to ASCE 7-16 and 7-22` : std.message}`]),
  ];
  if (!nds.ok || !edition) return { missing };
  return { nds: { ...ndsBasisOf(nds.record) }, asce7: { edition, source_reference: std.sourceReference ?? "the project's ASCE 7 Code of Record" } };
}

function outcome(run: (raw: unknown) => ReturnType<typeof runWoodMember> | ReturnType<typeof runWoodBeamColumn> | ReturnType<typeof runWoodSlopedMember>, input: Record<string, unknown>): WoodMemberCheckInfo {
  const out = run(input);
  const of = (k: string) => out.values.find((v) => v.key === k)?.value;
  const s = of("status");
  const util = of("max_utilisation");
  const text = (k: string) => { const v = of(k); return typeof v === "string" ? v : null; };
  return {
    status: s === "passes" || s === "fails" || s === "refused" ? s : "incomplete", size: text("size"), governing: text("governing"),
    maxUtilisation: typeof util === "number" ? r3(util) : null,
    checks: (out.detail?.checks ?? []).map((c) => ({ key: c.key, label: c.label, utilisation: r3(c.utilisation), words: c.words })),
    problems: out.issues.filter((i) => i.severity === "error").map((i) => i.message),
    steps: out.steps.map((x) => ({ label: x.label, words: x.detail })), input,
  };
}

const stopped = (input: Record<string, unknown>, problems: readonly string[]): WoodMemberCheckInfo => ({ status: "incomplete", size: null, governing: null, maxUtilisation: null, checks: [], problems, steps: [], input });

function direct(ctx: ScriptContext, call: string, spec: Readonly<Record<string, unknown>>, run: typeof runWoodMember | typeof runWoodBeamColumn): WoodMemberCheckInfo {
  for (const k of ["nds", "asce7"]) if (spec[k] !== undefined) fail(call, `leave out ${k}: the project's confirmed Code of Record gives the edition and its source.`);
  const codes = codesOf(ctx);
  return "missing" in codes ? stopped({ ...spec }, codes.missing) : outcome(run, { ...spec, ...codes });
}

function transferOf(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isGravityTransfer(el) ? el : fail(call, `there is no gravity transfer set ${id}. Make one with structural.gravityTransfer, and read components.`);
}

/**
 * Side pressure on a wall member as line load. Wind that presses on the wall blows whether the roof is pushed down or
 * lifted, so it goes with both of the path's wind cases.
 */
function sideLoad(call: string, pressure: PathMemberDesignSpec["side_pressure"], widthFt: number | null, axial: readonly { readonly case: LoadCase }[]): readonly { readonly case: LoadCase; readonly plf: number }[] {
  if (!pressure?.length) return [];
  if (widthFt === null) return fail(call, "a post stands clear of the wall: give its side load as side_load in plf, not side_pressure.");
  const lifted = axial.some((a) => a.case === "Wu");
  return pressure.flatMap((p) => {
    const plf = r3(p.psf * widthFt);
    return p.case === "W" && lifted ? [{ case: "W" as const, plf }, { case: "Wu" as const, plf }] : [{ case: p.case, plf }];
  });
}

export const woodMembers = {
  /**
   * Design one wood beam with struct.wood_member (NDS 2018 or 2024, ASD or LRFD): any number of supports, overhangs,
   * line and point loads by case, live load on alternate spans, springs under it, uplift. Changes nothing.
   */
  checkWoodMember(ctx: ScriptContext, spec: Readonly<Record<string, unknown>>): WoodMemberCheckInfo {
    return direct(ctx, "structural.checkWoodMember", spec, runWoodMember);
  },

  /**
   * Design one stud, post, solid timber or stud pack with struct.wood_beam_column: axial load and bending on either
   * axis together, column stability, built-up columns, net tension and end bearing. Changes nothing.
   */
  checkWoodColumn(ctx: ScriptContext, spec: Readonly<Record<string, unknown>>): WoodMemberCheckInfo {
    return direct(ctx, "structural.checkWoodColumn", spec, runWoodBeamColumn);
  },

  /** The members of a gravity path that structural.designPathMember can design, by key. */
  pathMembers(ctx: ScriptContext, transfer: string): readonly string[] {
    return pathMemberKeys(elementsOf(ctx), transferOf(ctx, "structural.pathMembers", transfer), unitsOf(ctx));
  },

  /**
   * Design one member of a gravity path under the load that reaches it, case by case: a stud pack, the jacks or kings
   * at a jamb, a common stud, a post, or a beam with its real supports and loads. Give the design values and the rest
   * the engineer states. Save it with structural.saveWoodDesign. Changes nothing in the model.
   */
  designPathMember(ctx: ScriptContext, spec: PathMemberDesignSpec): PathMemberDesignInfo {
    const call = "structural.designPathMember";
    if (typeof spec.member !== "string") return fail(call, "name the member: a key from structural.pathMembers.");
    const el = transferOf(ctx, call, spec.transfer);
    const g = pathMemberGeometry(elementsOf(ctx), el, spec.member, unitsOf(ctx));
    if (isRefused(g)) return fail(call, g.refused);
    const { transfer: _t, member: _m, side_pressure, bearing_length_in, ...mine } = spec;
    const geometry: Record<string, unknown> = { ...g.geometry };
    const clash = [...Object.keys(geometry).filter((k) => k !== "mark" && k !== "axial_windows"), "axial_windows", "nds", "asce7"].filter((k) => mine[k] !== undefined);
    if (clash.length) fail(call, `leave out ${clash.join(", ")}: the framing, the path and the project's Codes of Record give ${clash.length > 1 ? "them" : "it"}.`);
    const codes = codesOf(ctx);
    const input: Record<string, unknown> = { ...mine, ...geometry, ...("missing" in codes ? {} : codes), load_source: mine.load_source ?? `Gravity path ${el.id}, by case${side_pressure?.length ? "; side pressure stated" : ""}` };
    if (typeof mine.mark === "string") input.mark = mine.mark;
    if (g.kind === "column") {
      if (bearing_length_in !== undefined) fail(call, "bearing_length_in is for beams: a column's ends go in bears_on.");
      const side = sideLoad(call, side_pressure, g.sideWidthFt, [...g.geometry.axial, ...(g.geometry.axial_windows ?? []).flat()]);
      if (side.length) input.side_load = side;
    } else {
      if (side_pressure) fail(call, "side_pressure is for studs and packs, not beams.");
      // The engineer's bearing length beside each of the path's supports.
      if (bearing_length_in !== undefined) input.supports = g.geometry.supports.map((s, i) => ({ ...s, bearing_length_in: typeof bearing_length_in === "number" ? bearing_length_in : bearing_length_in[i] }));
    }
    const r = "missing" in codes ? stopped(input, codes.missing) : outcome(g.kind === "beam" ? runWoodMember : runWoodBeamColumn, input);
    return { ...r, framing: el.id, memberKey: spec.member, path: true, missing: r.maxUtilisation === null ? r.problems : [], notes: g.notes };
  },

  /**
   * Check a sloped roof member with the axial force it carries, or a rafter pair with the tie that holds it, by
   * struct.wood_sloped_member. The framing gives the runs, rise, overhangs, spacing and sizes, and the tie's and collar
   * tie's heights; the project's Codes of Record give the editions. State the design values, how each member is held,
   * the loads by case and the connections' capacities, each with its source. Save it with structural.saveWoodDesign: it
   * goes stale when the roof, the framing or a Code of Record changes. Changes nothing.
   */
  designSlopedMember(ctx: ScriptContext, spec: SlopedMemberDesignSpec): SlopedMemberDesignInfo {
    const call = "structural.designSlopedMember";
    const el = roofFramingElement(ctx, call, spec.framing);
    if (typeof spec.member !== "string") return fail(call, "name the member, or a pair by its rafter tie: a key from structural.roofFraming.");
    const g = slopedMemberGeometryOf(elementsOf(ctx), el, spec.member);
    if ("refused" in g) return fail(call, g.refused);
    const { framing: _f, member: _m, rafter, tie, collar, sideways_held_at, push, push_source, ...mine } = spec;
    const given = (what: string, v: Readonly<Record<string, unknown>> | undefined, keys: readonly string[]) => { const x = keys.filter((k) => v?.[k] !== undefined); if (x.length) fail(call, `leave out ${x.map((k) => `${what}${k}`).join(", ")}: the framing and the project's Codes of Record give ${x.length > 1 ? "them" : "it"}.`); };
    given("", mine, ["runs_ft", "rise_in", "overhangs_ft", "spacing_in", "peak", "nds", "asce7"]);
    given("rafter.", rafter, ["nominal", "plies", "thickness_in", "depth_in"]);
    given("tie.", tie, ["nominal", "plies", "above_plate_in", "every"]);
    given("collar.", collar, ["above_plate_in", "every"]);
    const only = (what: string, v: unknown, when: boolean, why: string) => { if (v !== undefined && !when) fail(call, `leave out ${what}: ${why}.`); };
    only("tie", tie, g.tie !== null, `${spec.member} is not a rafter tie, so no pair is checked`);
    only("collar", collar, g.collar !== null, "this framing has no collar tie over that pair");
    only("sideways_held_at", sideways_held_at, g.peak_kind === "ridge_beam", "only a member held up at its top by a beam or post takes it");
    only("push", push, g.peak_kind === "stated_push", "only a hip, valley or jack that leans on a ridge board takes it");
    const codes = codesOf(ctx);
    const input = { ...slopedDesignInput(g, { ...mine, rafter, tie, collar, sideways_held_at, push, push_source }), ...("missing" in codes ? {} : codes) };
    const about = { framing: el.id, memberKey: spec.member, sloped: true } as const;
    if ("missing" in codes) return { ...stopped(input, codes.missing), ...about, missing: codes.missing, notes: [] };
    const out = runWoodSlopedMember(input);
    const r = outcome(() => out, input);
    return { ...r, size: out.detail?.members[0]?.size ?? null, ...about, missing: r.checks.length ? [] : r.problems, notes: out.issues.filter((x) => x.severity === "warning").map((x) => x.message) };
  },

  /**
   * The stud packs a gravity path needs and doesn't have: one under each concentrated load on a framed wall, with the
   * fewest plies that pass under that load (struct.wood_beam_column). Give the column inputs as for designPathMember;
   * they apply to every pack. Proposes only: structural.setStudPacks puts them in.
   */
  proposeStudPacks(ctx: ScriptContext, transfer: string, spec: StudPackDesignSpec): readonly StudPackProposal[] {
    const call = "structural.proposeStudPacks";
    const elements = elementsOf(ctx);
    const units = unitsOf(ctx);
    const el = transferOf(ctx, call, transfer);
    const read = gravityTransferOf(elements, el, units) ?? fail(call, `${transfer} is not a gravity transfer set.`);
    const sets = framingSetsByWall(elements);
    const codes = codesOf(ctx);
    const { counts, side_pressure, transfer: _t, member: _m, ...mine } = spec;
    const used = new Map<string, number>();
    return read.result.proposals.filter((p) => p.kind === "post" && elements[p.in]?.kind === "wall").map((p): StudPackProposal => {
      const wall = elements[p.in];
      if (wall?.kind !== "wall") return fail(call, `${p.in} is not a wall.`);
      const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) || 1;
      const station = ((p.at.x - wall.start.x) * (wall.end.x - wall.start.x) + (p.at.y - wall.start.y) * (wall.end.y - wall.start.y)) / length;
      const set = sets.get(wall.id)?.[0];
      const n = (used.get(wall.id) ?? (set ? readFramingSettings(set).settings.packs?.length ?? 0 : 0)) + 1;
      used.set(wall.id, n);
      const cases = [["D", p.load.dead], ["L", p.load.floor_live], ["Lr", p.load.roof_live], ["S", p.load.snow], ["W", p.load.wind_down], ["Wu", p.load.wind_up]] as const;
      const load = cases.filter(([, v]) => Math.abs(v) > 0.5).map(([c, v]) => ({ case: c, lb: Math.round((v / 4.4482216152605) * 10) / 10 }));
      const base = { wall: wall.id, framing: set?.id ?? null, id: `P${n}`, at: measure("length", Math.round(station * 10) / 10, "mm"), from: [p.reason], load };
      const settings = set ? readFramingSettings(set).settings : null;
      const stud = settings?.studSize;
      const studs = set ? read.result.walls.find((w) => w.id === wall.id) : undefined;
      if (!set || !stud || !settings?.studSpacingMm || !studs) return { ...base, plies: null, tried: [], problems: [`Wall ${wall.id} has no framing with a stud size and spacing: frame it first.`] };
      if ("missing" in codes) return { ...base, plies: null, tried: [], problems: codes.missing };
      const plates = (settings.topPlates ?? 2) + 1;
      const input = {
        ...mine, ...codes, mark: `${base.id} in ${wall.id}`, nominal: stud.label, length_in: r3((wall.height - plates * stud.thicknessMm) / 25.4), axial: load,
        load_source: mine.load_source ?? `Gravity path ${el.id}, by case`,
        ...(side_pressure?.length ? { side_load: sideLoad(call, side_pressure, settings.studSpacingMm / 304.8, load) } : {}),
      };
      // The calc checks its own input; what a script leaves out comes back as a problem in words.
      const r = chooseStudPack(input, counts);
      const problems = r.chosen ? [] : [...new Set(r.tried.flatMap((t) => t.output.issues.filter((i) => i.severity === "error").map((i) => i.message)))].slice(0, 6);
      return { ...base, plies: r.chosen?.plies ?? null, tried: r.tried.map((t) => ({ plies: t.plies, status: t.status, utilisation: t.utilisation })), problems };
    });
  },

  /**
   * Put stud packs in a wall's framing, replacing those it has: each with an id, its centre along the wall and its plies.
   * The common studs under it give way; one at an opening or an end, or over another, is a finding. An empty list
   * removes them.
   */
  setStudPacks(ctx: ScriptContext, framing: string, packs: readonly { readonly id: string; readonly at: Measure; readonly plies: number }[]): void {
    const call = "structural.setStudPacks";
    const el = framingElement(ctx, call, framing);
    const list: StudPack[] = packs.map((p, i) => {
      if (p.at?.kind !== "length") return fail(call, `packs[${i}].at is a length along the wall, such as units.ft(6).`);
      return { id: p.id, atMm: measureIn(p.at, "mm"), plies: p.plies };
    });
    const v = studPackValue(list);
    if ("refused" in v) return fail(call, v.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: { [FRAMING_KEYS.packs]: v.value } });
  },

  /** The ASCE 7 basic combinations of the cases given, under the project's Code of Record, each with its load duration (ASD) or time effect (LRFD) factor. */
  loadCombinations(ctx: ScriptContext, spec: { readonly method: DesignMethod; readonly cases: readonly LoadCase[] }): readonly LoadCombination[] {
    const call = "structural.loadCombinations";
    if (spec.method !== "ASD" && spec.method !== "LRFD") fail(call, "method is ASD or LRFD.");
    const codes = structuralLoadingStandardOfRecord({ elements: elementsOf(ctx) });
    const edition = codes.status === "recorded" ? asce7EditionOf(codes.edition) : null;
    if (!edition) return fail(call, `the loads are combined only under a confirmed ASCE 7-16 or 7-22 Code of Record. ${codes.message}`);
    return loadCombinations({ method: spec.method, edition, present: spec.cases });
  },

  /**
   * Reduce a floor or roof live load for the area a member carries (ASCE 7 4.7 and 4.8). The engineer states the
   * element factor KLL and that the occupancy allows it. Returns the reduced psf to use as the stated load.
   */
  liveLoadReduction(_ctx: ScriptContext, spec: { readonly kind: "floor"; readonly psf: number; readonly kll: number; readonly tributaryFt2: number; readonly floors: number; readonly allowed: boolean } | { readonly kind: "roof"; readonly psf: number; readonly tributaryFt2: number; readonly risePerFoot: number }): { readonly psf: number; readonly reason: string } {
    const call = "structural.liveLoadReduction";
    const positive = (what: string, v: number) => (Number.isFinite(v) && v > 0 ? v : fail(call, `${what} is a number more than 0.`));
    if (spec.kind === "floor") {
      const r = floorLiveReduction({ loPsf: positive("psf", spec.psf), kll: positive("kll", spec.kll), tributaryFt2: positive("tributaryFt2", spec.tributaryFt2), floors: positive("floors", spec.floors), allowed: spec.allowed === true });
      return { psf: r3(r.reducedPsf), reason: r.reason };
    }
    const r = roofLiveReduction({ loPsf: positive("psf", spec.psf), tributaryFt2: positive("tributaryFt2", spec.tributaryFt2), rise: spec.risePerFoot });
    return { psf: r3(r.reducedPsf), reason: `R1 ${r3(r.r1)}, R2 ${r3(r.r2)}: ASCE 7 4.8.2, never under 12 psf` };
  },
};
