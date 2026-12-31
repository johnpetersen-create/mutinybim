// SPDX-License-Identifier: Apache-2.0
import { type BimElement, type ModelState, type Revision, type SavedVersion } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import {
  MAX_RISK_TREND_VERSIONS,
  evaluateRiskReport,
  evaluateRiskTrend,
  openQuestionsOf,
  riskSpatialSnapshotOf,
  type RiskFindingInput,
  type RiskReportOptions,
  type RiskSource,
  type RiskTrendMilestoneInput,
  type Ruleset,
} from "@permitzip/bim-lint";
import { evaluateTrialClashes, type ScriptRiskTrend, type TrialClashIndex } from "@permitzip/bim-script";
import {
  QUANTITY_DELTA_MAX_CHANGED,
  STATE_AT_MAX_IDS,
  stateAtRecords,
  type BranchRequest,
  type BranchServerMessage,
} from "@permitzip/bim-sync";
import type { ScriptReads } from "@permitzip/bim-library";
import { z } from "zod";

/**
 * `reads.riskTrend` (#2282): evaluates a risk report trend across 2..10 saved
 * versions of this session's model using `version_list`, `changed_between`,
 * and `state_at` to reconstruct each snapshot cleanly from `head` without
 * restoring a version or mutating the model.
 *
 * Uses the exact same `evaluateRiskReport` and `evaluateRiskTrend` primitives
 * from `@permitzip/bim-lint` and incremental `evaluateTrialClashes` index
 * reuse so consecutive milestones only re-index what changed.
 */

export type SavedRiskTrendSpec = NonNullable<ScriptReads["riskTrend"]>;

export interface SavedRiskTrendReader {
  request(msg: BranchRequest): Promise<BranchServerMessage>;
  model(): ModelState;
  wholeModel?(): boolean;
}

export const SAVED_RISK_TREND_WORDS = {
  tooFew: "Name at least two saved versions to build a risk trend.",
  tooManyVersions: (n: number) => `A risk trend compares at most ${MAX_RISK_TREND_VERSIONS} saved versions; this script names ${n}.`,
  backwards: (prev: string, next: string) => `"${prev}" was saved after "${next}". Put saved versions in chronological order: "${next}" before "${prev}".`,
  unnamed: (ref: string) => `There is no saved version "${ref}" on this model. Use a version id or exact name from the Versions panel.`,
  ambiguous: (ref: string, n: number) => `${n} saved versions are named "${ref}". Use the version id instead.`,
  otherModel: (ref: string) => `Saved version "${ref}" belongs to another model. Compare versions of the model this script runs on.`,
  unsaved: (ref: string, head: number) => `Saved version "${ref}" names a revision this model doesn't have (it is at version ${head}).`,
  partModel: "This run loaded only part of the model (a level or zone), so risk findings across saved versions can't be evaluated whole. Run without a level or zone filter on the session.",
  tooManyChanged: (ref: string, n: number) =>
    `${n.toLocaleString("en-US")} elements changed since "${ref}", more than one saved-version risk read reconstructs (${QUANTITY_DELTA_MAX_CHANGED.toLocaleString("en-US")}). Pick closer versions.`,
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

function pickVersion(versions: readonly ListedVersion[], ref: string, modelId: string, head: number): ListedVersion | string {
  const byId = versions.filter((v) => v.versionId === ref);
  const found = byId.length > 0 ? byId : versions.filter((v) => v.name === ref);
  const [version, ...others] = found;
  if (!version) return SAVED_RISK_TREND_WORDS.unnamed(ref);
  if (others.length > 0) return SAVED_RISK_TREND_WORDS.ambiguous(ref, found.length);
  if (version.modelId !== modelId) return SAVED_RISK_TREND_WORDS.otherModel(ref);
  if (!Number.isSafeInteger(version.revision) || version.revision < 0 || version.revision > head) {
    return SAVED_RISK_TREND_WORDS.unsaved(ref, head);
  }
  return version;
}

/**
 * Reconstructs each requested saved version's `ModelState`, evaluates its risk
 * report with the shared `evaluateRiskReport` primitive, and returns a
 * `RiskTrendReport` (or `{ refused }` in plain words).
 */
export async function readSavedRiskTrend(reader: SavedRiskTrendReader, spec: SavedRiskTrendSpec): Promise<ScriptRiskTrend> {
  if (reader.wholeModel && !reader.wholeModel()) return { refused: SAVED_RISK_TREND_WORDS.partModel };
  if (!Array.isArray(spec.versions) || spec.versions.length < 2) return { refused: SAVED_RISK_TREND_WORDS.tooFew };
  if (spec.versions.length > MAX_RISK_TREND_VERSIONS) {
    return { refused: SAVED_RISK_TREND_WORDS.tooManyVersions(spec.versions.length) };
  }

  const headModel = reader.model();
  const { modelId } = headModel;
  const reply = await reader.request({ type: "version_list" });
  const parsed = versionsReplySchema.safeParse(reply);
  if (!parsed.success) return { refused: refusedWords(reply, "a valid list of saved versions") };
  const { head, versions } = parsed.data;

  const resolved: { readonly ref: string; readonly version: ListedVersion }[] = [];
  for (const ref of spec.versions) {
    const picked = pickVersion(versions, ref, modelId, head);
    if (typeof picked === "string") return { refused: picked };
    const prev = resolved[resolved.length - 1];
    if (prev && prev.version.revision > picked.revision) {
      return { refused: SAVED_RISK_TREND_WORDS.backwards(prev.ref, ref) };
    }
    resolved.push({ ref, version: picked });
  }

  const stateAt = async (revision: number, ids: readonly string[]): Promise<Readonly<Record<string, BimElement | null>>> => {
    const out: Record<string, BimElement | null> = {};
    for (let i = 0; i < ids.length; i += STATE_AT_MAX_IDS) {
      const part = ids.slice(i, i + STATE_AT_MAX_IDS);
      Object.assign(out, stateAtRecords(await reader.request({ type: "state_at", revision, ids: part }), revision, part));
    }
    return out;
  };

  const sources: readonly RiskSource[] = spec.sources?.length ? [...new Set(spec.sources)] : ["clashes", "questions:open"];
  const lintSources = sources.filter((s) => s !== "questions:open");
  const wantQuestions = sources.includes("questions:open");
  const reportOptions: RiskReportOptions = {
    ...(spec.bucket !== undefined ? { bucket: spec.bucket } : {}),
    ...(spec.levels !== undefined ? { levels: spec.levels } : {}),
    ...(spec.rooms !== undefined ? { rooms: spec.rooms } : {}),
    ...(spec.units !== undefined ? { units: spec.units } : {}),
    // Keep all buckets up to the engine cap before trend aggregation so earlier/later milestones don't drop each other's top rooms.
    maxBuckets: 200,
  };
  const spatialOptions = {
    ...(spec.levels !== undefined ? { levels: spec.levels } : {}),
    ...(spec.rooms !== undefined ? { rooms: spec.rooms } : {}),
    ...(spec.units !== undefined ? { units: spec.units } : {}),
  };

  // Reuse one TrialClashIndex per lint source so consecutive snapshots incrementally update the spatial index.
  const trialIndexes = new Map<RiskSource, TrialClashIndex>(lintSources.map((s) => [s, {}]));
  const milestones: RiskTrendMilestoneInput[] = [];

  try {
    for (const { ref, version } of resolved) {
      let snapshot: ModelState;
      if (version.revision === head) {
        snapshot = headModel;
      } else {
        const changedAnswer = await reader.request({ type: "changed_between", from: version.revision, to: "head" });
        const changedParsed = changedReplySchema.safeParse(changedAnswer);
        if (!changedParsed.success || new Set(changedParsed.data.ids).size !== changedParsed.data.ids.length) {
          return { refused: refusedWords(changedAnswer, "a complete list of changed elements") };
        }
        const changedIds = changedParsed.data.ids;
        if (changedIds.length > QUANTITY_DELTA_MAX_CHANGED) {
          return { refused: SAVED_RISK_TREND_WORDS.tooManyChanged(ref, changedIds.length) };
        }
        const atRev = changedIds.length > 0 ? await stateAt(version.revision, changedIds) : {};
        const elements: Record<string, BimElement> = { ...headModel.elements };
        for (const id of changedIds) {
          const rec = atRev[id] ?? null;
          if (rec === null) delete elements[id];
          else elements[id] = rec;
        }
        snapshot = { ...headModel, revision: version.revision as Revision, elements };
      }

      const { report, spatial } = withModelStatePacks(headModel, () => {
        const inputs: RiskFindingInput[] = lintSources.map((source) => {
          const ruleset: Ruleset = source === "clashes" ? "coordination" : (source.slice("ruleset:".length) as Ruleset);
          let trials = trialIndexes.get(source);
          if (!trials) {
            trials = {};
            trialIndexes.set(source, trials);
          }
          const findings = evaluateTrialClashes(snapshot, { scope: "all", ruleset, includeLinked: false }, trials, []);
          return { source, findings };
        });
        const report = evaluateRiskReport(snapshot, inputs, wantQuestions ? openQuestionsOf(snapshot) : null, reportOptions);
        const spatial = riskSpatialSnapshotOf(snapshot, spatialOptions);
        return { report, spatial };
      });

      milestones.push({
        label: version.name.trim() || version.versionId,
        versionId: version.versionId,
        revision: version.revision,
        report,
        spatial,
      });
    }

    const trend = evaluateRiskTrend(milestones, spec.maxBuckets !== undefined ? { maxBuckets: spec.maxBuckets } : {});
    return { modelId, trend };
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
}
