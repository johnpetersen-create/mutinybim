// SPDX-License-Identifier: Apache-2.0
/**
 * Firm/project policy context reader for local MCP connected to a loopback
 * `bim-devserver`. Reads `/api/local/policy?projectId=...&modelId=...` over
 * the same loopback origin as `--model-server`, keeping scripts, live
 * schedules, and the browser editor on the exact same project-scoped policy
 * snapshot.
 *
 * When the server does not serve `/api/local/policy` or cannot be reached,
 * returns an explicit `unavailable` PolicyContext so consumers distinguish
 * `unavailable_library` from `missing_table` and never silently pass.
 */
import { parseBranchModelId } from "@permitzip/bim-kernel";
import { createUnavailablePolicyContext, policyContextSchema, type PolicyContext } from "@permitzip/bim-kernel/policy";
import type { BimToolHost } from "../host";
import { devServerOrigin } from "./linked-surfaces";

type PolicyContextReader = NonNullable<BimToolHost["policyContext"]>;
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const ROUTE = "/api/local/policy";

export function devServerPolicyContext(modelServer: string, fetchImpl: Fetch = fetch): PolicyContextReader | undefined {
  const origin = devServerOrigin(modelServer);
  if (!origin) return undefined;
  return async (_extra, { projectId, modelId }): Promise<PolicyContext> => {
    const baseModelId = parseBranchModelId(modelId)?.baseModelId ?? modelId;
    const effectiveProjectId = projectId && projectId !== "local" ? projectId : baseModelId;
    const scopeKey = effectiveProjectId ? `project:${effectiveProjectId}` : `model:${modelId}`;
    const url = `${origin}${ROUTE}?projectId=${encodeURIComponent(effectiveProjectId)}&modelId=${encodeURIComponent(modelId)}`;
    try {
      const response = await fetchImpl(url, { redirect: "error" });
      if (response.status === 404) {
        await response.body?.cancel();
        return createUnavailablePolicyContext({
          scopeKey,
          projectId,
          modelId,
          reason: "This local model server does not expose a policy library endpoint.",
        });
      }
      if (!response.ok) {
        await response.body?.cancel();
        return createUnavailablePolicyContext({
          scopeKey,
          projectId,
          modelId,
          reason: `The local policy library answered HTTP ${response.status}.`,
        });
      }
      const body: unknown = await response.json();
      const raw = typeof body === "object" && body !== null && "policy" in body ? (body as { policy: unknown }).policy : null;
      const parsed = policyContextSchema.safeParse(raw);
      if (!parsed.success) {
        return createUnavailablePolicyContext({
          scopeKey,
          projectId,
          modelId,
          reason: "The local policy library returned an unreadable policy snapshot.",
        });
      }
      return parsed.data;
    } catch (err) {
      return createUnavailablePolicyContext({
        scopeKey,
        projectId,
        modelId,
        reason: `Could not reach the local policy library: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };
}
