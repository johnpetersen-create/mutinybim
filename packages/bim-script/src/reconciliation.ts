// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { ReconcileChoice } from "@permitzip/bim-kernel";
import { ScriptBuildError } from "./working";

export const reconciliationScriptRef = { key: "host.reconciliation", version: "1" } as const;
export const reconciliationModelId = z.string().regex(/^[a-z0-9-]{1,120}$/).refine(id => id !== "list" && id !== "new");
const id = z.string().min(1).max(200);
const revision = z.int().nonnegative();

export const reconciliationSelection = z.strictObject({
  source: reconciliationModelId,
  snapshot: reconciliationModelId.optional(),
  revision: revision.nullable(),
  destination: revision.optional(),
  name: z.string().trim().min(1).max(72).optional(),
  includeDependencies: z.boolean().optional(),
  choices: z.array(z.strictObject({ id, action: z.enum(["adopt", "keep", "defer"]), target: id.nullable().optional() })).max(2000),
});

export interface ReconciliationRequest {
  readonly snapshot?: string;
  readonly source: string;
  readonly revision?: number;
  readonly destination?: number;
  readonly name?: string;
  readonly choices?: readonly ReconcileChoice[];
  readonly markReviewed?: boolean;
  readonly unlink?: boolean;
  readonly includeDependencies?: boolean;
  readonly state?: "new" | "ambiguous" | "match" | "accepted" | "updated" | "local edits" | "conflict";
  readonly kind?: string;
  readonly query?: string;
  readonly focus?: "edits" | "conflicts" | "reference-only" | "dependencies" | "impacts" | "blocked";
  readonly offset?: number;
  readonly limit?: number;
}

export interface ReconciliationCall {
  readonly model_id: string;
  readonly script: typeof reconciliationScriptRef;
  readonly values: Record<string, string | number | boolean>;
}

const filters = {
  markReviewed: z.boolean().optional(),
  unlink: z.boolean().optional(),
  includeDependencies: z.boolean().optional(),
  state: z.enum(["new", "ambiguous", "match", "accepted", "updated", "local edits", "conflict"]).optional(),
  kind: z.string().trim().min(1).max(80).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  focus: z.enum(["edits", "conflicts", "reference-only", "dependencies", "impacts", "blocked"]).optional(),
};

/** Each MCP value is scalar, with a 400 character limit. Keep one decision per key. */
export const reconciliationValuesSchema = z.looseObject({
  source: reconciliationModelId,
  snapshot: reconciliationModelId.optional(),
  revision: revision.nullable().default(null),
  destination: revision.optional(),
  name: z.string().trim().min(1).max(72).optional(),
  ...filters,
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(50).default(20),
}).transform(({ source, snapshot, revision, destination, name, markReviewed, unlink, includeDependencies, state, kind, query, focus, offset, limit, ...rest }, ctx) => {
  const choices: ReconcileChoice[] = [];
  const assigned = new Set<string>();
  if (snapshot && (snapshot === source || revision === null || destination === undefined || markReviewed || unlink)) {
    ctx.addIssue({ code: "custom", message: "Use a separate owned snapshot with both revision pins and no tracking action." });
    return z.NEVER;
  }
  if (unlink && (destination === undefined || revision !== null || name || markReviewed || includeDependencies || state || kind || query || focus || offset || limit !== 20 || Object.keys(rest).length)) {
    ctx.addIssue({ code: "custom", message: "Stop tracking separately with only source and destination Main revision." });
    return z.NEVER;
  }
  if (markReviewed && (includeDependencies || name || revision === null || destination === undefined || Object.keys(rest).length)) {
    ctx.addIssue({ code: "custom", message: "Mark a pinned comparison as reviewed separately from branch choices." });
    return z.NEVER;
  }
  if (name && (revision === null || destination === undefined)) {
    ctx.addIssue({ code: "custom", message: "Compare first, then provide both revision and destination with the branch name." });
    return z.NEVER;
  }
  for (const [key, target] of Object.entries(rest)) {
    const dot = key.indexOf(".");
    const action = key.slice(0, dot);
    const object = key.slice(dot + 1);
    if (dot < 1 || (action !== "adopt" && action !== "keep" && action !== "defer") ||
        !id.safeParse(object).success || assigned.has(object) || assigned.size >= 2000 ||
        !(target === true || (target === false && action === "adopt") || (action !== "defer" && typeof target === "string" && id.safeParse(target).success))) {
      ctx.addIssue({ code: "custom", message: "Choose once per object using adopt.<id>, keep.<id> or defer.<id>, at most 2000 objects." });
      return z.NEVER;
    }
    assigned.add(object);
    choices.push({ id: object, action, ...(target !== true && { target: target === false ? null : target }) });
  }
  return { source, revision, destination, name, choices, ...(snapshot && { snapshot }), ...(unlink && { unlink }), ...(includeDependencies && { includeDependencies }), ...(markReviewed && { markReviewed }), state, kind, query, focus, offset, limit };
});

export function reconciliationCall(modelId: string, request: ReconciliationRequest): ReconciliationCall {
  const checked = reconciliationSelection.extend({
    revision: revision.optional(), choices: reconciliationSelection.shape.choices.default([]),
    ...filters, offset: z.int().optional(), limit: z.int().optional(),
  }).safeParse(request);
  if (!checked.success || !reconciliationModelId.safeParse(modelId).success || modelId === checked.data.source || modelId === checked.data.snapshot)
    throw new ScriptBuildError("Choose distinct native Main models and check the reconciliation request.");
  const { choices, ...options } = checked.data;
  const values: ReconciliationCall["values"] = {};
  for (const [k, v] of Object.entries(options)) if (v !== undefined) values[k] = v;
  for (const choice of choices) {
    const key = choice.action + "." + choice.id;
    if (Object.hasOwn(values, key)) throw new ScriptBuildError("Choose once per object.");
    values[key] = choice.target === null ? false : choice.target ?? true;
  }
  const parsed = reconciliationValuesSchema.safeParse(values);
  if (!parsed.success) throw new ScriptBuildError(parsed.error.issues[0]?.message ?? "Check reconciliation values.");
  return { model_id: modelId, script: { ...reconciliationScriptRef }, values };
}
