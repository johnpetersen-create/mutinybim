// SPDX-License-Identifier: Apache-2.0
/** A built-in script for linking IFC files already in Web's model Files. The sandbox never gets storage access. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@permitzip/bim-kernel";
import { APPLY_ANSWER_MS, approvalIoFromRequest, type ApprovalGate } from "@permitzip/bim-mcp";
import { ifcLink } from "@permitzip/bim-script/model-files";
import type { ModelAccess, UserRow } from "./db";
import type { ifcReferences } from "./ifc-references";
import type { Upload, WebUploads } from "./uploads";

export interface IfcLinkHost {
  references: Pick<ReturnType<typeof ifcReferences>, "panel" | "changeOutcome" | "conversionStatus">;
  uploads: Pick<WebUploads, "list" | "find">;
  allow(user: string): boolean;
}

export interface IfcLinkOptions {
  readonly answerMs?: number;
  readonly track?: (work: Promise<unknown>) => void;
  readonly onSettled?: (extra: unknown, result: unknown) => Promise<void>;
}

interface Context {
  projectId: string;
  person: UserRow;
  grantId: string;
  runId: string;
  approvals: ApprovalGate;
  access(model: string): Promise<ModelAccess | null>;
  revision(model: string): Promise<number | undefined>;
}

type ToolReply = { isError: boolean; content: [{ type: "text"; text: string }] };

interface LinkJob {
  readonly hash: string;
  readonly userId: string;
  readonly grantId: string;
  readonly model: string;
  readonly expected: object;
  readonly fileId: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly label: string;
  readonly discipline: string;
  readonly done: Promise<ToolReply>;
  state: "converting" | "done";
  result?: ToolReply;
  answeredPending: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const IFC_MAX_BYTES = 150 * 1024 ** 2;
const MAX_LIST_PAGES = 5;
const MAX_LIST_FILES = 100;
const JOB_KEEP_MS = 15 * 60_000;
const MAX_JOBS = 64;

export const ifcLinkHelp = 'To link an IFC file already in model Files use bim_script_reference({topic:"ifc-link"}).';
const script = { key: "host.ifc-link", version: "1" };
const target = { model_id: "<native web model id>", branch: "main", script };
const help = {
  script,
  check: { tool: "bim_check_output", args: target },
  list: { tool: "bim_run_script", args: target },
  preview: {
    tool: "bim_run_script",
    args: {
      ...target,
      values: {
        fileId: "<fileId from list>",
        label: "Architecture",
        discipline: "architecture",
      },
    },
  },
  example: [
    'const target = { model_id, branch: "main", script: { key: "host.ifc-link", version: "1" } };',
    "await bim_check_output(target);",
    "const { files } = await bim_run_script(target);",
    "const chosen = files.find(f => !f.linked && f.linkable);",
    'const preview = await bim_run_script({ ...target, values: { fileId: chosen.fileId, label: chosen.name, discipline: "architecture" } });',
    "await bim_apply_output(preview.apply_with.args);",
  ].join("\n"),
  instructions:
    "List first on Main to see IFC files already on the model's Files page and which are already linked. Scripts cannot read files directly; pass only a fileId from the list, plus optional label (defaults to the file name) and discipline (defaults to architecture). Viewers can list, but linking requires edit access. Show the person the file name, size, label and discipline from the preview, then send apply_with.args unchanged to bim_apply_output for human approval every time. Linking converts the IFC for viewing (one file at a time across the server, up to 10 minutes). If bim_apply_output answers pending (still converting), retry bim_apply_output with the exact same apply_with.args or list files again to check status. If another file is converting, wait and try again; if conversion fails, check the IFC file. Adding a new version to an existing link and unlinking are not supported in this script.",
};

const linkValues = z.object({
  fileId: z.uuid(),
  label: ifcLink.shape.label.optional(),
  discipline: ifcLink.shape.discipline.optional(),
  disciplines: ifcLink.shape.disciplines,
  contributor: ifcLink.shape.contributor,
  suppliedByName: ifcLink.shape.suppliedByName,
  confirmSharedModel: ifcLink.shape.confirmSharedModel,
}).strict();

const reply = (body: object, isError = false): ToolReply => ({
  isError,
  content: [{ type: "text", text: JSON.stringify(body) }],
});
const refuse = (message: string, code?: string): ToolReply => reply({
  status: "refused",
  ...(code ? { code } : {}),
  message,
  nothing_changed: true,
}, true);
const pendingReply = (job: Pick<LinkJob, "fileId" | "name" | "sizeBytes" | "label" | "discipline">): ToolReply => reply({
  status: "pending",
  waiting_for: "converting",
  fileId: job.fileId,
  name: job.name,
  sizeBytes: job.sizeBytes,
  label: job.label,
  discipline: job.discipline,
  message: "Approved. This IFC file is still converting for viewing (conversion can take up to 10 minutes). Call bim_apply_output again with the exact same apply_with.args, or call bim_run_script to list files, to check when it finishes.",
});

const stale = "The model, file, linked models or approved arguments changed. List and preview again.";
const unavailable = "An accessible native Web model on branch main is required.";
const keyOf = z.object({ script: z.object({ key: z.string() }) });
const hashOf = z.object({ output_hash: z.string() });
const request = z.object({
  project_id: z.string().optional(),
  model_id: z.string().regex(/^[a-z0-9-]+$/),
  branch: z.literal("main"),
  script: z.object({ key: z.literal(script.key), version: z.literal(script.version) }),
  values: linkValues.optional(),
}).strict();

function raceWithTimeout(work: Promise<ToolReply>, waitMs: number): Promise<{ readonly settled: true; readonly result: ToolReply } | { readonly settled: false }> {
  return new Promise((resolve) => {
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      resolve({ settled: false });
    }, waitMs);
    timer.unref?.();
    void work.then((result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ settled: true, result });
    });
  });
}

export function ifcLinks(host: IfcLinkHost, options: IfcLinkOptions = {}) {
  const answerMs = options.answerMs ?? APPLY_ANSWER_MS;
  const jobs = new Map<string, LinkJob>();
  const reviewing = new Set<string>();

  function evictFinishedJobs(): void {
    for (const [key, job] of jobs) {
      if (jobs.size < MAX_JOBS) break;
      if (job.state === "done") {
        clearTimeout(job.timer);
        jobs.delete(key);
      }
    }
  }

  async function listIfcFiles(model: string, access: ModelAccess): Promise<{ readonly files: readonly Upload[]; readonly more: boolean }> {
    const collected: Upload[] = [];
    let more = false;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const batch = await host.uploads.list(model, access, page);
      const hasMore = batch.length > 100;
      const entries = batch.slice(0, 100);
      for (const item of entries) {
        if (item.category !== "ifc") continue;
        if (collected.length >= MAX_LIST_FILES) {
          more = true;
          break;
        }
        collected.push(item);
      }
      if (more || !hasMore) break;
      if (page === MAX_LIST_PAGES - 1) more = true;
    }
    return { files: collected, more };
  }

  return (ctx: Context) => {
    const { person, grantId, projectId } = ctx;
    const { references, uploads } = host;

    async function run(tool: string, args: unknown, extra: unknown): Promise<ToolReply> {
      const apply = tool === "bim_apply_output";
      // Apply is compared in full to the reconstructed envelope below.
      const parsed = (apply ? request.strip() : request).safeParse(args);
      if (!parsed.success || (parsed.data.project_id && !["local", projectId].includes(parsed.data.project_id))) {
        return refuse("Check Main, script version, fileId, label and discipline. " + ifcLinkHelp);
      }
      const { model_id: model, values: proposed } = parsed.data;
      const access = await ctx.access(model);
      if (!access) return refuse(unavailable);
      if (tool === "bim_check_output") return reply({ ok: true, ...help });
      const canEdit = access !== "view";
      if (apply && !proposed) return refuse("Use the exact apply_with.args from the preview.");
      if (proposed && !canEdit) return refuse("Linking an IFC file requires edit access.");

      if (!proposed) {
        const [{ files, more }, panel] = await Promise.all([listIfcFiles(model, access), references.panel(model, canEdit)]);
        if (await ctx.access(model) !== access) return refuse(unavailable);
        const conversion = references.conversionStatus(model);
        return reply({
          canEdit,
          conversionBusy: conversion.busy,
          convertingFileId: conversion.fileId,
          files: files.map((item) => {
            const linkedReferences = panel.references
              .filter((ref) => ref.versions.some((v) => v.fileId === item.id))
              .map((ref) => ({
                referenceId: ref.id,
                label: ref.label,
                disciplines: ref.disciplines,
                current: ref.versions.some((v) => v.id === ref.currentVersionId && v.fileId === item.id),
              }));
            return {
              fileId: item.id,
              name: item.name,
              sizeBytes: item.size_bytes,
              audience: item.audience,
              linkable: item.size_bytes <= IFC_MAX_BYTES,
              linked: linkedReferences.length > 0,
              linkedReferences,
              converting: conversion.fileId === item.id,
            };
          }),
          more,
          instructions: help.instructions,
        });
      }

      // Polling an in-flight or recently settled conversion under the same user & grant.
      if (apply) {
        const givenHash = hashOf.safeParse(args).data?.output_hash;
        const tracked = givenHash ? jobs.get(givenHash) : undefined;
        if (tracked && tracked.userId === person.id && tracked.grantId === grantId && tracked.model === model &&
            canonicalJson(args) === canonicalJson(tracked.expected)) {
          if (await ctx.access(model) !== access) return refuse(unavailable);
          if (tracked.state === "done" && tracked.result) {
            clearTimeout(tracked.timer);
            jobs.delete(tracked.hash);
            return tracked.result;
          }
          const polled = await raceWithTimeout(tracked.done, answerMs);
          if (await ctx.access(model) !== access) return refuse(unavailable);
          if (polled.settled) {
            clearTimeout(tracked.timer);
            jobs.delete(tracked.hash);
            return polled.result;
          }
          return pendingReply(tracked);
        }
      }

      if (proposed.disciplines && proposed.discipline && proposed.disciplines[0] !== proposed.discipline) {
        return refuse("When both discipline and disciplines are provided, discipline must match disciplines[0].");
      }

      const item = await uploads.find(model, proposed.fileId, access);
      if (await ctx.access(model) !== access) return refuse(unavailable);
      if (!item) return refuse("That file isn't in this model's Files. List IFC files first.");
      if (item.category !== "ifc") return refuse("Only IFC files from this model's Files can be linked.");
      if (item.size_bytes > IFC_MAX_BYTES) return refuse("This IFC file exceeds the 150 MiB limit for linked models.");
      if (item.audience === "editors" && proposed.confirmSharedModel !== true) {
        return refuse("This IFC file is editors-only. Linking makes its converted geometry visible to everyone with model access; set confirmSharedModel: true to preview linking it.");
      }

      const panel = await references.panel(model, true);
      if (await ctx.access(model) !== access) return refuse(unavailable);
      const existing = panel.references.find((ref) => ref.versions.some((v) => v.fileId === item.id));
      if (existing) {
        return refuse(`This IFC file is already linked to this model (reference ${existing.id}).`);
      }

      const conversion = references.conversionStatus(model);
      if (conversion.fileId === item.id) {
        return refuse("This IFC file is still converting. List files again shortly to see when it is linked.", "still_converting");
      }

      const disciplineList = proposed.disciplines ?? [proposed.discipline ?? "architecture"];
      const primaryDiscipline = disciplineList[0] ?? "architecture";
      const label = proposed.label ?? item.name;
      const normalized = {
        fileId: item.id,
        label,
        discipline: primaryDiscipline,
        ...(proposed.disciplines ? { disciplines: disciplineList } : {}),
        ...(proposed.contributor ? { contributor: proposed.contributor } : {}),
        ...(proposed.suppliedByName ? { suppliedByName: proposed.suppliedByName } : {}),
        ...(proposed.confirmSharedModel !== undefined ? { confirmSharedModel: proposed.confirmSharedModel } : {}),
      };

      const revision = await ctx.revision(model);
      if (revision === undefined || await ctx.access(model) !== access) return refuse(unavailable);
      const envelope = {
        project_id: projectId,
        model_id: model,
        branch: "main",
        script,
        values: normalized,
        base_revision: revision,
        label: "Link IFC file from model Files",
        steps: 1,
        changes: { creates: 1, edits: 0, deletes: 0 },
        approval: "ask_every_time",
      };
      const hash = "sha256:" + createHash("sha256").update(canonicalJson({
        envelope,
        file: { id: item.id, name: item.name, sizeBytes: item.size_bytes, backendId: item.storage_backend_id, audience: item.audience },
        grantId,
        userId: person.id,
      })).digest("hex");
      const expected = { ...envelope, output_hash: hash };
      const summary = `Link IFC file "${item.name}" as "${label}"`;
      const reasons = [
        `File: ${item.name} (${item.size_bytes} bytes, fileId ${item.id}).`,
        `Label: ${label}. Discipline: ${disciplineList.join(", ")}.`,
        ...(item.audience === "editors" ? ["Source file is editors-only: linking shares converted geometry with everyone who can view this model."] : []),
        "Shared across the model on Main. Linking converts the IFC file for viewing (one conversion at a time, up to 10 minutes).",
      ];

      if (!apply) {
        return reply({
          status: "preview",
          summary,
          reasons,
          file: { fileId: item.id, name: item.name, sizeBytes: item.size_bytes },
          link: {
            label,
            discipline: primaryDiscipline,
            disciplines: disciplineList,
            ...(proposed.contributor ? { contributor: proposed.contributor } : {}),
            ...(proposed.suppliedByName ? { suppliedByName: proposed.suppliedByName } : {}),
          },
          conversionBusy: conversion.busy,
          nothing_changed: true,
          apply_with: { tool: "bim_apply_output", args: expected },
        });
      }

      if (canonicalJson(args) !== canonicalJson(expected)) return refuse(stale);
      if (reviewing.has(hash)) {
        return refuse("This IFC link preview is already awaiting approval. Wait for that request to finish and check Linked models.");
      }
      if (conversion.busy) {
        return refuse("Another IFC file is currently converting. Wait for it to finish and try again.", "conversion_busy");
      }

      reviewing.add(hash);
      let decision: Awaited<ReturnType<ApprovalGate["decide"]>>;
      try {
        decision = await ctx.approvals.decide(extra, {
          tool,
          projectId,
          modelId: model,
          summary,
          reasons,
          tier: "ask_every_time",
          previewBinding: hash,
          outputEvidence: { baseRevision: revision, previewHash: hash, outputHash: hash },
        }, approvalIoFromRequest(extra));
      } finally {
        reviewing.delete(hash);
      }
      if (!decision.approved) return refuse(decision.message);

      // The native revision read can outlast a revoked grant or model share.
      // Check before reading and again before the link service may write.
      const allowed = async () =>
        await ctx.access(model) === access &&
        await ctx.revision(model) === revision &&
        await ctx.access(model) === access;
      if (!await allowed()) return refuse(stale);

      const currentItem = await uploads.find(model, item.id, access);
      if (!currentItem || currentItem.category !== "ifc" || currentItem.size_bytes !== item.size_bytes ||
          currentItem.name !== item.name || currentItem.storage_backend_id !== item.storage_backend_id ||
          currentItem.audience !== item.audience) {
        return refuse(stale);
      }
      const currentPanel = await references.panel(model, true);
      if (!await allowed()) return refuse(stale);
      const alreadyLinked = currentPanel.references.find((ref) => ref.versions.some((v) => v.fileId === item.id));
      if (alreadyLinked) {
        return refuse(`This IFC file is already linked to this model (reference ${alreadyLinked.id}).`);
      }
      const statusNow = references.conversionStatus(model);
      if (statusNow.busy) {
        if (statusNow.fileId === item.id) {
          return refuse("This IFC file is still converting. List files again shortly to see when it is linked.", "still_converting");
        }
        return refuse("Another IFC file is currently converting. Wait for it to finish and try again.", "conversion_busy");
      }
      if (!host.allow(person.id)) return refuse("Wait before changing another link.");

      const unconfirmed = (): ToolReply => reply({
        status: "not_saved_yet",
        message: "Could not confirm the linked IFC model. List files again before retrying.",
      }, true);

      const linkInput = {
        action: "link" as const,
        fileId: item.id,
        label,
        discipline: primaryDiscipline,
        ...(proposed.disciplines ? { disciplines: disciplineList } : {}),
        ...(proposed.contributor ? { contributor: proposed.contributor } : {}),
        ...(proposed.suppliedByName ? { suppliedByName: proposed.suppliedByName } : {}),
        ...(proposed.confirmSharedModel !== undefined ? { confirmSharedModel: proposed.confirmSharedModel } : {}),
      };

      let jobRef: LinkJob | undefined;
      const work: Promise<ToolReply> = (async () => {
        try {
          const outcome = await references.changeOutcome(model, person.id, person.display_name, linkInput, allowed);
          if (!outcome.ok) {
            if (outcome.reason === "converting") {
              return refuse("This IFC file is still converting. List files again shortly to see when it is linked.", "still_converting");
            }
            if (outcome.reason === "busy") {
              return refuse("Another IFC file is currently converting. Wait for it to finish and try again.", "conversion_busy");
            }
            if (outcome.reason === "convert") {
              return refuse("This IFC file couldn't be converted for viewing. Check that it is a valid IFC file and try again.", "conversion_failed");
            }
            if (outcome.reason === "denied" || outcome.reason === "stale") return refuse(stale);
            if (outcome.reason === "invalid") return refuse("This file is no longer a linkable IFC file in this model's Files.");
            if (outcome.reason === "limit") return refuse("This link already has the maximum number of versions.");
            return unconfirmed();
          }
          if (!await ctx.access(model)) return unconfirmed();
          const now = (await references.panel(model, true)).references.find((ref) => ref.id === outcome.referenceId);
          if (!now || !now.versions.some((v) => v.fileId === item.id) || !await ctx.access(model)) return unconfirmed();
          return reply({
            status: "saved",
            referenceId: outcome.referenceId,
            versionId: outcome.versionId,
            fileId: item.id,
            name: item.name,
            sizeBytes: item.size_bytes,
            label: now.label,
            discipline: now.disciplines[0] ?? primaryDiscipline,
            disciplines: now.disciplines,
            referenceRevision: now.referenceRevision,
            message: "IFC file linked. Open or reload the model to view the linked reference.",
          });
        } catch {
          return unconfirmed();
        }
      })().then(async (finalResult) => {
        if (jobRef) {
          jobRef.state = "done";
          jobRef.result = finalResult;
          if (jobRef.answeredPending) {
            jobRef.timer = setTimeout(() => { jobs.delete(hash); }, JOB_KEEP_MS);
            jobRef.timer.unref?.();
            await options.onSettled?.(extra, finalResult);
          } else {
            jobs.delete(hash);
          }
        }
        return finalResult;
      });
      options.track?.(work);

      evictFinishedJobs();
      const job: LinkJob = {
        hash,
        userId: person.id,
        grantId,
        model,
        expected,
        fileId: item.id,
        name: item.name,
        sizeBytes: item.size_bytes,
        label,
        discipline: primaryDiscipline,
        done: work,
        state: "converting",
        answeredPending: false,
      };
      jobRef = job;
      jobs.set(hash, job);

      const outcome = await raceWithTimeout(work, answerMs);
      if (outcome.settled) {
        clearTimeout(job.timer);
        jobs.delete(hash);
        return outcome.result;
      }
      job.answeredPending = true;
      return pendingReply(job);
    }

    // Only this reserved key is intercepted. All other scripts use the normal runner.
    return (tool: string, args: unknown, extra: unknown) => {
      if (tool === "bim_script_reference") {
        const lookup = z.object({ topic: z.string().optional(), search: z.string().optional() }).strict().safeParse(args);
        if (lookup.success && /^(?:host\.)?(?:ifc[- ]link|link(?: an?)? ifc(?: file)?(?: from(?: model)? files)?)$/i.test(lookup.data.topic ?? lookup.data.search ?? "")) {
          return reply(help);
        }
      }
      if (["bim_check_output", "bim_run_script", "bim_apply_output"].includes(tool) &&
          keyOf.safeParse(args).data?.script.key === script.key) {
        return run(tool, args, extra);
      }
      return undefined;
    };
  };
}
