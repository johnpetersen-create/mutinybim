// SPDX-License-Identifier: Apache-2.0
/** Hosted only. PDF bytes never enter the model, sandbox, approval record or tool result. */
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@permitzip/bim-kernel";
import { approvalIoFromRequest, type ApprovalGate } from "@permitzip/bim-mcp";
import type { ModelAccess } from "./db";
import type { HostedUploads } from "./uploads";
import { pdfLimit, pdfParts } from "./pdf-upload-parts";

export interface PdfHost {
  save: HostedUploads["savePdf"];
  allow(user: string): boolean;
}
interface Session {
  projectId: string;
  user: string;
  grantId: string;
  runId: string;
  approvals: ApprovalGate;
  access(model: string): Promise<ModelAccess | null>;
  revision(model: string): Promise<number | undefined>;
}

const script = { key: "host.pdf-upload", version: "1" };
export const pdfHelp = 'For shared PDF cutsheet uploads see bim_script_reference({topic:"pdf-upload"}).';
const target = { model_id: "<native web model id>", branch: "main", script };
const help = {
  script, check: { tool: "bim_check_output", args: target },
  preview: { tool: "bim_run_script", args: { ...target, values: { name: "drawing.pdf", part0: "<base64>", part1: "<continuation>" } } },
  example: 'const values = { name: "drawing.pdf" }; bytes.toString("base64").match(/.{1,400}/g).forEach((s,i) => { values["part"+i] = s });',
  instructions: "Use a Node Buffer of PDF bytes up to 32 MiB. No URLs or paths. For multiple requests, send up to 2 MiB of raw bytes per request, restarting part0 each time. Set values.totalBytes to the full decimal byte count as a string on every call. Include the returned upload and offset strings in subsequent values. Finish within ten minutes. For clients that reconnect between chunks, include values.expectedDigest on every request from the first chunk onward. Use sha384: or sha512: followed by the lowercase hex digest of the entire original file. Keep the same account, grant, model, upload ID and file name. Without this pin keep the same session. A complete preview can be approved after reconnecting under the same grant. Uploads are shared across all branches. Show the name, size and digest, then send apply_with.args unchanged to bim_apply_output for approval. Preview again after 30 minutes or a host restart. Use the returned assetRef and digest in a separate branch script for PDF page evidence. Use Files in the browser for larger PDFs.",
};
const key = z.object({ script: z.object({ key: z.string() }) });
const request = z.object({
  project_id: z.string().optional(), model_id: z.string().regex(/^[a-z0-9-]+$/), branch: z.literal("main"),
  script: z.object({ key: z.literal(script.key), version: z.literal(script.version) }),
  values: z.record(z.string(), z.string().max(400)).optional(),
}).strict();
const reply = (body: object, isError = false) => ({ isError, content: [{ type: "text", text: JSON.stringify(body) }] });
const refuse = (message: string) => reply({ status: "refused", message, nothing_changed: true }, true);
const stale = "The upload preview changed or expired. Preview the PDF again.";
const unavailable = "Choose Main on a native model where you can edit shared files.";
type Pending = { reviewing?: boolean; user: string; runId: string; grantId: string; bytes: Buffer; expires: number; hash: string; timer: NodeJS.Timeout };
/** All sessions on this host share one small preview budget. Lost previews fail closed. */
export function pdfUploads(host: PdfHost) {
  const previews = new Map<string, Pending>();
  const read = pdfParts();
  const lifetime = 30 * 60_000;
  return (ctx: Session) => {
    const { user, grantId, runId, projectId } = ctx;
    async function run(tool: string, args: unknown, extra: unknown) {
      const apply = tool === "bim_apply_output";
      const parsed = (apply ? request.strip() : request).safeParse(args);
      if (!parsed.success || (parsed.data.project_id && !["local", projectId].includes(parsed.data.project_id))) return refuse(unavailable);
      const { model_id: model, values } = parsed.data;
      const access = await ctx.access(model);
      if (!access || access === "view") return refuse(unavailable);
      if (tool === "bim_check_output") return reply({ ok: true, ...help });
      if (!values) return refuse(pdfHelp);
      const proposed = apply ? undefined : read(ctx, model, values);
      if (proposed && "upload" in proposed) return reply({ status: "receiving", nothing_changed: true, ...proposed });
      if (!apply && !proposed) return refuse("Check the file, expected digest, upload ID, offset and 400-character base64 parts. To reconnect between chunks, set expectedDigest from the first chunk. Allow incomplete transfers ten minutes to expire. " + pdfHelp);
      const revision = await ctx.revision(model);
      if (revision === undefined || await ctx.access(model) !== access) return refuse(unavailable);
      const token = proposed ? randomUUID() : values.preview;
      if (!token) return refuse(stale);
      const details = proposed ? { preview: token, name: proposed.name, digest: "sha384:" + createHash("sha384").update(proposed.bytes).digest("hex"), bytes: String(proposed.bytes.length) } : values;
      const envelope = {
        project_id: projectId, model_id: model, branch: "main", script, values: details,
        base_revision: revision, label: "Upload shared PDF", steps: 1,
        changes: { creates: 1, edits: 0, deletes: 0 }, approval: "ask_every_time",
      };
      // A complete preview survives a transport reconnect under the same grant.
      // Keep the originating run in the receipt. Only the host supplies it.
      const row = proposed ? undefined : previews.get(token);
      if (apply && (!row || row.user !== user || row.grantId !== grantId || row.expires <= Date.now())) return refuse(stale);
      const hash = "sha256:" + createHash("sha256").update(canonicalJson({ user, grantId, runId: row?.runId ?? runId, envelope })).digest("hex");
      const expected = { ...envelope, output_hash: hash };
      const summary = "Add PDF to shared model files: " + details.name;
      const reasons = ["Everyone with model access can read this file on all branches.", details.bytes + " bytes. " + details.digest];
      if (proposed) {
        const rows = [...previews.values()];
        if (previews.size >= 16 || rows.filter(p => p.user === user).length >= 3 ||
            rows.reduce((n, p) => n + p.bytes.length, proposed.bytes.length) > 2 * pdfLimit)
          return refuse("Finish an upload or wait for a preview to expire.");
        const timer = setTimeout(() => previews.delete(token), lifetime).unref();
        previews.set(token, { user, runId, grantId, bytes: proposed.bytes, expires: Date.now() + lifetime, hash, timer });
        return reply({ status: "preview", summary, reasons, nothing_changed: true, apply_with: { tool: "bim_apply_output", args: expected } });
      }
      if (!details.name || !row || row.hash !== hash || canonicalJson(args) !== canonicalJson(expected)) return refuse(stale);
      // Reconnected clients can submit the same preview while the first prompt is open.
      if (row.reviewing) return refuse("This PDF preview is already awaiting approval. Wait for that request to finish and check Files.");
      const allowed = async () => await ctx.access(model) === access && await ctx.revision(model) === revision && await ctx.access(model) === access;
      row.reviewing = true;
      try {
        const decision = await ctx.approvals.decide(extra, {
          tool, projectId, modelId: model, summary, reasons, tier: "ask_every_time", previewBinding: hash,
          outputEvidence: { baseRevision: revision, previewHash: hash, outputHash: hash },
        }, approvalIoFromRequest(extra));
        if (!decision.approved) {
          if (decision.declined && previews.delete(token)) clearTimeout(row.timer);
          return refuse(decision.message);
        }
        if (!await allowed() || row.expires <= Date.now() || !previews.delete(token)) return refuse(stale);
      } finally {
        // An interruption or an unanswered prompt leaves the same preview available for retry.
        row.reviewing = false;
      }
      clearTimeout(row.timer);
      if (!host.allow(user)) return refuse("Wait a minute before uploading more files.");
      const unconfirmed = () => reply({ status: "not_saved_yet", message: "Could not confirm the upload. Check Files before retrying." }, true);
      try {
        const saved = await host.save(user, model, details.name, row.bytes, allowed);
        if (saved === "full") return refuse("There is not enough upload space for this PDF.");
        if (!saved || await ctx.access(model) !== access) return unconfirmed();
        return reply({ status: "saved", assetRef: saved.id, digest: details.digest, name: details.name,
          message: "The PDF is shared. Attach page evidence to elements in your branch in a separate script." });
      } catch { return unconfirmed(); }
    }
    return (tool: string, args: unknown, extra: unknown) => {
      if (tool === "bim_script_reference") {
        const query = z.object({ topic: z.string().optional(), search: z.string().optional() }).strict().safeParse(args);
        if (query.success && /^(?:host\.)?(?:pdf[- ]upload|upload (?:a )?pdf|upload cutsheet)$/i.test(query.data.topic ?? query.data.search ?? "")) return reply(help);
      }
      if (["bim_check_output", "bim_run_script", "bim_apply_output"].includes(tool) && key.safeParse(args).data?.script.key === script.key)
        return run(tool, args, extra);
      return undefined;
    };
  };
}
