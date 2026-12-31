// SPDX-License-Identifier: Apache-2.0
import {
  asBuiltDifferences,
  type AsBuiltDifferencesReport,
  type BimElement,
  type SavedVersion,
} from "@permitzip/bim-kernel";
import { gatesOf } from "@permitzip/bim-kernel/lifecycle";
import { z } from "zod";
import { STATE_AT_MAX_IDS } from "../branches/limits";
import type { BranchServerMessage } from "../branches/protocol";
import { QUANTITY_DELTA_MAX_CHANGED } from "./messages";
import {
  SAVED_VERSION_DELTA_WORDS,
  stateAtRecords,
  type SavedVersionDeltaReader,
  type SavedVersionEnd,
} from "./saved-versions";

/**
 * As-built element differences between two saved versions (or frozen gate
 * revisions) of one model (#2261), resolved through `version_list`,
 * `changed_between`, and `state_at` before a script runs. Private notes are
 * stripped fail-closed inside `asBuiltDifferences`.
 */

export interface SavedAsBuiltDifferencesSpec {
  /** Baseline saved version id, exact name, or frozen gate id. */
  readonly from: string;
  /** Later saved version id, exact name, or frozen gate id. Omitted: current model head. */
  readonly to?: string;
  readonly elementIds?: readonly string[];
  readonly kinds?: readonly string[];
  readonly levelIds?: readonly string[];
}

export interface SavedAsBuiltDifferences {
  readonly modelId: string;
  readonly from: SavedVersionEnd;
  readonly to: SavedVersionEnd;
  readonly report: AsBuiltDifferencesReport;
}

export type SavedAsBuiltDifferencesRead = SavedAsBuiltDifferences | { readonly refused: string };

export interface SavedAsBuiltDifferencesOptions {
  /** Most element difference rows returned in one slice. Default `SAVED_AS_BUILT_MAX_DIFFERENCES`. */
  readonly maxDifferences?: number;
}

export const SAVED_AS_BUILT_MAX_DIFFERENCES = 2000;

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

function pickVersionOrGate(
  versions: readonly ListedVersion[],
  elements: Readonly<Record<string, BimElement>>,
  ref: string,
  modelId: string,
  head: number,
): SavedVersionEnd | string {
  const byId = versions.filter((v) => v.versionId === ref);
  const found = byId.length > 0 ? byId : versions.filter((v) => v.name === ref);
  const [version, ...others] = found;
  if (version) {
    if (others.length > 0) return SAVED_VERSION_DELTA_WORDS.ambiguous(ref, found.length);
    if (version.modelId !== modelId) return SAVED_VERSION_DELTA_WORDS.otherModel(ref);
    if (!Number.isSafeInteger(version.revision) || version.revision < 0 || version.revision > head) {
      return SAVED_VERSION_DELTA_WORDS.unsaved(ref, head);
    }
    return { versionId: version.versionId, name: version.name, revision: version.revision };
  }
  const gate = gatesOf(elements).find((g) => g.id === ref);
  if (gate) {
    const rev = gate.gate.revision;
    if (!Number.isSafeInteger(rev) || rev < 0 || rev > head) return SAVED_VERSION_DELTA_WORDS.unsaved(ref, head);
    return { versionId: gate.id, name: gate.gate.label, revision: rev };
  }
  return SAVED_VERSION_DELTA_WORDS.unnamed(ref);
}

/**
 * Resolve `spec.from` and optional `spec.to` on the model server and compute
 * `asBuiltDifferences` with linked recorded reasons.
 */
export async function readSavedAsBuiltDifferences(
  reader: SavedVersionDeltaReader,
  spec: SavedAsBuiltDifferencesSpec,
  options: SavedAsBuiltDifferencesOptions = {},
): Promise<SavedAsBuiltDifferencesRead> {
  if (reader.wholeModel && !reader.wholeModel()) return { refused: SAVED_VERSION_DELTA_WORDS.partModel };
  const maxDifferences = options.maxDifferences ?? SAVED_AS_BUILT_MAX_DIFFERENCES;
  const model = reader.model();
  const { modelId, elements } = model;

  const reply = await reader.request({ type: "version_list" });
  const parsed = versionsReplySchema.safeParse(reply);
  if (!parsed.success) return { refused: refusedWords(reply, "a valid list of saved versions") };
  const listed = parsed.data;

  const from = pickVersionOrGate(listed.versions, elements, spec.from, modelId, listed.head);
  if (typeof from === "string") return { refused: from };
  const to: SavedVersionEnd | string = spec.to !== undefined
    ? pickVersionOrGate(listed.versions, elements, spec.to, modelId, listed.head)
    : { versionId: "head", name: "Current model", revision: listed.head };
  if (typeof to === "string") return { refused: to };
  if (from.revision > to.revision) {
    return { refused: SAVED_VERSION_DELTA_WORDS.backwards(spec.from, spec.to ?? "Current model") };
  }

  const diffOpts = {
    ...(spec.elementIds ? { elementIds: spec.elementIds } : {}),
    ...(spec.kinds ? { kinds: spec.kinds } : {}),
    ...(spec.levelIds ? { levelIds: spec.levelIds } : {}),
  };

  if (from.revision === to.revision) {
    return {
      modelId,
      from,
      to,
      report: {
        differences: [],
        counts: { total: 0, moved: 0, resized: 0, retyped: 0, added: 0, removed: 0, withReason: 0, withoutReason: 0 },
        checkedCount: 0,
      },
    };
  }

  const changedIn = async (startRev: number, endRev: number | "head"): Promise<readonly string[] | string> => {
    const answer = await reader.request({ type: "changed_between", from: startRev, to: endRev });
    const result = changedReplySchema.safeParse(answer);
    if (!result.success || new Set(result.data.ids).size !== result.data.ids.length) {
      return refusedWords(answer, "a complete list of changed elements");
    }
    return result.data.ids;
  };

  const changed = await changedIn(from.revision, to.revision);
  if (typeof changed === "string") return { refused: changed };
  if (changed.length > QUANTITY_DELTA_MAX_CHANGED) return { refused: SAVED_VERSION_DELTA_WORDS.tooMany(changed.length) };

  const later = to.revision < listed.head ? await changedIn(to.revision, "head") : [];
  if (typeof later === "string") return { refused: later };

  const stateAt = async (revision: number, ids: readonly string[]): Promise<Readonly<Record<string, BimElement | null>>> => {
    const out: Record<string, BimElement | null> = {};
    for (let i = 0; i < ids.length; i += STATE_AT_MAX_IDS) {
      const part = ids.slice(i, i + STATE_AT_MAX_IDS);
      Object.assign(out, stateAtRecords(await reader.request({ type: "state_at", revision, ids: part }), revision, part));
    }
    return out;
  };

  try {
    const beforeIds = [...new Set([...changed, ...later])];
    const fromRecords = beforeIds.length > 0 ? await stateAt(from.revision, beforeIds) : {};
    const toLaterRecords = later.length > 0 ? await stateAt(to.revision, later) : {};

    // Reconstruct both snapshots from unchanged head records + exact historical states for touched IDs.
    const baselineElements: Record<string, BimElement | null | undefined> = { ...elements };
    const asBuiltElements: Record<string, BimElement | null | undefined> = { ...elements };
    for (const [id, rec] of Object.entries(fromRecords)) baselineElements[id] = rec;
    for (const [id, rec] of Object.entries(toLaterRecords)) asBuiltElements[id] = rec;

    const report = asBuiltDifferences(baselineElements, asBuiltElements, diffOpts);
    if (report.differences.length > maxDifferences) {
      return {
        refused: `The as-built comparison found ${report.differences.length.toLocaleString("en-US")} changed elements, more than a script can be handed (${maxDifferences.toLocaleString("en-US")}). Narrow the scope with elementIds, kinds, or levelIds.`,
      };
    }
    return { modelId, from, to, report };
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
}
