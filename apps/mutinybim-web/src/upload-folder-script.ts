// SPDX-License-Identifier: Apache-2.0
/** Shared Files live on the web host, outside branch edits, the script sandbox and model undo. */
import { z } from "zod";
import { canonicalJson } from "@permitzip/bim-kernel";
import { approvalIoFromRequest, type ApprovalGate } from "@permitzip/bim-mcp";
import type { ModelAccess } from "./db";
import type { modelAccessPreviews } from "./model-access-script";
import { canReadUpload, folderChange, type FolderChange, type UploadFolder } from "./upload-folders";
import type { Upload, WebUploads } from "./uploads";

export interface UploadFolderHost {
  uploads: Pick<WebUploads, "list" | "find" | "folders">;
  allow(user: string): boolean;
}
interface Session {
  projectId: string;
  user: string;
  grantId: string;
  approvals: ApprovalGate;
  previews: ReturnType<typeof modelAccessPreviews>;
  access(model: string): Promise<ModelAccess | null>;
  revision(model: string): Promise<number | undefined>;
}

export const uploadFolderHelp = 'To list or organize uploaded files and folders use bim_script_reference({topic:"upload-folders"}).';
const script = { key: "host.upload-folders", version: "1" };
const target = { model_id: "<native web model id>", branch: "main", script };
const help = {
  script,
  check: { tool: "bim_check_output", args: target },
  list: { tool: "bim_run_script", args: target },
  preview: { tool: "bim_run_script", args: { ...target, values: { action: "create", name: "Drawings", audience: "all", parentId: "root" } } },
  values: [
    { action: "list", folderId: "root", page: 0 },
    { action: "rename", id: "<folder id>", expectedName: "Drawings", name: "Plans" },
    { action: "move", id: "<folder id>", expectedParentId: "root", parentId: "<destination id>" },
    { action: "file", id: "<file id>", expectedParentId: "<current folder id>", parentId: "root" },
    { action: "remove", id: "<empty folder id>", expectedName: "Plans" },
  ],
  instructions: [
    "List on Main. Omit folderId for all visible folders and uploaded files, or pass a folder id for its direct contents. Use root for unfiled items and null parent IDs. Follow nextPage with the same filter.",
    "Editors can change one item per preview. Use the listed name or parent as the expected value. Audience is all or editors and must match the destination folder. Moves preserve access. Only empty folders can be removed.",
    "These changes affect every branch. Show the preview and send apply_with.args unchanged to bim_apply_output for human approval each time. List again to verify.",
  ].join(" "),
};
const reserved = z.object({ script: z.object({ key: z.literal(script.key) }) });
const request = z.strictObject({
  project_id: z.string().optional(), model_id: z.string().regex(/^[a-z0-9-]+$/), branch: z.literal("main"),
  script: z.strictObject({ key: z.literal(script.key), version: z.literal(script.version) }),
  values: z.record(z.string(), z.union([z.string().max(400), z.number()])).optional(),
});
const list = z.strictObject({
  action: z.literal("list").optional(),
  folderId: z.union([z.uuid(), z.literal("root")]).optional(),
  page: z.int().min(0).max(1_000_000).default(0),
});
const reply = (body: object, isError = false) => ({ isError, content: [{ type: "text", text: JSON.stringify(body) }] });
const refuse = (message: string) => reply({ status: "refused", message, nothing_changed: true }, true);
const stale = "The preview expired or the item, access or destination changed. List and preview again.";
const unavailable = "Open Main on a native model with shared file folders enabled.";
const unconfirmed = () => reply({ status: "not_saved_yet", message: "Could not confirm the change. Check Files before retrying." }, true);
const fileInfo = (file: Upload) => ({
  id: file.id, name: file.name, parentId: file.folder_id ?? null, audience: file.audience,
  category: file.category, sizeBytes: file.size_bytes,
});

export function uploadFolderScript(host: UploadFolderHost, ctx: Session) {
  const { user, grantId, projectId, previews } = ctx;
  const { uploads } = host;
  const folders = uploads.folders;
  if (!folders) return;

  async function visible(model: string, access: ModelAccess) {
    const rows = await folders?.list(model, access);
    return rows?.filter(f => canReadUpload(f.audience, access)).map(({ id, name, parentId, audience }) => ({ id, name, parentId, audience }));
  }

  /** Read the item and its destination again after approval. The storage mutation still compares the supplied prior value atomically. */
  async function inspect(model: string, access: ModelAccess, change: FolderChange, rows: UploadFolder[]) {
    const byId = new Map(rows.map(row => [row.id, row]));
    const dest = "parentId" in change && change.parentId ? byId.get(change.parentId) : null;
    if (dest === undefined) return;
    let source: UploadFolder | undefined;
    if (change.action === "file") {
      const file = await uploads.find(model, change.id, access);
      if (!file?.committed || file.model_id !== model || file.id !== change.id) return;
      source = fileInfo(file);
    } else if (change.action !== "create") {
      source = byId.get(change.id);
      if (!source) return;
      if ("expectedName" in change && change.expectedName !== source.name) return;
      if (change.action === "rename" && change.name === source.name) return;
      if (change.action === "remove" && (rows.some(f => f.parentId === change.id) || (await uploads.list(model, access, 0, change.id)).length)) return;
      if (change.action === "move") {
        const seen = new Set([change.id]);
        for (let node = dest; node; node = node.parentId ? byId.get(node.parentId) ?? null : null) {
          if (seen.has(node.id)) return;
          seen.add(node.id);
        }
      }
    }
    if ("expectedParentId" in change && (source?.parentId !== change.expectedParentId || change.parentId === change.expectedParentId)) return;
    const audience = change.action === "create" ? change.audience : source?.audience;
    if (!audience || (dest && dest.audience !== audience)) return;
    const revision = await ctx.revision(model);
    if (revision === undefined || await ctx.access(model) !== access) return;
    const previous = source?.parentId ? byId.get(source.parentId) : null;
    if (previous === undefined) return;
    const where = (folder: UploadFolder | null) => folder ? JSON.stringify(folder.name) + " (" + folder.id + ")" : "the top level";
    const item = JSON.stringify(source?.name);
    const summary = change.action === "create" ? "Create folder " + JSON.stringify(change.name) + " in " + where(dest)
      : change.action === "rename" ? "Rename folder " + item + " to " + JSON.stringify(change.name)
      : change.action === "remove" ? "Remove empty folder " + item
      : "Move " + (change.action === "file" ? "file " : "folder ") + item + " to " + where(dest);
    const reasons = [
      ...(source ? ["Current location is " + where(previous) + ". Item ID " + source.id + "."] : []),
      (audience === "all" ? "Everyone with model access" : "Only the owner and editors") + " can see this item across all branches.",
    ];
    return { summary, reasons, revision, snapshot: canonicalJson({ revision, access, source: source ?? null, previous, dest }) };
  }

  async function handle(tool: string, args: unknown, extra: unknown) {
    const apply = tool === "bim_apply_output";
    const parsed = (apply ? request.strip() : request).safeParse(args);
    if (!parsed.success || (parsed.data.project_id !== undefined && !["local", projectId].includes(parsed.data.project_id))) return refuse(unavailable);
    const { model_id: model, values = {} } = parsed.data;
    const hash = z.object({ output_hash: z.string() }).safeParse(args).data?.output_hash ?? "";
    const kept = apply ? previews.take(hash, user, grantId, args) : undefined;
    if (apply && !kept) return refuse(stale);
    let writing = false;
    try {
      const access = await ctx.access(model);
      if (!access || !folders) return refuse(unavailable);
      const rows = await visible(model, access);
      if (!rows || await ctx.access(model) !== access) return refuse(unavailable);
      if (tool === "bim_check_output") return reply({ ok: true, findings: [], ...help });
      const listing = list.safeParse(values);
      if (!apply && listing.success) {
        const { folderId, page } = listing.data;
        const parent = folderId === "root" ? null : folderId;
        if (parent && !rows.some(row => row.id === parent)) return refuse("List the visible folders and choose a folder ID.");
        const batch = await uploads.list(model, access, page, parent);
        if (await ctx.access(model) !== access) return refuse(unavailable);
        const files = batch.slice(0, 100).filter(f => f.committed && f.model_id === model && canReadUpload(f.audience, access) &&
          (parent === undefined || (f.folder_id ?? null) === parent)).map(fileInfo);
        const matches = parent === undefined ? rows : rows.filter(f => f.parentId === parent);
        const end = (page + 1) * 100;
        return reply({ canEdit: access !== "view", folders: matches.slice(page * 100, end), files, page,
          nextPage: matches.length > end || batch.length > 100 ? page + 1 : null, nothing_changed: true });
      }
      if (access === "view") return refuse("Editing shared Files requires edit access.");
      const input = folderChange.safeParse({ ...values,
        ...(values.parentId === "root" ? { parentId: null } : {}),
        ...(values.expectedParentId === "root" ? { expectedParentId: null } : {}),
      });
      if (!input.success) return refuse("Check the action and expected values. " + uploadFolderHelp);
      const change = input.data;
      const info = await inspect(model, access, change, rows);
      if (!info || (kept && (kept.expires <= Date.now() || info.snapshot !== kept.snapshot))) {
        if (kept) previews.discard(hash);
        return refuse("Check the current item, destination audience and that a folder to remove is empty. " + stale);
      }
      const { summary, reasons, revision } = info;
      if (!kept) {
        const creates = Number(change.action === "create"), deletes = Number(change.action === "remove");
        const key = canonicalJson([script.key, model, change.action === "create" ? [change.parentId, change.name] : change.id]);
        const expected = previews.keep(user, grantId, key, {
          project_id: projectId, model_id: model, branch: "main", script, values, base_revision: revision,
          label: "Organize shared Files", steps: 1, changes: { creates, edits: 1 - creates - deletes, deletes }, approval: "ask_every_time",
        }, info.snapshot);
        if (!expected) return refuse("Too many previews. Finish an open request and try again.");
        return reply({ status: "preview", summary, reasons, nothing_changed: true, apply_with: { tool: "bim_apply_output", args: expected } });
      }
      const decision = await ctx.approvals.decide(extra, {
        tool, projectId, modelId: model, summary, reasons, tier: "ask_every_time", previewBinding: hash,
        outputEvidence: { baseRevision: revision, previewHash: hash, outputHash: hash },
      }, approvalIoFromRequest(extra));
      if (!decision.approved) {
        if (decision.declined || decision.outdated || decision.reviewFeedback) previews.discard(hash);
        return refuse(decision.message);
      }
      previews.discard(hash);
      if (decision.by !== "person" || await ctx.access(model) !== access) return refuse(stale);
      const latest = await visible(model, access);
      if (!latest || (await inspect(model, access, change, latest))?.snapshot !== kept.snapshot || kept.expires <= Date.now()) return refuse(stale);
      if (!host.allow(user)) return refuse("Wait a minute before changing more files.");
      writing = true;
      const saved = await folders.change(user, model, change);
      if (!saved) return refuse("The change was refused. Check folder names, access and contents before retrying.");
      if (await ctx.access(model) !== access) return unconfirmed();
      return reply({ status: "saved", action: change.action, id: saved.id });
    } catch {
      if (kept) previews.discard(hash);
      return writing ? unconfirmed() : refuse("Could not check shared Files. List and preview again.");
    } finally {
      if (kept) {
        if (writing) previews.retire(kept.target);
        kept.reviewing = false;
      }
    }
  }
  return (tool: string, args: unknown, extra: unknown) => {
    if (tool === "bim_script_reference") {
      const query = z.strictObject({ topic: z.string().optional(), search: z.string().optional() }).safeParse(args);
      if (query.success && /^(?:host\.)?(?:(?:upload|file|document)[- ]folders?|(?:list|organize|move|rename|create|remove)(?: a| an| empty| uploaded| model| upload)? (?:folders?|files?|documents?)(?: (?:to|into) (?:a )?folder)?|folders?)$/i.test(
        query.data.topic ?? query.data.search ?? "",
      )) return reply(help);
    }
    if (["bim_check_output", "bim_run_script", "bim_apply_output"].includes(tool) && reserved.safeParse(args).success) return handle(tool, args, extra);
    return undefined;
  };
}
