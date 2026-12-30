// SPDX-License-Identifier: Apache-2.0
/**
 * Loopback-only approval-gated branch merge bridge for a local MCP server
 * connected to the in-process MutinyBIM dev server (`bim-devserver`).
 *
 * Only activates for loopback model server URLs (`127.0.0.1`, `localhost`,
 * `[::1]`). `planMerge` is strictly read-only; `approveMerge` is invoked by
 * `bim_apply_output` only after explicit human approval (MCP elicitation).
 */
import { z } from "zod";
import type { AgentBranchResult, BranchMergeExecutor, BranchMergePlan, BranchMergePlanResult } from "../branches";
import { devServerOrigin } from "./linked-surfaces";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const ROUTE = "/api/local/branch-merges";

const planPartSchema = z.object({
  discipline: z.string(),
  elementIds: z.array(z.string()),
  deltaDigest: z.string(),
});

const conflictSchema = z.object({
  elementId: z.string(),
  words: z.string(),
});

const planSchema = z.object({
  branchId: z.string(),
  branchName: z.string(),
  targetId: z.string().optional(),
  targetName: z.string(),
  baseRevision: z.number().int().min(0),
  branchHead: z.number().int().min(0),
  targetHead: z.number().int().min(0),
  parts: z.array(planPartSchema),
  conflicts: z.array(conflictSchema),
  proposalId: z.string().optional(),
  recordsApproval: z.boolean().optional(),
  checksWords: z.string().optional(),
});

const planResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("planned"), plan: planSchema }),
  z.object({
    status: z.literal("refused"),
    message: z.string(),
    blockers: z.array(z.string()).optional(),
    conflicts: z.array(conflictSchema).optional(),
  }),
]);

const mergeResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("merged"),
    branch: z.object({ id: z.string(), name: z.string(), state: z.string() }),
    target: z.object({ id: z.string().nullable(), name: z.string(), revision: z.number().int().min(0).optional() }),
    proposalId: z.string().optional(),
    allLanded: z.boolean(),
    landed: z.array(z.object({ discipline: z.string(), elementCount: z.number().int().min(0), revision: z.number().int().min(0) })),
    waiting: z.array(z.object({ discipline: z.string(), words: z.string() })),
    message: z.string(),
  }),
  z.object({
    status: z.literal("refused"),
    message: z.string(),
    blockers: z.array(z.string()).optional(),
    conflicts: z.array(conflictSchema).optional(),
  }),
]);

export function devServerBranchMerges(modelServer: string, fetchImpl: Fetch = fetch): BranchMergeExecutor | undefined {
  const origin = devServerOrigin(modelServer);
  if (!origin) return undefined;
  const post = async (payload: unknown): Promise<{ readonly status: number; readonly body: unknown }> => {
    const response = await fetchImpl(origin + ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      redirect: "error",
      body: JSON.stringify(payload),
    });
    const body: unknown = await response.json().catch(() => null);
    return { status: response.status, body };
  };
  return {
    async planMerge(input): Promise<BranchMergePlanResult> {
      const { status, body } = await post({
        action: "plan",
        projectId: input.baseModelId,
        userId: input.userId,
        branchId: input.branchId,
        ...(input.proposalId ? { proposalId: input.proposalId } : {}),
      });
      const parsed = planResultSchema.safeParse(body);
      if (parsed.success) return parsed.data;
      if (status === 404) {
        return {
          status: "refused",
          message: "This local model server does not expose approval-gated branch merge execution yet.",
        };
      }
      const errMsg = typeof body === "object" && body !== null && "error" in body && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `Local merge planner returned HTTP ${status}.`;
      return { status: "refused", message: errMsg };
    },
    async approveMerge(input: { readonly baseModelId: string; readonly plan: BranchMergePlan; readonly userId: string; readonly note?: string }): Promise<AgentBranchResult> {
      const { status, body } = await post({
        action: "approve_and_land",
        projectId: input.baseModelId,
        userId: input.userId,
        branchId: input.plan.branchId,
        baseRevision: input.plan.baseRevision,
        branchHead: input.plan.branchHead,
        targetHead: input.plan.targetHead,
        digests: input.plan.parts.map((p) => p.deltaDigest),
        ...(input.plan.proposalId ? { proposalId: input.plan.proposalId } : {}),
        ...(input.note ? { note: input.note } : {}),
      });
      const parsed = mergeResultSchema.safeParse(body);
      if (parsed.success) return parsed.data;
      const errMsg = typeof body === "object" && body !== null && "error" in body && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `Local merge execution returned HTTP ${status}.`;
      return { status: "refused", message: errMsg };
    },
  };
}
