import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { sourceDocumentPinSchema } from "../graph/document-evidence";
import type { ConstructionStageElement } from "../qto/types";
import { previewScheduleRebase } from "../schedules/baseline-rebase";
import type { ModelState } from "../types";
import { computeGanttSchedule } from "./gantt-cpm";
import { constructionStageRecordDigest, constructionStages, isConstructionStage } from "./members";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/);
export const nativeStageDateRebaseInput = z.strictObject({
  modelId: z.string().min(1).max(200), mappingSource: sourceDocumentPinSchema,
  approved: z.unknown(), proposed: z.unknown(), targetAnchor: z.unknown(), logic: z.unknown().optional(),
  stages: z.array(z.strictObject({ stageId: id, laneId: id, bandId: id })).min(1).max(200),
});
export const nativeStageDateReviewDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);

type DatePair = { readonly plannedStart: string; readonly plannedFinish: string };
const bandKey = (lane: string, band: string) => `${lane}\u0000${band}`;
function dateOnly(value: string | undefined): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Recompute the exact stage-date proposal and graph safety. No element is written here. */
export function reviewNativeStageDateRebase(model: ModelState, raw: unknown) {
  const parsed = nativeStageDateRebaseInput.safeParse(raw);
  if (!parsed.success) throw new Error("Provide exact approved and working snapshots and one explicit activity mapping per selected native stage.");
  const input = parsed.data;
  if (input.modelId !== model.modelId) throw new Error("This stage mapping belongs to a different native model.");
  const schedule = previewScheduleRebase(input);
  const blockers: { kind: string; stageId?: string; relatedStageId?: string }[] = [];
  if (schedule.status === "review_required") blockers.push({ kind: "external_schedule_needs_review" });
  const links = [...input.stages].sort((a, b) => a.stageId < b.stageId ? -1 : a.stageId > b.stageId ? 1 : 0);
  const stageIds = new Set(links.map((link) => link.stageId));
  const keys = new Set(links.map((link) => bandKey(link.laneId, link.bandId)));
  if (stageIds.size !== links.length || keys.size !== links.length) throw new Error("The native stage mapping is ambiguous. Use one stage and one activity per link.");
  const bands = new Map(schedule.proposed.lanes.flatMap((lane) => lane.bands.map((band) => [bandKey(lane.id, band.id), band] as const)));
  const updates: Array<{ readonly stageId: string; readonly laneId: string; readonly bandId: string;
    readonly recordVersion: number; readonly recordDigest: string; readonly before: DatePair; readonly after: DatePair }> = [];
  const afterByStage = new Map<string, DatePair>();
  for (const link of links) {
    const stage = model.elements[link.stageId], band = bands.get(bandKey(link.laneId, link.bandId));
    if (!isConstructionStage(stage)) { blockers.push({ kind: "native_stage_unavailable", stageId: link.stageId }); continue; }
    if (!band || band.before.kind !== "dated" || band.after.kind !== "dated") {
      blockers.push({ kind: "activity_unavailable_or_undated", stageId: stage.id }); continue;
    }
    if (band.phase !== "implementation") { blockers.push({ kind: "fixed_pre_implementation", stageId: stage.id }); continue; }
    if (stage.stage.segments?.length) { blockers.push({ kind: "split_native_stage", stageId: stage.id }); continue; }
    const milestone = stage.stage.kind === "milestone";
    const before = { plannedStart: band.before.start, plannedFinish: milestone ? band.before.start : band.before.endExclusive };
    const after = { plannedStart: band.after.start, plannedFinish: milestone ? band.after.start : band.after.endExclusive };
    const currentFinish = milestone ? stage.stage.plannedFinish ?? stage.stage.plannedStart : stage.stage.plannedFinish;
    if (stage.stage.plannedStart !== before.plannedStart || currentFinish !== before.plannedFinish) {
      blockers.push({ kind: "native_stage_no_longer_matches_activity", stageId: stage.id }); continue;
    }
    updates.push({ ...link, recordVersion: stage.version, recordDigest: constructionStageRecordDigest(stage), before, after });
    if (before.plannedStart !== after.plannedStart || before.plannedFinish !== after.plannedFinish) afterByStage.set(stage.id, after);
  }

  const stages = new Map<string, ConstructionStageElement>(constructionStages(model.elements).map((stage) => [stage.id, stage]));
  const neighbors = new Map<string, Set<string>>();
  function relate(a: string, b: string) {
    const existing = neighbors.get(a) ?? new Set<string>();
    existing.add(b);
    neighbors.set(a, existing);
  }
  for (const stage of stages.values()) for (const dep of stage.stage.dependencies ?? []) {
    relate(stage.id, dep.predecessorId);
    relate(dep.predecessorId, stage.id);
  }
  const closure = new Set(stageIds);
  for (const id of closure) for (const neighbor of neighbors.get(id) ?? []) closure.add(neighbor);
  const graph: ConstructionStageElement[] = [], nativeGraphPins: { id: string; digest: string }[] = [];
  for (const id of [...closure].sort()) {
    const stage = stages.get(id);
    if (!stage) { blockers.push({ kind: "native_dependency_unavailable", stageId: id }); continue; }
    nativeGraphPins.push({ id, digest: constructionStageRecordDigest(stage) });
    const date = afterByStage.get(id);
    const projected = date ? { ...stage, stage: { ...stage.stage, ...date } } : stage;
    if (neighbors.has(id) && (!dateOnly(projected.stage.plannedStart)
      || (projected.stage.kind !== "milestone" && !dateOnly(projected.stage.plannedFinish)))) {
      blockers.push({ kind: "native_dependency_undated", stageId: id });
      continue;
    }
    graph.push(projected);
  }
  const analysis = computeGanttSchedule(graph, { dataDate: schedule.proposed.requestedAnchor });
  for (const cycle of analysis.cycles) blockers.push({ kind: "native_dependency_cycle", stageId: cycle[0] });
  for (const edge of analysis.dependencyViolations) {
    blockers.push({ kind: "native_dependency_violation", stageId: edge.successorId, relatedStageId: edge.predecessorId });
  }
  const result = {
    format: "mutiny-native-stage-date-rebase/v1" as const,
    status: blockers.length ? "blocked" as const : afterByStage.size ? "ready" as const : "no_changes" as const,
    modelId: model.modelId, mappingSource: input.mappingSource, approved: schedule.approved.pin, proposed: schedule.proposed.pin,
    targetAnchor: schedule.proposed.requestedAnchor, ...(schedule.logic ? { logic: schedule.logic } : {}),
    stages: updates, nativeGraphPins, blockers,
  };
  return { ...result, digest: payloadDigest(canonicalBytes(result)) };
}

export type NativeStageDateRebaseReview = ReturnType<typeof reviewNativeStageDateRebase>;
