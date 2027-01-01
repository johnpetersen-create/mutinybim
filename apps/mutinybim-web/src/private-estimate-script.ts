// SPDX-License-Identifier: Apache-2.0
/** Private rates are host data. The editor and explicit account reads price the same model with the same kernel. */
import { z } from "zod";
import { branchModelId, canonicalJson, constructionEstimate, isBranchId, type ModelState } from "@permitzip/bim-kernel";
import { pricePrivateBook, privateBookUnitError, privateEstimateAnswer, privatePriceBook } from "@permitzip/bim-editor-contracts/bim/cost-source/private-book";
import { approvalIoFromRequest, type ApprovalGate } from "@permitzip/bim-mcp";
import type { ModelAccess } from "./db";
import type { modelAccessPreviews } from "./model-access-script";
import type { PrivateEstimates } from "./private-estimates";

interface Session {
  projectId: string;
  user: string;
  grantId: string;
  approvals: ApprovalGate;
  previews: ReturnType<typeof modelAccessPreviews>;
  access(model: string): Promise<ModelAccess | null>;
  head(model: string): Promise<ModelState | null>;
  revision(model: string): Promise<number | undefined>;
  unattended(model: string, branch: string): Promise<boolean>;
}

export const privateEstimateHelp = 'For a live private price book in Construction cost, use bim_script_reference({topic:"private-estimate"}).';
const script = { key: "host.private-estimate", version: "1" };
const target = { model_id: "<native model id>", branch: "main", script };
const example = {
  name: "Example", currency: "USD", effectiveDate: "2026-01-01", rates: [{
    typeId: "<model type id>", measure: "qto.count", per: "ea", unitRate: { minor: 25000, currency: "USD" },
    provenance: { ownedBy: { party: "local" }, source: "Example", date: "2026-01-01" },
  }],
};
const help = {
  script, check: { tool: "bim_check_output", args: target },
  inspect: { tool: "bim_run_script", args: { ...target, values: { action: "status" } } },
  rates: { tool: "bim_run_script", args: { ...target, values: { action: "rates" } } },
  totals: { tool: "bim_run_script", args: { ...target, values: { action: "totals" } } },
  preview: { tool: "bim_run_script", args: { ...target, values: { action: "set", expectedRevision: "0", part0: JSON.stringify(example) } } },
  clear: { action: "clear", expectedRevision: "<status revision>" },
  instructions: [
    'Use branch "main" or the exact branch ID. Check status and use its revision, including after clearing.',
    "To replace the complete private book, send JSON.stringify(book) split into consecutive part0, part1, etc., at most 400 characters each and 128 KiB total. Use the same rate selectors and breakdowns as cost.price.",
    "Show the preview and send apply_with.args unchanged. When lands_without_approval is true, your own book follows the unattended branch rule even after a parent merges. Main always asks. If asked to retry after approval use the same arguments. Check status after an uncertain result.",
    "Only this account on this branch gets the book. Construction cost recalculates from live quantities. This changes no model elements. Use totals for the latest committed modelRevision, currency, minor units, hours, coverage and stages. No book means a null estimate.",
    "Only rates reads your full private book into this assistant. Use it only when you intend to share rates. For either read, pass expectedRevision from status to reject a changed book.",
  ].join(" "),
};

const reserved = z.object({ script: z.object({ key: z.literal(script.key) }) });
const request = z.strictObject({
  project_id: z.string().optional(), model_id: z.string().regex(/^[a-z0-9-]+$/), branch: z.string().refine(isBranchId),
  script: z.strictObject({ key: z.literal(script.key), version: z.literal(script.version) }),
  values: z.record(z.string(), z.string().max(400)).optional(),
});
const applyRequest = request.extend({ output_hash: z.string(), base_revision: z.int() }).strip();
const reply = (body: object, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify(body) }] });
const refuse = (message: string) => reply({ status: "refused", message, nothing_changed: true }, true);
const stale = "The private estimate preview expired, changed or was already used. Check status and preview again.";
const unavailable = "Choose a native model and a branch you can edit.";
const unconfirmed = () => reply({ status: "not_saved_yet", message: "Check private estimate status before retrying." }, true);
const status = z.strictObject({ action: z.literal("status").optional() });
const bookRevision = z.union([z.literal("0"), z.uuid()]);
const read = z.strictObject({ action: z.enum(["rates", "totals"]), expectedRevision: bookRevision.optional() });
const change = z.strictObject({ action: z.enum(["set", "clear"]), expectedRevision: bookRevision });

// The existing script protocol accepts flat values. Bound both work and the retained preview size.
function parseChange({ action, expectedRevision, ...parts }: Record<string, string>) {
  const parsed = change.safeParse({ action, expectedRevision });
  if (!parsed.success) return;
  const count = Object.keys(parts).length;
  if (action === "clear") return count === 0 ? { ...parsed.data, book: null } : undefined;
  if (!count || count > 1024) return;
  const chunks: string[] = [];
  for (let i = 0; i < count; ++i) {
    const part = parts["part" + i];
    if (!part) return;
    chunks.push(part);
  }
  const json = chunks.join("");
  if (Buffer.byteLength(json) > 128 * 1024) return;
  try {
    const book = privatePriceBook.safeParse(JSON.parse(json));
    if (book.success) return { ...parsed.data, book: book.data };
  } catch { /* JSON parser diagnostics can contain prices. */ }
  return;
}

export function privateEstimateScript(store: PrivateEstimates, ctx: Session) {
  const { user, grantId, projectId, previews } = ctx;

  async function run(tool: string, args: unknown, extra: unknown) {
    const apply = tool === "bim_apply_output";
    const envelope = apply ? applyRequest.safeParse(args).data : undefined;
    const input = apply ? envelope : request.safeParse(args).data;
    if (!input || (input.project_id !== undefined && !["local", projectId].includes(input.project_id))) return refuse(unavailable);
    const { model_id: model, branch, values = {} } = input;
    const line = branch === "main" ? model : branchModelId(model, branch);
    const hash = envelope?.output_hash ?? "";
    const kept = apply ? previews.take(hash, user, grantId, args) : undefined;
    if (apply && !kept) return refuse(stale);
    let writing = false;
    try {
      const access = await ctx.access(line);
      if (!access || access === "view") return refuse(unavailable);
      if (tool === "bim_check_output") return reply({ status: "ok", ok: true, findings: [], ...help });
      const current = privateEstimateAnswer.safeParse(await store.read(user, model, branch));
      if (!current.success || await ctx.access(line) !== access) return refuse(unavailable);
      const { revision, book } = current.data;
      const info = { status: "reported", revision, active: book !== null, rateCount: book?.rates.length ?? 0, nothing_changed: true };
      if (!apply && status.safeParse(values).success) return reply(info);
      const query = !apply && read.safeParse(values).data;
      if (query) {
        if (query.expectedRevision !== undefined && query.expectedRevision !== revision)
          return refuse("The private estimate changed. Check status and read again.");
        // An explicit read is the only way private inputs can leave the account store.
        // No user-supplied model, script, party ID or cost source runs in this path.
        if (query.action === "rates") return reply({ ...info, book });
        const snapshot = await ctx.head(line);
        if (!snapshot || snapshot.modelId !== line || await ctx.access(line) !== access) return refuse(unavailable);
        const priced = book && pricePrivateBook(snapshot, book);
        if (typeof priced === "string") return refuse(priced);
        const estimate = priced && constructionEstimate(snapshot, priced);
        // A concurrent replace or clear must not be reported as the active revision.
        const latest = await store.read(user, model, branch, revision);
        if (latest.revision !== revision || await ctx.access(line) !== access)
          return refuse("The estimate or access changed. Check status and read again.");
        return reply({ ...info, modelRevision: snapshot.revision, estimate });
      }

      // Keep rates out of previews, approvals and the script sandbox.
      const proposed = kept
        ? change.extend({ book: privatePriceBook.nullable() }).safeParse(JSON.parse(kept.snapshot)).data
        : parseChange(values);
      if (!proposed) return refuse("Check the private book and expected revision. " + privateEstimateHelp);
      if (proposed.expectedRevision !== revision || (!book && !proposed.book)) return refuse(stale);
      if (proposed.book) {
        const issue = privateBookUnitError(line, proposed.book);
        if (issue) return refuse(issue);
      }
      const head = await ctx.revision(line);
      if (head === undefined || await ctx.access(line) !== access) return refuse(unavailable);
      const summary = !proposed.book ? "Clear my private construction estimate"
        : book ? "Replace my private construction estimate" : "Link my private construction estimate";
      const reasons = [
        "Only your account on branch " + branch + ". No change to model elements or shared files.",
        proposed.book ? proposed.book.rates.length + " rates will price current and future quantities." : "The saved rates will be removed.",
      ];
      const rule = branch !== "main" && await ctx.unattended(model, branch)
        ? { projectId, baseModelId: model, branchId: branch, approvals: "none" as const } : undefined;
      if (!kept) {
        const creates = Number(!book), deletes = Number(!proposed.book);
        const expected = previews.keep(user, grantId, canonicalJson([script.key, user, model, branch]), {
          project_id: projectId, model_id: model, branch, script,
          values: { action: proposed.action, expectedRevision: revision },
          base_revision: head, label: summary, steps: 1, changes: { creates, deletes, edits: 1 - creates - deletes },
          approval: "ask_every_time",
        }, JSON.stringify(proposed));
        if (!expected) return refuse("Finish an existing preview and try again.");
        return reply({
          status: "preview", summary, reasons, nothing_changed: true,
          ...(rule ? { lands_without_approval: true, approval_rule: "The model owner enabled unattended work on this development branch. Access and policy are checked again on apply." } : {}),
          apply_with: { tool: "bim_apply_output", args: expected },
        });
      }
      if (head !== envelope?.base_revision || kept.expires <= Date.now()) return refuse(stale);
      const decision = await ctx.approvals.decide(extra, {
        tool, projectId, modelId: line, summary, reasons, tier: "ask_every_time", previewBinding: hash, ...(rule ? { branchRule: rule } : {}),
        outputEvidence: { baseRevision: head, previewHash: hash, outputHash: hash },
      }, approvalIoFromRequest(extra));
      if (!decision.approved) {
        if (decision.declined || decision.outdated || decision.reviewFeedback) previews.discard(hash);
        return refuse(decision.message);
      }
      previews.discard(hash);
      if (await ctx.access(line) !== access || await ctx.revision(line) !== head) return refuse(stale);
      const allowed = decision.by === "person" || (decision.by === "branch_rule" && rule && await ctx.unattended(model, branch));
      if (!allowed || await ctx.access(line) !== access || kept.expires <= Date.now()) return refuse(stale);
      writing = true;
      const saved = await store.replace(user, model, branch, revision, proposed.book);
      if (!saved) return refuse(stale);
      if (await ctx.access(line) !== access) return unconfirmed();
      return reply({ status: "saved", revision: saved.revision, active: proposed.book !== null, rateCount: proposed.book?.rates.length ?? 0 });
    } catch {
      if (kept) previews.discard(hash);
      return writing ? unconfirmed() : refuse("Could not check the private estimate. Check status and preview again.");
    } finally {
      if (kept) {
        if (writing) previews.retire(kept.target);
        kept.reviewing = false;
      }
    }
  }
  return (tool: string, args: unknown, extra: unknown) => {
    if (tool === "bim_script_reference") {
      const query = z.strictObject({ topic: z.string().optional(), search: z.string().optional() }).safeParse(args).data;
      if (query && /^(?:host\.)?(?:(?:private|active|live)[- ](?:construction )?estimate|(?:link|load|set|clear|update|save|active|private|live)(?: my| a)?(?: private)? price book|link (?:an? )?estimate|live construction cost|price book status|(?:read|get|show|list|export)(?: my)?(?: private| linked)? (?:rates|price book|unit rates)|(?:read |get |show )?(?:my )?(?:live |private |linked )?(?:estimate|construction cost) (?:rates|totals?|breakdown)|live totals?)$/i.test(
        query.topic ?? query.search ?? "",
      )) return reply(help);
    }
    if (["bim_check_output", "bim_run_script", "bim_apply_output"].includes(tool) && reserved.safeParse(args).success)
      return run(tool, args, extra);
    return undefined;
  };
}
