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
let readDetail: () => HostedApprovalDetail | null = () => detail;
const provider: HostedApprovalProvider = {
  async list(target) { observed.push(target); if (unavailable) throw new Error("Offline"); return [detail]; },
  async read(target, id) {
    observed.push(target);
    if (revokeDuringRead) await app.db.deleteSession(digest(token));
    return id === requestId ? readDetail() : null;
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
  app = createApp(config, { editor: true, linkKeys: null, mailer: null, approvalProvider: provider,
    async withVerifiedSession(session, action) { if (session) observed.push({ scoped: session }); return action(); },
  });
  // Exercise the real editor bootstrap without warming the browser bundle.
  await new Promise<void>(resolve => app.server.listen(0, config.host, resolve));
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

test("approval pages and polls load once and merge requests do not read assistant approvals", async () => {
  const history = jest.spyOn(app.db, "assistantApprovalsOf");
  try {
    const page = await fetch(origin + "/approvals", { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(page.headers.get("server-timing")).toMatch(/^assistant;dur=\d+, checkpoints;dur=\d+$/);
    expect(history).toHaveBeenCalledTimes(1);
    history.mockClear();
    const poll = await fetch(origin + "/api/hosted/approvals/waiting", { headers: { cookie } });
    expect(poll.status).toBe(200);
    expect(history.mock.calls).toEqual([["native-person", "waiting"]]);
    history.mockClear();
    const merge = await fetch(origin + "/api/hosted/merges", { method: "POST", headers: { cookie, origin } });
    expect(merge.status).toBe(403);
    expect(history).not.toHaveBeenCalled();
  } finally {
    history.mockRestore();
    observed.length = 0;
  }
});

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

test("a pruned approval gives the same recovery advice as another account's link", async () => {
  const expired = randomUUID(), other = randomUUID();
  await app.db.createUser({ id: "other-person", email: "other@example.test", displayName: "First", passwordHash: null });
  for (const id of [expired, other]) {
    await app.db.saveAssistantApproval({
      id, user_id: id === expired ? "native-person" : "other-person", client_name: "Test Assistant",
      model_id: "fixture", model_name: "Private model", summary: "Private request", details: [],
      kind: "retry", key: id, state: "waiting", outcome: null, landing: null,
      created_at: Date.now() - (id === expired ? 24 * 60 * 60_000 : 0),
    });
    const response = await fetch(`${origin}/approvals/${id}`, { headers: { cookie } });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain("may have expired");
    expect(html).toContain("ask for a new link");
    expect(html).toContain('href="/approvals"');
    expect(html).not.toContain("Private request");
    expect(html).not.toContain("Private model");
  }
  expect(await app.db.assistantApproval(expired)).toBeNull();
  expect((await app.db.assistantApproval(other))?.state).toBe("waiting");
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

test("a full first page links to more current requests without losing any existing decisions", async () => {
  const cards = Array.from({ length: 24 }, (_, i) => ({ id: randomUUID(), title: `Drawing ${i + 1}`, summary: "Check the sheet revision." }));
  const get = (suffix = "") => fetch(origin + "/approvals" + suffix, { headers: { cookie } });
  const more = "?after=next_2";
  const legacy = await (await get(more)).text();
  expect(legacy).toContain(detail.title);
  expect(legacy).not.toContain("More requests");
  const reads: unknown[] = [];
  let withdrawn = false;
  provider.listPage = async (target, after) => {
    reads.push({ target, after });
    return after ? { items: withdrawn ? [] : [detail] } : { items: cards, next: "next_2" };
  };
  try {
    const first = await (await get()).text();
    for (const card of cards) expect(first).toContain(`href="/approvals/${card.id}"`);
    expect(first).not.toContain(detail.title);
    const link = 'href="/approvals' + more + '"';
    expect(first.indexOf(link)).toBeGreaterThan(0);
    expect(first.indexOf(link)).toBeLessThan(first.indexOf(cards[0]!.title));
    expect(first.lastIndexOf(link)).toBeGreaterThan(first.indexOf(cards[23]!.title));
    const response = await get(more);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const second = await response.text();
    expect(second).toContain(detail.title);
    expect(second).toContain(`href="/approvals/${requestId}"`);
    expect(second).toContain("Back to first requests");
    expect(second).not.toContain(cards[0]!.title);
    const target = { userId: "native-person", sessionId };
    expect(reads).toEqual([{ target, after: undefined }, { target, after: "next_2" }]);
    withdrawn = true;
    const empty = await (await get(more)).text();
    expect(empty).toContain("No more project requests on this page");
    expect(empty).toContain("Back to first requests");
    expect(empty).not.toMatch(/Nothing waiting|Review the cooling proposal/);
  } finally { delete provider.listPage; }
});

test("paging rejects invalid or repeated positions and rechecks the signed-in reader after loading", async () => {
  let calls = 0;
  provider.listPage = async () => { calls++; return { items: [detail], next: "same" }; };
  const get = (query: string, login = cookie) => fetch(origin + "/approvals?after=" + query, { headers: { cookie: login } });
  try {
    for (const invalid of ["", "%2F", "abc&after=other", "x".repeat(161)]) expect((await get(invalid)).status).toBe(400);
    expect(calls).toBe(0);
    const invalidPage = await get("same");
    expect(invalidPage.status).toBe(503);
    expect(invalidPage.headers.get("server-timing")).toMatch(/^assistant;dur=\d+, checkpoints;dur=\d+;desc="invalid response"$/);
    provider.listPage = async () => ({ items: [detail], next: "bad/position" });
    expect((await get("same")).status).toBe(503);
    provider.listPage = async () => ({ items: Array.from({ length: 25 }, () => ({ ...detail, id: randomUUID() })) });
    expect((await get("same")).status).toBe(503);
    const shortLogin = randomToken();
    await app.db.createSession(digest(shortLogin), "native-person", new Date(Date.now() + 600_000), "fixture");
    provider.listPage = async () => {
      await app.db.deleteSession(digest(shortLogin));
      return { items: [detail] };
    };
    const ended = await get("same", `mutinybim_session=${shortLogin}`);
    expect(ended.status).toBe(503);
    expect(ended.headers.has("server-timing")).toBe(false);
    expect(await ended.text()).not.toContain(detail.title);
  } finally { delete provider.listPage; }
});

test("a sign-out during a checkpoint read hides local waiting notices and account details", async () => {
  const userId = randomUUID(), key = randomUUID(), secret = randomToken();
  await app.db.createUser({ id: userId, email: "signed-out@example.test", displayName: "Former reader", passwordHash: null });
  await app.db.createSession(digest(secret), userId, new Date(Date.now() + 600_000), "fixture");
  await app.db.saveAssistantApproval({
    id: key, user_id: userId, client_name: "Private assistant", model_id: "fixture", model_name: "Private model",
    summary: "Private request", details: [], kind: "retry", key, state: "waiting", outcome: null, landing: null, created_at: Date.now(),
  });
  const get = () => fetch(origin + "/approvals", { headers: { cookie: "mutinybim_session=" + secret } });
  try {
    provider.listPage = async () => ({ items: [] });
    const before = await get();
    expect(before.status).toBe(200);
    expect(await before.text()).toContain("Private assistant");
    provider.listPage = async () => {
      await app.db.deleteSession(digest(secret));
      throw new Error("Provider unavailable");
    };
    const ended = await get();
    expect(ended.status).toBe(503);
    expect(ended.headers.get("cache-control")).toBe("no-store");
    expect(ended.headers.has("server-timing")).toBe(false);
    const page = await ended.text();
    expect(page).toContain("Approvals unavailable");
    expect(page).not.toMatch(/Private assistant|Private model|Private request|Former reader|signed-out@example.test|Provider unavailable/);
  } finally { delete provider.listPage; }
});

test("an offline checkpoint list cannot imply that all approvals are clear", async () => {
  unavailable = true;
  try {
    const response = await fetch(origin + "/approvals", { headers: { cookie } });
    expect(response.status).toBe(503);
    expect(response.headers.get("server-timing")).toMatch(/^assistant;dur=\d+, checkpoints;dur=\d+;desc="read failed"$/);
    const html = await response.text();
    expect(html).toContain("Project checkpoints are unavailable");
    expect(html).not.toMatch(/Nothing waiting|North Studio/);
  } finally {
    unavailable = false;
  }
});

test("a review opens in its admitted working copy and refreshes only for the same login, heads and decisions", async () => {
  const ownerId = "review-owner", id = "m-review";
  await app.db.createUser({ id: ownerId, email: "review@example.test", displayName: "Alex", passwordHash: null });
  const signIn = async () => {
    const secret = randomToken();
    await app.db.createSession(digest(secret), ownerId, new Date(Date.now() + 600_000), "fixture");
    return `mutinybim_session=${secret}`;
  };
  const login = await signIn();
  await app.db.createModel({ id, ownerId, name: "Workshop" });
  await app.models.create(id, "blank");
  const { main, registry } = await app.models.host(id);
  const mainRevision = (await main.sequencer.head()).revision;
  const copy = await registry.create({ baseModelId: id, name: "Cooling", baseRevision: mainRevision, createdBy: ownerId });
  const head = await app.models.headFor(id, copy.modelId);
  if (!head) throw Error("Missing working copy");
  const model = { id, name: copy.name, branchId: copy.branchId, revision: head.revision };
  const review: NonNullable<HostedApprovalDetail["review"]> = {
    title: "Cooling access", reason: "Keep the aisle clear.", project: "Workshop", firm: "North Studio",
    location: "Level 1", status: "Waiting", effect: "Record your decision.", mainRevision,
    groups: [{ label: "Mechanical", items: [{ id: "level-1", kind: "change", title: "Check access" }] }],
  };
  let current: HostedApprovalDetail | null = { ...detail, model, review };
  const original = current;
  const submissionsBefore = submissions.length;
  readDetail = () => current && { ...current, actions: current.actions.map(action => ({
    ...action, operationId: randomUUID(), confirmation: randomUUID(),
    choices: action.choices?.map(choice => ({ ...choice, key: randomUUID() })),
  })) };
  try {
    const redirect = await fetch(origin + "/approvals/" + requestId, { headers: { cookie: login }, redirect: "manual" });
    const path = `/m/${id}?branch=${copy.branchId}&view=3d&approval=${requestId}`;
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get("location")).toBe(path);
    const page = await fetch(origin + path, { headers: { cookie: login } });
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    const loading = html.split('<div id="app">')[1]!.split('<script type="module"')[0]!;
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Cooling access");
    expect(loading).toContain("Main " + mainRevision + " → Copy " + head.revision);
    expect(loading).toContain('href="/approvals"');
    expect(loading).not.toMatch(/<form|<button|operationId|confirmation|Keep the aisle clear/);
    const plain = await fetch(origin + "/m/" + id, { headers: { cookie: login } });
    const ordinary = await plain.text();
    expect(ordinary).toContain("Opening MutinyBIM…");
    expect(ordinary).not.toMatch(/Cooling access|Back to Approvals/);
    const data = JSON.parse(html.match(/id="mutinybim-page">([^<]+)/)![1]!);
    expect(data.branchReview).toMatchObject({ id: requestId, model, review, version: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const refresh = (cookie = login, route = path) => fetch(origin + route, {
      headers: { cookie, "x-approval-version": data.branchReview.version }, redirect: "manual",
    });
    const ok = await refresh();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual({ current: true });
    const denied = async (response: Response) => {
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ current: false });
    };
    await denied(await refresh(await signIn()));
    await denied(await refresh(login, path + "&approval=" + requestId));
    await denied(await refresh(login, path + "&branch=" + copy.branchId));
    await denied(await refresh(login, `/m/${id}?approval=${requestId}`));
    for (const changed of [
      { ...original, model: { ...model, revision: model.revision + 1 } },
      { ...original, model: { ...model, branchId: "different" } },
      { ...original, review: { ...review, firm: "West Studio" } },
      { ...original, actions: [{ ...original.actions[0]!, choices: [{ key: "other", label: "Withdraw" }] }] },
      { ...original, actions: [] }, null,
    ]) {
      current = changed;
      await denied(await refresh());
    }
    current = original;
    expect(await main.sequencer.submit({
      idempotencyKey: "advance-main", baseRevision: mainRevision, actor: { id: ownerId, name: "Alex", kind: "human" },
      command: { type: "create_level", levelId: "level-2", name: "Level 2", elevationMm: 3000 },
    })).toMatchObject({ status: "committed" });
    await denied(await refresh());
    expect(submissions).toHaveLength(submissionsBefore);
  } finally {
    readDetail = () => detail;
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

test("the optional review uses bounded references for a specific working copy", () => {
  const item = { id: "selected", kind: "note", title: "Keep the service aisle clear." };
  const review = {
    title: "Maintain access to the filter", reason: "The filter slides out from this side.",
    project: "Cedar Works", firm: "North Studio", location: "M-101 · Ground floor",
    mainRevision: 9, status: "Waiting", effect: "Check access before deciding.",
    sheet: { id: "plan", number: "M-101", name: "Ground floor" },
    groups: [{ label: "Mechanical", items: [item] }],
  };
  const parse = (fields: object) => parseHostedApprovalDetail({ ...detail, review: { ...review, ...fields } }, requestId);
  expect(parse({ svg: "<svg/>", image: "https://example.test/" }).review).toEqual(review);
  expect(() => parse({ mainRevision: -1 })).toThrow();
  expect(() => parse({ groups: [{ label: "Mechanical", items: [{ ...item, kind: "image" }] }] })).toThrow();
  expect(() => parse({ groups: Array(2).fill({ label: "Mechanical", items: Array(33).fill(item) }) })).toThrow();
  expect(() => parseHostedApprovalDetail({ ...detail, model: undefined, review }, requestId)).toThrow();
});

test("See exactly what changes reads one authorized branch head without loading the inbox", async () => {
  const id = "m-one-plan", ownerId = "plan-reviewer", secret = randomToken(), key = randomUUID();
  await app.db.createUser({ id: ownerId, email: "review-one@example.test", displayName: "Alex", passwordHash: null });
  await app.db.createSession(digest(secret), ownerId, new Date(Date.now() + 600_000), "fixture");
  await app.db.createModel({ id, ownerId, name: "Workshop" });
  await app.models.create(id, "blank");
  const { main, registry } = await app.models.host(id);
  const baseRevision = (await main.sequencer.head()).revision;
  const copy = await registry.create({ baseModelId: id, name: "One wall", baseRevision, createdBy: ownerId });
  await app.db.saveAssistantApproval({
    id: key, user_id: ownerId, model_id: copy.modelId, client_name: "Test assistant", model_name: copy.name,
    summary: "Move one wall", details: [], kind: "retry", key, state: "waiting", outcome: null, created_at: Date.now(),
    landing: { format: "script-plan/v1", baseRevision, plan: { omitted: 0, panels: [
      { level: "Level 1", before: "M10.00 10.00L20.00 20.00", after: "", unchanged: "" },
    ] } },
  });
  const history = jest.spyOn(app.db, "assistantApprovalsOf");
  const head = jest.spyOn(app.models, "headFor");
  const response = await fetch(origin + "/approvals/" + key, { headers: { cookie: "mutinybim_session=" + secret } });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Move one wall");
  expect(history).not.toHaveBeenCalled();
  expect(head).toHaveBeenCalledTimes(1);
  expect(head).toHaveBeenCalledWith(id, copy.modelId);
});
