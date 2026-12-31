// SPDX-License-Identifier: Apache-2.0
/**
 * Loopback-only bridge from a local MCP server (`mutinybim-mcp --model-server ws://127.0.0.1:PORT/sync`)
 * to the running editor dev server's proposal review queue (`POST /api/dev/proposals`, #2267).
 *
 * Only activates for loopback model server URLs (`127.0.0.1`, `localhost`, `[::1]`).
 * Never commits or auto-applies changes: staged proposals wait for explicit human
 * inspection and decision (Approve, Keep subset, Return, or Decline) in the editor.
 */
import { z } from "zod";
import type { EditorProposalQueueInput, EditorProposalQueueResult, ScriptToolHost } from "../host";
import { devServerOrigin } from "./linked-surfaces";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
type QueueEditorProposal = NonNullable<ScriptToolHost["queueEditorProposal"]>;

const ROUTE = "/api/dev/proposals";

const queuedReplySchema = z.looseObject({
  proposal: z.looseObject({
    id: z.string().min(1),
    reviewVersion: z.string().min(1),
    modelId: z.string().min(1),
    baseRevision: z.number().int().min(0),
  }),
  deduplicated: z.boolean().optional(),
});

const errorReplySchema = z.looseObject({
  error: z.string().min(1),
});

function errorFromBody(body: unknown): string | null {
  const parsed = errorReplySchema.safeParse(body);
  return parsed.success ? parsed.data.error : null;
}

export function devServerProposalQueue(
  modelServer: string,
  fetchImpl: Fetch = fetch,
): QueueEditorProposal | undefined {
  const origin = devServerOrigin(modelServer);
  if (!origin) return undefined;

  return async (_extra: unknown, input: EditorProposalQueueInput): Promise<EditorProposalQueueResult> => {
    try {
      const response = await fetchImpl(origin + ROUTE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        redirect: "error",
        body: JSON.stringify({
          id: input.id,
          modelId: input.modelId,
          baseRevision: input.baseRevision,
          title: input.title,
          summary: input.summary,
          agent: input.agent,
          commands: input.commands,
          ...(input.publicNote ? { publicNote: input.publicNote } : {}),
        }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (response.status === 404) {
        return {
          status: "unavailable",
          reason: errorFromBody(body) ?? "This model server does not expose an editor review queue.",
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          status: "refused",
          reason: errorFromBody(body) ?? "The editor review queue refused this request (unauthorized).",
        };
      }
      if (response.status === 409) {
        return {
          status: "conflict",
          reason: errorFromBody(body) ?? "The model revision moved or this proposal is currently being reviewed; preview again.",
        };
      }
      if (!response.ok) {
        return {
          status: "failed",
          reason: errorFromBody(body) ?? `Editor review queue returned HTTP ${response.status}.`,
        };
      }
      const parsed = queuedReplySchema.safeParse(body);
      if (!parsed.success) {
        return {
          status: "failed",
          reason: "The editor review queue returned an unreadable confirmation.",
        };
      }
      const { proposal, deduplicated } = parsed.data;
      if (proposal.modelId !== input.modelId || proposal.baseRevision !== input.baseRevision) {
        return {
          status: "failed",
          reason: "The editor review queue confirmation did not match the previewed model or revision.",
        };
      }
      return {
        status: "queued",
        proposalId: proposal.id,
        reviewVersion: proposal.reviewVersion,
        modelId: proposal.modelId,
        baseRevision: proposal.baseRevision,
        deduplicated: deduplicated === true,
        reviewUrl: `${origin}/m/${encodeURIComponent(proposal.modelId)}`,
      };
    } catch (err) {
      return {
        status: "failed",
        reason: `Could not reach the editor review queue: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  };
}
