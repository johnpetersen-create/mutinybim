// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@permitzip/bim-kernel";
import { agentActor } from "@permitzip/bim-sync";
import { approvalIoFromRequest, type ApprovalGate } from "@permitzip/bim-mcp";
import { reconciliationModelId, reconciliationReport, reconciliationScriptRef as script, reconciliationValuesSchema } from "@permitzip/bim-script";
import { previewOnly, reconciliationRole, type hostedReconciliation } from "./reconciliation";
import type { ModelAccess } from "./db";
import type { modelAccessPreviews } from "./model-access-script";

export type ReconciliationHost = ReturnType<typeof hostedReconciliation>;

interface Session {
  projectId: string;
  grantId: string;
  user: string;
  agent: string;
  runId: string;
  access: (model: string) => Promise<ModelAccess | null>;
  approvals: ApprovalGate;
  previews: ReturnType<typeof modelAccessPreviews>;
}

const reserved = z.looseObject({ script: z.looseObject({ key: z.literal(script.key) }) });
const request = z.strictObject({
  project_id: z.string().optional(),
  model_id: reconciliationModelId.optional(),
  branch: z.literal("main").optional(),
  script: z.strictObject({ key: z.literal(script.key), version: z.literal(script.version) }),
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});
const reply = (body: object) => ({ isError: false, content: [{ type: "text" as const, text: JSON.stringify(body) }] });
const refuse = (message: string) => reply({ status: "refused", message, nothing_changed: true });
const stale = "That preview is stale, unavailable or already used. Check both models and preview again.";
type Prepared = Awaited<ReturnType<ReconciliationHost["prepare"]>>;

// Bind approval to the complete proposed write set and impact check, independent of the displayed page.
function snapshot({ role, review, connections }: Prepared) {
  const { rows, ...proposal } = review;
  return createHash("sha384").update(canonicalJson({ role, proposal, connections })).digest("hex");
}

/** Only the hosted account session can authorize both native models. Scoped CLI tokens never enter here. */
export function reconciliationScript(host: ReconciliationHost, session: Session) {
  const { projectId, grantId, user, previews, approvals } = session;
  async function handle(tool: string, args: unknown, extra: unknown) {
    const apply = tool === "bim_apply_output";
    const parsed = (apply ? request.strip() : request).safeParse(args);
    if (!parsed.success || (parsed.data.project_id !== undefined && !["local", projectId].includes(parsed.data.project_id)))
      return refuse("Use host.reconciliation version 1 on a native destination Main.");
    if (tool === "bim_check_output") return reply({ status: "ok", ok: true, findings: [], script,
      next: "Call bim_run_script on the destination Main with values.source set to a model you own or can edit. Shared sources are preview only. Read handoff.action. For useSnapshot include values.snapshot from handoff with the original source, both pins and choices. For fork use host.model-access forkStatus then fork separately and compare again. Use values.updates=true to list tracked sources or markReviewed with both pins to preview a personal review marker. Use unlink with source and destination to stop personal tracking. Use includeDependencies to expand selected adoptions. See branches.reconcileModel." });
    const { model_id: model, values } = parsed.data;
    if (!apply && model && values?.updates === true && Object.keys(values).length === 1) {
      if (!host.allow(user)) return refuse("Wait a minute before comparing again.");
      try {
        const result = await host.updates(user, model, id => session.access(id));
        return reply({ status: "reported", updates: result, nothing_changed: true });
      } catch { return refuse("Check destination access and try again."); }
    }
    const input = reconciliationValuesSchema.safeParse(values);
    if (!input.success || !model || input.data.source === model)
      return refuse("Choose different native models and check the values. A named branch requires revision and destination pins.");
    const { offset, limit, kind, state, query, focus, ...selection } = input.data;
    const { source, name, markReviewed, unlink } = selection;
    const hash = z.looseObject({ output_hash: z.string() }).safeParse(args).data?.output_hash ?? "";
    if (!host.allow(user)) return refuse("Wait a minute before comparing again.");
    const kept = apply ? previews.take(hash, user, grantId, args) : undefined;
    if (apply && !kept) return refuse(stale);
    const actor = agentActor(user, session.runId, session.agent);
    const permission = async (id: string) => reconciliationRole(await session.access(id), await session.access(model));
    const prepare = async () => {
      if (unlink) {
        const pin = selection.destination;
        if (pin === undefined) throw Error("Pin Main first.");
        const pending = await host.prepareUnlink(user, model, { source, destination: pin, unlink }, id => session.access(id));
        return {
          summary: "Stop tracking " + source + " for me on Main r" + pin,
          reasons: ["Hide this source from your updates. Both models, accepted matches, access and fork history stay unchanged.",
            "Mark a comparison reviewed to resume tracking."],
          label: "Stop tracking a source", destination: pin, changes: { creates: 0, edits: 0, deletes: 0 },
          reconciliation: { source, destination: pin, unlink: true },
          binding: canonicalJson([model, source, pin, pending.unlinked]),
          save: async () => reply({ status: "saved", model_id: model, source, destination: pin, ...await pending.save(), models_unchanged: true }),
        };
      }
      const plan = await host.prepare(actor, model, selection, permission);
      const { review, changes } = plan;
      const { rows, records, removed, problems, missing, ...details } = review;
      const reconciliation = { ...details, source,
        ...reconciliationReport(rows, { offset, limit, kind, state, query, focus }),
        removed: removed.slice(0, 100), removedCount: removed.length,
        problems: problems.slice(0, 100), problemCount: problems.length,
        missing: missing.slice(0, 100), missingCount: missing.length,
        changes, connections: plan.connections.length };
      if (!markReviewed && (!review.canStage || !name || !records.length || problems.length || missing.length)) {
        if (kept) { previews.discard(hash); return { report: refuse(stale) }; }
        return { report: reply({ status: "reported", reconciliation, nothing_changed: true,
          ...(!review.canStage && { message: previewOnly }) }) };
      }
      const summary = markReviewed ? "Mark source r" + review.revision + " reviewed against Main r" + review.destination :
        "Create review branch " + JSON.stringify(name) + " on Main r" + review.destination;
      const selected = rows.filter(row => row.action !== "defer" && row.state !== "accepted" && row.state !== "local edits");
      const reasons = markReviewed ? [
        "Save your private review marker for " + (review.upstream?.modelId ?? source) + " r" + (review.upstream?.revision ?? review.revision) + ".",
        "No model or branch will change. Deferred objects stay open.",
      ] : [
        "Source " + source + " r" + review.revision + ". Existing branches and both Main models stay unchanged.",
        ...(review.snapshot ? ["Read only r0 of your retained copy " + review.snapshot + "."] : []),
        ...(review.upstream ? ["Fork snapshot r0 represents upstream revision " + review.upstream.revision + "."] : []),
        changes.creates + " new objects and " + changes.edits + " updates including accepted matches.",
        ...selected.slice(0, 10).map(row => row.action + " " + JSON.stringify(row.id) + " → " +
          (row.target ? JSON.stringify(row.target) : "new object") + " (" + row.state + ")" + (row.caution ? " " + row.caution : "") + (row.warning ? " " + row.warning : "")),
        ...(records.length > 10 ? ["Only the first ten decisions are shown. Review the complete selection before approving."] : []),
        ...review.branches,
      ];
      const save = async () => {
        if (markReviewed) {
          await plan.markReviewed();
          return reply({ status: "saved", model_id: model, source: review.upstream?.modelId ?? source,
            reviewed: review.upstream?.revision ?? review.revision, destination: review.destination, models_unchanged: true });
        }
        const branch = await plan.stage();
        if (await permission(selection.snapshot ?? source) !== plan.role) throw Error(stale);
        return reply({ status: "saved", branch: branch.branchId, model_id: model, destination: review.destination,
          source, revision: review.revision, changes, message: "Open the review branch and propose a merge when ready." });
      };
      return { summary, reasons, reconciliation, changes, binding: snapshot(plan), destination: review.destination,
        label: markReviewed ? "Save a personal review marker" : "Create a reconciliation branch", save };
    };
    let writing = false;
    try {
      const pending = await prepare();
      if (pending.report) return pending.report;
      const { summary, reasons, reconciliation, changes, binding, destination, label } = pending;
      if (!kept) {
        const target = canonicalJson([script.key, model, source, unlink ? "unlink" : markReviewed ? "mark-reviewed" : ["branch", name]]);
        const expected = previews.keep(user, grantId, target, {
          project_id: projectId, model_id: model, branch: "main", script, values, base_revision: destination,
          label, steps: 1, changes, approval: "ask_every_time",
        }, binding);
        if (!expected) return refuse("Too many active previews. Try again later.");
        return reply({ status: "previewed", summary, reasons, reconciliation, nothing_changed: true,
          apply_with: { tool: "bim_apply_output", args: expected } });
      }
      if (kept.snapshot !== binding || kept.expires <= Date.now()) { previews.discard(hash); return refuse(stale); }
      const decision = await approvals.decide(extra, {
        tool, projectId, modelId: model, summary, reasons, tier: "ask_every_time", previewBinding: hash,
        outputEvidence: { baseRevision: destination, previewHash: hash, outputHash: hash },
      }, approvalIoFromRequest(extra));
      if (!decision.approved) {
        if (decision.declined || decision.outdated || decision.reviewFeedback) previews.discard(hash);
        return refuse(decision.message);
      }
      if (decision.by !== "person") { previews.discard(hash); return refuse("A person must approve this action."); }
      const latest = await prepare();
      if (kept.expires <= Date.now() || latest.report || latest.binding !== binding) { previews.discard(hash); return refuse(stale); }
      writing = true;
      return await latest.save();
    } catch {
      if (kept) previews.discard(hash);
      return writing && (markReviewed || unlink) ? reply({ status: "unconfirmed", message: "Check your personal updates and compare again." }) : writing ? reply({ status: "unconfirmed", message: "Check the destination branch list before trying again." })
        : unlink ? refuse("Check destination edit access and Main revision.") : refuse("Check edit access to both models, both revisions and object choices. Compare again.");
    } finally {
      if (kept) {
        if (writing) previews.retire(kept.target);
        kept.reviewing = false;
      }
    }
  }
  return (tool: string, args: unknown, extra: unknown) => ["bim_check_output", "bim_run_script", "bim_apply_output"].includes(tool)
    && reserved.safeParse(args).success ? handle(tool, args, extra) : undefined;
}
