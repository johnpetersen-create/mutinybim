// SPDX-License-Identifier: Apache-2.0
/** Hosted account actions use the connected script tools, outside the model sandbox and undo history. */
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@permitzip/bim-kernel";
import { approvalIoFromRequest, type ApprovalGate } from "@permitzip/bim-mcp";
import { modelAccessIdSchema, modelAccessRequestSchema, modelAccessScriptRef as script, type ModelAccessRequest } from "@permitzip/bim-script";
import { requiredPermissions, type StandingPermission } from "./assistant-permissions";
import type { UserRow } from "./db";
import { ModelAccessRefusal, type modelAccessActions } from "./model-access-actions";

export const modelAccessHelp = 'To create a model or manage company access, use bim_script_reference({search:"model-access"}).';
const help = {
  script,
  check: { tool: "bim_check_output", args: { script } },
  inspect: { tool: "bim_run_script", args: { script, model_id: "new", values: { action: "status" } } },
  create: { tool: "bim_run_script", args: { script, model_id: "new", values: {
    action: "create", name: "New building", start: "blank", requestId: "<new UUID>",
  } } },
  share: { tool: "bim_run_script", args: { script, model_id: "<owned model ID>", values: {
    action: "share", organization: "<organization ID>", previous: "none", grant: "view",
  } } },
  instructions: [
    'Read status on "new" for organizations or on a native Main model for current grants. Use modelAccess.organizations.',
    'Start blank or sample. Create privately, or include both organization and grant (view or edit). Keep the same requestId on retries.',
    'To share or remove access, use the current grant as previous and choose none, view or edit. This does not publish a showcase.',
    "Send apply_with.args unchanged to bim_apply_output. With standingApproval true, apply without asking again. Otherwise show the person the preview first. If asked to retry after approval, send those same arguments.",
  ].join(" "),
};

const reserved = z.object({ script: z.object({ key: z.literal(script.key) }) });
const request = z.strictObject({
  project_id: z.string().optional(),
  model_id: modelAccessIdSchema.optional(),
  script: z.strictObject({ key: z.literal(script.key), version: z.literal(script.version) }),
  values: modelAccessRequestSchema.optional(),
});
const hashOf = z.object({ output_hash: z.string() });
const reply = (body: object) => ({ isError: false, content: [{ type: "text" as const, text: JSON.stringify(body) }] });
const refuse = (message: string) => reply({ status: "refused", message, nothing_changed: true });
const stale = "The preview expired, was already used or no longer matches. Check access and preview again.";

interface Preview {
  readonly user: string;
  readonly grant: string;
  readonly target: string;
  readonly expected: string;
  readonly snapshot: string;
  readonly expires: number;
  reviewing: boolean;
}

/** Shared by connections to this app. No saved result, permission or approval survives consumption. */
export function modelAccessPreviews() {
  const entries = new Map<string, Preview>();
  return {
    keep(user: string, grant: string, target: string, envelope: object, snapshot: string) {
      const now = Date.now();
      for (const [key, item] of entries) if (!item.reviewing && item.expires <= now) entries.delete(key);
      const own = Array.from(entries).filter(([, item]) => item.user === user);
      if (own.length >= 32) {
        const oldest = own.find(([, item]) => !item.reviewing);
        if (!oldest) return;
        entries.delete(oldest[0]);
      }
      if (entries.size >= 512) return;
      // A new preview must never inherit approval from an earlier, identical grant.
      const hash = "sha256:" + createHash("sha256").update(canonicalJson({ user, grant, envelope, snapshot, nonce: randomUUID() })).digest("hex");
      const args = { ...envelope, output_hash: hash };
      entries.set(hash, { user, grant, target, expected: canonicalJson(args), snapshot, expires: now + 30 * 60_000, reviewing: false });
      return args;
    },
    take(hash: string, user: string, grant: string, args: unknown) {
      const item = entries.get(hash);
      if (!item || item.user !== user || item.grant !== grant || item.expires <= Date.now() || item.expected !== canonicalJson(args)) return;
      for (const other of entries.values()) if (other.reviewing && other.target === item.target) return;
      item.reviewing = true;
      return item;
    },
    discard(hash: string) { entries.delete(hash); },
    retire(target: string) {
      // Earlier previews of the same change must stay unusable after a later revocation.
      for (const [key, item] of entries) if (item.target === target) entries.delete(key);
    },
  };
}

interface Options {
  readonly projectId: string;
  readonly person: UserRow;
  readonly grantId: string;
  readonly approvals: ApprovalGate;
  readonly standingPermission?: StandingPermission | undefined;
  readonly run: ReturnType<typeof modelAccessActions>;
  readonly recheck: () => Promise<void>;
  readonly previews: ReturnType<typeof modelAccessPreviews>;
}

export function modelAccessScript(options: Options) {
  const { projectId, person, grantId, previews, run, approvals } = options;
  async function handle(name: string, args: unknown, extra: unknown) {
    const apply = name === "bim_apply_output";
    // At apply the entire envelope, including any extra fields, must match the kept preview.
    const parsed = (apply ? request.strip() : request).safeParse(args);
    if (!parsed.success || (parsed.data.project_id !== undefined && !["local", projectId].includes(parsed.data.project_id))) {
      return refuse("Check the hosted model access request. " + modelAccessHelp);
    }
    if (name === "bim_check_output") return reply({ status: "ok", ok: true, findings: [], ...help });
    const model = parsed.data.model_id;
    const values: ModelAccessRequest = parsed.data.values ?? { action: "status" };
    if (!model || (values.action === "create" && model !== "new") || (values.action === "share" && model === "new")) {
      return refuse('Use model_id "new" to create a model or the native Main model ID to manage its access.');
    }
    if (apply && values.action === "status") return refuse("Status is read-only. Use bim_run_script.");
    const required = requiredPermissions(values);
    const permission = () => options.standingPermission?.(person.id, grantId, required);
    const version = permission();
    const recheck = async () => {
      await options.recheck();
      if (version && version !== permission()) throw new ModelAccessRefusal(409, "Assistant permissions changed. Preview again.");
    };
    const hash = hashOf.safeParse(args).data?.output_hash ?? "";
    const kept = apply ? previews.take(hash, person.id, grantId, args) : undefined;
    if (apply && !kept) return refuse(stale);
    let writing = false;
    try {
      await recheck();
      const modelAccess = await run(person, model, values, false, recheck);
      await recheck();
      const snapshot = canonicalJson(modelAccess);
      if (kept && (kept.expires <= Date.now() || kept.snapshot !== snapshot)) {
        previews.discard(hash);
        return refuse(stale);
      }
      if (values.action === "status" || (values.action === "create" && modelAccess.ready === true)) {
        return reply({ status: "reported", modelAccess, nothing_changed: true });
      }
      const create = values.action === "create";
      const summary = create ? "Create a model in My models" : "Change company access to this model";
      const reasons = [
        `Model: ${JSON.stringify(modelAccess.name)} (${create ? values.start : model})`,
        ...(values.organization ? [
          `Company: ${JSON.stringify(modelAccess.company)} (${values.organization})`,
          `Company access: ${modelAccess.previous} → ${modelAccess.grant}.`,
          values.grant === "none" ? "Other ways to access this model remain unchanged." : "This applies to all company members.",
        ] : ["Only you will have access."]),
      ];
      if (!kept) {
        const target = create ? ["create", person.id, values.requestId] : ["share", model, values.organization];
        const expected = previews.keep(person.id, grantId, canonicalJson(target), {
          project_id: projectId, model_id: model, script, values, base_revision: 0, label: summary,
          steps: 1, changes: { creates: 0, edits: 0, deletes: 0 }, approval: "ask_every_time",
        }, snapshot);
        if (!expected) return refuse("Too many active previews. Try again later.");
        return reply({ status: "previewed", modelAccess, summary, reasons, nothing_changed: true, ...(version && { standingApproval: true }),
          apply_with: { tool: "bim_apply_output", args: expected } });
      }
      if (!version) {
        const decision = await approvals.decide(extra, {
          tool: "bim_apply_output", projectId, ...(!create && { modelId: model }), summary, reasons,
          tier: "ask_every_time", previewBinding: hash,
          outputEvidence: { baseRevision: 0, previewHash: hash, outputHash: hash },
        }, approvalIoFromRequest(extra));
        if (!decision.approved) {
          if (decision.declined || decision.outdated || decision.reviewFeedback) previews.discard(hash);
          return refuse(decision.message);
        }
        if (decision.by !== "person") return refuse("The owner must approve this change.");
      }
      await recheck();
      const current = await run(person, model, values, false, recheck);
      await recheck();
      if (kept.expires <= Date.now() || canonicalJson(current) !== kept.snapshot) {
        previews.discard(hash);
        return refuse(stale);
      }
      writing = true;
      const saved = await run(person, model, values, true, recheck);
      await recheck();
      return reply({ status: "saved", modelAccess: saved, ...(version && { standingApproval: true }) });
    } catch (err) {
      if (kept) previews.discard(hash);
      if (err instanceof ModelAccessRefusal) return writing ? reply({ status: "refused", message: err.message }) : refuse(err.message);
      return reply({ status: "refused", message: "Could not confirm model access. Check status or repeat the create preview with the same requestId before retrying." });
    } finally {
      if (kept) {
        if (writing) previews.retire(kept.target);
        kept.reviewing = false;
      }
    }
  }

  return (name: string, args: unknown, extra: unknown) => {
    if (name === "bim_script_reference") {
      // Leave example lookups to the kit so its runnable preparation script stays available.
      const lookup = z.strictObject({ topic: z.string().optional(), search: z.string().optional() }).safeParse(args);
      if (lookup.success && /^(?:host\.)?(?:model[- ]access|(?:create|share|unshare)(?: a)?(?: new)? model|company access)$/i.test(
        lookup.data.search ?? lookup.data.topic ?? "",
      )) return Promise.resolve(reply(help));
    }
    if (["bim_check_output", "bim_run_script", "bim_apply_output"].includes(name) && reserved.safeParse(args).success) {
      return handle(name, args, extra);
    }
    return undefined;
  };
}
