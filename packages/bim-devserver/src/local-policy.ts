// SPDX-License-Identifier: Apache-2.0
/**
 * Local disk-backed policy store (`/api/local/policy`) for `bim-devserver`.
 *
 * Persists firm and per-project `lookup_table` entries, malformed-table
 * records (for testing `invalid_table`), `design_limit` records, and optional
 * `lifecycleStage` inside `BIM_DEV_LIBRARY_DIR/policy.json`, strictly isolated
 * by scope (`"firm"` vs `"project:<id>"`).
 *
 * Both the browser editor (`local-data.ts` -> `policy-client.ts`), live
 * `SyncHub` schedules (`kernelScheduleEvaluator({ policyFor })`), and local
 * MCP (`devServerPolicyContext`) read this exact same store so Inspector,
 * schedules, Coordination, and scripts always evaluate against the same
 * project-isolated policy snapshot.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  bindModelPolicy,
  createPolicyContext,
  createUnavailablePolicyContext,
  designLimitSchema,
  lookupTableSchema,
  type DesignLimit,
  type LookupTable,
  type PolicyCodeOfRecordEntry,
  type PolicyContext,
  type PolicyInvalidLookupTable,
} from "@permitzip/bim-kernel/policy";
import { z } from "zod";
import { readRequestBody } from "./request-body";

export const LOCAL_POLICY_ROUTE = "/api/local/policy";

const invalidLookupTableSchema = z
  .object({
    slot: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    layer: z.enum(["project", "firm"]).optional(),
    reason: z.string().min(1),
  })
  .strict();

const codeOfRecordEntrySchema = z
  .object({
    key: z.string().min(1),
    instrument: z.string().min(1),
    edition: z.string().min(1),
    sourceReference: z.string().optional(),
    adoptedAs: z.string().optional(),
  })
  .strict();

const scopeRecordSchema = z
  .object({
    lookupTables: z.array(lookupTableSchema).default([]),
    invalidLookupTables: z.array(invalidLookupTableSchema).default([]),
    designLimits: z.array(designLimitSchema).default([]),
    lifecycleStage: z.string().min(1).optional(),
    codeOfRecord: z.record(z.string(), codeOfRecordEntrySchema).optional(),
  })
  .strict();

type ScopeRecord = z.infer<typeof scopeRecordSchema>;

const policyStoreFileSchema = z
  .object({
    version: z.literal(1),
    scopes: z.record(z.string(), scopeRecordSchema).default({}),
  })
  .strict();

type PolicyStoreFile = z.infer<typeof policyStoreFileSchema>;

const validScope = (s: string) => s === "firm" || (s.startsWith("project:") && s.slice(8).trim().length > 0);

const putBodySchema = z
  .object({
    scope: z.string().min(1).refine(validScope, {
      message: 'scope must be "firm" or "project:<id>"',
    }),
    lookupTables: z.array(lookupTableSchema).optional(),
    invalidLookupTables: z.array(invalidLookupTableSchema).optional(),
    designLimits: z.array(designLimitSchema).optional(),
    lifecycleStage: z.string().min(1).nullable().optional(),
    codeOfRecord: z.record(z.string(), codeOfRecordEntrySchema).nullable().optional(),
  })
  .strict();

function emptyScope(): ScopeRecord {
  return { lookupTables: [], invalidLookupTables: [], designLimits: [] };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

export interface LocalPolicyStore {
  policyFor(projectId: string | null | undefined, modelId?: string | null): PolicyContext;
  scopeItems(scope: string, type: "lookup_table" | "design_limit"): readonly Record<string, unknown>[];
  handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
}

export function createLocalPolicyStore(
  libraryDir: string,
  hooks: {
    readonly defaultProjectForModel?: (modelId: string) => string | null;
    readonly onPolicyChange?: () => void;
    readonly activeModelIds?: () => readonly string[];
  } = {},
): LocalPolicyStore {
  const filePath = path.join(libraryDir, "policy.json");

  function load(): PolicyStoreFile | null {
    try {
      return policyStoreFileSchema.parse(JSON.parse(readFileSync(filePath, "utf8")));
    } catch (error) {
      // Only a new library is empty. A damaged library cannot supply defaults.
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return { version: 1, scopes: {} };
      return null;
    }
  }

  let data = load();

  function save(next: PolicyStoreFile, res: ServerResponse): boolean {
    const temp = filePath + "." + randomUUID() + ".tmp";
    try {
      mkdirSync(libraryDir, { recursive: true });
      writeFileSync(temp, JSON.stringify(next, null, 2), { flag: "wx", mode: 0o600 });
      renameSync(temp, filePath);
    } catch {
      try { rmSync(temp, { force: true }); } catch { /* The library may be read-only. */ }
      sendJson(res, 503, { error: "Could not save the policy. The previous settings still apply." });
      return false;
    }
    data = next;
    syncBindings();
    return true;
  }

  function policyFor(projectId: string | null | undefined, modelId?: string | null): PolicyContext {
    const resolvedProject = projectId ?? (modelId ? hooks.defaultProjectForModel?.(modelId) ?? null : null);
    const projectScope = resolvedProject ? `project:${resolvedProject}` : null;
    if (!data) return createUnavailablePolicyContext({
      scopeKey: projectScope ?? (modelId ? `model:${modelId}` : "firm"),
      projectId: resolvedProject, modelId: modelId ?? null,
      reason: "The local policy file could not be read. Repair it and restart the server.",
    });
    const firm = data.scopes.firm ?? emptyScope();
    const project = projectScope ? (data.scopes[projectScope] ?? emptyScope()) : emptyScope();

    const invalidLookupTables: PolicyInvalidLookupTable[] = [
      ...project.invalidLookupTables.map((inv) => ({ ...inv, layer: "project" as const })),
      ...firm.invalidLookupTables.map((inv) => ({ ...inv, layer: "firm" as const })),
    ];

    const mergedCodeOfRecord: Record<string, PolicyCodeOfRecordEntry> = {
      ...(firm.codeOfRecord ?? {}),
      ...(project.codeOfRecord ?? {}),
    };

    return createPolicyContext({
      scopeKey: projectScope ?? (modelId ? `model:${modelId}` : "firm"),
      ...(resolvedProject !== null ? { projectId: resolvedProject } : {}),
      ...(modelId ? { modelId } : {}),
      availability: "ready",
      lifecycleStage: project.lifecycleStage ?? firm.lifecycleStage,
      lookupTables: {
        ...(project.lookupTables.length > 0 ? { project: project.lookupTables as readonly LookupTable[] } : {}),
        ...(firm.lookupTables.length > 0 ? { firm: firm.lookupTables as readonly LookupTable[] } : {}),
      },
      ...(invalidLookupTables.length > 0 ? { invalidLookupTables } : {}),
      designLimits: {
        ...(project.designLimits.length > 0 ? { project: project.designLimits as readonly DesignLimit[] } : {}),
        ...(firm.designLimits.length > 0 ? { firm: firm.designLimits as readonly DesignLimit[] } : {}),
      },
      ...(Object.keys(mergedCodeOfRecord).length > 0 ? { codeOfRecord: mergedCodeOfRecord } : {}),
    });
  }

  function syncBindings(): void {
    for (const modelId of hooks.activeModelIds?.() ?? []) {
      bindModelPolicy(modelId, policyFor(hooks.defaultProjectForModel?.(modelId) ?? null, modelId));
    }
    hooks.onPolicyChange?.();
  }

  function scopeItems(scope: string, type: "lookup_table" | "design_limit"): readonly Record<string, unknown>[] {
    const rec = validScope(scope) ? data?.scopes[scope] : undefined;
    if (!rec) return [];
    if (type === "lookup_table") {
      const valid = rec.lookupTables.map((table) => ({ id: table.id, name: table.name, revision: 1, deprecated: false, table }));
      const invalid = rec.invalidLookupTables.map((inv, idx) => ({
        id: inv.id ?? `invalid:${inv.slot ?? "unknown"}:${idx}`,
        name: inv.id ?? inv.slot ?? "Invalid lookup table",
        slot: inv.slot,
        revision: 1,
        deprecated: false,
        invalidReason: inv.reason,
        table: null,
      }));
      return [...valid, ...invalid];
    }
    return rec.designLimits.map((limit) => ({ id: limit.id, name: limit.label, revision: 1, deprecated: false, limit }));
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== LOCAL_POLICY_ROUTE) return false;
    const method = req.method ?? "GET";
    if (!data) {
      sendJson(res, 503, { error: "The local policy file could not be read. Repair it and restart the server." });
      return true;
    }
    if (method !== "GET" && req.headers.origin && req.headers.origin !== url.origin) {
      sendJson(res, 403, { error: "Update policy from the local editor." });
      return true;
    }

    if (method === "GET") {
      const scopeParam = url.searchParams.get("scope");
      const typeParam = url.searchParams.get("type");
      if (scopeParam && (typeParam === "lookup_table" || typeParam === "design_limit")) {
        sendJson(res, 200, { items: scopeItems(scopeParam, typeParam) });
        return true;
      }
      const projectId = url.searchParams.get("projectId") || null;
      const modelId = url.searchParams.get("modelId") || null;
      sendJson(res, 200, { policy: policyFor(projectId, modelId) });
      return true;
    }

    if (method === "PUT" || method === "POST") {
      if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
        sendJson(res, 415, { error: "Use application/json to update local policy." });
        return true;
      }
      const bytes = await readRequestBody(req, 4 * 1024 * 1024);
      if (bytes === "too large") {
        sendJson(res, 413, { error: "Policy payload is too large." });
        return true;
      }
      if (bytes === "invalid") {
        sendJson(res, 400, { error: "Could not read policy update body." });
        return true;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(bytes.toString("utf8"));
      } catch {
        sendJson(res, 400, { error: "Policy update body must be valid JSON." });
        return true;
      }
      const parsed = putBodySchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 422, { error: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") });
        return true;
      }
      const input = parsed.data;
      const prev = data.scopes[input.scope] ?? emptyScope();
      const next: ScopeRecord = {
        lookupTables: input.lookupTables ?? prev.lookupTables,
        invalidLookupTables: input.invalidLookupTables ?? prev.invalidLookupTables,
        designLimits: input.designLimits ?? prev.designLimits,
        ...(input.lifecycleStage === null
          ? {}
          : input.lifecycleStage !== undefined
            ? { lifecycleStage: input.lifecycleStage }
            : prev.lifecycleStage !== undefined
              ? { lifecycleStage: prev.lifecycleStage }
              : {}),
        ...(input.codeOfRecord === null
          ? {}
          : input.codeOfRecord !== undefined
            ? { codeOfRecord: input.codeOfRecord }
            : prev.codeOfRecord !== undefined
              ? { codeOfRecord: prev.codeOfRecord }
              : {}),
      };
      if (!save({ version: 1, scopes: { ...data.scopes, [input.scope]: next } }, res)) return true;
      const projectId = input.scope.startsWith("project:") ? input.scope.slice("project:".length) : null;
      sendJson(res, 200, { ok: true, scope: input.scope, policy: policyFor(projectId) });
      return true;
    }

    if (method === "DELETE") {
      const scope = url.searchParams.get("scope");
      if (!scope || !validScope(scope)) {
        sendJson(res, 400, { error: "Choose the firm or project policy to remove." });
        return true;
      }
      const scopes = { ...data.scopes };
      delete scopes[scope];
      if (!save({ version: 1, scopes }, res)) return true;
      sendJson(res, 200, { ok: true });
      return true;
    }

    sendJson(res, 405, { error: "Method not allowed." });
    return true;
  }

  return { policyFor, scopeItems, handle };
}
