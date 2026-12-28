// SPDX-License-Identifier: Apache-2.0
import {
  designHeader, floorDesignRecordId, isGravityTransfer, pathDesignRecordId, roofDesignRecordId, slopedDesignRecordId, GEOMETRY_KEYS, headerGeometryOf, isRefused, ndsBasisOf, ndsCodeOfRecord, ndsRuleFor, WOOD_HEADER_DESIGN_CALC_ID, openingOverrideValues, readFramingSettings, saveWoodDesignCommand, studGeometryOf,
  runWoodBearing, codeRecordFor, runWoodAnchorage, runWoodConnectedMember, runWoodConnection, WOOD_ANCHORAGE_CALC_ID, WOOD_ANCHORAGE_RULES, woodDesignRecordId, woodDesignRecords, woodDesignState, woodStud, type HeaderDesignResult, type OpeningOverride, type WoodStudResult,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, framingElement, unitsOf } from "./kit-wall-framing";
import { floorFramingElement, type FloorMemberDesignInfo } from "./kit-floor-framing";
import type { PathMemberDesignInfo, SlopedMemberDesignInfo } from "./kit-wood-member";
import { roofFramingElement, type RoofMemberDesignInfo } from "./kit-roof-framing";

/**
 * structural.designWallHeader / designWallStud / saveWoodDesign / applyHeaderDesign / woodDesigns:
 * wood design for wall framing (NDS ASD).
 *
 * The geometry comes from the framing (a header's clear span, its bearing on the jacks, the room
 * under the top plates and the wall depth; a stud's size and length), and everything else is the
 * engineer's: loads, load duration factor, own weight, bracing, deflection limits, ply counts and
 * the design values with their source. Nothing is assumed, and a design with a missing input
 * selects nothing. The NDS edition is the project's confirmed NDS Code of Record, with its source;
 * with none, a draft, or an edition the designs do not implement (anything but 2018 and 2024), the design is
 * incomplete and says why. Designing changes nothing in the model; saving stores the design as its own
 * record (the command runs the calc again and keeps what it finds); applying a selected header size
 * to the framing is a separate, explicit call.
 */

/** The header design's own inputs: everything struct.wood_header_design takes except the geometry, which the framing gives. */
export type WallHeaderDesignSpec = {
  /** The framing set's id, or its wall's. */
  readonly framing: string;
  /** The opening whose header to design. */
  readonly opening: string;
} & Readonly<Record<string, unknown>>;

/** The stud design's own inputs: everything struct.wood_stud takes except `nominal` and `length_in`, which the framing gives. */
export type WallStudDesignSpec = { readonly framing: string } & Readonly<Record<string, unknown>>;

export interface WoodDesignCandidateInfo {
  readonly size: string;
  /** passes, fails, excluded (does not fit, or no factor for it) or invalid (the check refused it). */
  readonly outcome: string;
  readonly reason: string;
  readonly utilisation: number | null;
}

export interface WallHeaderDesignInfo {
  readonly framing: string;
  readonly opening: string;
  /** selected, none_passes, or incomplete (an input is missing: see `missing`). */
  readonly status: "selected" | "none_passes" | "incomplete";
  readonly selected: string | null;
  /** The selected size as the framing writes it ("2-2x8"); null for composite lumber, which the framing does not draw. */
  readonly framingSize: string | null;
  readonly governing: string | null;
  readonly maxUtilisation: number | null;
  /** The larger end reaction under dead plus live, lbf: the load on the jacks below it. */
  readonly reactionLbf: number | null;
  readonly candidates: readonly WoodDesignCandidateInfo[];
  readonly missing: readonly string[];
  readonly skipped: readonly string[];
  /** The header size the framing uses now. */
  readonly currentSize: string | null;
  readonly jacksPerSide: number | null;
  /** The full struct.wood_header_design input: the framing's geometry, the engineer's inputs and the project's NDS Code of Record. */
  readonly input: Readonly<Record<string, unknown>>;
  /** The selected size as struct.wood_beam inputs, for its own calc block. */
  readonly woodBeamInputs: Readonly<Record<string, unknown>> | null;
}

export interface WallStudDesignInfo {
  readonly framing: string;
  /** passes, fails, or incomplete (see `missing`). */
  readonly status: "passes" | "fails" | "incomplete";
  readonly size: string | null;
  readonly governing: string | null;
  readonly maxUtilisation: number | null;
  readonly checks: readonly { readonly key: string; readonly label: string; readonly utilisation: number; readonly words: string }[];
  readonly missing: readonly string[];
  /** The framing's stud spacing in inches, for working out the load per stud. */
  readonly spacingIn: number | null;
  readonly input: Readonly<Record<string, unknown>>;
}

export interface WoodDesignRecordInfo {
  readonly id: string;
  readonly framing: string;
  readonly opening: string | null;
  readonly member: "header" | "stud" | "floor_member" | "roof_member" | "path_member" | "sloped_member";
  /** A floor or roof member design: the member's key. */
  readonly memberKey?: string;
  readonly status: string;
  readonly selected: string | null;
  readonly framingSize: string | null;
  readonly governing: string | null;
  readonly maxUtilisation: number | null;
  /** The framing changed since the design was saved. */
  readonly stale: boolean;
  readonly staleReasons: readonly string[];
  /** Header designs: whether the framing uses the selected size. */
  readonly applied: boolean | null;
  readonly currentSize: string | null;
  readonly savedAt: string;
  readonly revision: string;
  /** The NDS Code of Record the design ran under: "NDS 2018". */
  readonly codeOfRecord: string;
}

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const r3 = (v: number) => Math.round(v * 1000) / 1000;

function engineerInputs(call: string, spec: Readonly<Record<string, unknown>>, reserved: readonly string[]): Record<string, unknown> {
  const clash = reserved.filter((k) => spec[k] !== undefined);
  if (clash.length > 0) fail(call, `leave out ${clash.join(", ")}: the framing gives ${clash.length > 1 ? "them" : "it"}.`);
  if (spec.nds !== undefined) fail(call, "leave out nds: the project's confirmed NDS Code of Record gives the edition and its source.");
  const { framing: _f, opening: _o, ...rest } = spec;
  return rest;
}

/** The `nds` input from the project's confirmed NDS Code of Record, or why there is none. */
function ndsOf(ctx: ScriptContext): { readonly nds: Record<string, unknown> } | { readonly missing: string } {
  const code = ndsCodeOfRecord(elementsOf(ctx));
  return code.ok ? { nds: { ...ndsBasisOf(code.record) } } : { missing: `nds: ${code.reason}` };
}

function headerInfo(framing: string, opening: string, r: HeaderDesignResult, input: Record<string, unknown>, currentSize: string | null, jacksPerSide: number | null): WallHeaderDesignInfo {
  const sel = r.selected;
  const framingSize = sel && sel.size.family === "sawn_lumber" && sel.size.nominal ? (sel.size.plies === 1 ? sel.size.nominal : `${sel.size.plies}-${sel.size.nominal}`) : null;
  return {
    framing, opening, status: r.status,
    selected: sel?.size.label ?? null, framingSize,
    governing: sel?.governing?.label ?? null, maxUtilisation: sel?.governing ? r3(sel.governing.utilisation) : null,
    reactionLbf: sel?.reactionLb === null || sel?.reactionLb === undefined ? null : r3(sel.reactionLb),
    candidates: r.candidates.map((c) => ({ size: c.size.label, outcome: c.outcome, reason: c.reason, utilisation: c.governing ? r3(c.governing.utilisation) : null })),
    missing: r.missing, skipped: r.skipped, currentSize, jacksPerSide, input,
    woodBeamInputs: sel?.beamInput ? { ...sel.beamInput } : null,
  };
}

function studInfo(framing: string, out: ReturnType<typeof woodStud>, input: Record<string, unknown>, spacingIn: number | null): WallStudDesignInfo {
  if (!out.ok) return { framing, status: "incomplete", size: null, governing: null, maxUtilisation: null, checks: [], missing: out.missing, spacingIn, input };
  const r: WoodStudResult = out.result;
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const ok = r.checks.every((c) => c.utilisation <= 1 + 1e-9);
  return {
    framing, status: ok ? "passes" : "fails", size: r.size.label, governing: worst.label, maxUtilisation: r3(worst.utilisation),
    checks: r.checks.map((c) => ({ key: c.key, label: c.label, utilisation: r3(c.utilisation), words: c.words })),
    missing: [], spacingIn, input,
  };
}

/** A connection or bearing check's outcome. */
export interface WoodCheckInfo {
  /** incomplete: an input is missing. refused: the connection is one the NDS, or this calc, does not allow. */
  readonly status: "passes" | "fails" | "incomplete" | "refused";
  readonly governing: string | null;
  readonly maxUtilisation: number | null;
  readonly checks: readonly { readonly label: string; readonly words: string }[];
  /** Why it is incomplete, refused or over, in words. */
  readonly problems: readonly string[];
  readonly values: Readonly<Record<string, string | number | boolean | null>>;
  readonly input: Readonly<Record<string, unknown>>;
}

export function outputInfo(out: { readonly values: ReturnType<typeof runWoodBearing>["values"]; readonly steps: ReturnType<typeof runWoodBearing>["steps"]; readonly issues: ReturnType<typeof runWoodBearing>["issues"] }, input: Readonly<Record<string, unknown>>): WoodCheckInfo {
  const values = Object.fromEntries(out.values.map((v) => [v.key, typeof v.value === "object" ? JSON.stringify(v.value) : v.value]));
  const status = values.status === "passes" || values.status === "fails" || values.status === "refused" ? values.status : "incomplete";
  return {
    status, governing: typeof values.governing === "string" ? values.governing : null, maxUtilisation: typeof values.max_utilisation === "number" ? r3(values.max_utilisation) : null,
    checks: out.steps.map((s) => ({ label: s.label, words: s.detail })), problems: out.issues.filter((i) => i.severity === "error").map((i) => i.message), values, input,
  };
}

function checkInfo(ctx: ScriptContext, call: string, spec: Readonly<Record<string, unknown>>, run: typeof runWoodConnection | typeof runWoodBearing | typeof runWoodConnectedMember): WoodCheckInfo {
  if (spec.nds !== undefined) fail(call, "leave out nds: the project's confirmed NDS Code of Record gives the edition and its source.");
  const code = ndsOf(ctx);
  if ("missing" in code) return { status: "incomplete", governing: null, maxUtilisation: null, checks: [], problems: [code.missing], values: {}, input: { ...spec } };
  const input = { ...spec, nds: code.nds };
  return outputInfo(run(input), input);
}

/** The project's NDS Code of Record as the wood designs read it. */
export type NdsCodeOfRecordInfo =
  | { readonly ok: true; readonly edition: string; readonly source: string; readonly determinationId: string; readonly designed: boolean; readonly reason: string | null }
  | { readonly ok: false; readonly state: "missing" | "unconfirmed" | "ambiguous" | "incomplete"; readonly reason: string };

export const woodDesign = {
  /**
   * The project's NDS Code of Record, as structural.designWallHeader and designWallStud read it: the one confirmed
   * `code_of_record.structural.nds` record, its edition and its source. `designed` says whether the wood designs run
   * for that edition (2018 or 2024); `reason` says why not. A missing, draft or doubled record is `ok: false`. Reads only.
   */
  ndsCodeOfRecord(ctx: ScriptContext): NdsCodeOfRecordInfo {
    const code = ndsCodeOfRecord(elementsOf(ctx));
    if (!code.ok) return { ok: false, state: code.state, reason: code.reason };
    const rule = ndsRuleFor(ndsBasisOf(code.record), WOOD_HEADER_DESIGN_CALC_ID);
    return { ok: true, edition: code.record.edition, source: code.record.source, determinationId: code.record.determinationId, designed: rule.ok, reason: rule.ok ? null : rule.reason };
  },

  /**
   * Design one opening's header from the framing: the span, bearing, room for the header and wall depth come from the
   * framing; give the loads, CD, own weight, bracing, deflection limits, ply counts and design value sets. Tries every
   * size the sets are made in, shallowest first, with struct.wood_beam; returns the selected size, its governing check
   * and every rejected size. Changes nothing in the model.
   */
  designWallHeader(ctx: ScriptContext, spec: WallHeaderDesignSpec): WallHeaderDesignInfo {
    const call = "structural.designWallHeader";
    if (typeof spec.opening !== "string") return fail(call, "name the opening whose header to design.");
    const framing = framingElement(ctx, call, spec.framing);
    const g = headerGeometryOf(elementsOf(ctx), framing, spec.opening, unitsOf(ctx));
    if (isRefused(g)) return fail(call, g.refused);
    const mine = engineerInputs(call, spec, GEOMETRY_KEYS.header);
    const code = ndsOf(ctx);
    const input = { ...mine, ...g.geometry, ...(typeof mine.mark === "string" ? { mark: mine.mark } : {}), ...("nds" in code ? { nds: code.nds } : {}) };
    const r = designHeader(input);
    const result: HeaderDesignResult = "missing" in code ? { ...r, status: "incomplete", selected: null, candidates: [], missing: [code.missing], nds: null } : r;
    return headerInfo(framing.id, spec.opening, result, input, g.currentSize, g.jacksPerSide);
  },

  /**
   * Check the framing's common studs in axial compression (struct.wood_stud): their size and length come from the
   * framing; give the load per stud, CD, Ke, weak-axis bracing, `bending: "none"` and the design values. Bending with
   * axial load is refused, not ignored. Changes nothing in the model.
   */
  designWallStud(ctx: ScriptContext, spec: WallStudDesignSpec): WallStudDesignInfo {
    const call = "structural.designWallStud";
    const framing = framingElement(ctx, call, spec.framing);
    const g = studGeometryOf(elementsOf(ctx), framing, unitsOf(ctx));
    if (isRefused(g)) return fail(call, g.refused);
    const code = ndsOf(ctx);
    const input = { mark: `${framing.id} studs`, ...engineerInputs(call, spec, GEOMETRY_KEYS.stud), ...g.geometry, ...("nds" in code ? { nds: code.nds } : {}) };
    return studInfo(framing.id, "missing" in code ? { ok: false, missing: [code.missing] } : woodStud(input), input, g.spacingIn);
  },

  /**
   * Check one dowel-type wood connection with struct.wood_connection (NDS Chapters 11 and 12, ASD): nails, wood
   * screws, lag screws or bolts in single or double shear, in the face, end grain or toe-nailed, with withdrawal. Give the
   * fastener, both members, the layout, the load, CD and the moisture service, each with its source. A spacing or distance
   * under the NDS's least is refused. The member itself is checkWoodConnectedMember's. Changes nothing.
   */
  checkWoodConnection(ctx: ScriptContext, spec: Readonly<Record<string, unknown>>): WoodCheckInfo {
    return checkInfo(ctx, "structural.checkWoodConnection", spec, runWoodConnection);
  },

  /**
   * Check the wood member beside its fasteners with struct.wood_connected_member (NDS 11.1.2, ASD or LRFD): net section,
   * row and group tear-out for a pull along the grain, or shear at the bolts or concealed hanger that hold a bending
   * member. Each load carries the fasteners' own capacity, shown apart; the worse side is the connection's, and with
   * either side unchecked the result is incomplete. Changes nothing.
   */
  checkWoodConnectedMember(ctx: ScriptContext, spec: Readonly<Record<string, unknown>>): WoodCheckInfo {
    return checkInfo(ctx, "structural.checkWoodConnectedMember", spec, runWoodConnectedMember);
  },

  /**
   * Check the cast-in anchors under wood framing with struct.wood_anchorage (ACI 318-19 Chapter 17): sill bolts, a
   * hold-down's rod, a post base. State the concrete, the anchors and strength-level loads; the edition is the project's
   * confirmed ACI 318 Code of Record. A mode it doesn't have makes it incomplete and is named. Changes nothing.
   */
  checkWoodAnchorage(ctx: ScriptContext, spec: Readonly<Record<string, unknown>>): WoodCheckInfo {
    const call = "structural.checkWoodAnchorage";
    if (spec.aci !== undefined) fail(call, "leave out aci: the project's confirmed ACI 318 Code of Record gives the edition and its source.");
    const code = codeRecordFor(elementsOf(ctx), "aci318", WOOD_ANCHORAGE_CALC_ID, WOOD_ANCHORAGE_RULES);
    if (!code.ok) return { status: "incomplete", governing: null, maxUtilisation: null, checks: [], problems: [`aci: ${code.reason}`], values: {}, input: { ...spec } };
    const input = { ...spec, aci: { edition: code.record.edition, source_reference: code.record.source } };
    return outputInfo(runWoodAnchorage(input), input);
  },

  /**
   * Check one wood bearing surface with struct.wood_bearing (NDS 3.10, ASD): across the grain with the bearing area
   * factor, on end grain, or at an angle between. Give the load, the net area, the length along the grain and the design
   * values with their source. Run it for each member at the joint. Changes nothing.
   */
  checkWoodBearing(ctx: ScriptContext, spec: Readonly<Record<string, unknown>>): WoodCheckInfo {
    return checkInfo(ctx, "structural.checkWoodBearing", spec, runWoodBearing);
  },

  /**
   * Save a header or stud design as a record in the model. The save runs the calc again on the input and keeps what it
   * finds; it refuses an incomplete design and one whose geometry no longer matches the framing. Saving again replaces
   * the record. It never changes the framing. Returns the record id.
   */
  saveWoodDesign(ctx: ScriptContext, design: WallHeaderDesignInfo | WallStudDesignInfo | FloorMemberDesignInfo | RoofMemberDesignInfo | PathMemberDesignInfo | SlopedMemberDesignInfo, opts: { readonly revision: string; readonly savedAt?: string }): string {
    const call = "structural.saveWoodDesign";
    // A path design that ran with something left open is saved as incomplete; one that never ran isn't saved.
    if (design.status === "refused" || (design.status === "incomplete" && !("path" in design && design.maxUtilisation !== null) && !("sloped" in design && design.checks.length))) fail(call, `the design is incomplete, so it is not saved: ${design.missing.slice(0, 3).join("; ")}.`);
    if (typeof opts?.revision !== "string" || !opts.revision.trim()) fail(call, "give the design a revision label, for example { revision: \"A\" }.");
    if ("path" in design) {
      ctx.edit(saveWoodDesignCommand({ framingId: design.framing, openingId: null, memberKey: design.memberKey, path: true, input: design.input, savedAt: opts.savedAt ?? "not stated", revision: opts.revision.trim() }));
      return pathDesignRecordId(design.framing, design.memberKey);
    }
    if ("sloped" in design) {
      ctx.edit(saveWoodDesignCommand({ framingId: design.framing, openingId: null, memberKey: design.memberKey, sloped: true, input: design.input, savedAt: opts.savedAt ?? "not stated", revision: opts.revision.trim() }));
      return slopedDesignRecordId(design.framing, design.memberKey);
    }
    if ("memberKey" in design) {
      const roof = "roof" in design && design.roof === true;
      ctx.edit(saveWoodDesignCommand({ framingId: design.framing, openingId: null, memberKey: design.memberKey, roof, input: design.input, savedAt: opts.savedAt ?? "not stated", revision: opts.revision.trim() }));
      return (roof ? roofDesignRecordId : floorDesignRecordId)(design.framing, design.memberKey);
    }
    const opening = "opening" in design ? design.opening : null;
    const command = saveWoodDesignCommand({ framingId: design.framing, openingId: opening, input: design.input, savedAt: opts.savedAt ?? "not stated", revision: opts.revision.trim() });
    ctx.edit(command);
    const id = woodDesignRecordId(design.framing, opening);
    return id;
  },

  /**
   * Write a saved header design's selected size into the framing, as that opening's header override. Every other
   * override stays as it is, and the header keeps its member ids. Refused for a stale design, one that selected nothing
   * or a composite lumber size, and (unless `replaceOverride`) when the engineer has already set a different header size
   * for that opening by hand. Returns whether the framing changed.
   */
  applyHeaderDesign(ctx: ScriptContext, framingRef: string, opening: string, opts: { readonly replaceOverride?: boolean } = {}): { readonly changed: boolean; readonly size: string } {
    const call = "structural.applyHeaderDesign";
    const elements = elementsOf(ctx);
    const framing = framingElement(ctx, call, framingRef);
    const record = woodDesignRecords(elements, framing.id).find((r) => r.member === "header" && r.openingId === opening)
      ?? fail(call, `there is no saved header design for opening ${opening}. Save one with structural.saveWoodDesign first.`);
    const state = woodDesignState(elements, record, unitsOf(ctx));
    if (state.stale) fail(call, `the design is stale: ${state.reasons.join(" ")} Design again before applying it.`);
    if (record.status !== "selected" || !record.selected) fail(call, "no size passed in this design, so there is nothing to apply.");
    const size = record.framingSize ?? fail(call, `${record.selected ?? "the selected size"} is composite lumber, which the framing does not draw. Keep the design as the record of the header.`);
    if (state.currentSize === size) return { changed: false, size };
    const overrides: Record<string, OpeningOverride> = { ...readFramingSettings(framing).settings.openings };
    const mine = overrides[opening];
    if (mine?.headerSize && mine.headerSize !== size && !opts.replaceOverride) fail(call, `opening ${opening} already has the header size ${mine.headerSize} set by hand. Pass { replaceOverride: true } to replace it with ${size}.`);
    overrides[opening] = { ...(mine ?? {}), headerSize: size };
    const values = openingOverrideValues(overrides) ?? fail(call, "the opening overrides no longer fit in the framing set's override fields.");
    ctx.edit({ type: "set_element_values", elementIds: [framing.id], values });
    return { changed: true, size };
  },

  /** The saved wood designs, for one framing set (its id or its wall's) or all of them, each with whether it is stale and, for a header, applied. */
  woodDesigns(ctx: ScriptContext, framingRef?: string): readonly WoodDesignRecordInfo[] {
    const elements = elementsOf(ctx);
    const direct = framingRef === undefined ? undefined : elements[framingRef];
    const framingId = framingRef === undefined ? undefined : direct && isGravityTransfer(direct) ? direct.id : (() => {
      try {
        return framingElement(ctx, "structural.woodDesigns", framingRef).id;
      } catch {
        try {
          return floorFramingElement(ctx, "structural.woodDesigns", framingRef).id;
        } catch {
          return roofFramingElement(ctx, "structural.woodDesigns", framingRef).id;
        }
      }
    })();
    const units = unitsOf(ctx);
    return woodDesignRecords(elements, framingId).map((r) => {
      const s = woodDesignState(elements, r, units);
      return {
        id: r.id, framing: r.framingId, opening: r.openingId, member: r.member, ...(r.memberKey ? { memberKey: r.memberKey } : {}), status: r.status, selected: r.selected, framingSize: r.framingSize,
        governing: r.governing, maxUtilisation: r.maxUtilisation, stale: s.stale, staleReasons: s.reasons, applied: s.applied, currentSize: s.currentSize,
        savedAt: r.savedAt, revision: r.revision, codeOfRecord: `NDS ${r.codeOfRecord.edition}`,
      };
    });
  },
};
