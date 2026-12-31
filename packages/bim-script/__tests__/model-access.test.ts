/** @jest-environment node */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import example from "../examples/model-access";
import {
  kitDeclarations, kitExample, modelAccessRequestSchema, referenceTopic, resolveValues,
  runScript, searchReference, sliceModel, type ModelAccessRequest,
} from "../src";
import { typeCheck } from "./support/type-check";

const model = createDemoModel("access-demo");
const requestId = "40000000-1111-4000-8000-000000000001";
const organization = "40000000-1111-4000-8000-000000000002";
const modelId = "m-00000000000000000001";
const create = { action: "create", name: "Pavilion", requestId, start: "blank" } as const;
const share = { action: "share", organization, previous: "none", grant: "edit" } as const;
const invitationId = "40000000-1111-4000-8000-000000000004";
const invite = { action: "invite", email: "engineer@example.test", role: "view" } as const;
const cancel = { action: "cancelInvite", invitationId } as const;
const answer = { action: "answerInvite", invitationId, answer: "accept" } as const;
const permissionId = "40000000-1111-4000-8000-000000000003";
const allowFork = { action: "allowFork", recipientId: "u-12", grantId: "g-34", revision: 7 } as const;
const stopFork = { ...allowFork, action: "stopFork", permissionId } as const;
const fork = { action: "fork", name: "Studio copy", requestId, revision: 7 } as const;

function preview(values: Parameters<typeof resolveValues>[1]) {
  return runScript(example, {
    values: resolveValues(example.manifest, values), scriptHash: "sha256:access",
    slice: sliceModel(model, {}, [], [], {}),
  });
}

function report(model_id: string, values: ModelAccessRequest) {
  return [{ label: "Arguments for hosted bim_run_script", value: {
    model_id, script: { key: "host.model-access", version: "1" }, values,
  } }];
}

it("prepares inert arguments for account status, private or shared creation, inspection and revocation", async () => {
  const status = await preview({});
  expect(status).toMatchObject({ kind: "edits", steps: 0, batches: [], report: report("new", { action: "status" }) });
  expect(status).not.toHaveProperty("showcase");
  const creation = { action: "create", name: " Pavilion ", requestId };
  expect(await preview(creation)).toEqual({ ...status, report: report("new", create) });
  const shared = { ...creation, sample: true, organization, grant: "view" };
  const output = await preview(shared);
  expect(output).toEqual({ ...status, report: report("new", { ...create, start: "sample", organization, grant: "view" }) });
  expect(await preview(shared)).toEqual(output);
  expect(await preview({ modelId })).toEqual({ ...status, report: report(modelId, { action: "status" }) });
  for (const request of [share, { ...share, previous: "edit", grant: "none" } as const]) {
    expect(await preview({ modelId, ...request })).toEqual({ ...status, report: report(modelId, request) });
  }
});

it("prepares owner invitations on Main and replies only from the invited account inbox", async () => {
  const status = await preview({});
  for (const request of [invite, { ...invite, role: "edit" }, { action: "outgoing" }, cancel] as const) {
    const input = request.action === "invite" ? { ...request, email: " Engineer@Example.TEST " } : request;
    expect(await preview({ modelId, ...input })).toEqual({ ...status, report: report(modelId, request) });
    await expect(preview(input)).rejects.toThrow(/Main/);
    await expect(preview({ modelId: modelId + "~option", ...input })).rejects.toThrow(/Main/);
  }
  for (const request of [{ action: "inbox" }, answer, { ...answer, answer: "decline" }] as const) {
    expect(await preview(request)).toEqual({ ...status, report: report("new", request) });
    await expect(preview({ modelId, ...request })).rejects.toThrow(/new/);
  }
});

it("rejects ambiguous invitation requests and requires an explicit reply", async () => {
  for (const request of [
    { action: "inbox", email: invite.email }, { action: "outgoing", invitationId },
    { ...invite, email: "bad address" }, { ...invite, role: "owner" }, { ...invite, role: undefined },
    { ...cancel, invitationId: "bad-id" }, { ...cancel, email: invite.email },
    { ...answer, invitationId: undefined }, { ...answer, answer: "yes" }, { ...answer, token: "unused" },
  ]) expect(modelAccessRequestSchema.safeParse(request).success).toBe(false);
  await expect(preview({ action: "answerInvite", invitationId })).rejects.toThrow(/accept or decline/);
});

it("prepares Main-only fork requests without changing a model or reading account data", async () => {
  const status = await preview({});
  for (const request of [
    { action: "forkStatus" }, allowFork, stopFork, fork, { ...fork, permissionId }, { ...allowFork, revision: 0 },
  ] as const) {
    expect(await preview({ modelId, ...request })).toEqual({ ...status, report: report(modelId, request) });
    await expect(preview(request)).rejects.toThrow(/Main/);
    await expect(preview({ modelId: modelId + "~option", ...request })).rejects.toThrow(/Main/);
  }
});

it("rejects incomplete or ambiguous fork requests", async () => {
  for (const request of [
    { action: "forkStatus", recipientId: "u-12" }, { ...allowFork, grantId: "" }, { ...allowFork, recipientId: "mail@example.test" },
    { ...allowFork, permissionId }, { ...stopFork, permissionId: undefined }, { ...stopFork, grantId: "a b" },
    { ...fork, permissionId: "unknown" }, { ...fork, requestId: "retry" }, { ...fork, name: " " },
    { ...fork, name: "a".repeat(121) }, { ...fork, owner: true },
  ]) expect(modelAccessRequestSchema.safeParse(request).success).toBe(false);
  for (const request of [allowFork, stopFork, fork]) {
    for (const revision of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "7", undefined]) {
      expect(modelAccessRequestSchema.safeParse({ ...request, revision }).success).toBe(false);
    }
  }
  await expect(preview({ modelId, action: "fork", name: fork.name, requestId })).rejects.toThrow(/revision/);
});

it("refuses partial sharing, unknown fields, invalid identifiers and mismatched targets", async () => {
  for (const request of [
    { ...create, name: "  " }, { ...create, name: "x".repeat(121) }, { ...create, requestId: "retry" },
    { ...create, start: "customer" }, { ...create, grant: "edit" }, { ...create, organization },
    { ...create, organization, grant: "none" }, { ...create, organization: "company", grant: "view" },
    { ...share, grant: "owner" }, { ...share, previous: undefined }, { ...share, organization: "" },
    { ...share, approved: true }, { action: "status", user: organization },
  ]) expect(modelAccessRequestSchema.safeParse(request).success).toBe(false);
  await expect(preview({ action: "create", requestId, modelId })).rejects.toThrow(/new/);
  await expect(preview({ action: "create", requestId, grant: "edit" })).rejects.toThrow(/organization/);
  await expect(preview(share)).rejects.toThrow(/Main/);
  await expect(preview({ ...share, modelId: modelId + "~option" })).rejects.toThrow(/Main/);
});

it("finds hosted model access in the first three hits and exposes a typed runnable example", () => {
  for (const query of ["create hosted model", "new model", "list organizations", "share with company",
    "remove company access", "grant edit access", "create sample project", "unshare model",
    "fork shared model", "allow fork", "stop fork", "fork status",
    "invite by email", "sent invitations", "my invitations", "accept invitation", "decline invitation", "cancel invitation"]) {
    expect(searchReference(query, 3).map(h => h.name)).toContain("branches.modelAccess");
  }
  for (const topic of ["branches.modelAccess", "model-access", "host.model-access"]) {
    expect(referenceTopic(topic)).toMatchObject({ name: "branches.modelAccess" });
  }
  const source = kitExample("model-access")?.source;
  if (!source) throw new Error("Missing model-access");
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/model-access.ts", source]]))).toEqual([]);
}, 120_000);
