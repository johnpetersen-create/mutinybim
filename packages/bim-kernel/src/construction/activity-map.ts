import { z } from "zod";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { sourceDocumentPinSchema, worksheetCellRangeSchema, type SourceDocumentPin } from "../graph/document-evidence";
import { takeoffTotals, type TakeoffTotal } from "../qto/takeoff";
import type { ModelState } from "../types";
import { constructionStageRecordDigest, isConstructionStage, stageMembersOf } from "./members";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/);
const text = z.string().trim().min(1).max(200);
const locator = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("cells"), sheet: text, range: worksheetCellRangeSchema }),
  z.strictObject({ kind: z.literal("page"), page: z.number().int().min(1), section: text }),
  z.strictObject({ kind: z.literal("record"), key: id }),
]);
const activity = z.strictObject({ id, label: text, kind: z.enum(["work", "payment", "procurement", "milestone"]), locator });
const measureKey = z.string().regex(/^qto\.[A-Za-z0-9][A-Za-z0-9._:-]*$/).max(128);
const relationship = z.strictObject({
  activityId: id, stageId: id, locator, purpose: z.enum(["context", "quantity_basis"]),
  measures: z.array(measureKey).min(1).max(128).optional(),
  attribution: z.enum(["primary", "reference"]).optional(),
})
  .refine((value) => value.purpose !== "context" || (value.measures === undefined && value.attribution === undefined),
    "A context link does not select or attribute quantity measures.");
const modelPin = z.strictObject({ modelId: text, revision: z.number().int().min(0) });
const request = z.strictObject({
  activitySource: sourceDocumentPinSchema,
  mappingSource: sourceDocumentPinSchema,
  expectedModel: modelPin.optional(),
  classificationSystem: id.optional(),
  activities: z.array(activity).min(1).max(2_000),
  links: z.array(relationship).max(5_000),
});

type Source = SourceDocumentPin;
type Activity = Readonly<z.infer<typeof activity>>;
type Link = Readonly<z.infer<typeof relationship>>;

export interface ActivityModelCoverage {
  /** Full is only for a native model or a script slice whose host proves it is complete. */
  readonly scope: "full" | "limited_slice";
  readonly basis: "model_revision" | "working_preview";
}

export interface ActivityQuantityRef {
  /** Use this native key to join links to a quantity, not to total those links again. */
  readonly key: string;
  readonly group: string;
  readonly groupLabel: string;
  readonly measure: string;
  readonly amount: { readonly value: number; readonly kind: string; readonly unit: string };
  readonly elementCount: number;
  readonly measuredFrom: string;
}

export type ActivityStageWitness = {
  readonly status: "found";
  readonly stageId: string;
  readonly recordVersion: number;
  readonly recordDigest: string;
  readonly name: string;
  readonly plannedStart?: string;
  readonly plannedFinish?: string;
  /** Total when scope is full, visible members only when limited. */
  readonly visibleMemberCount: number;
  readonly quantities: readonly ActivityQuantityRef[];
} | { readonly status: "stage_not_in_model" | "stage_not_in_slice"; readonly stageId: string };

export type ActivityStageLink = Readonly<Omit<Link, "measures">> & {
  readonly requestedMeasures?: readonly string[];
  readonly quantityStatus: "context_only" | "withheld_incomplete_slice" | "stage_unavailable" | "unmeasured" | "measured" | "some_measures_unavailable";
  readonly quantityRefs: readonly string[];
  readonly missingMeasures: readonly string[];
};

export interface ActivityQuantityAttribution {
  /** Joins to the single amount in the named stage's native quantities. */
  readonly quantityRef: string;
  readonly stageId: string;
  readonly status: "attributed" | "reference_only" | "undeclared" | "partially_declared" | "conflicting_primary";
  readonly primaryActivityId?: string;
  readonly uses: readonly {
    readonly activityId: string;
    readonly attribution: "primary" | "reference" | "undeclared";
    readonly locator: Link["locator"];
  }[];
}

export interface ActivityStageMap {
  readonly format: "mutiny-activity-stage-map-v1";
  readonly status: "review_only" | "review_required";
  readonly plannedOnly: true;
  readonly model: Readonly<z.infer<typeof modelPin>> & ActivityModelCoverage;
  readonly sources: { readonly activities: Source; readonly links: Source; readonly mappingDigest: string };
  readonly classificationSystem?: string;
  readonly stages: readonly ActivityStageWitness[];
  /** One attribution row per measured native witness, with no second copy of its amount. */
  readonly quantityAttributions: readonly ActivityQuantityAttribution[];
  readonly activities: readonly (Activity & {
    readonly coverage: "linked" | "unlinked_work" | "without_geometry";
    readonly geometry: "linked_work" | "unlinked_work" | "non_geometric";
    readonly links: readonly ActivityStageLink[];
  })[];
}

const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const contentDigest = (data: unknown): string => `sha256:${sha256HexOf(canonicalJson(data))}`;

function nativeLine(line: TakeoffTotal): ActivityQuantityRef {
  return { key: line.key, group: line.group.key, groupLabel: line.group.label, measure: line.measure.key,
    amount: { value: line.value, kind: line.measure.kind, unit: line.measure.unit }, elementCount: line.elementCount, measuredFrom: line.measure.from };
}

/** Review mappings and native evidence at this model cut. Never authors schedule or progress data. */
export function mapConstructionActivities(model: ModelState, input: unknown, coverage: ActivityModelCoverage = { scope: "full", basis: "model_revision" }): ActivityStageMap {
  const parsed = request.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`Activity/stage map${first?.path.length ? ` ${first.path.join(".")}` : ""}: ${first?.message ?? "invalid mapping"}`);
  }
  const { activitySource, mappingSource, expectedModel, activities, links, classificationSystem } = parsed.data;
  const modelReceipt = { modelId: model.modelId, revision: Number(model.revision), ...coverage };
  if (expectedModel && (coverage.basis !== "model_revision" || expectedModel.modelId !== modelReceipt.modelId || expectedModel.revision !== modelReceipt.revision)) {
    throw new Error("This mapping expects a different committed model revision. Review the current stage evidence before updating its pin.");
  }

  const byActivity = new Map<string, Link[]>();
  const activityKinds = new Map<string, Activity["kind"]>();
  for (const row of activities) {
    if (byActivity.has(row.id)) throw new Error(`The activity source repeats activity ${row.id}.`);
    byActivity.set(row.id, []);
    activityKinds.set(row.id, row.kind);
  }
  const seen = new Set<string>();
  const stageIds = new Set<string>();
  const measuredIds = new Map<string, { all: boolean; readonly keys: Set<string> }>();
  for (const link of links) {
    const activityLinks = byActivity.get(link.activityId);
    if (!activityLinks) throw new Error(`A mapping link names activity ${link.activityId}, which the cited activity source does not contain.`);
    if (link.attribution === "primary" && activityKinds.get(link.activityId) !== "work") {
      throw new Error(`Non-geometric activity ${link.activityId} can reference a quantity, but it cannot be its primary work attribution.`);
    }
    const key = `${link.activityId}\u0000${link.stageId}`;
    if (seen.has(key)) throw new Error(`Activity ${link.activityId} repeats its link to stage ${link.stageId}.`);
    seen.add(key);
    if (link.measures && new Set(link.measures).size !== link.measures.length) throw new Error(`Activity ${link.activityId} repeats a requested quantity measure.`);
    stageIds.add(link.stageId);
    if (link.purpose === "quantity_basis" && isConstructionStage(model.elements[link.stageId])) {
      const selected = measuredIds.get(link.stageId) ?? { all: false, keys: new Set<string>() };
      if (!link.measures) selected.all = true;
      for (const key of link.measures ?? []) selected.keys.add(key);
      measuredIds.set(link.stageId, selected);
    }
    activityLinks.push(link);
  }

  // Use native QTO only when we have a complete snapshot. A partial script slice can hide
  // stage members or a hosted opening, so even values for visible members are withheld.
  const measured = new Map<string, ActivityQuantityRef[]>();
  if (coverage.scope === "full" && measuredIds.size > 0) {
    for (const line of takeoffTotals(model.elements, { ...(classificationSystem ? { system: classificationSystem } : {}) })) {
      if (line.stageId === null || !Number.isFinite(line.value)) continue;
      const selected = measuredIds.get(line.stageId);
      if (!selected || (!selected.all && !selected.keys.has(line.measure.key))) continue;
      const current = measured.get(line.stageId) ?? [];
      current.push(nativeLine(line));
      measured.set(line.stageId, current);
    }
    for (const rows of measured.values()) rows.sort((a, b) => compareText(a.key, b.key));
  }
  const members = stageIds.size ? stageMembersOf(model.elements).byStage : new Map<string, ReadonlySet<string>>();
  const stages = new Map<string, ActivityStageWitness>();
  let review = false;
  for (const stageId of [...stageIds].sort(compareText)) {
    const element = model.elements[stageId];
    if (!isConstructionStage(element)) {
      stages.set(stageId, { status: coverage.scope === "full" ? "stage_not_in_model" : "stage_not_in_slice", stageId });
      review = true;
      continue;
    }
    const { name, plannedStart, plannedFinish } = element.stage;
    stages.set(stageId, { status: "found", stageId, recordVersion: element.version, recordDigest: constructionStageRecordDigest(element), name,
      ...(plannedStart ? { plannedStart } : {}), ...(plannedFinish ? { plannedFinish } : {}),
      visibleMemberCount: members.get(stageId)?.size ?? 0, quantities: measured.get(stageId) ?? [] });
  }
  const byQuantity = new Map<string, { readonly stageId: string; readonly uses: ActivityQuantityAttribution["uses"][number][] }>();
  const mapped = activities.map((row): ActivityStageMap["activities"][number] => {
    // Every activity got its list above, empty when no link names it.
    const mappedLinks = (byActivity.get(row.id) ?? []).map((link): ActivityStageLink => {
      const stage = stages.get(link.stageId);
      if (!stage) throw new Error(`Stage ${link.stageId} was linked but never read.`);
      const selected = stage.status === "found" && link.purpose === "quantity_basis" ? stage.quantities.filter((line) => !link.measures || link.measures.includes(line.measure)) : [];
      const available = new Set(selected.map((line) => line.measure));
      const missingMeasures = coverage.scope === "full" && stage.status === "found" ? (link.measures ?? []).filter((measure) => !available.has(measure)) : [];
      const quantityStatus = stage.status !== "found" ? "stage_unavailable"
        : link.purpose === "context" ? "context_only"
          : coverage.scope !== "full" ? "withheld_incomplete_slice"
            : selected.length === 0 ? "unmeasured" : missingMeasures.length ? "some_measures_unavailable" : "measured";
      if (quantityStatus !== "context_only" && quantityStatus !== "measured") review = true;
      for (const line of selected) {
        const attribution = byQuantity.get(line.key) ?? { stageId: link.stageId, uses: [] };
        attribution.uses.push({ activityId: row.id, attribution: link.attribution ?? "undeclared", locator: link.locator });
        byQuantity.set(line.key, attribution);
      }
      const { measures, ...fields } = link;
      return { ...fields, ...(measures ? { requestedMeasures: measures } : {}), quantityStatus, quantityRefs: selected.map((line) => line.key), missingMeasures };
    });
    const activityCoverage = mappedLinks.length > 0 ? "linked" : row.kind === "work" ? "unlinked_work" : "without_geometry";
    if (activityCoverage === "unlinked_work") review = true;
    const geometry = row.kind !== "work" ? "non_geometric" : mappedLinks.length > 0 ? "linked_work" : "unlinked_work";
    return { ...row, coverage: activityCoverage, geometry, links: mappedLinks };
  });
  const quantityAttributions: ActivityQuantityAttribution[] = [...byQuantity].sort(([a], [b]) => compareText(a, b)).map(([quantityRef, { stageId, uses }]) => {
    uses.sort((a, b) => compareText(a.activityId, b.activityId));
    const primary = uses.filter((use) => use.attribution === "primary");
    const [firstPrimary] = primary;
    const undeclared = uses.filter((use) => use.attribution === "undeclared").length;
    const status = primary.length > 1 ? "conflicting_primary"
      : undeclared === uses.length ? "undeclared"
        : undeclared > 0 ? "partially_declared"
          : primary.length === 1 ? "attributed" : "reference_only";
    if (status === "conflicting_primary" || status === "partially_declared") review = true;
    return { quantityRef, stageId, status, ...(status === "attributed" && firstPrimary ? { primaryActivityId: firstPrimary.activityId } : {}), uses };
  });
  return { format: "mutiny-activity-stage-map-v1", status: review ? "review_required" : "review_only", plannedOnly: true, model: modelReceipt,
    sources: { activities: activitySource, links: mappingSource, mappingDigest: contentDigest(parsed.data) },
    ...(classificationSystem ? { classificationSystem } : {}), stages: [...stages.values()], quantityAttributions, activities: mapped };
}
