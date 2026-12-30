import { asElementId, fineLengthText, linksOf, resolveFitting, serviceLinksByRun, unitSystemOf, type BimElement, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { clip, feet, type RuleContext, type RuleDef } from "@permitzip/bim-lint";
import { conduitLabel } from "../calc/nec";
import { conduitFillReader, conduitFillReadIssue, hasExtraConductors } from "../calc/modeled-fill";
import { undersizedBendMessage } from "../conduit/fittings";
import { conduitProduct, conduitSizeIssue, racewayBendCodeCitation, racewayMinBendRadiusMm, type ConduitBendMethod } from "../conduit/products";

function runPointAt(ctx: RuleContext, el: RunFitting | RunSegment) {
  const pt =
    el.kind === "run_fitting"
      ? el.position
      : { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2, z: (el.start.z + el.end.z) / 2 };
  return { level: ctx.levelNameOf(el), x_ft: feet(pt.x), y_ft: feet(pt.y), z_ft: feet(pt.z) };
}

function numericParam(params: Readonly<Record<string, number | string>> | undefined, key: string): number | null {
  const raw = params?.[key];
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return null;
}

// A changed bend or leg can affect a short leg outside the edit box.
// Follow the actual run links only. Never fan out through a panel or box.
const connectedLegs: NonNullable<RuleDef["readersOf"]> = function* ({ model }, changed) {
  const pending = new Set(changed);
  // Invalid additions make the whole assignment unverified, even on a
  // disconnected span of the same circuit. Use only explicit assignments.
  let assignments: ReturnType<typeof serviceLinksByRun> | undefined;
  const visited = new Set<string>();
  for (const id of changed) {
    const part = model[id];
    if (part?.kind === "part") for (const [, link] of linksOf(part)) pending.add(link.elementId);
    if (part && part.kind !== "run_segment") continue;
    assignments ??= serviceLinksByRun(model);
    for (const link of assignments.get(asElementId(id)) ?? []) {
      if (visited.has(link.id) || !hasExtraConductors(link)) continue;
      visited.add(link.id);
      for (const segmentId of link.realizedBy ?? []) pending.add(segmentId);
    }
  }
  for (const id of pending) {
    const el = model[id];
    if ((el?.kind !== "run_segment" && el?.kind !== "run_fitting") || el.domain !== "conduit") continue;
    if (el.kind === "run_segment") yield el;
    for (const [, link] of linksOf(el)) pending.add(link.elementId);
  }
};

type FillReader = ReturnType<typeof conduitFillReader>;
const fillReaders = new WeakMap<RuleContext, FillReader>();

// One assignment index and one result per visited span, shared by both rules
// for this lint pass only. A reassignment creates a fresh context.
function assignedConduit(ctx: RuleContext, segmentId: string) {
  let read = fillReaders.get(ctx);
  if (!read) {
    const reader = conduitFillReader(ctx.model);
    const results = new Map<string, ReturnType<FillReader>>();
    read = (id) => {
      const cached = results.get(id);
      if (cached) return cached;
      const result = reader(id);
      results.set(id, result);
      return result;
    };
    fillReaders.set(ctx, read);
  }
  return read(segmentId);
}

/**
 * Conduit and Type SER/SEU service-entrance cable lint rules:
 * - `conduit-bend-radius` (error): flags conduit/SE cable elbows whose
 *   centerline bend radius falls below NEC 2023 Ch. 9 Table 2 (raceways) or
 *   NEC 2023 §338.24, or whose cable outside diameter is unknown.
 * - `conduit-size-unlisted` (warning): flags conduit/SE cable segments using an
 *   unlisted trade size for their product type.
 * - `conduit-fill` (warning): overfilled or unverifiable assigned segments.
 * - `conduit-ampacity-adjustment` (warning): review grouped conductors and neutral duty.
 */
export const conduitRules: readonly RuleDef[] = [
  {
    id: "conduit-bend-radius",
    version: 1,
    pack: "electrical",
    severity: "error",
    title: "Conduit or SE cable bend radius below minimum or unverifiable",
    scope: "element",
    kinds: ["run_fitting"],
    run: (ctx: RuleContext, el: BimElement) => {
      if (el.kind !== "run_fitting" || el.domain !== "conduit" || el.fittingType !== "elbow") return;
      const size = el.ports.find((p) => p.size.shape === "conduit")?.size;
      if (!size || size.shape !== "conduit") return;

      const sysEl = ctx.model.elements[el.systemId];
      const sys = sysEl?.kind === "mep_system" ? sysEl : null;
      const params = el.params ?? resolveFitting(sys, el)?.params;
      const method: ConduitBendMethod = params?.["method"] === "one_shot" ? "one_shot" : "other";
      const minRadiusMm = racewayMinBendRadiusMm(size, method);
      if (minRadiusMm === null) {
        if (conduitProduct(size.conduitType)?.isCable) {
          ctx.emit({
            rule: "conduit-bend-radius",
            severity: "error",
            elementIds: [el.id],
            at: runPointAt(ctx, el),
            message: clip(`${size.conduitType.toUpperCase()} bend radius cannot be verified without the cable outside diameter (${racewayBendCodeCitation(size.conduitType)}). Check the cable data sheet.`),
          });
        }
        return;
      }

      const explicitMm = numericParam(params, "radius_mm") ?? numericParam(params, "radiusMm");
      const rOverW = numericParam(params, "r_over_w");
      const actualRadiusMm = explicitMm ?? (rOverW !== null && rOverW > 0 ? rOverW * size.tradeSizeMm : null);
      if (actualRadiusMm === null || actualRadiusMm >= minRadiusMm - 0.5) return;

      const cite = racewayBendCodeCitation(size.conduitType);
      const units = unitSystemOf(ctx.model);
      const minRatio = Math.ceil((minRadiusMm / size.tradeSizeMm) * 100) / 100;
      const msg = undersizedBendMessage(size, actualRadiusMm, minRadiusMm, units);

      ctx.emit({
        rule: "conduit-bend-radius",
        severity: "error",
        elementIds: [el.id],
        at: runPointAt(ctx, el),
        message: clip(msg),
        fix: {
          tool: "bim_run_script",
          hint: clip(`swap_fitting with r_over_w >= ${minRatio} (${fineLengthText(minRadiusMm, units)} per ${cite})`, 120),
        },
      });
    },
  },
  {
    id: "conduit-size-unlisted",
    version: 1,
    pack: "electrical",
    severity: "warning",
    title: "Conduit or SE cable segment uses an unlisted trade size",
    scope: "element",
    kinds: ["run_segment"],
    run: (ctx: RuleContext, el: BimElement) => {
      if (el.kind !== "run_segment" || el.domain !== "conduit" || el.size.shape !== "conduit") return;
      const issue = conduitSizeIssue(el.size);
      if (!issue) return;
      ctx.emit({
        rule: "conduit-size-unlisted",
        severity: "warning",
        elementIds: [el.id],
        at: runPointAt(ctx, el),
        message: clip(issue),
        fix: {
          tool: "bim_run_script",
          hint: "resize the segment to a listed trade size for this raceway or cable type",
        },
      });
    },
  },
  {
    id: "conduit-fill",
    version: 1,
    pack: "electrical",
    severity: "warning",
    title: "Assigned conduit exceeds its fill limit or cannot be verified",
    scope: "element",
    kinds: ["run_segment"],
    reads: ["service_link", "service_catalog", "determination"],
    readersOf: connectedLegs,
    partialModelReadIssue: (_model, scope) => conduitFillReadIssue(scope),
    run(ctx, el) {
      if (el.kind !== "run_segment" || el.domain !== "conduit") return;
      const result = assignedConduit(ctx, el.id);
      // A spare, unassigned raceway has no claimed inventory. Its explicit
      // read still reports unverified rather than zero occupancy.
      if (!result.linkIds.length || result.status === "within_limit") return;
      const message = result.status === "unverified"
        ? `Fill unverified. ${result.reason}`
        : `${result.conduit.tradeSize} in ${conduitLabel(result.conduitType)} uses ${result.areaIn2.toFixed(4)} in², limit ${result.allowedIn2.toFixed(4)} in² (${result.fillPercent}%). NEC ${result.edition} Ch. 9 Tables 1, 4, 5.`;
      ctx.emit({
        rule: "conduit-fill", severity: "warning", elementIds: [el.id], dependencyIds: result.linkIds,
        at: runPointAt(ctx, el), message: clip(message),
      });
    },
  },
  {
    id: "conduit-ampacity-adjustment",
    version: 1,
    pack: "electrical",
    severity: "warning",
    title: "Assigned conduit needs conductor adjustment or neutral review",
    scope: "element",
    kinds: ["run_segment"],
    reads: ["service_link", "service_catalog", "determination"],
    readersOf: connectedLegs,
    partialModelReadIssue: (_model, scope) => conduitFillReadIssue(scope),
    run(ctx, el) {
      if (el.kind !== "run_segment" || el.domain !== "conduit") return;
      const result = assignedConduit(ctx, el.id);
      const screen = result.adjustment;
      // conduit-fill already flags incomplete assigned inventories.
      if (screen.status === "unverified" || screen.factor === 1) return;
      const summary = screen.status === "neutral_review"
        ? `Review neutral duty (310.15(E)). Possible counts ${screen.minimumCount.currentCarrying} to ${screen.maximumCount.currentCarrying}.`
        : `${screen.currentCarrying} current-carrying conductors at simultaneous use. Review ${Math.round(screen.factor * 100)}% adjustment.`;
      ctx.emit({
        rule: "conduit-ampacity-adjustment", severity: "warning", elementIds: [el.id], dependencyIds: result.linkIds,
        at: runPointAt(ctx, el), message: clip(`${summary} ${screen.cite.text}. Check exceptions, ambient and terminals.`),
        ...(screen.status === "screen" ? { fix: { tool: "bim_run_script", hint: "Compare installed wires to each trip with electrical.conduitReview(ctx, segmentId, { ambientC, terminalC })." } } : {}),
      });
    },
  },
];
