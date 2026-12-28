import { savedChanges, type AgentSession } from "@permitzip/bim-sync";
import { editResultBody, stringifyToolJson } from "../answers";
import { sessionBranchStart } from "../branches";
import { savedApplyKey } from "../caller";
import type { ToolResult } from "../host";

/**
 * The answer to an apply whose save is already in the model's history, or null.
 *
 * The ledger that answers a repeated apply lives in memory. After a restart the
 * same call would run again, for as long as the first one took, and then be
 * refused because the model now holds its own change. That refusal says nothing
 * changed, which leads people to save twice.
 *
 * `branchStart` is where the branch's numbers started when it saved. It is part
 * of the key, so a save made before a rebase never matches the branch after it.
 */
export async function savedEarlier(session: AgentSession, saveKey: string, baseRevision: number): Promise<{ readonly result: ToolResult; readonly branchStart: string | null } | null> {
  if (session.revision() <= baseRevision || typeof session.undoHistory !== "function") return null;
  const model = session.model();
  const read = await session.undoHistory(baseRevision + 1, { recent: true });
  if (!read.ok) return null;
  const branchStart = await sessionBranchStart(session);
  const key = savedApplyKey(saveKey, model.modelId, branchStart);
  const saved = read.changesets.find((change) => change.idempotencyKey === key);
  if (!saved) return null;
  const body = editResultBody({ status: "saved", revision: saved.revision, rebased: saved.rebased, ...savedChanges(saved) }, model.modelId);
  return { branchStart, result: { content: [{ type: "text", text: stringifyToolJson({
    ...body,
    already_saved: true,
    message: `This apply had already saved, so nothing was saved again. ${String(body.message)}`,
    note: "The first answer is gone, so its check for new clashes isn't repeated here.",
  }) }] } };
}
