import { createHash } from "node:crypto";
import { canonicalJson, elementCount } from "@permitzip/bim-kernel";
import type { ModelSlice, ScriptOutput } from "@permitzip/bim-script";
import { stringifyToolJson, type CappedWrites } from "../answers";
import type { ToolResult } from "../host";

type Values = Readonly<Record<string, string | number | boolean>>;
type Target = { readonly project_id: string; readonly model_id?: string; readonly level?: string; readonly zone?: string };
type ModelOutput = Extract<ScriptOutput, { kind: "edits" }>;
type RecordSummary = { readonly creates: number; readonly edits: number; readonly deletes: number; readonly changedIds: readonly string[] };
type ReceiptStatus = "staged" | "unattempted" | "rejected" | "unconfirmed" | "applied";

const digest = (kind: string, value: unknown): string =>
  `sha256:${createHash("sha256").update(canonicalJson([kind, value])).digest("hex")}`;

/** Hash what the script was actually allowed to see, not just its declared selectors or the model revision. */
export function reviewInput(target: Target, scriptHash: string, values: Values, slice: ModelSlice, branch?: string) {
  return {
    project_id: target.project_id,
    model_id: slice.modelId,
    model_argument: target.model_id ?? null,
    branch_id: branch ?? null,
    level: target.level ?? null,
    zone: target.zone ?? null,
    base_revision: slice.revision,
    script_hash: scriptHash,
    declared_reads: slice.reads,
    allowed_slice_hash: digest("model-slice-v1", slice),
    allowed_element_count: elementCount(slice.elements),
    selection_count: slice.selection.length,
    values_hash: digest("script-values-v1", values),
  };
}

/** `count` is the true total: an edit's answer may already carry a cut list beside its length (`updatedIdsCount`, …). */
function idsSummary(ids: readonly string[], count = ids.length) {
  return { count, ids: ids.slice(0, 30) };
}

export function actionReceipt(
  input: ReturnType<typeof reviewInput>,
  output: ModelOutput,
  outputHash: string,
  summary: RecordSummary,
  status: ReceiptStatus,
) {
  const identity = digest("script-action-review-v1", { input, outputHash });
  return {
    id: identity,
    format: "mutiny-script-action-receipt-v1" as const,
    status,
    input,
    output_hash: outputHash,
    proposed: {
      model: { creates: summary.creates, edits: summary.edits, deletes: summary.deletes, records: idsSummary(summary.changedIds) },
      files: (output.exports ?? []).map(({ target, label, fileName, scope }) => ({
        target, label, ...(fileName ? { file_name: fileName } : {}), scope: scope.kind,
        status: "excluded" as const, reason: "This action review only applies model changes. File exports were not generated or written.",
      })),
    },
    actual: { model: status, file_writes: [] as readonly never[] },
  };
}

export type ActionReceipt = ReturnType<typeof actionReceipt>;

/** The trusted host supplies the authority result. A preview or locally predicted ID never proves a write. */
export function withActionResult(result: ToolResult, receipt: ActionReceipt): ToolResult {
  const [first, ...others] = result.content;
  let answer: Record<string, unknown> | undefined;
  if (first?.type === "text") {
    try {
      const parsed: unknown = JSON.parse(first.text);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) answer = parsed as Record<string, unknown>;
    } catch { /* Do not treat text saying "saved" as authoritative. */ }
  }
  if (answer?.status === "saved" && answer.rebased === false && answer.revision === receipt.input.base_revision + 1) {
    const records = answer.confirmedWrites as CappedWrites | undefined;
    const writes = records ? {
      coverage: records.coverage,
      updated: idsSummary(records.updatedIds, records.updatedIdsCount),
      removed: idsSummary(records.removedIds, records.removedIdsCount),
      added_connections: idsSummary(records.addedConnectionIds, records.addedConnectionIdsCount),
      removed_connections: idsSummary(records.removedConnectionIds, records.removedConnectionIdsCount),
      settings_changed: records.modelSettingsChanged,
    } : undefined;
    return {
      ...result,
      content: [{ type: "text", text: stringifyToolJson({ ...answer,
        action_receipt: { ...receipt, status: "applied", actual: {
          ...receipt.actual, model: "applied", committed_revision: answer.revision,
          writes_status: writes ? "observed" : "not-observed", ...(writes ? { writes } : {}),
        } },
      }) }, ...others],
    };
  }
  const status = answer?.status === "refused" || answer?.status === "conflict" ? "rejected" : "unconfirmed";
  const response = { ...receipt, status, actual: { ...receipt.actual, model: status } };
  if (!answer) return { ...result, content: [...result.content, { type: "text", text: stringifyToolJson({ action_receipt: response }) }] };
  return { ...result, content: [{ type: "text", text: stringifyToolJson({ ...answer, action_receipt: response }) }, ...others] };
}
