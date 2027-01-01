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
const grantId = "40000000-1111-4000-8000-000000000005";
const companyStatus = { action: "companyStatus" } as const;
const recoveryStatus = { action: "recoveryStatus" } as const;
const requestRecovery = {
  action: "requestRecovery", organization, ownerId: "u-12", reason: "The project register identifies our company as owner.",
} as const;
const version = "40000000-1111-4000-8000-000000000006";
const ownerSettings = { action: "ownerSettings", organization, primaryOwnerId: "u-9", ownerRecovery: true, previousVersion: version } as const;
const recoverCompany = { ...requestRecovery, action: "recoverCompany", settingsVersion: version } as const;
const decideRecovery = { action: "decideRecovery", organization, requestId, decision: "approve" } as const;
const adopt = { action: "adoptCompany", organization } as const;
const offer = { action: "offerCompany", organization, grantId, active: true } as const;
const partner = { ...share, action: "companyShare" } as const;
const direct = { action: "personalShare", recipientId: "u-12", grantId, previous: "edit", grant: "view" } as const;
const requestFork = { action: "requestFork", grantId, revision: 7 } as const;
const reply = { requestId, revision: 7 };
const decisions = [
  { action: "approveForkRequest", ...reply },
  { action: "declineForkRequest", ...reply },
  { action: "cancelForkRequest", ...reply },
] as const;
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

it("preserves automatic, personal, legacy shared and company ownership for the host to resolve", async () => {
  const status = await preview({});
  const choices: { ownership?: "personal" | "company"; organization?: string; grant?: "view" | "edit" }[] = [
    {}, { ownership: "personal" }, { organization, grant: "edit" },
    { ownership: "personal", organization, grant: "view" },
    { ownership: "company" }, { ownership: "company", organization },
    { ownership: "company", organization, grant: "edit" },
  ];
  for (const options of choices) {
    const request = { ...create, ...options };
    expect(await preview({ action: "create", requestId, name: create.name, ...options }))
      .toEqual({ ...status, report: report("new", request) });
    await expect(preview({ action: "create", modelId, requestId, ...options })).rejects.toThrow(/new/);
  }
});

it("prepares inspection, adoption, partner and direct access only on Main", async () => {
  const status = await preview({});
  for (const request of [
    companyStatus, adopt, offer, { ...offer, active: false }, { ...offer, grantId: "abcdef0123456789abcdef0123456789" },
    partner, { ...partner, previous: "view", grant: "none" },
    direct, { ...direct, previous: "view", grant: "none" },
  ] as const) {
    expect(await preview({ modelId, ...request })).toEqual({ ...status, report: report(modelId, request) });
    await expect(preview(request)).rejects.toThrow(/Main/);
    await expect(preview({ modelId: modelId + "~option", ...request })).rejects.toThrow(/Main/);
  }
});

it("prepares legacy recovery on Main with the original owner and an explicit decision", async () => {
  const status = await preview({});
  for (const request of [
    recoveryStatus, requestRecovery, decideRecovery,
    { ...decideRecovery, decision: "decline" }, { ...decideRecovery, decision: "cancel" },
  ] as const) {
    expect(await preview({ modelId, ...request })).toEqual({ ...status, report: report(modelId, request) });
    await expect(preview(request)).rejects.toThrow(/Main/);
    await expect(preview({ modelId: modelId + "~option", ...request })).rejects.toThrow(/Main/);
  }
  for (const length of [10, 500]) {
    const reason = "a".repeat(length);
    expect(await preview({ modelId, ...requestRecovery, reason: reason.slice(0, 400), reasonContinued: reason.slice(400) }))
      .toEqual({ ...status, report: report(modelId, { ...requestRecovery, reason }) });
    expect(modelAccessRequestSchema.parse({ ...requestRecovery, reason: "  " + reason + "  " }))
      .toEqual({ ...requestRecovery, reason });
  }
});

it("keeps the owner settings and immediate recovery approvals separate and scoped", async () => {
  const status = await preview({});
  for (const request of [ownerSettings, { ...ownerSettings, ownerRecovery: false }]) {
    expect(await preview(request)).toEqual({ ...status, report: report("new", request) });
    await expect(preview({ modelId, ...request })).rejects.toThrow(/new/);
  }
  for (const request of [recoverCompany, { ...recoverCompany, previousRequest: requestId }]) {
    expect(await preview({ modelId, ...request })).toEqual({ ...status, report: report(modelId, request) });
    await expect(preview(request)).rejects.toThrow(/Main/);
    await expect(preview({ modelId: modelId + "~option", ...request })).rejects.toThrow(/Main/);
  }
});

it("requires an exact settings version and rejects forged owner and direct recovery inputs", () => {
  for (const request of [
    { ...ownerSettings, organization: "studio" }, { ...ownerSettings, primaryOwnerId: "" },
    { ...ownerSettings, ownerRecovery: "false" }, { ...ownerSettings, ownerRecovery: undefined },
    { ...ownerSettings, previousVersion: undefined }, { ...ownerSettings, previousVersion: "bad" },
    { ...ownerSettings, owners: ["u-9"] }, { ...ownerSettings, ownerRecoveryAvailable: true },
    { ...recoverCompany, settingsVersion: undefined }, { ...recoverCompany, settingsVersion: "bad" },
    { ...recoverCompany, ownerId: undefined }, { ...recoverCompany, reason: "too short" },
    { ...recoverCompany, reason: "break\nhere" }, { ...recoverCompany, reason: "a".repeat(501) },
    { ...recoverCompany, canRecover: true }, { ...recoverCompany, decision: "approve" },
    { ...recoverCompany, previousRequest: "bad" }, { ...recoverCompany, previousRequest: null },
    { ...requestRecovery, settingsVersion: version }, { ...decideRecovery, previousRequest: requestId },
  ]) expect(modelAccessRequestSchema.safeParse(request).success).toBe(false);
});

it("counts recovery reasons by code point at the minimum and UTF-16 unit at the limit", () => {
  const valid = (reason: string) => modelAccessRequestSchema.safeParse({ ...requestRecovery, reason }).success;
  expect(valid("first\tsecond")).toBe(false);
  expect(valid("first\u0000second")).toBe(false);
  expect(valid("first\u009fsecond")).toBe(false);
  expect(valid("🏢".repeat(5))).toBe(false);
  expect(valid("🏢".repeat(10))).toBe(true);
  expect(valid("🏢".repeat(250))).toBe(true);
  expect(valid("🏢".repeat(250) + "a")).toBe(false);
});

it("rejects missing pins, forged authority, multiline reasons and implicit recovery approval", async () => {
  for (const request of [
    { ...recoveryStatus, organization }, { ...recoveryStatus, canDecide: true },
    { ...requestRecovery, ownerId: undefined }, { ...requestRecovery, ownerId: "bad id" },
    { ...requestRecovery, organization: "studio" }, { ...requestRecovery, requestId },
    { ...requestRecovery, reason: undefined }, { ...requestRecovery, approved: true },
    ...[" 123456789 ", "a".repeat(501), "two\nparagraphs", "two\rlong lines", "two\u2028long lines",
      "two\u2029long lines", "two\u0085long lines"].map(reason => ({ ...requestRecovery, reason })),
    { ...decideRecovery, organization: undefined }, { ...decideRecovery, requestId: "bad" },
    { ...decideRecovery, requestId: undefined }, { ...decideRecovery, decision: undefined },
    { ...decideRecovery, decision: "yes" }, { ...decideRecovery, ownerId: "u-12" },
    { ...decideRecovery, expires: "2099-01-01" },
  ]) expect(modelAccessRequestSchema.safeParse(request).success).toBe(false);
  await expect(preview({ modelId, action: "decideRecovery", requestId, organization })).rejects.toThrow(/approve, decline or cancel/i);
});

it("rejects partial ownership, forged decisions and ambiguous share targets", async () => {
  for (const request of [
    { ...create, ownership: "auto" }, { ...create, ownership: "personal", organization },
    { ...create, ownership: "personal", grant: "edit" }, { ...create, ownership: "company", organization, grant: "view" },
    { ...create, ownership: "company", grant: "none" }, { ...companyStatus, owner: true },
    { ...adopt, organization: undefined }, { ...adopt, organization: "not-a-uuid" }, { ...adopt, approved: true },
    { ...offer, organization: undefined }, { ...offer, organization: "other" }, { ...offer, grantId: undefined },
    { ...offer, grantId: "bad id" }, { ...offer, active: undefined }, { ...offer, active: "true" },
    { ...offer, grant: "edit" }, { ...offer, previous: "none" }, { ...offer, recipientId: "other" },
    { ...partner, previous: undefined }, { ...partner, organization: undefined }, { ...partner, grant: "owner" },
    { ...direct, recipientId: "" }, { ...direct, grantId: undefined }, { ...direct, previous: "none" },
    { ...direct, previous: undefined }, { ...direct, grant: "owner" }, { ...direct, organization },
  ]) expect(modelAccessRequestSchema.safeParse(request).success).toBe(false);
  await expect(preview({ action: "create", requestId, ownership: "company", organization, grant: "view" })).rejects.toThrow(/edit/);
  await expect(preview({ modelId, ...direct, previous: "none" })).rejects.toThrow(/current/i);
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

it("prepares the account fork request inbox on new only, without allowing an account override", async () => {
  const inbox = { action: "forkRequests" } as const;
  expect(await preview(inbox)).toEqual({ ...await preview({}), report: report("new", inbox) });
  await expect(preview({ ...inbox, modelId })).rejects.toThrow(/new/);
  await expect(preview({ ...inbox, modelId: modelId + "~option" })).rejects.toThrow(/new/);
  expect(modelAccessRequestSchema.safeParse({ ...inbox, owner: grantId }).success).toBe(false);
});

it("prepares Main-only fork requests without changing a model or reading account data", async () => {
  const status = await preview({});
  for (const request of [
    { action: "forkStatus" }, requestFork, { ...requestFork, grantId: "abcdef0123456789abcdef0123456789", revision: 0 },
    ...decisions, allowFork, stopFork, fork, { ...fork, permissionId }, { ...allowFork, revision: 0 },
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
    { ...requestFork, grantId: undefined }, { ...requestFork, grantId: "bad id" },
    { ...requestFork, recipientId: "other" }, { ...requestFork, requestId }, { ...requestFork, approved: true },
    ...decisions.flatMap(decision => [
      { ...decision, requestId: "not-a-request" }, { ...decision, requestId: undefined },
      { ...decision, permissionId }, { ...decision, grantId }, { ...decision, role: "owner" },
    ]),
    { ...fork, name: "a".repeat(121) }, { ...fork, owner: true },
  ]) expect(modelAccessRequestSchema.safeParse(request).success).toBe(false);
  for (const request of [requestFork, ...decisions, allowFork, stopFork, fork]) {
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
    "recover company model", "legacy company recovery", "recover model ownership", "company recovery status",
    "recover former employee model", "request recovery", "approve recovery", "decline recovery", "cancel recovery",
    "pending recovery requests", "owner settings", "primary owner", "change primary owner", "organization owner settings",
    "direct company recovery", "owner recovery", "recover company", "single owner recovery",
    "company owned model", "create company model", "create personal model", "company ownership", "who owns this model",
    "list company models", "offer company", "offer my company", "offer organization", "offer partner company",
    "withdraw company offer", "withdraw organization offer", "external partner sharing", "share with another company",
    "move model to company", "adopt company model", "share with partner", "remove direct share", "change personal access",
    "remove company access", "grant edit access", "create sample project", "unshare model",
    "request fork permission", "request a fork", "ask to fork", "request a copy", "pending fork requests", "fork request inbox", "my fork requests",
    "approve fork request", "decline fork request", "cancel fork request",
    "fork shared model", "allow fork", "stop fork", "fork status",
    "invite by email", "sent invitations", "my invitations", "accept invitation", "decline invitation", "cancel invitation"]) {
    expect(searchReference(query, 3).map(h => h.name)).toContain("branches.modelAccess");
  }
  for (const topic of ["branches.modelAccess", "model-access", "host.model-access",
    "recoveryStatus", "requestRecovery", "decideRecovery", "ownerSettings", "recoverCompany",
    "companyStatus", "adoptCompany", "offerCompany", "companyShare", "personalShare",
    "forkRequests", "requestFork", "cancelForkRequest", "approveForkRequest", "declineForkRequest"]) {
    expect(referenceTopic(topic)).toMatchObject({ name: "branches.modelAccess" });
  }
  const source = kitExample("model-access")?.source;
  if (!source) throw new Error("Missing model-access");
  for (const request of [recoveryStatus, requestRecovery, decideRecovery, ownerSettings, recoverCompany]) expect(source).toContain(request.action);
  for (const request of [companyStatus, adopt, offer, partner, direct]) expect(source).toContain(request.action);
  expect(source).toContain("ownership");
  expect(source).toContain("forkRequests");
  for (const request of [requestFork, ...decisions]) expect(source).toContain(request.action);
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/model-access.ts", source]]))).toEqual([]);
}, 120_000);
