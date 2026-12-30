import { linkAdapterId, serviceLinkName, type BimElement, type ModelState, type RunSegment, type ServiceLink } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { clip, resolveRuleParams, type RuleContext } from "@permitzip/bim-lint";
import { linkConstruction, racewayText, type FeederRaceway } from "../catalog/feeder-types";
import { CONDUIT_TRADE_SIZES, conduitProduct, conduitTradeInches } from "../conduit/products";
import { PVC_SCHEDULE, RACEWAY_GRADE } from "../conduit/installation";
import { atOf } from "./electrical";

const RULE = "feeder-raceway";
const params = {
  minimumTradeSizeIn: {
    type: "number", default: 0, unit: "in", min: 0,
    description: "Require a linked raceway at or above this nominal trade size. Zero turns off the project modeling requirement. Linked segments are still checked.",
  },
} as const;

/** The catalog accepts engineer-written names. Recognize listed sizes only, never parse a prefix of a custom value. */
function nominalInches(text: string): number | null {
  const value = text.trim().replace(/\s*(?:"|″|in\.?)$/i, "").replace(/¼/g, " 1/4").replace(/½/g, " 1/2").replace(/¾/g, " 3/4").trim().replace(/\s+/, "-");
  return CONDUIT_TRADE_SIZES.find((s) => s.label === `${value}"` || (/^\d+(?:\.\d+)?$/.test(value) && s.inches === Number(value)))?.inches ?? null;
}

function specification(raceway: FeederRaceway | null) {
  const type = raceway?.type.toLowerCase();
  const schedule = type === "pvc40" ? "40" : type === "pvc80" ? "80" : null;
  const product = type ? conduitProduct(schedule ? "pvc" : type) : null;
  return {
    label: raceway ? racewayText(raceway) : "unspecified",
    family: product && !product.isCable ? product.type : null,
    inches: raceway ? nominalInches(raceway.tradeSize) : null,
    schedule,
  };
}

type Specification = ReturnType<typeof specification>;

/** A realization says only which segments. Neither position, size nor count proves a grade, parallel set or complete route. */
function compare(run: RunSegment, specs: readonly Specification[], sets: number): string | null {
  const size = run.size;
  if (run.domain !== "conduit" || size.shape !== "conduit" || conduitProduct(size.conduitType)?.isCable) {
    return "Cannot verify the linked segment as a raceway.";
  }
  const grade = run.values?.[RACEWAY_GRADE];
  const schedule = run.values?.[PVC_SCHEDULE];
  if (grade !== undefined && grade !== "above" && grade !== "below") return "Cannot verify grade. Check the segment declaration.";
  if (schedule !== undefined && schedule !== "40" && schedule !== "80") return "Cannot verify PVC schedule. Check the segment declaration.";
  if (schedule && size.conduitType !== "pvc") return `Conflict. Clear the PVC schedule on ${size.conduitType.toUpperCase()}.`;

  const inches = conduitTradeInches(size.tradeSizeMm);
  const selected = grade === "below" ? specs[1] : grade === "above" ? specs[0] : undefined;
  const applicable = selected ? [selected] : specs;
  const matches = applicable.filter((s) =>
    (!s.schedule || !schedule || s.schedule === schedule) &&
    (!s.family || s.family === size.conduitType) && (s.inches === null || inches === null || s.inches === inches),
  );
  if (!matches.length) {
    const actual = `${inches === null ? "unlisted size" : inches + " in"} ${size.conduitType.toUpperCase()}`;
    const installed = actual + (schedule ? " Sch " + schedule : "") + (grade ? " " + grade + " grade" : "");
    return `Conflict. Modeled ${installed} does not match the schedule.`;
  }
  const gaps: string[] = [];
  if (applicable.length > 1) gaps.push("above/below grade");
  if (sets > 1) gaps.push(`${sets} parallel sets`);
  if (!schedule && matches.some((s) => s.schedule)) gaps.push("PVC schedule");
  if (inches === null || matches.some((s) => s.inches === null || !s.family)) gaps.push("trade size or product");
  return gaps.length ? `Cannot verify ${gaps.join(", ")}.` : null;
}

function checkFeeder(ctx: RuleContext, link: ServiceLink) {
  const minimum = resolveRuleParams(ctx.config, RULE).minimumTradeSizeIn;
  const required = typeof minimum === "number" && Number.isFinite(minimum) && minimum > 0;
  const ids = link.realizedBy ?? [];
  if (!required && !ids.length) return;

  const { elements } = ctx.model;
  const { feederType, missingFeederType, conductors } = linkConstruction(elements, link);
  const sets = conductors?.sets ?? 1;
  const above = specification(feederType?.conduit ?? null);
  const below = feederType?.conduitBelowGrade ? specification(feederType.conduitBelowGrade) : above;
  const same = above === below || (above.inches !== null && above.inches === below.inches && above.family !== null &&
    above.family === below.family && !above.schedule && !below.schedule);
  const specs = same ? [above] : [above, below];
  const expected = specs.length === 1 ? above.label : `${above.label} above, ${below.label} below`;
  const name = clip(serviceLinkName(elements, link), 30);
  const report = (reason: string, id?: string) => {
    const target = id && elements[id] ? id : link.members[0]?.elementId ?? link.source.elementId;
    ctx.emit({
      rule: RULE, severity: "warning",
      elementIds: id && elements[id] ? [link.id, id] : [link.id],
      at: atOf(ctx, target),
      subject: JSON.stringify([reason, feederType?.mark ?? missingFeederType, expected, sets, id, minimum]),
      message: clip(`${name}${id ? " / " + clip(id, 24) : ""}. ${reason} Scheduled ${expected}.`),
    });
  };

  if (!ids.length) {
    if (!required || specs.every((s) => s.inches !== null && s.inches < minimum)) return;
    if (specs.every((s) => s.inches !== null && s.inches >= minimum && s.family)) {
      report(`No raceway linked. Project requires modeling from ${minimum} in.`);
    } else {
      report(`Cannot verify the ${minimum} in project threshold. Check trade size, type and grade.`);
    }
    return;
  }
  for (const id of ids) {
    const run = elements[id];
    const issue = run?.kind === "run_segment" ? compare(run, specs, sets) : "Cannot verify the linked segment. Check the reference.";
    if (issue) report(issue, id);
  }
}

/** Project coordination only. A quiet result means no discrepancy was found on the named segments. */
export const feederRacewayRule = {
  id: RULE, version: 1, pack: "electrical", severity: "warning",
  title: "Feeder raceway missing, inconsistent with the schedule or unverified",
  scope: "element", kinds: ["service_link"], reads: ["service_catalog", "run_segment"],
  params,
  partialModelReadIssue(_model: ModelState, scope: PackReadScope) {
    const missing = ["service_link", "service_catalog", "run_segment", "part", "part_type", "level"].filter((k) => !scope.holdsAll(k));
    return missing.length ? `To check feeder raceways, include ${missing.join(", ")} in reads.kinds or set reads.all to true.` : null;
  },
  run(ctx: RuleContext, el: BimElement) {
    if (el.kind === "service_link" && el.role === "feeder" && linkAdapterId(el) === "electrical") checkFeeder(ctx, el);
  },
} as const;
