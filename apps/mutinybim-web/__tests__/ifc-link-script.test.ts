/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import type { UserRow } from "../src/db";
import type { IfcChangeOutcome } from "../src/ifc-references";
import { ifcLinks, type IfcLinkHost } from "../src/ifc-link-script";
import type { Upload } from "../src/uploads";

const person: UserRow = {
  id: "u-owner",
  email: "owner@example.com",
  email_confirmed_at: null,
  display_name: "Owner",
  password_hash: null,
  created_at: "2026-01-01T00:00:00.000Z",
  color_scheme: "system",
};

const script = { key: "host.ifc-link", version: "1" };
const model = "m-native";
const target = { model_id: model, branch: "main", script };

function parse(reply: { isError: boolean; content: [{ type: "text"; text: string }] } | undefined) {
  if (!reply) throw new Error("Expected a built-in script reply");
  return { isError: reply.isError, body: JSON.parse(reply.content[0].text) as Record<string, unknown> };
}

function makeHarness(options?: {
  files?: readonly Upload[];
  references?: readonly (IfcReference & { referenceRevision: number })[];
  conversionStatus?: (m: string) => { readonly busy: boolean; readonly fileId: string | null };
  changeOutcome?: IfcLinkHost["references"]["changeOutcome"];
  allow?: (user: string) => boolean;
  answerMs?: number;
  onSettled?: (extra: unknown, result: unknown) => Promise<void>;
}) {
  const refs: (IfcReference & { referenceRevision: number })[] = [...(options?.references ?? [])];
  const files: Upload[] = [...(options?.files ?? [])];
  const calls: unknown[] = [];
  const defaultChange: IfcLinkHost["references"]["changeOutcome"] = async (m, _u, name, body, allowed) => {
    calls.push({ m, body });
    if (!await allowed()) return { ok: false, reason: "denied" };
    const input = body as { fileId: string; label: string; discipline?: string; disciplines?: string[] };
    const item = files.find((f) => f.model_id === m && f.id === input.fileId);
    if (!item) return { ok: false, reason: "invalid" };
    const referenceId = randomUUID();
    const versionId = randomUUID();
    refs.push({
      id: referenceId,
      label: input.label,
      currentVersionId: versionId,
      disciplines: input.disciplines ?? [input.discipline ?? "architecture"],
      contributor: null,
      adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 },
      adjustedAt: null,
      referenceRevision: 1,
      versions: [{
        id: versionId,
        fileId: item.id,
        number: 1,
        bytes: item.size_bytes,
        fragBytes: 128,
        originalFileName: item.name,
        createdAt: "2026-01-01T00:00:00.000Z",
        suppliedBy: { name, organization: null },
      }],
    });
    return { ok: true, referenceId, versionId };
  };

  const host: IfcLinkHost = {
    allow: options?.allow ?? (() => true),
    uploads: {
      async list(m, access, page = 0) {
        const matching = files.filter((f) => f.model_id === m && f.committed && (access !== "view" || f.audience === "all"));
        return matching.slice(page * 100, page * 100 + 101);
      },
      async find(m, id, access) {
        return files.find((f) => f.model_id === m && f.id === id && f.committed && (access !== "view" || f.audience === "all")) ?? null;
      },
    },
    references: {
      async panel(_m, canEdit) {
        return {
          canEdit,
          revitModel: null,
          autodeskExport: null,
          docsImports: [],
          references: refs.map((r) => ({
            ...r,
            discipline: r.disciplines[0] ?? "architecture",
            source: "ifc_upload" as const,
            isProjectModel: false,
            docsItem: null,
            versions: r.versions.map((v) => ({
              ...v,
              status: "ready" as const,
              source: "ifc_upload" as const,
              error: null,
              placementBasis: "file_origin" as const,
              reviewState: "accepted" as const,
              alignment: "automatic" as const,
              alignmentNote: null,
              alignmentRemedy: null,
              readyAt: v.createdAt,
            })),
          })),
        };
      },
      conversionStatus: options?.conversionStatus ?? (() => ({ busy: false, fileId: null })),
      changeOutcome: options?.changeOutcome ?? defaultChange,
    },
  };

  const factory = ifcLinks(host, {
    ...(options?.answerMs !== undefined ? { answerMs: options.answerMs } : {}),
    ...(options?.onSettled ? { onSettled: options.onSettled } : {}),
  });
  return { factory, refs, files, calls };
}

test("discovers host.ifc-link via bim_script_reference, lists only model IFCs, and respects viewer/busy boundaries", async () => {
  const unlinkedId = randomUUID();
  const linkedId = randomUUID();
  const pdfId = randomUUID();
  const otherModelIfcId = randomUUID();
  const existingRefId = randomUUID();
  const existingVerId = randomUUID();
  let busyMode: "idle" | "this" | "other" = "idle";

  const { factory } = makeHarness({
    files: [
      { id: unlinkedId, model_id: model, name: "Arch.ifc", size_bytes: 4096, category: "ifc", audience: "all", storage_backend_id: "managed-v1", committed: true },
      { id: linkedId, model_id: model, name: "Struct.ifc", size_bytes: 8192, category: "ifc", audience: "all", storage_backend_id: "managed-v1", committed: true },
      { id: pdfId, model_id: model, name: "A101.pdf", size_bytes: 2048, category: "drawing", audience: "all", storage_backend_id: "managed-v1", committed: true },
      { id: otherModelIfcId, model_id: "m-other", name: "Secret.ifc", size_bytes: 1024, category: "ifc", audience: "all", storage_backend_id: "managed-v1", committed: true },
    ],
    references: [{
      id: existingRefId,
      label: "Structure",
      currentVersionId: existingVerId,
      disciplines: ["structure"],
      contributor: null,
      adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 },
      adjustedAt: null,
      referenceRevision: 2,
      versions: [{
        id: existingVerId,
        fileId: linkedId,
        number: 1,
        bytes: 8192,
        fragBytes: 512,
        originalFileName: "Struct.ifc",
        createdAt: "2026-01-01T00:00:00.000Z",
        suppliedBy: { name: "Owner", organization: null },
      }],
    }],
    conversionStatus(m) {
      if (busyMode === "this" && m === model) return { busy: true, fileId: unlinkedId };
      if (busyMode === "other") return { busy: true, fileId: null };
      return { busy: false, fileId: null };
    },
  });

  const open = (role: "owner" | "view" | null) => factory({
    projectId: "local",
    person,
    grantId: "g-1",
    runId: "r-1",
    approvals: { mode: "elicitation", async decide() { return { approved: true, by: "person" }; } },
    access: async (m) => (m === model ? role : null),
    revision: async () => 5,
  });

  const owner = open("owner");
  for (const args of [
    { topic: "ifc-link" },
    { topic: "host.ifc-link" },
    { search: "ifc-link" },
    { search: "link ifc" },
    { search: "link an ifc file from files" },
  ]) {
    const res = parse(await owner("bim_script_reference", args, {}));
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ script, example: expect.stringContaining("host.ifc-link") });
  }
  expect(owner("bim_script_reference", { search: "which PDF pages are linked" }, {})).toBeUndefined();
  expect(parse(await owner("bim_check_output", target, {})).body).toMatchObject({ ok: true, script });

  // Owner list shows only this model's IFC files and marks linked vs unlinked.
  const listed = parse(await owner("bim_run_script", target, {}));
  expect(listed.isError).toBe(false);
  expect(listed.body).toMatchObject({
    canEdit: true,
    conversionBusy: false,
    convertingFileId: null,
    more: false,
    files: [
      { fileId: unlinkedId, name: "Arch.ifc", sizeBytes: 4096, linkable: true, linked: false, linkedReferences: [], converting: false },
      {
        fileId: linkedId,
        name: "Struct.ifc",
        sizeBytes: 8192,
        linkable: true,
        linked: true,
        linkedReferences: [{ referenceId: existingRefId, label: "Structure", disciplines: ["structure"], current: true }],
        converting: false,
      },
    ],
  });

  // Viewer can list, cannot preview or apply.
  const viewer = open("view");
  const viewerList = parse(await viewer("bim_run_script", target, {}));
  expect(viewerList.isError).toBe(false);
  expect(viewerList.body).toMatchObject({ canEdit: false });
  expect(parse(await viewer("bim_run_script", { ...target, values: { fileId: unlinkedId } }, {})).body).toMatchObject({
    status: "refused",
    nothing_changed: true,
  });

  // Unauthorized actor refused even for list.
  const stranger = open(null);
  expect(parse(await stranger("bim_run_script", target, {})).body).toMatchObject({ status: "refused", nothing_changed: true });

  // Busy on another model reports conversionBusy without leaking another model's fileId.
  busyMode = "other";
  expect(parse(await owner("bim_run_script", target, {})).body).toMatchObject({
    conversionBusy: true,
    convertingFileId: null,
  });

  // Busy on this model flags converting on that exact file.
  busyMode = "this";
  expect(parse(await owner("bim_run_script", target, {})).body).toMatchObject({
    conversionBusy: true,
    convertingFileId: unlinkedId,
    files: expect.arrayContaining([expect.objectContaining({ fileId: unlinkedId, converting: true })]),
  });
});

test("validates preview inputs, prevents duplicates/tampering, and distinguishes busy/converting/failed outcomes", async () => {
  const ifcId = randomUUID();
  const hugeId = randomUUID();
  const pdfId = randomUUID();
  const otherModelId = randomUUID();
  let nextOutcome: IfcChangeOutcome | null = null;
  let busyState: { readonly busy: boolean; readonly fileId: string | null } = { busy: false, fileId: null };
  let approved = true;
  const decideCalls: string[] = [];

  const { factory, calls } = makeHarness({
    files: [
      { id: ifcId, model_id: model, name: "Tower.ifc", size_bytes: 2048, category: "ifc", audience: "all", storage_backend_id: "managed-v1", committed: true },
      { id: hugeId, model_id: model, name: "Huge.ifc", size_bytes: 150 * 1024 ** 2 + 1, category: "ifc", audience: "all", storage_backend_id: "managed-v1", committed: true },
      { id: pdfId, model_id: model, name: "Plan.pdf", size_bytes: 1024, category: "drawing", audience: "all", storage_backend_id: "managed-v1", committed: true },
      { id: otherModelId, model_id: "m-other", name: "Other.ifc", size_bytes: 1024, category: "ifc", audience: "all", storage_backend_id: "managed-v1", committed: true },
    ],
    conversionStatus: () => busyState,
    async changeOutcome(_m, _u, _name, body, allowed) {
      calls.push(body);
      if (nextOutcome) {
        const out = nextOutcome;
        nextOutcome = null;
        return out;
      }
      if (!await allowed()) return { ok: false, reason: "denied" };
      return { ok: true, referenceId: randomUUID(), versionId: randomUUID() };
    },
  });

  const handler = factory({
    projectId: "local",
    person,
    grantId: "g-1",
    runId: "r-1",
    approvals: {
      mode: "elicitation",
      async decide(_extra, req) {
        decideCalls.push(req.summary);
        return approved ? { approved: true, by: "person" } : { approved: false, declined: true, message: "Declined by owner." };
      },
    },
    access: async (m) => (m === model ? "owner" : null),
    revision: async () => 3,
  });

  // Invalid inputs are refused without mutating.
  for (const bad of [
    { ...target, branch: "feature", values: { fileId: ifcId } },
    { ...target, values: { fileId: randomUUID() } },
    { ...target, values: { fileId: otherModelId } },
    { ...target, values: { fileId: pdfId } },
    { ...target, values: { fileId: hugeId } },
    { ...target, values: { fileId: ifcId, referenceId: randomUUID() } },
    { ...target, values: { fileId: ifcId, discipline: "mep", disciplines: ["architecture"] } },
  ]) {
    const res = parse(await handler("bim_run_script", bad, {}));
    expect(res.isError).toBe(true);
    expect(res.body).toMatchObject({ status: "refused", nothing_changed: true });
  }
  expect(calls).toHaveLength(0);

  // Preview defaults label to file name and discipline to architecture, creating nothing.
  const preview = parse(await handler("bim_run_script", { ...target, values: { fileId: ifcId } }, {}));
  expect(preview.isError).toBe(false);
  expect(preview.body).toMatchObject({
    status: "preview",
    nothing_changed: true,
    file: { fileId: ifcId, name: "Tower.ifc", sizeBytes: 2048 },
    link: { label: "Tower.ifc", discipline: "architecture", disciplines: ["architecture"] },
  });
  expect(calls).toHaveLength(0);

  const applyArgs = (preview.body.apply_with as { args: Record<string, unknown> }).args;

  // Tampered arguments refused before approval prompt.
  const tampered = parse(await handler("bim_apply_output", { ...applyArgs, values: { fileId: ifcId, label: "Other", discipline: "architecture" } }, {}));
  expect(tampered.body).toMatchObject({ status: "refused", nothing_changed: true });
  expect(decideCalls).toHaveLength(0);

  // Another file converting refuses cleanly before prompting.
  busyState = { busy: true, fileId: null };
  const busyRes = parse(await handler("bim_apply_output", applyArgs, {}));
  expect(busyRes.body).toMatchObject({ status: "refused", code: "conversion_busy", nothing_changed: true });
  expect(decideCalls).toHaveLength(0);
  busyState = { busy: false, fileId: null };

  // Human decline refuses cleanly with zero conversion.
  approved = false;
  const declined = parse(await handler("bim_apply_output", applyArgs, {}));
  expect(declined.body).toMatchObject({ status: "refused", nothing_changed: true, message: "Declined by owner." });
  expect(decideCalls).toHaveLength(1);
  expect(calls).toHaveLength(0);
  approved = true;

  // Conversion failure gives clear refusal code and message.
  nextOutcome = { ok: false, reason: "convert" };
  const failed = parse(await handler("bim_apply_output", applyArgs, {}));
  expect(failed.isError).toBe(true);
  expect(failed.body).toMatchObject({
    status: "refused",
    code: "conversion_failed",
    nothing_changed: true,
    message: expect.stringContaining("couldn't be converted"),
  });

  // Race where converter became busy between approval and convert gives conversion_busy.
  nextOutcome = { ok: false, reason: "busy" };
  const racedBusy = parse(await handler("bim_apply_output", applyArgs, {}));
  expect(racedBusy.body).toMatchObject({ status: "refused", code: "conversion_busy", nothing_changed: true });

  // Race where same file is already converting gives still_converting.
  nextOutcome = { ok: false, reason: "converting" };
  const racedSame = parse(await handler("bim_apply_output", applyArgs, {}));
  expect(racedSame.body).toMatchObject({ status: "refused", code: "still_converting", nothing_changed: true });
});

test("long conversions answer pending, allow same-grant polling, settle on completion, and block other grants", async () => {
  const ifcId = randomUUID();
  const referenceId = randomUUID();
  const versionId = randomUUID();
  let finishConversion!: (outcome: IfcChangeOutcome) => void;
  let conversionCalls = 0;
  let approvalsCount = 0;
  const settled: unknown[] = [];

  const { factory, refs } = makeHarness({
    files: [
      { id: ifcId, model_id: model, name: "Campus.ifc", size_bytes: 50_000, category: "ifc", audience: "all", storage_backend_id: "managed-v1", committed: true },
    ],
    answerMs: 25,
    onSettled: async (_extra, result) => { settled.push(result); },
    changeOutcome: async () => {
      conversionCalls++;
      return new Promise<IfcChangeOutcome>((resolve) => {
        finishConversion = resolve;
      });
    },
  });

  const makeClient = (grantId: string, runId: string, who = person) => factory({
    projectId: "local",
    person: who,
    grantId,
    runId,
    approvals: {
      mode: "elicitation",
      async decide() {
        approvalsCount++;
        return { approved: true, by: "person" };
      },
    },
    access: async (m) => (m === model ? "owner" : null),
    revision: async () => 9,
  });

  const client1 = makeClient("grant-A", "run-1");
  const preview = parse(await client1("bim_run_script", { ...target, values: { fileId: ifcId, label: "Campus Arch", discipline: "architecture" } }, {}));
  const applyArgs = (preview.body.apply_with as { args: Record<string, unknown> }).args;

  // Initial apply exceeds answerMs and returns pending ("still converting").
  const first = parse(await client1("bim_apply_output", applyArgs, { token: "orig" }));
  expect(first.isError).toBe(false);
  expect(first.body).toMatchObject({ status: "pending", waiting_for: "converting", fileId: ifcId, label: "Campus Arch" });
  expect(approvalsCount).toBe(1);
  expect(conversionCalls).toBe(1);

  // Another grant cannot hijack or read the pending conversion.
  const otherGrant = makeClient("grant-B", "run-2");
  expect(parse(await otherGrant("bim_apply_output", applyArgs, {})).body).toMatchObject({ status: "refused", nothing_changed: true });

  // Reconnected transport under the same grant polls while still converting without re-prompting.
  const resumed = makeClient("grant-A", "run-2");
  const stillPending = parse(await resumed("bim_apply_output", applyArgs, {}));
  expect(stillPending.body).toMatchObject({ status: "pending", waiting_for: "converting", fileId: ifcId });
  expect(approvalsCount).toBe(1);
  expect(conversionCalls).toBe(1);

  // Complete conversion: panel now has the reference, settle callback fires, poll returns saved.
  refs.push({
    id: referenceId,
    label: "Campus Arch",
    currentVersionId: versionId,
    disciplines: ["architecture"],
    contributor: null,
    adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 },
    adjustedAt: null,
    referenceRevision: 1,
    versions: [{
      id: versionId,
      fileId: ifcId,
      number: 1,
      bytes: 50_000,
      fragBytes: 1024,
      originalFileName: "Campus.ifc",
      createdAt: "2026-01-01T00:00:00.000Z",
      suppliedBy: { name: "Owner", organization: null },
    }],
  });
  finishConversion({ ok: true, referenceId, versionId });
  await new Promise((r) => setTimeout(r, 15));
  expect(settled).toHaveLength(1);

  const completed = parse(await resumed("bim_apply_output", applyArgs, {}));
  expect(completed.isError).toBe(false);
  expect(completed.body).toMatchObject({
    status: "saved",
    referenceId,
    versionId,
    fileId: ifcId,
    label: "Campus Arch",
    discipline: "architecture",
  });

  // Replaying again after delivery refuses because the file is already linked.
  const duplicate = parse(await resumed("bim_apply_output", applyArgs, {}));
  expect(duplicate.isError).toBe(true);
  expect(duplicate.body).toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringContaining(referenceId) });
  expect(conversionCalls).toBe(1);
});

test("editors-only IFC files stay hidden from viewers and require confirmSharedModel to link", async () => {
  const secretId = randomUUID();
  const { factory, calls } = makeHarness({
    files: [
      { id: secretId, model_id: model, name: "EditorsOnly.ifc", size_bytes: 1024, category: "ifc", audience: "editors", storage_backend_id: "managed-v1", committed: true },
    ],
  });
  const open = (role: "owner" | "view") => factory({
    projectId: "local",
    person,
    grantId: "g-aud",
    runId: "r-aud",
    approvals: { mode: "elicitation", async decide() { return { approved: true, by: "person" }; } },
    access: async (m) => (m === model ? role : null),
    revision: async () => 2,
  });

  const viewer = open("view");
  const viewerList = parse(await viewer("bim_run_script", target, {}));
  expect(viewerList.body).toMatchObject({ files: [] });

  const owner = open("owner");
  const ownerList = parse(await owner("bim_run_script", target, {}));
  expect(ownerList.body).toMatchObject({ files: [expect.objectContaining({ fileId: secretId, audience: "editors" })] });

  // Preview without confirmSharedModel is refused.
  const refused = parse(await owner("bim_run_script", { ...target, values: { fileId: secretId } }, {}));
  expect(refused.isError).toBe(true);
  expect(refused.body).toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringContaining("confirmSharedModel") });
  expect(calls).toHaveLength(0);

  // Preview and apply with confirmSharedModel: true succeeds and forwards confirmSharedModel to the shared service.
  const preview = parse(await owner("bim_run_script", { ...target, values: { fileId: secretId, confirmSharedModel: true } }, {}));
  expect(preview.isError).toBe(false);
  expect(preview.body).toMatchObject({ status: "preview", reasons: expect.arrayContaining([expect.stringContaining("editors-only")]) });
  const saved = parse(await owner("bim_apply_output", (preview.body.apply_with as { args: Record<string, unknown> }).args, {}));
  expect(saved.isError).toBe(false);
  expect(saved.body).toMatchObject({ status: "saved", fileId: secretId });
  expect(calls[0]).toMatchObject({ body: { action: "link", fileId: secretId, confirmSharedModel: true } });
});
