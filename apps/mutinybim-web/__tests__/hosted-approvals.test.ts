/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp, type App, type HostedApprovalDetail, type HostedApprovalProvider, type HostedApprovalSubmission } from "../src/app";
import { parseHostedApprovalDetail, parseHostedApprovalList } from "../src/hosted-approvals";
import { digest, randomToken } from "../src/secrets";

// These are explicit provider controls, not evidence of private domain approval.
const requestId = randomUUID().toUpperCase(), operationId = randomUUID();
const detail: HostedApprovalDetail = {
  id: requestId, title: "Review the cooling proposal", summary: "Confirm the exact working copy before a responsible reviewer decides.",
  model: { id: "m-synthetic", name: "Cedar Works", branchId: "copy-review", revision: 12 },
  facts: [{ label: "Firm", value: "North Studio" }, { label: "Scope", value: "Mechanical · Reference 9 / Main 11 / Copy 12" }],
  actions: [{ key: "select", label: "Select this review", operationId, confirmation: "opaque-context-bound-selector", choices: [{ key: "opaque-review-digest", label: "Cooling redundancy — copy revision 12" }] }],
};
let app: App, dir: string, origin: string, cookie: string, token: string, sessionId: string;
const observed: unknown[] = [];
let submissions: HostedApprovalSubmission[] = [], unavailable = false, revokeDuringRead = false;
let revokeDuringAction: string | undefined;
const provider: HostedApprovalProvider = {
  async list(target) { observed.push(target); if (unavailable) throw new Error("Offline"); return [detail]; },
  async read(target, id) {
    observed.push(target);
    if (revokeDuringRead) await app.db.deleteSession(digest(token));
    return id === requestId ? detail : null;
  },
  async act(target, id, submission) {
    observed.push(target); submissions.push(submission);
    if (revokeDuringAction) await app.db.deleteSession(digest(revokeDuringAction));
    if (unavailable) throw new Error("uncertain result");
    if (id !== requestId || submission.confirmation !== detail.actions[0]!.confirmation) return null;
    return { ...detail, actions: [], outcome: "Review selected. Discipline decisions remain separate." };
  },
};
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "native-checkpoint-"));
  const config = { port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:0", dataDir: dir, modelLimit: 2, signupOpen: false, providers: [], quote: null, secure: false, scripts: { mode: "off" as const } };
  app = createApp(config, { editor: false, linkKeys: null, mailer: null, approvalProvider: provider,
    async withVerifiedSession(session, action) { if (session) observed.push({ scoped: session }); return action(); },
  });
  await app.listen();
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("Missing HTTP port");
  origin = config.origin = `http://127.0.0.1:${address.port}`;
  await app.db.createUser({ id: "native-person", email: "person@example.test", displayName: "Robin", passwordHash: null });
  token = randomToken();
  sessionId = await app.db.createSession(digest(token), "native-person", new Date(Date.now() + 600_000), "fixture");
  cookie = `mutinybim_session=${token}`;
});
afterAll(async () => { await app?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });
const body = () => new URLSearchParams({ action: "select", operationId, confirmation: "opaque-context-bound-selector", selection: "opaque-review-digest" });
const post = (headers: Record<string, string> = {}, value = body()) => fetch(`${origin}/approvals/${requestId}`, { method: "POST", redirect: "manual", headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded", ...headers }, body: value });

test("native checkpoint is readable in both themes, requires explicit choice, and preserves the operation on replay", async () => {
  for (const theme of ["light", "dark"] as const) {
    await app.db.setColorScheme("native-person", theme);
    const list = await fetch(`${origin}/approvals`, { headers: { cookie } });
    expect(list.status).toBe(200); expect(list.headers.get("cache-control")).toBe("no-store");
    expect(await list.text()).toContain("Review request");
    const response = await fetch(`${origin}/approvals/${requestId}`, { headers: { cookie } });
    const html = await response.text();
    expect(response.status).toBe(200); expect(html).toContain(`data-mutiny-scheme="${theme}"`);
    expect(html).toContain("North Studio"); expect(html).toContain("Revision 12"); expect(html).toContain("?branch=copy-review");
    expect(html).toContain('value="" disabled="" selected=""');
    expect(html).not.toContain("/api/dev"); expect(html).not.toContain("Approve &amp; apply");
  }
  for (let i = 0; i < 2; i++) {
    const response = await post(); expect(response.status).toBe(200);
    expect(await response.text()).toContain("Discipline decisions remain separate");
  }
  expect(submissions).toEqual([Object.fromEntries(body()), Object.fromEntries(body())]);
  expect(observed).toContainEqual({ userId: "native-person", sessionId });
  expect(observed).toContainEqual({ scoped: { id: sessionId, userId: "native-person" } });
  expect(await app.db.modelsOf("native-person")).toEqual([]);
});

test("foreign or missing Origin, bearer fallback, unexpected identity and duplicate fields never reach the provider action", async () => {
  const count = submissions.length;
  const deniedHeaders: Record<string, string>[] = [{ origin: "https://elsewhere.example" }, { origin: "" }, { authorization: "Bearer rejected" }, { "sec-fetch-site": "cross-site" }];
  for (const headers of deniedHeaders) {
    expect((await post(headers)).status).toBeGreaterThanOrEqual(400);
  }
  const identity = body(); identity.set("userId", "other");
  expect((await post({}, identity)).status).toBe(409);
  const duplicate = body(); duplicate.append("operationId", randomUUID());
  expect((await post({}, duplicate)).status).toBe(409);
  expect(submissions).toHaveLength(count);
  const anonymous = await fetch(`${origin}/approvals/${requestId}`, { redirect: "manual" });
  expect(anonymous.status).toBe(303); expect(anonymous.headers.get("location")).toContain("/login");
});

test("an offline checkpoint list cannot imply that all approvals are clear", async () => {
  unavailable = true;
  try {
    const response = await fetch(origin + "/approvals", { headers: { cookie } });
    expect(response.status).toBe(503);
    const html = await response.text();
    expect(html).toContain("Project checkpoints are unavailable");
    expect(html).not.toMatch(/Nothing waiting|North Studio/);
  } finally {
    unavailable = false;
  }
});

test.each([false, true])("revocation during act with provider failure %s withholds retry controls", async (fails) => {
  const actionToken = randomToken();
  await app.db.createSession(digest(actionToken), "native-person", new Date(Date.now() + 600_000), "fixture");
  revokeDuringAction = actionToken;
  unavailable = fails;
  try {
    const response = await post({ cookie: `mutinybim_session=${actionToken}` });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain("could not be confirmed");
    expect(html).not.toMatch(/North Studio|Retry this exact request|opaque-context-bound-selector|opaque-review-digest/);
    expect(html).not.toContain(operationId);
  } finally {
    revokeDuringAction = undefined;
    unavailable = false;
  }
});

test("uncertain submission and revoked sign-in do not claim rollback or reveal a stale checkpoint", async () => {
  unavailable = true;
  const uncertain = await post(); expect(uncertain.status).toBe(409);
  const message = await uncertain.text(); expect(message).toContain("could not be confirmed"); expect(message).not.toContain("Nothing changed");
  expect(message).toContain("Retry this exact request"); expect(message).toContain(`name="operationId" value="${operationId}"`);
  expect(message).toContain('name="confirmation" value="opaque-context-bound-selector"'); expect(message).toContain('name="selection" value="opaque-review-digest"');
  revokeDuringRead = true;
  const revoked = await fetch(`${origin}/approvals/${requestId}`, { headers: { cookie } });
  expect(revoked.status).toBe(409); expect(await revoked.text()).not.toContain("North Studio");
});

test("opaque keys cannot distinguish actions or options that look the same to a person", () => {
  const action = detail.actions[0]!;
  const parse = (actions: HostedApprovalDetail["actions"]) => parseHostedApprovalDetail({ ...detail, actions }, requestId);
  expect(() => parse([action, { ...action, key: "other", operationId: randomUUID(), label: " SELECT  this review " }])).toThrow();
  expect(() => parse([{ ...action, choices: [{ key: "a", label: "Copy 12" }, { key: "b", label: "Copy\u200b 12" }] }])).toThrow();
  expect(() => parse([{ ...action, label: "\u200b" }])).toThrow();
  expect(parse([{ ...action, choices: [{ key: "a", label: "Copy 12" }, { key: "b", label: "Copy 13" }] }]).actions).toHaveLength(1);
});

test("provider output is bounded and rebuilt from allowed fields", () => {
  const checked = parseHostedApprovalDetail({ ...detail, commands: ["private"], facts: [{ ...detail.facts[0], secret: "private" }] }, requestId);
  expect(JSON.stringify(checked)).not.toContain("private");
  expect(() => parseHostedApprovalList(Array(25).fill(detail))).toThrow();
  expect(() => parseHostedApprovalDetail({ ...detail, id: randomUUID() }, requestId)).toThrow();
  expect(() => parseHostedApprovalDetail({ ...detail, actions: [{ ...detail.actions[0], confirmation: undefined }] }, requestId)).toThrow();
});

test("every displayed checkpoint choice must fit the encoded form limit", () => {
  const action = detail.actions[0]!;
  const confirmation = "/".repeat(16384);
  const parse = (key: string) => parseHostedApprovalDetail({ ...detail, actions: [{
    ...action, confirmation, choices: [{ key: "small", label: "First" }, { key, label: "Second" }],
  }] }, requestId);
  const overhead = new URLSearchParams({ action: action.key, operationId, confirmation, selection: "" }).toString().length;
  const remaining = 65536 - overhead;
  const exact = "/".repeat(Math.floor(remaining / 3)) + "x".repeat(remaining % 3);
  expect(parse(exact).actions).toHaveLength(1);
  expect(() => parse(exact + "x")).toThrow();
  expect(() => parse("/".repeat(8192))).toThrow();
  expect(() => parseHostedApprovalDetail({ ...detail, actions: [{
    ...action, confirmation: "雪".repeat(8192), choices: undefined,
  }] }, requestId)).toThrow();
});
