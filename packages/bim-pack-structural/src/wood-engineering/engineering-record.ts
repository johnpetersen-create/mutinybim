// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import type { CalcOutput, PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { cutBoxesOf, framingCutsOf, isWoodFramingSet, type FramingCut } from "../framing-cuts";
import { inputDigest, jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";
import { ndsBasisOf, ndsCodeOfRecord, ndsCodeOfRecordIds } from "../wood-design/nds-edition";
import type { TrussReactionCase, WoodTrussData } from "../wood-truss";
import { readWoodTruss } from "../wood-truss-part";
import { runWoodCutSection } from "./cut-section";
import { runWoodFastenerGroup } from "./fastener-group";
import { runWoodMemberSplice } from "./member-splice";
import { runWoodTrussAnalysis, type WoodTrussAnalysisResult } from "./truss-analysis";
import { runWoodTrussFabrication } from "./truss-fabrication";

/**
 * One engineering check kept in the model: a member at the holes its services
 * make, a group of fasteners, or a truss analysis. What the engineer stated is
 * stored; everything the model has is read again each time (the member's size
 * and length, the cuts through it, the NDS Code of Record) and the calc is run
 * again. The answer is always today's. `stale` says that it is no longer the
 * one that was saved.
 *
 * A truss analysis can hand its reactions to a truss in the model, and only
 * where the engineer asked for that. Once the two differ, it says so.
 */
export const WOOD_ENGINEERING_CLASS = "struct.wood_engineering";
export const WOOD_ENGINEERING_CATEGORY = "wood_engineering";
export const ENGINEERING_KINDS = { cut_section: "Member at a hole or notch", fastener_group: "Group of fasteners", member_splice: "Splice in a member", truss_analysis: "Truss analysis", truss_fabrication: "Truss fabrication handoff" } as const;
export type EngineeringKind = keyof typeof ENGINEERING_KINDS;

const id = z.string().trim().min(1).max(200);
const text = (max: number) => z.string().trim().min(1).max(max);
const record = z.strictObject({
  kind: z.enum(["cut_section", "fastener_group", "member_splice", "truss_analysis", "truss_fabrication"]),
  name: text(80),
  /** cut_section: the member, in its framing set. Its size, length and the services' cuts are read from there. */
  member: z.strictObject({ framing: id, key: text(120) }).optional(),
  /** truss_analysis: the truss type that takes these reactions, from one load set, joint by joint. */
  feeds: z.array(z.strictObject({ truss: id, set: text(300), bearings: z.record(text(40), text(24)) })).max(6).optional(),
  revision: text(40),
  /** What the calc ran on when it was saved. */
  digest: text(16),
}).refine((r) => (r.kind === "cut_section") === (r.member !== undefined), "names a member for a cut, and only for a cut").refine((r) => r.kind === "truss_analysis" || !r.feeds, "has reactions to hand on only as a truss analysis");
export type EngineeringRecord = z.output<typeof record>;
export type EngineeringInput = Readonly<Record<string, unknown>>;

const RECORD: JsonField<EngineeringRecord> = { key: "struct.wood_engineering_record", max: 2000, label: "Wood engineering check", property: "Record", schema: record, description: "JSON: kind (cut_section | fastener_group | member_splice | truss_analysis | truss_fabrication), name, member?: { framing, key }, feeds?: [{ truss, set, bearings }], revision, digest." };
const INPUT: JsonField<Record<string, unknown>> = { key: "struct.wood_engineering_input", max: 24000, label: "Stated input", property: "Input", schema: z.record(z.string(), z.unknown()), description: "JSON: what the engineer stated for the calc, without what the model gives (the NDS edition; for a cut, the member and the services' cuts)." };

export const woodEngineeringParameters = (): PackParameterSet["parameters"] => jsonParameters([RECORD, INPUT], { classId: WOOD_ENGINEERING_CLASS, group: "Wood engineering", pset: "MutinyBIM_WoodEngineering" });
export const isWoodEngineering = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === WOOD_ENGINEERING_CLASS;

type Elements = Readonly<Record<string, BimElement>>;
type Output = CalcOutput<unknown>;
/** Given by the model: refused in what is stated. */
export const MODEL_GIVES: Readonly<Record<EngineeringKind, readonly string[]>> = {
  cut_section: ["nds", "length_in", "nominal", "plies", "thickness_in", "depth_in", "cut_source"], fastener_group: ["nds"], member_splice: ["nds"], truss_analysis: ["nds"], truss_fabrication: ["nds"],
};
const RUN: Readonly<Record<EngineeringKind, (raw: unknown, units: UnitSystem) => Output>> = { cut_section: runWoodCutSection, fastener_group: runWoodFastenerGroup, member_splice: runWoodMemberSplice, truss_analysis: runWoodTrussAnalysis, truss_fabrication: runWoodTrussFabrication };
export const ENGINEERING_CALCS: Readonly<Record<EngineeringKind, string>> = { cut_section: "struct.wood_cut_section", fastener_group: "struct.wood_fastener_group", member_splice: "struct.wood_member_splice", truss_analysis: "struct.wood_truss_analysis", truss_fabrication: "struct.wood_truss_fabrication" };

export interface EngineeringFinding { readonly severity: "error" | "warning"; readonly code: "unreadable" | "fails" | "incomplete" | "stale" | "reactions"; readonly message: string; readonly ids: readonly string[] }
export interface WoodEngineeringRead {
  readonly id: string;
  readonly record: EngineeringRecord | null;
  readonly stated: EngineeringInput;
  /** What the calc ran on now, with what the model gives. */
  readonly input: EngineeringInput;
  readonly digest: string;
  readonly output: Output | null;
  readonly status: "passes" | "fails" | "incomplete" | "refused";
  readonly governing: string | null;
  readonly utilisation: number | null;
  /** What the standard doesn't permit whatever the strength, in words; null when nothing is. */
  readonly notPermitted: string | null;
  readonly stale: boolean;
  readonly findings: readonly EngineeringFinding[];
  readonly dependsOn: readonly string[];
}

const SAWN = /^(?:(\d+)-)?(\d+x\d+)$/;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

interface Filled { readonly input: EngineeringInput; readonly problems: readonly string[]; readonly dependsOn: readonly string[] }
/** A cut as the calc takes it. The member's supports say whether a notch is over one of them. */
function cutInput(c: FramingCut, run: string, n: number, depthIn: number, supports: readonly number[]): Record<string, unknown> {
  const { from, to, alongFrom, alongTo, round, edge } = c.inMember;
  const at = { id: `${run}${n ? ` (${n + 1})` : ""}`.slice(0, 80), at_in: r3((alongFrom + alongTo) / 2), length_in: r3(alongTo - alongFrom) };
  if (c.shape === "bore") return { kind: "hole", ...at, height_in: r3(to - from), round, from_bottom_in: r3(from), prescriptive: c.status === "ok" ? "within" : c.status === "over" ? "over" : "not_judged" };
  const [first, last] = [supports[0], supports[supports.length - 1]];
  const past = first !== undefined && alongFrom <= first + 0.01 ? Math.max(0, alongTo - first) : last !== undefined && alongTo >= last - 0.01 ? Math.max(0, last - alongFrom) : null;
  return { kind: "notch", ...at, edge: edge ?? "bottom", depth_in: r3(edge === "top" ? depthIn - from : to), place: past === null ? "interior" : "end", ...(past === null ? {} : { past_support_in: r3(past) }) };
}

function fill(elements: Elements, kind: EngineeringKind, name: string, member: EngineeringRecord["member"], stated: EngineeringInput, units: UnitSystem): Filled {
  const problems: string[] = [];
  const dependsOn: string[] = ndsCodeOfRecordIds(elements);
  const code = ndsCodeOfRecord(elements);
  if (!code.ok) problems.push(code.reason);
  const given = MODEL_GIVES[kind].filter((k) => k in stated);
  if (given.length) problems.push(`The model gives ${given.join(", ")}: leave ${given.length === 1 ? "it" : "them"} out of what is stated.`);
  // The fabrication record carries its mark in the nested truss analysis.
  // A second top-level mark is outside the strict fabrication input schema.
  const base = { ...(kind === "truss_fabrication" ? {} : { mark: name }), ...stated, ...(code.ok ? { nds: ndsBasisOf(code.record) } : {}) };
  if (kind !== "cut_section" || !member) return { input: base, problems, dependsOn };

  const set = elements[member.framing];
  if (!set || !isWoodFramingSet(set)) return { input: base, problems: [...problems, `${member.framing} is not a wood framing set in the model.`], dependsOn: [...dependsOn, member.framing] };
  const cuts = framingCutsOf(elements, set, units);
  const box = cutBoxesOf(elements, set, units).boxes.find((b) => b.key === member.key);
  dependsOn.push(set.id, ...(cuts?.dependsOn ?? []));
  if (!box) return { input: base, problems: [...problems, `${member.key} is not a member of ${set.id} any more.`], dependsOn };
  const sawn = SAWN.exec(box.size);
  if (!sawn) problems.push(`${member.key} is ${box.size}, not sawn lumber. A hole or notch in it is by its maker's rules.`);
  const supports = Array.isArray(stated.supports_in) ? stated.supports_in.filter((s): s is number => typeof s === "number") : [];
  const found: Record<string, unknown>[] = [];
  for (const g of cuts?.groups ?? []) {
    const mine = g.cuts.filter((c) => c.member === member.key);
    if (mine.length) dependsOn.push(g.runId);
    mine.forEach((c, n) => {
      if (c.shape === "bore" || c.shape === "notch") found.push(cutInput(c, g.runId, n, box.depth / 25.4, supports));
      else problems.push(`${g.runId}: ${c.why}. No net section covers that: move it, or reframe.`);
    });
  }
  const own = Array.isArray(stated.cuts) ? (stated.cuts as unknown[]) : [];
  if (!found.length && !own.length) problems.push(`Nothing cuts ${member.key} now, and no cut is stated. There is nothing to check.`);
  return {
    input: { ...base, length_in: r3(box.length / 25.4), ...(sawn ? { nominal: sawn[2], plies: Number(sawn[1] ?? 1) } : {}), cuts: [...found, ...own], cut_source: `The services through ${member.key} in ${set.id}${own.length ? ", and the cuts stated" : ""}` },
    problems, dependsOn,
  };
}

const CASES: Readonly<Record<string, TrussReactionCase>> = { D: "dead", L: "floor_live", Lr: "roof_live", S: "snow", W: "wind_down", Wu: "wind_up" };
const LB = 4.4482216152605;
export type TrussBearingCases = Readonly<Record<string, readonly { readonly case: TrussReactionCase; readonly verticalN: number; readonly horizontalN?: number }[]>>;
/** One load set's reactions as a truss in the model stores them, by joint: unfactored, down positive. Or why not. */
export function trussBearingCases(result: Pick<WoodTrussAnalysisResult, "reactions">, set: string): TrussBearingCases | { readonly refused: string } {
  const mine = result.reactions.filter((r) => r.set === set);
  if (!mine.length) return { refused: `it has no load set "${set}" (it has ${[...new Set(result.reactions.map((r) => r.set))].join(", ")})` };
  const lost = [...new Set(mine.map((r) => r.case).filter((c) => !CASES[c]))];
  if (lost.length) return { refused: `the load path has no case for ${lost.join(", ")}: rain and seismic reactions are carried by hand` };
  // A wind case that lifts the truss as a whole is the load path's uplift case, whatever it was called.
  const lifts = !mine.some((r) => r.case === "Wu") && mine.filter((r) => r.case === "W").reduce((t, r) => t + r.downLb, 0) < 0;
  const out: Record<string, TrussBearingCases[string][number][]> = {};
  // Joint labels are model data, including labels such as "constructor".
  Object.setPrototypeOf(out, null);
  for (const r of mine) (out[r.joint] ??= []).push({ case: r.case === "W" && lifts ? "wind_up" : (CASES[r.case] as TrussReactionCase), verticalN: Math.round(r.downLb * LB * 10) / 10, ...(Math.abs(r.rightLb) > 0.5 ? { horizontalN: Math.round(r.rightLb * LB * 10) / 10 } : {}) });
  return out;
}
const isTruss = (o: Output | null): WoodTrussAnalysisResult | null => (o?.detail && typeof o.detail === "object" && "reactions" in o.detail ? (o.detail as WoodTrussAnalysisResult) : null);
export const trussResultOf = (r: Pick<WoodEngineeringRead, "output">): WoodTrussAnalysisResult | null => isTruss(r.output);

/** A support transfers all of its cases to exactly one physical bearing.
 * Validate both directions for new transfers and recorded links. */
export function mapTrussReactions(cases: TrussBearingCases, bearings: WoodTrussData["bearings"], destinations: Readonly<Record<string, string>>) {
  const joints = Object.keys(cases);
  if (Object.keys(destinations).length !== joints.length || joints.some((j) => !Object.hasOwn(destinations, j))) {
    return { refused: `say which bearing each support is: the analysis has ${joints.join(", ")}.` } as const;
  }
  const ids = bearings.map((b) => b.id);
  const mapped = new Map(Object.entries(destinations).map(([joint, id]) => [id, cases[joint]]));
  if (new Set(ids).size !== ids.length || mapped.size !== joints.length || mapped.size !== ids.length || ids.some((id) => !mapped.has(id))) {
    return { refused: `the truss's bearings are ${ids.join(", ")}: give each of them exactly one support.` } as const;
  }
  return { bearings: bearings.map((b) => ({ ...b, cases: (mapped.get(b.id) ?? []).map((c) => ({ ...c })) })) } as const;
}

const differs = (a: NonNullable<WoodTrussData["bearings"][number]["cases"]>, b: TrussBearingCases[string]): boolean => {
  const near = (x = 0, y = 0) => Math.abs(x - y) <= Math.max(1, 0.001 * Math.abs(y));
  return a.length !== b.length || b.some((want) => { const has = a.find((c) => c.case === want.case); return !has || !near(has.verticalN, want.verticalN) || !near(has.horizontalN, want.horizontalN); });
};

const cache = new WeakMap<Elements, Map<string, WoodEngineeringRead>>();
export const woodEngineeringRecords = (elements: Elements): BimElement[] => elementsOfKind(elements, "component").filter(isWoodEngineering).sort((a, b) => a.id.localeCompare(b.id));
export function woodEngineeringOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): WoodEngineeringRead | null {
  if (!isWoodEngineering(el)) return null;
  const byId = cache.get(elements) ?? new Map<string, WoodEngineeringRead>();
  cache.set(elements, byId);
  const key = `${units}:${el.id}`;
  const had = byId.get(key);
  if (had) return had;
  const problems: string[] = [];
  const stored = readJson(el, RECORD, problems) ?? null;
  const stated = readJson(el, INPUT, problems) ?? null;
  const made = !stored || !stated
    ? { id: el.id, record: stored, stated: stated ?? {}, input: {}, digest: "", output: null, status: "refused" as const, governing: null, utilisation: null, notPermitted: null, stale: false, dependsOn: [el.id],
        findings: [{ severity: "error" as const, code: "unreadable" as const, message: `Wood engineering check ${el.id}: ${problems[0] ?? "nothing is stated in it"}`, ids: [el.id] }] }
    : { id: el.id, ...work(elements, el.id, stored, stated, units) };
  byId.set(key, made);
  return made;
}

function work(elements: Elements, self: string, stored: EngineeringRecord, stated: EngineeringInput, units: UnitSystem): Omit<WoodEngineeringRead, "id"> {
  const run = runEngineering(elements, stored.kind, stored.name, stored.member, stated, units);
  const dependsOn = new Set([self, ...run.dependsOn, ...(stored.feeds ?? []).map((f) => f.truss)]);
  const findings: EngineeringFinding[] = [];
  const say = (severity: EngineeringFinding["severity"], code: EngineeringFinding["code"], message: string, ids: readonly string[] = []) => findings.push({ severity, code, message: `${stored.name}: ${message}`, ids: [self, ...ids] });
  const member = stored.member ? [stored.member.framing] : [];
  const stale = run.digest !== stored.digest;
  if (run.status === "fails") {
    const over = run.utilisation === null || run.utilisation > 1 ? `${run.governing ?? "a check"} is over its limit${run.utilisation === null ? "" : ` (${Math.round(run.utilisation * 100)}%)`}` : null;
    say("error", "fails", [run.notPermitted && `not permitted, whatever its strength: ${run.notPermitted}`, over].filter(Boolean).join(". Also, "), member);
  } else if (run.status !== "passes") say("warning", "incomplete", run.open[0] ?? "not everything it needs is stated", member);
  if (stale) say("warning", "stale", `what it was worked out from has changed since revision ${stored.revision} was saved. The answer shown is today's`, member);
  const truss = isTruss(run.output);
  for (const f of stored.feeds ?? []) {
    const type = elements[f.truss];
    const read = type?.kind === "part_type" ? readWoodTruss(type.definition) : null;
    const want = truss ? trussBearingCases(truss, f.set) : { refused: "the analysis has no reactions" };
    if (!read?.ok) { say("warning", "reactions", `the truss ${f.truss} it hands its reactions to can't be read`); continue; }
    if ("refused" in want && typeof want.refused === "string") { say("warning", "reactions", `it can't hand its reactions to ${read.data.mark}: ${want.refused}`, [f.truss]); continue; }
    const cases = want as TrussBearingCases;
    const mapped = mapTrussReactions(cases, read.data.bearings, f.bearings);
    if (mapped.refused !== undefined) { say("warning", "reactions", `it can't hand its reactions to ${read.data.mark}: ${mapped.refused}`, [f.truss]); continue; }
    const off = mapped.bearings.filter((b, i) => differs(read.data.bearings[i]?.cases ?? [], b.cases));
    if (off.length) say("warning", "reactions", `truss ${read.data.mark}'s reactions at ${off.map((b) => b.id).join(", ")} aren't this analysis's any more. Hand them on again, or take the link out`, [f.truss]);
  }
  return { record: stored, stated, input: run.input, digest: run.digest, output: run.output, status: run.status, governing: run.governing, utilisation: run.utilisation, notPermitted: run.notPermitted, stale, findings, dependsOn: [...dependsOn] };
}

export interface EngineeringRun { readonly input: EngineeringInput; readonly digest: string; readonly output: Output | null; readonly status: WoodEngineeringRead["status"]; readonly governing: string | null; readonly utilisation: number | null; readonly notPermitted: string | null; readonly open: readonly string[]; readonly dependsOn: readonly string[] }
/** Runs one check on what is stated and what the model gives now. Stores nothing. */
export function runEngineering(elements: Elements, kind: EngineeringKind, name: string, member: EngineeringRecord["member"], stated: EngineeringInput, units: UnitSystem = "imperial"): EngineeringRun {
  const { input, problems, dependsOn } = fill(elements, kind, name, member, stated, units);
  const digest = inputDigest(input);
  if (problems.length) return { input, digest, output: null, status: "incomplete", governing: null, utilisation: null, notPermitted: null, open: problems, dependsOn };
  const output = RUN[kind](input, units);
  const value = (key: string) => output.values.find((v) => v.key === key)?.value;
  const status = value("status");
  const worst = value("max_utilisation"), governing = value("governing"), barred = value("not_permitted");
  return {
    input, digest, output, status: status === "passes" || status === "fails" || status === "incomplete" ? status : "refused",
    governing: typeof governing === "string" ? governing : null, utilisation: typeof worst === "number" ? worst : null, notPermitted: typeof barred === "string" ? barred : null, open: output.issues.filter((i) => i.severity === "error").map((i) => i.message), dependsOn,
  };
}

/** What a check stores, with the digest of what it runs on now. */
export function woodEngineeringValues(elements: Elements, spec: Omit<EngineeringRecord, "digest"> & { readonly input: EngineeringInput }, units: UnitSystem = "imperial"): { readonly values: Readonly<Record<string, string | null>>; readonly run: EngineeringRun } | { readonly refused: string } {
  const { input, ...rest } = spec;
  // As it reads back: JSON has no undefined.
  const stated: EngineeringInput = INPUT.schema.parse(JSON.parse(JSON.stringify(input)));
  const run = runEngineering(elements, rest.kind, rest.name, rest.member, stated, units);
  const out: Record<string, string | null> = {};
  const refused = writeJson(RECORD, { ...rest, digest: run.digest }, out) ?? writeJson(INPUT, { ...stated }, out);
  return refused ? { refused } : { values: out, run };
}
/** The same check with its reactions handed to a truss. */
export function withFeed(el: BimElement, feed: NonNullable<EngineeringRecord["feeds"]>[number]): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const problems: string[] = [];
  const stored = readJson(el, RECORD, problems);
  if (!stored) return { refused: problems[0] ?? "nothing is stored in it" };
  const out: Record<string, string | null> = {};
  const refused = writeJson(RECORD, { ...stored, feeds: [...(stored.feeds ?? []).filter((f) => f.truss !== feed.truss), feed] }, out);
  return refused ? { refused } : { values: out };
}
