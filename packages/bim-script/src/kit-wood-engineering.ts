// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import {
  ENGINEERING_KINDS, isWoodEngineering, MODEL_GIVES, ndsBasisOf, ndsCodeOfRecord, runEngineering, runWoodSlopedMember, mapTrussReactions, trussBearingCases, trussResultOf, withFeed, WOOD_ENGINEERING_CATEGORY, WOOD_ENGINEERING_CLASS,
  woodEngineeringOf, woodEngineeringRecords, woodEngineeringValues, woodTrussFabricationCsv, type EngineeringKind, type EngineeringRun, type TrussBearingCases,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { outputInfo, type WoodCheckInfo } from "./kit-wood-design";
import { setWoodTrussData, woodTrussData } from "./kit-wood-truss";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.woodEngineering and its readers: a check the engineer keeps in the
 * model and that is run again on every read. A sawn member where services or
 * framing cut it, a group of fasteners loaded off its centre, or a truss
 * analysis. Loads and design values are stated; the model gives the member's
 * size and length, the cuts through it and the NDS edition.
 */
export interface WoodEngineeringSpec {
  /** cut_section, fastener_group, member_splice, truss_analysis or truss_fabrication. */
  readonly kind: EngineeringKind;
  readonly name: string;
  /** cut_section: the framing set and the member's key in it. */
  readonly member?: { readonly framing: string; readonly key: string };
  /** The calc's input without what the model gives: `nds`, and for a cut the size, the length and the services' cuts. `cuts` then adds the ones the model hasn't got. */
  readonly input: Readonly<Record<string, unknown>>;
}
export interface WoodEngineeringInfo extends WoodCheckInfo {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly revision: string;
  /** What it was worked out from has changed since it was saved. The answer here is today's. */
  readonly stale: boolean;
  readonly findings: readonly { readonly severity: "error" | "warning"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
  /** truss_analysis: each support's reaction to each load case, unfactored, down positive. */
  readonly reactions: readonly { readonly set: string; readonly joint: string; readonly case: string; readonly downLb: number; readonly sidewaysLb: number }[];
}
export interface TrussReactionsSpec {
  /** The saved truss analysis. */
  readonly check: string;
  /** The truss type (`building.woodTruss(…).type`). */
  readonly truss: string;
  /** Which of the analysis's load sets. */
  readonly set: string;
  /** Each support's joint in the analysis, and the bearing of the truss it is. */
  readonly bearings: Readonly<Record<string, string>>;
  /** Put them in place of the reactions the truss already has. */
  readonly replace?: boolean;
}

const SPEC = knownOptionKeys<WoodEngineeringSpec & { readonly revision: string; readonly level?: string; readonly id?: string }>({ kind: true, name: true, member: true, input: true, revision: true, level: true, id: true });
const FEED = knownOptionKeys<TrussReactionsSpec>({ check: true, truss: true, set: true, bearings: true, replace: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const r1 = (v: number) => Math.round(v * 10) / 10;

function check(call: string, spec: WoodEngineeringSpec): void {
  if (!(spec.kind in ENGINEERING_KINDS)) fail(call, `kind is one of ${Object.keys(ENGINEERING_KINDS).join(", ")}.`);
  if ((spec.kind === "cut_section") !== (spec.member !== undefined)) fail(call, spec.member ? "only a cut_section names a member." : "name the member: { framing, key }.");
  const given = MODEL_GIVES[spec.kind].filter((k) => spec.input[k] !== undefined);
  if (given.length) fail(call, `leave out ${given.join(", ")}: the model gives ${given.length === 1 ? "it" : "them"}.`);
}
const answer = (run: Pick<EngineeringRun, "output" | "input" | "open">): WoodCheckInfo =>
  run.output ? outputInfo(run.output as Parameters<typeof outputInfo>[0], run.input) : { status: "incomplete", governing: null, maxUtilisation: null, checks: [], problems: run.open, values: {}, input: run.input };

function info(ctx: ScriptContext, el: BimElement): WoodEngineeringInfo {
  const r = woodEngineeringOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail("structural.woodEngineeringOf", `${el.id} is not a wood engineering check.`);
  return {
    ...answer({ output: r.output, input: r.input, open: r.findings.map((f) => f.message) }), id: r.id, kind: r.record?.kind ?? "", name: r.record?.name ?? "", revision: r.record?.revision ?? "", stale: r.stale, findings: r.findings,
    reactions: (trussResultOf(r)?.reactions ?? []).map((x) => ({ set: x.set, joint: x.joint, case: x.case, downLb: r1(x.downLb), sidewaysLb: r1(x.rightLb) })),
  };
}

export const woodEngineering = {
  /** Run one check on what is stated and what the model gives, and save nothing. */
  checkWoodEngineering(ctx: ScriptContext, spec: WoodEngineeringSpec): WoodCheckInfo {
    const call = "structural.checkWoodEngineering";
    check(call, spec);
    return answer(runEngineering(elementsOf(ctx), spec.kind, spec.name, spec.member, spec.input, unitsOf(ctx)));
  },
  /** Keep a check in the model. With the id of one, rewrites it. It is run again on every read, and says when it no longer matches. Returns its id. */
  woodEngineering(ctx: ScriptContext, spec: WoodEngineeringSpec & { readonly revision: string; readonly level?: string; readonly id?: string }): string {
    const call = "structural.woodEngineering";
    assertKnownOptions(spec, SPEC, call);
    check(call, spec);
    const elements = elementsOf(ctx);
    const encoded = woodEngineeringValues(elements, { kind: spec.kind, name: spec.name, ...(spec.member ? { member: { framing: spec.member.framing, key: spec.member.key } } : {}), revision: spec.revision, input: spec.input }, unitsOf(ctx));
    if ("refused" in encoded) return fail(call, encoded.refused);
    if (spec.member && !elements[spec.member.framing]) fail(call, `${spec.member.framing} is not in the model. Read components in the script's reads.`);
    const had = spec.id === undefined ? undefined : elements[spec.id];
    if (had) {
      if (!isWoodEngineering(had)) fail(call, `${had.id} is not a wood engineering check.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const host = spec.member ? elements[spec.member.framing] : undefined;
    const home = host?.kind === "component" && host.placement?.kind === "point" ? host.placement : null;
    const level = spec.level ?? home?.levelId ?? [...elementsOfKind(elements, "level")].sort((a, b) => a.elevationMm - b.elevationMm)[0]?.id;
    if (!level || elements[level]?.kind !== "level") return fail(call, "name the level it is kept on.");
    const id = spec.id ?? ctx.id("wood-engineering");
    ctx.edit({
      type: "create_element", elementId: id, levelId: level, kind: "component", category: WOOD_ENGINEERING_CATEGORY, classId: WOOD_ENGINEERING_CLASS,
      placement: { kind: "point", position: { x: (home?.position.x ?? 0) - 600, y: home?.position.y ?? 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read a saved check as the model is now: its status, every check, what is open, and whether it has changed since it was saved. */
  woodEngineeringOf(ctx: ScriptContext, id: string): WoodEngineeringInfo {
    const el = elementsOf(ctx)[id];
    return el && isWoodEngineering(el) ? info(ctx, el) : fail("structural.woodEngineeringOf", `there is no wood engineering check ${id}. Read components in the script's reads.`);
  },
  /** Every saved check in the model. */
  woodEngineerings(ctx: ScriptContext): WoodEngineeringInfo[] { return woodEngineeringRecords(elementsOf(ctx)).map((el) => info(ctx, el)); },
  /** Export a saved truss fabrication handoff after checking its current inputs and external records. */
  trussFabricationSchedule(ctx: ScriptContext, id: string): { readonly cuts: string; readonly plates: string; readonly bracing: string; readonly drawingSvg: string } | { readonly refused: string } {
    const el = elementsOf(ctx)[id];
    const r = el ? woodEngineeringOf(elementsOf(ctx), el, unitsOf(ctx)) : null;
    if (!r?.record || r.record.kind !== "truss_fabrication") return { refused: "Choose a saved truss fabrication handoff." };
    if (r.stale) return { refused: "The handoff has changed since it was saved. Review and save it again." };
    return woodTrussFabricationCsv(r.input, unitsOf(ctx));
  },
  /**
   * Hand one load set's reactions of a saved truss analysis to a truss in the model, so the gravity load path carries
   * them. Never done unasked. The truss then names the analysis as its source, and the check warns once the two differ.
   */
  trussReactions(ctx: ScriptContext, spec: TrussReactionsSpec): TrussBearingCases {
    const call = "structural.trussReactions";
    assertKnownOptions(spec, FEED, call);
    const el = elementsOf(ctx)[spec.check];
    const r = el ? woodEngineeringOf(elementsOf(ctx), el, unitsOf(ctx)) : null;
    const result = r ? trussResultOf(r) : null;
    if (!el || !r?.record || !result) return fail(call, `${spec.check} is not a truss analysis that has reactions.`);
    if (r.stale) fail(call, `${spec.check} has changed since it was saved. Look at it, and save it again first.`);
    const cases = trussBearingCases(result, spec.set);
    if ("refused" in cases && typeof cases.refused === "string") return fail(call, cases.refused);
    const by = cases as TrussBearingCases;
    const { data } = woodTrussData(ctx, spec.truss);
    const mapped = mapTrussReactions(by, data.bearings, spec.bearings);
    if (mapped.refused !== undefined) return fail(call, mapped.refused);
    if (!spec.replace && data.bearings.some((b) => b.cases?.length)) fail(call, `${data.mark} already has reactions (${data.source ?? "no source"}). Pass { replace: true } to put these in their place.`);
    const linked = withFeed(el, { truss: spec.truss, set: spec.set, bearings: { ...spec.bearings } });
    if ("refused" in linked) return fail(call, linked.refused);
    setWoodTrussData(ctx, spec.truss, { ...data, source: `struct.wood_truss_analysis: ${spec.check}, revision ${r.record.revision}, ${spec.set}`.slice(0, 200), bearings: mapped.bearings });
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: linked.values });
    return by;
  },
  /**
   * Check a rafter pair with its ties, or one rafter, hip or valley, with struct.wood_sloped_member (NDS 2018 or 2024):
   * axial force, bending and shear along the slope, the rafter tie and its connection, the collar tie when the roof
   * lifts. A collar tie never counts as a rafter tie. Changes nothing.
   */
  checkWoodSlopedMember(ctx: ScriptContext, spec: Readonly<Record<string, unknown>>): WoodCheckInfo {
    if (spec.nds !== undefined) fail("structural.checkWoodSlopedMember", "leave out nds: the project's confirmed NDS Code of Record gives the edition and its source.");
    const code = ndsCodeOfRecord(elementsOf(ctx));
    if (!code.ok) return { status: "incomplete", governing: null, maxUtilisation: null, checks: [], problems: [`nds: ${code.reason}`], values: {}, input: { ...spec } };
    const input = { ...spec, nds: { ...ndsBasisOf(code.record) } };
    return outputInfo(runWoodSlopedMember(input) as Parameters<typeof outputInfo>[0], input);
  },
};
