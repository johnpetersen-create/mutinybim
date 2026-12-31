// SPDX-License-Identifier: Apache-2.0
import {
  asRevision,
  MAX_METRICS_SERIES_MILESTONES,
  metricSetProblem,
  metricsPackageSeries,
  type BimElement,
  type MetricSet,
  type MetricsPackageSeries,
  type MetricsSeriesSnapshot,
  type SavedVersion,
} from "@permitzip/bim-kernel";
import { withModelStatePacks, type ModelPackState } from "@permitzip/bim-kernel/packs";
import { z } from "zod";
import type { BranchRequest } from "../client";
import type { BranchServerMessage } from "../branches/protocol";
import { STATE_AT_MAX_IDS } from "../branches/limits";
import { QUANTITY_DELTA_MAX_CHANGED } from "./messages";
import { stateAtRecords } from "./saved-versions";

/**
 * Evaluate a performance metrics milestone series across saved versions of one
 * model (#2298): resolve each milestone through `version_list` (version id,
 * exact saved version name, or revision number), reconstruct each historical
 * snapshot via `changed_between` + `state_at` against the current head, and
 * run kernel `metricsPackageSeries` under the model's active add-ons.
 * Never restores a version and never mutates the model.
 */

export type SavedMetricsMilestoneRef =
  | string
  | number
  | { readonly label: string; readonly at: string | number };

export interface SavedMetricsSeriesSpec {
  readonly set: MetricSet;
  readonly milestones: readonly SavedMetricsMilestoneRef[];
}

export type SavedMetricsSeriesRead = MetricsPackageSeries | { readonly refused: string };

export interface SavedMetricsSeriesReader {
  request(msg: BranchRequest): Promise<BranchServerMessage>;
  model(): ModelPackState & { readonly revision: number };
  wholeModel?(): boolean;
}

export const SAVED_METRICS_SERIES_WORDS = {
  noMilestones: "Name at least one milestone: a saved version's id or exact name from the Versions panel, a revision number, or { label, at }.",
  tooManyMilestones: (n: number) => `A metrics milestone series covers at most ${MAX_METRICS_SERIES_MILESTONES} milestones; this one names ${n}.`,
  badRevision: (n: unknown) => `${JSON.stringify(n)} isn't a revision number. Use a whole number from 0, or a saved version's id or exact name.`,
  unnamed: (ref: string) => `There is no saved version "${ref}" on this model. Use a version id or exact name from the Versions panel, or a revision number.`,
  ambiguous: (ref: string, n: number) => `${n} saved versions are named "${ref}". Use the version id instead.`,
  otherModel: (ref: string) => `Saved version "${ref}" belongs to another model. Read milestones from the model this script runs on.`,
  ahead: (revision: number, head: number) => `Revision ${revision} isn't saved on this model yet (it is at revision ${head}).`,
  backwards: (prev: string, prevRev: number, next: string, nextRev: number) =>
    `Put milestones in revision order: "${next}" (Rev ${nextRev}) is earlier than "${prev}" (Rev ${prevRev}).`,
  duplicateLabel: (label: string) => `Milestone label "${label}" is listed twice.`,
  partModel: "This run loaded only part of the model (a level or zone), so whole-model totals can't be computed across saved versions. Read a metrics series without a level or zone.",
  tooManyChanged: (revision: number, n: number) =>
    `${n.toLocaleString("en-US")} elements changed since revision ${revision}, more than one historical snapshot read allows (${QUANTITY_DELTA_MAX_CHANGED.toLocaleString("en-US")}).`,
} as const;

type ListedVersion = Pick<SavedVersion, "modelId" | "versionId" | "revision" | "name">;

const versionsReplySchema = z.looseObject({
  type: z.literal("versions"),
  head: z.number().int().min(0),
  versions: z.array(z.looseObject({
    modelId: z.string().min(1).max(200),
    versionId: z.string().min(1).max(200),
    revision: z.number().int().min(0),
    name: z.string().max(200),
  })),
});

const changedReplySchema = z.looseObject({
  type: z.literal("changed_between_result"),
  ids: z.array(z.string().min(1).max(200)),
  truncated: z.literal(false),
});

const refusedWords = (answer: BranchServerMessage, what: string): string =>
  answer.type === "request_refused" ? answer.reason : `The model server didn't return ${what}.`;

function resolveMilestone(
  ref: SavedMetricsMilestoneRef,
  versions: readonly ListedVersion[],
  modelId: string,
  head: number,
): { readonly label: string; readonly versionId?: string; readonly revision: number } | string {
  const explicitLabel = typeof ref === "object" && ref !== null ? ref.label.trim() : undefined;
  const at = typeof ref === "object" && ref !== null ? ref.at : ref;
  if (explicitLabel !== undefined && (explicitLabel.length === 0 || explicitLabel.length > 120)) {
    return "Each milestone label must be 1 to 120 characters.";
  }
  if (typeof at === "number") {
    if (!Number.isSafeInteger(at) || at < 0) return SAVED_METRICS_SERIES_WORDS.badRevision(at);
    if (at > head) return SAVED_METRICS_SERIES_WORDS.ahead(at, head);
    const matches = versions.filter((v) => v.modelId === modelId && v.revision === at);
    const unique = matches.length === 1 ? matches[0] : undefined;
    return {
      label: explicitLabel ?? (unique?.name.trim() || `Rev ${at}`),
      ...(unique ? { versionId: unique.versionId } : {}),
      revision: at,
    };
  }
  const byId = versions.filter((v) => v.versionId === at);
  const found = byId.length > 0 ? byId : versions.filter((v) => v.name === at);
  const [version, ...others] = found;
  if (!version) return SAVED_METRICS_SERIES_WORDS.unnamed(at);
  if (others.length > 0) return SAVED_METRICS_SERIES_WORDS.ambiguous(at, found.length);
  if (version.modelId !== modelId) return SAVED_METRICS_SERIES_WORDS.otherModel(at);
  if (version.revision > head) return SAVED_METRICS_SERIES_WORDS.ahead(version.revision, head);
  return {
    label: explicitLabel ?? (version.name.trim() || version.versionId),
    versionId: version.versionId,
    revision: version.revision,
  };
}

/** Read a metrics milestone series across saved versions of one model, or the refusal in words. */
export async function readSavedMetricsSeries(
  reader: SavedMetricsSeriesReader,
  spec: SavedMetricsSeriesSpec,
): Promise<SavedMetricsSeriesRead> {
  if (reader.wholeModel && !reader.wholeModel()) return { refused: SAVED_METRICS_SERIES_WORDS.partModel };
  if (!(Array.isArray as (v: unknown) => v is readonly unknown[])(spec.milestones) || spec.milestones.length === 0) {
    return { refused: SAVED_METRICS_SERIES_WORDS.noMilestones };
  }
  if (spec.milestones.length > MAX_METRICS_SERIES_MILESTONES) {
    return { refused: SAVED_METRICS_SERIES_WORDS.tooManyMilestones(spec.milestones.length) };
  }
  const model = reader.model();
  const setProblem = withModelStatePacks(model, () => metricSetProblem(spec.set));
  if (setProblem) return { refused: `${setProblem}.` };

  const reply = await reader.request({ type: "version_list" });
  const parsed = versionsReplySchema.safeParse(reply);
  if (!parsed.success) return { refused: refusedWords(reply, "a valid list of saved versions") };
  const { head, versions } = parsed.data;
  const resolvedHead = Math.min(head, model.revision);

  const resolved: { readonly label: string; readonly versionId?: string; readonly revision: number }[] = [];
  const seenLabels = new Set<string>();
  for (const ref of spec.milestones) {
    const r = resolveMilestone(ref, versions, model.modelId, resolvedHead);
    if (typeof r === "string") return { refused: r };
    if (seenLabels.has(r.label)) return { refused: SAVED_METRICS_SERIES_WORDS.duplicateLabel(r.label) };
    seenLabels.add(r.label);
    const prev = resolved[resolved.length - 1];
    if (prev && r.revision < prev.revision) {
      return { refused: SAVED_METRICS_SERIES_WORDS.backwards(prev.label, prev.revision, r.label, r.revision) };
    }
    resolved.push(r);
  }

  // Reconstruct each distinct revision once from the captured head using changed_between + state_at.
  const elementsByRev = new Map<number, Readonly<Record<string, BimElement>>>();
  const stateAt = async (revision: number, ids: readonly string[]): Promise<Readonly<Record<string, BimElement | null>>> => {
    const out: Record<string, BimElement | null> = {};
    for (let i = 0; i < ids.length; i += STATE_AT_MAX_IDS) {
      const part = ids.slice(i, i + STATE_AT_MAX_IDS);
      Object.assign(out, stateAtRecords(await reader.request({ type: "state_at", revision, ids: part }), revision, part));
    }
    return out;
  };

  try {
    for (const m of resolved) {
      if (elementsByRev.has(m.revision)) continue;
      if (m.revision === model.revision) {
        elementsByRev.set(m.revision, model.elements);
        continue;
      }
      const changedAnswer = await reader.request({ type: "changed_between", from: m.revision, to: model.revision });
      const changedParsed = changedReplySchema.safeParse(changedAnswer);
      if (!changedParsed.success || new Set(changedParsed.data.ids).size !== changedParsed.data.ids.length) {
        return { refused: refusedWords(changedAnswer, `a complete list of elements changed since revision ${m.revision}`) };
      }
      const changedIds = changedParsed.data.ids;
      if (changedIds.length > QUANTITY_DELTA_MAX_CHANGED) {
        return { refused: SAVED_METRICS_SERIES_WORDS.tooManyChanged(m.revision, changedIds.length) };
      }
      const atRev = changedIds.length > 0 ? await stateAt(m.revision, changedIds) : {};
      const snapshotElements: Record<string, BimElement> = { ...model.elements };
      for (const id of changedIds) {
        const rec = atRev[id] ?? null;
        if (rec === null) delete snapshotElements[id];
        else snapshotElements[id] = rec;
      }
      elementsByRev.set(m.revision, snapshotElements);
    }

    const snapshots: MetricsSeriesSnapshot[] = resolved.map((m) => {
      const elements = elementsByRev.get(m.revision);
      if (!elements) throw new Error(`Missing reconstructed snapshot for revision ${m.revision}.`);
      return {
        label: m.label,
        ...(m.versionId !== undefined ? { versionId: m.versionId } : {}),
        revision: m.revision,
        model: {
          modelId: model.modelId,
          revision: asRevision(m.revision),
          elements,
        },
      };
    });
    return withModelStatePacks(model, () => metricsPackageSeries(snapshots, spec.set));
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
}
