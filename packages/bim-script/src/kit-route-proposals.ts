// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, elbowFrame, isGravity, isPumpedSegment, sha256HexOf, straightPiece, systemRules, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { activeLintRules, type Finding } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { evaluateTrialClashes, runClashCheck, type TrialClashIndex } from "./kit-checks";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { routeLinkLimits } from "./route-link-coverage";
import { onCompleteWorking, ScriptBuildError, sliceOf, withWorkingEdits } from "./working";

/**
 * `routes.reviewProposals` / `useProposal` (#225): several ways to run one service, side by side, before any is drawn.
 *
 * The script draws each way with the calls it already has. Each is drawn on the working copy, read by the model's own
 * checks and by the script's trade checks, and taken off again. What the service needs answered (a drain's fall and
 * vent, a pressure pipe's pressure, a duct's airflow, a conduit's fill, everyone's supports) stays on the list until a
 * check answers it, so a route that only clears what is around it never reads as a design that works.
 */

export type RouteSubject = "fall" | "vent" | "pressure" | "airflow" | "electrical" | "support" | "access" | "insulation" | "linked_models";
export type RouteCheckOutcome = "meets" | "fails" | "unknown";
/** What one proposal drew, for a check to read. */
export interface DrawnProposal {
  readonly name: string;
  /** Straight pieces and fittings it added or changed. */
  readonly pieces: readonly string[];
  readonly removed: readonly string[];
}
export interface RouteCheckAnswer {
  readonly outcome: RouteCheckOutcome;
  /** The figure and what it was held to, in words. */
  readonly detail: string;
}
export interface RouteProposal {
  readonly name: string;
  /** Draws this way with the usual calls (`routes.along`, `routes.branch`, `structural.useServiceRoute`). It is run on a copy and taken off again. */
  readonly draw: () => void;
}
export interface RouteReviewSpec {
  /** 1 to 12 ways, each with its own name. */
  readonly proposals: readonly RouteProposal[];
  /** Clear space to keep to other services and to the building. No default: it is the project's to set. */
  readonly clearance: Measure;
  /** Your trade checks. Each runs with that proposal drawn, so it can call any kit read or calculation. One it leaves out stays open. */
  readonly checks?: Readonly<Partial<Record<RouteSubject, (drawn: DrawnProposal) => RouteCheckAnswer>>>;
}
export interface RouteSubjectResult {
  readonly subject: RouteSubject;
  readonly outcome: RouteCheckOutcome | "not_checked";
  readonly detail: string;
}
export interface RouteProposalFinding {
  readonly rule: string;
  readonly severity: "error" | "warning";
  readonly message: string;
  /** What it meets that was already in the model. */
  readonly with: readonly string[];
}
/**
 * refused: it can't be drawn. fails: something is in the way, or a check fails. open: nothing fails, and at least one
 * subject is unknown or not checked. checked: nothing fails and every subject this service needs was answered.
 */
export type RouteProposalStatus = "refused" | "fails" | "open" | "checked";
export interface RouteProposalResult {
  readonly name: string;
  readonly status: RouteProposalStatus;
  /** 1 is the one with the fewest open subjects, then the fewest warnings, the shortest, then the fewest bends. Null when it is refused or fails. */
  readonly rank: number | null;
  /** Straight pipe, duct or conduit it adds, less what it takes away. */
  readonly length: Measure;
  readonly bends: number;
  readonly findings: readonly RouteProposalFinding[];
  readonly subjects: readonly RouteSubjectResult[];
  readonly reasons: readonly string[];
  /** Identifies this result. `useProposal` refuses when drawing it again gives another. */
  readonly basis: string;
}
export interface RouteProposalReview {
  readonly proposals: readonly RouteProposalResult[];
  readonly notChecked: readonly string[];
}

const OPTIONS = knownOptionKeys<RouteReviewSpec>({ proposals: true, clearance: true, checks: true });
const SUBJECTS: Readonly<Record<RouteSubject, string>> = {
  fall: "Fall along the drain and its trap arm", vent: "Trap arm length and venting", pressure: "Pressure loss and the pressure left at the far end", airflow: "Airflow and air speed",
  electrical: "Conductor fill, voltage drop and bends between pulls", support: "Hangers and supports", access: "Access to valves, cleanouts and joints", insulation: "Room for insulation", linked_models: "Linked models",
};
const NOT_CHECKED = [
  "Only the ways given were looked at. A better one may exist.",
  "How each way would look on the plans and sheets. Run the checks again once one is drawn.",
  "A clear way isn't an approved design. Openings through structure and rated construction are for the people responsible for them.",
];
/** Rules that speak to a subject a check has to answer: a finding from one of these fails it. */
const RULE_SUBJECT: Readonly<Record<string, RouteSubject>> = {
  "trap-arm-fall": "fall", "sewer-walk": "fall", "trap-arm-length": "vent", "fixture-drain-vertical-before-vent": "vent", "wet-vent-order": "vent", "wet-vent-connections": "vent", "dry-vent-rise": "vent", "vent-drain-back": "vent", "unvented-fixture-trap": "vent",
  "conduit-fill": "electrical", "conduit-bend-radius": "electrical", "water-pressure-prv-required": "pressure",
};
type Run = Extract<BimElement, { kind: "run_segment" }>;
const MAY_DRAW: ReadonlySet<string> = new Set(["run_segment", "run_fitting", "mep_system", "part", "part_type", "text", "tag"]);
/** The rollback of a trial that went well. */
class TrialDone extends Error {
  constructor(readonly result: Omit<RouteProposalResult, "rank">) { super(); }
}
/** The proposal drew something a route may not. */
class RouteScopeError extends Error {}

const lengthOf = (model: ModelState, ids: readonly string[]): number => ids.reduce((sum, id) => {
  const el = model.elements[id];
  return el?.kind === "run_segment" ? sum + straightPiece(model.elements, el).lengthMm : sum;
}, 0);

function needsOf(model: ModelState, pieces: readonly string[]): RouteSubject[] {
  const out = new Set<RouteSubject>();
  for (const id of pieces) {
    const run = model.elements[id];
    if (run?.kind !== "run_segment") continue;
    for (const s of serviceNeeds(model, run)) out.add(s);
  }
  out.add("support");
  return [...out];
}
function serviceNeeds(model: ModelState, run: Run): readonly RouteSubject[] {
  if (run.domain === "duct") return ["airflow", "pressure"];
  if (run.domain !== "pipe") return ["electrical"];
  const system = model.elements[run.systemId];
  if (system?.kind !== "mep_system") return ["pressure", "fall", "vent"];
  if (system.systemKind === "vent") return ["vent"];
  return isGravity(system.systemKind) && !isPumpedSegment(run) ? ["fall", "vent"] : ["pressure"];
}

const round = (v: number): number => Math.round(v * 10) / 10;
const sentence = (text: string): string => text.trim().replace(/\.$/, "");

/** Compare the physical route, including service and size, without relying on fresh ids from ctx.id(). */
function routeShape(before: ModelState, model: ModelState, pieces: readonly string[], removed: readonly string[]): string {
  return canonicalJson([[...removed].sort(), pieces.map((id) => {
    const piece = model.elements[id];
    if (piece?.kind !== "run_segment" && piece?.kind !== "run_fitting") return null;
    const system = model.elements[piece.systemId];
    const common = [before.elements[id] ? id : null, piece.levelId, piece.domain, before.elements[piece.systemId] ? piece.systemId : null, system?.kind === "mep_system" ? system.systemKind : null];
    return piece.kind === "run_segment"
      ? [...common, piece.start, piece.end, piece.size, piece.insulation, piece.flex, piece.widthAxis]
      : [...common, piece.fittingType, piece.position, piece.family, piece.params, piece.insulation, piece.ports.map((p) => [p.position, p.direction, p.size])];
  }).map(canonicalJson).sort()]);
}

interface Read {
  readonly shape: string;
  readonly own: ReadonlySet<string>;
  readonly near: readonly Finding[];
  readonly lengthMm: number;
  readonly bends: number;
  readonly answers: ReadonlyMap<RouteSubject, RouteCheckAnswer | null>;
  readonly linkedLimits: readonly string[];
}

/** The model's own checks, less those that draw whole views and sheets: how a trial would look on paper isn't how it runs. */
const checkOptions = () => ({
  ruleset: "default", minSeverity: "warning", skipRules: activeLintRules().filter((r) => r.scope === "document").map((r) => r.id),
} as const);

function readDrawn(ctx: ScriptContext, helper: string, before: ModelState, spec: RouteReviewSpec, name: string): Read {
  const drawn = onCompleteWorking(ctx, helper, (model) => {
    const changed = Object.keys(model.elements).filter((id) => model.elements[id] !== before.elements[id]), gone = Object.keys(before.elements).filter((id) => !model.elements[id]);
    const other = [...changed.map((id) => model.elements[id]), ...gone.map((id) => before.elements[id])].find((el) => el && !MAY_DRAW.has(el.kind));
    if (other) throw new RouteScopeError(`it changes ${other.id}, a ${other.kind.replaceAll("_", " ")}. A proposal may only draw or move ducts, pipes, conduits and parts`);
    const isRun = (el: BimElement | undefined): boolean => el?.kind === "run_segment" || el?.kind === "run_fitting";
    const pieces = changed.filter((id) => isRun(model.elements[id])), removed = gone.filter((id) => isRun(before.elements[id]));
    const turns = (m: ModelState, ids: readonly string[]) => ids.filter((id) => { const el = m.elements[id]; return el?.kind === "run_fitting" && elbowFrame(el, m.elements) !== null; }).length;
    // A route may also draw or change a system, a hosted part, or the annotations
    // that identify it. Include those edits and their connections in the review.
    const fresh = new Map(changed.filter(id => !before.elements[id]).map((id, i) => [id, i] as const));
    const touched = new Set([...changed, ...gone]);
    const joins = model.connections.filter(({ a, b }) => touched.has(a.elementId) || touched.has(b.elementId)).map(({ a, b }) => [a, b]);
    const records = changed.filter(id => !isRun(model.elements[id])).map(id => {
      const el = model.elements[id];
      // The generated system name has the last four characters of its fresh id.
      if (el?.kind === "mep_system" && fresh.has(id) && el.name === `${systemRules(el.systemKind).label} ${id.slice(-4)}`) {
        return { ...el, name: null };
      }
      return el;
    });
    const related = JSON.stringify([records, [...gone].sort(), joins], (key, value: unknown) =>
      typeof value === "string" && (key === "id" || key.endsWith("Id")) && fresh.has(value) ? { local: fresh.get(value) } : value);
    return {
      model, shape: canonicalJson([routeShape(before, model, pieces, removed), related]), pieces, removed, needs: needsOf(model, pieces),
      lengthMm: lengthOf(model, pieces) - lengthOf(before, [...pieces, ...removed]), bends: turns(model, pieces) - turns(before, [...pieces, ...removed]),
    };
  });
  if (!drawn.pieces.length) throw new RouteScopeError("it draws no duct, pipe or conduit");
  const near = runClashCheck(ctx, { ...checkOptions(), ids: drawn.pieces, softClearance: spec.clearance, structureClearance: spec.clearance });
  const answers = new Map<RouteSubject, RouteCheckAnswer | null>(drawn.needs.map((s) => [s, null]));
  for (const subject of Object.keys(spec.checks ?? {}) as RouteSubject[]) {
    const check = spec.checks?.[subject];
    if (!check) continue;
    const said = check({ name, pieces: drawn.pieces, removed: drawn.removed });
    if (!said || !["meets", "fails", "unknown"].includes(said.outcome) || typeof said.detail !== "string" || !said.detail.trim()) throw new ScriptBuildError(`${helper}: checks.${subject} gives back { outcome: "meets" | "fails" | "unknown", detail: "in words" }.`);
    answers.set(subject, said);
  }
  const missing = ctx.model.linkedModels().filter((l) => l.source !== "host" || !l.elementCount).map((l) => l.name);
  const linkedLimits = routeLinkLimits(ctx, missing);
  if (onCompleteWorking(ctx, helper, (model) => model) !== drawn.model) throw new ScriptBuildError(`${helper}: checks may only read the drawn proposal.`);
  return { shape: drawn.shape, own: new Set(drawn.pieces), near, lengthMm: drawn.lengthMm, bends: drawn.bends, answers, linkedLimits };
}

/** Roll back every trial except the exact draw rechecked by useProposal.
 * Replaying a callback after validation could stage a different route or unrelated edits. */
function reviewOne(ctx: ScriptContext, helper: string, spec: RouteReviewSpec, proposal: RouteProposal, baseline: TrialClashIndex, chosen?: { readonly basis: string }): Omit<RouteProposalResult, "rank"> {
  const before = onCompleteWorking(ctx, helper, (model) => model);
  let drew = false;
  try {
    return withWorkingEdits(ctx, helper, () => {
      const back: unknown = proposal.draw();
      if (back instanceof Promise) throw new ScriptBuildError(`${helper}: ${proposal.name}'s draw can't wait for anything. Read what it needs first.`);
      drew = true;
      const read = readDrawn(ctx, helper, before, spec, proposal.name);
      const result = resultOf(ctx, before, spec, proposal, read, baseline);
      if (!chosen) throw new TrialDone(result);
      if (result.status === "fails") throw new ScriptRunError(`${helper}: ${proposal.name} can't be used. ${result.reasons[0] ?? ""}`.trim());
      if (result.basis !== chosen.basis) throw new ScriptRunError(`${helper}: ${proposal.name} doesn't read as it did when it was reviewed. The model, the proposal or a check has changed. Review it again.`);
      return result;
    });
  } catch (err) {
    if (err instanceof TrialDone) return err.result;
    if (err instanceof RouteScopeError || (!drew && err instanceof ScriptRunError)) {
      if (chosen) throw new ScriptRunError(`${helper}: ${proposal.name} can't be used. ${err.message}`);
      return refusedResult(proposal.name, err.message);
    }
    throw err;
  }
}

function resultOf(ctx: ScriptContext, before: ModelState, spec: RouteReviewSpec, proposal: RouteProposal, read: Read, baseline: TrialClashIndex): Omit<RouteProposalResult, "rank"> {
  const { own, near, answers, linkedLimits } = read;
  const nearby = near.filter((f) => !f.elementIds.some((id) => own.has(id)));
  const named = [...new Set(nearby.flatMap((f) => f.elementIds))].filter((id) => before.elements[id]);
  // Compare against the snapshot from before this draw, in the same pack and link scope.
  const clearanceIn = measureIn(spec.clearance, "in");
  const standing = new Set(named.length ? onCompleteWorking(ctx, "routes.reviewProposals", () => evaluateTrialClashes(before, {
    ...checkOptions(), ids: named.sort(), involving: true, softClearanceIn: clearanceIn, structureClearanceIn: clearanceIn,
  }, baseline, undefined, sliceOf(ctx))).map((f) => f.id) : []);
  const found = near.filter((f) => !standing.has(f.id));
  const findings = found.map((f): RouteProposalFinding => ({
    rule: f.rule, severity: f.severity === "error" ? "error" : "warning", message: f.message, with: [...f.elementIds.filter((id) => before.elements[id] && !own.has(id)), ...(f.linked ?? []).map((l) => l.globalId)],
  })).sort((a, b) => a.severity.localeCompare(b.severity) || a.rule.localeCompare(b.rule));

  const subjects = [...answers].map(([subject, said]): RouteSubjectResult => {
    const broken = found.filter((f) => RULE_SUBJECT[f.rule] === subject);
    if (broken.length) return { subject, outcome: "fails", detail: broken.map((f) => f.message).join(" ") };
    return said ? { subject, outcome: said.outcome, detail: said.detail.trim() } : { subject, outcome: "not_checked", detail: `${SUBJECTS[subject]}: no check was given.` };
  });
  if (linkedLimits.length) {
    const index = subjects.findIndex((s) => s.subject === "linked_models");
    const missing: RouteSubjectResult = { subject: "linked_models", outcome: "unknown", detail: linkedLimits.join(" ") };
    if (index < 0) subjects.push(missing);
    else if (subjects[index]?.outcome !== "fails") subjects[index] = missing;
  }
  const reasons = [...new Set([
    ...findings.filter((f) => f.severity === "error").map((f) => f.message),
    ...subjects.filter((s) => s.outcome === "fails").map((s) => s.detail),
  ])];
  const open = subjects.some((s) => s.outcome === "unknown" || s.outcome === "not_checked");
  const status: RouteProposalStatus = reasons.length ? "fails" : open ? "open" : "checked";
  const result = { name: proposal.name, status, length: measure("length", round(read.lengthMm), "mm"), bends: read.bends, findings, subjects, reasons };
  return { ...result, basis: basisOf(result, read.shape, measureIn(spec.clearance, "mm")) };
}
/** New pieces get new ids each time they are drawn, so ids of its own never count. */
const basisOf = (r: Omit<RouteProposalResult, "rank" | "basis">, shape?: string, clearanceMm?: number): string =>
  sha256HexOf(canonicalJson([shape, clearanceMm, r.name, r.status, round(measureIn(r.length, "mm")), r.bends, r.findings.map((f) => [f.rule, f.severity, f.with]), r.subjects.map((s) => [s.subject, s.outcome, s.detail])])).slice(0, 20);
function refusedResult(name: string, why: string): Omit<RouteProposalResult, "rank"> {
  const result = { name, status: "refused" as const, length: measure("length", 0, "mm"), bends: 0, findings: [], subjects: [], reasons: [`It can't be drawn: ${sentence(why)}.`] };
  return { ...result, basis: basisOf(result) };
}

function checkSpec(helper: string, spec: RouteReviewSpec): void {
  if (!spec || typeof spec !== "object") throw new ScriptBuildError(`${helper} needs { proposals, clearance }.`);
  assertKnownOptions(spec, OPTIONS, helper);
  if (!spec.proposals?.length || spec.proposals.length > 12) throw new ScriptBuildError(`${helper} takes 1 to 12 proposals.`);
  const names = spec.proposals.map((p) => p?.name);
  if (names.some((n) => typeof n !== "string" || !n.trim()) || new Set(names).size !== names.length) throw new ScriptBuildError(`${helper}: give each proposal a name of its own.`);
  if (spec.proposals.some((p) => typeof p.draw !== "function")) throw new ScriptBuildError(`${helper}: each proposal's draw is a function that draws it, like () => { routes.along(ctx, …); }.`);
  const clear = spec.clearance?.kind === "length" ? measureIn(spec.clearance, "mm") : NaN;
  if (!Number.isFinite(clear) || clear < 0) throw new ScriptBuildError(`${helper}: state the clearance to keep, like units.in(2). There is no default.`);
  const unknown = Object.keys(spec.checks ?? {}).find((k) => !Object.hasOwn(SUBJECTS, k));
  if (unknown !== undefined) throw new ScriptBuildError(`${helper}: "${unknown}" isn't a subject to check. Use ${Object.keys(SUBJECTS).join(", ")}.`);
}

/** See `routes.reviewProposals`. */
export function reviewRouteProposals(ctx: ScriptContext, spec: RouteReviewSpec): RouteProposalReview {
  const helper = "routes.reviewProposals";
  checkSpec(helper, spec);
  // One index for the unedited model. The working index follows each trial separately.
  const baseline: TrialClashIndex = { keepAnswers: true };
  const results = spec.proposals.map((p) => reviewOne(ctx, helper, spec, p, baseline));
  const openCount = (r: (typeof results)[number]) => r.subjects.filter((s) => s.outcome !== "meets").length;
  const order = results.filter((r) => r.status === "open" || r.status === "checked")
    .sort((a, b) => openCount(a) - openCount(b) || a.findings.length - b.findings.length || measureIn(a.length, "mm") - measureIn(b.length, "mm") || a.bends - b.bends).map((r) => r.name);
  const at = (r: (typeof results)[number]) => (order.includes(r.name) ? order.indexOf(r.name) + 1 : null);
  const proposals = results.map((r): RouteProposalResult => ({ ...r, rank: at(r) }));
  return { proposals: [...proposals].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || 0), notChecked: NOT_CHECKED };
}

/** See `routes.useProposal`. */
export function useRouteProposal(ctx: ScriptContext, spec: RouteReviewSpec, chosen: { readonly name: string; readonly basis: string }): RouteProposalResult {
  const helper = "routes.useProposal";
  checkSpec(helper, spec);
  const proposal = spec.proposals.find((p) => p.name === chosen?.name);
  if (!proposal) throw new ScriptRunError(`${helper}: no proposal is named "${String(chosen?.name)}".`);
  return { ...reviewOne(ctx, helper, spec, proposal, {}, chosen), rank: 1 };
}
